package reader

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	domain "folio.local/apps/api/global/internal/service/exploration"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type explorationPreview struct {
	Delta    string `json:"delta"`
	Attempt  int    `json:"attempt"`
	FromByte int    `json:"fromByte"`
}

type explorationSubscription struct {
	wakeup chan struct{}
	deltas chan explorationPreview
}

type explorationBroker struct {
	mu        sync.Mutex
	runs      map[string]map[*explorationSubscription]struct{}
	done      chan struct{}
	closeOnce sync.Once
}

func (b *explorationBroker) close() {
	b.closeOnce.Do(func() { close(b.done) })
}

func (b *explorationBroker) discardStalePreviews(sub *explorationSubscription, attempt int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	// Keep previews already queued by the new worker while replay was pending.
	for range len(sub.deltas) {
		delta := <-sub.deltas
		if delta.Attempt >= attempt {
			sub.deltas <- delta
		}
	}
}

func (b *explorationBroker) subscribe(run string) (*explorationSubscription, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.runs[run]) >= 64 {
		return nil, nil
	}
	sub := &explorationSubscription{wakeup: make(chan struct{}, 1), deltas: make(chan explorationPreview, 32)}
	if b.runs == nil {
		b.runs = make(map[string]map[*explorationSubscription]struct{})
	}
	if b.runs[run] == nil {
		b.runs[run] = make(map[*explorationSubscription]struct{})
	}
	b.runs[run][sub] = struct{}{}
	return sub, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		delete(b.runs[run], sub)
		if len(b.runs[run]) == 0 {
			delete(b.runs, run)
		}
	}
}

func (b *explorationBroker) wake(run string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for sub := range b.runs[run] {
		select {
		case sub.wakeup <- struct{}{}:
		default:
		}
	}
}

// EmitPreview accepts grounded text and its UTF-8 byte offset in the answer.
// Each subscriber can drop previews independently and recover at a checkpoint.
func (t *TurnExecution) EmitPreview(delta string, fromByte int) {
	if t.stream == nil || delta == "" || fromByte < 0 || t.ctx.Err() != nil {
		return
	}
	t.stream.mu.Lock()
	defer t.stream.mu.Unlock()
	for sub := range t.stream.runs[t.key.run] {
		select {
		case sub.deltas <- explorationPreview{Delta: delta, Attempt: t.key.attempt, FromByte: fromByte}:
		default:
		}
	}
}

type explorationCheckpoint struct {
	Answer string        `json:"answer"`
	Cards  []domain.Card `json:"cards"`
	CompanionPresentation
}

func (t *TurnExecution) appendEvent(tx pgx.Tx, kind string, payload any) error {
	_, err := tx.Exec(t.ctx, q.GoAppendEvent, t.key.run, kind, payload)
	return err
}

func (t *TurnExecution) Stage(stage string) error {
	switch stage {
	case "understand", "gather", "compose", "check":
	default:
		return errors.New("invalid exploration stage")
	}
	return t.write(t.ctx, false, func(tx pgx.Tx, _ lockedExploreTurn) error {
		var id int64
		if err := tx.QueryRow(t.ctx, q.GoRecordStage, t.key.run, t.key.attempt, stage).Scan(&id); err != nil {
			return err
		}
		return t.appendEvent(tx, "stage", map[string]any{
			"id": strconv.FormatInt(id, 10), "stage": stage, "attempt": t.key.attempt,
		})
	})
}

func (t *TurnExecution) toolEvent(tx pgx.Tx, id int64, tool, query, status string, cards []domain.Card) error {
	payload := map[string]any{
		"id": strconv.FormatInt(id, 10), "tool": tool, "status": status, "count": len(cards), "attempt": t.key.attempt,
	}
	// Only web research has a reader-visible receipt. Local tools expose their
	// counts here and publish source cards only when the answer cites them.
	if tool == "search_web" {
		if cards == nil {
			cards = []domain.Card{}
		}
		payload["query"], payload["cards"] = query, cards
	}
	return t.appendEvent(tx, "tool", payload)
}

type explorationTurnScope struct {
	reader, work, session, id string
}

func requestExplorationTurn(c *gin.Context) (explorationTurnScope, bool) {
	scope := explorationTurnScope{c.GetString("reader"), c.Param("work"), strings.ToLower(c.Query("session")), strings.ToLower(c.Param("id"))}
	if !uuid4.MatchString(scope.session) || !uuid4.MatchString(scope.id) || !validExploreLocation(scope.work, exploreInput{}) {
		fail(c, 400, "这个对话链接打不开。")
		return scope, false
	}
	return scope, true
}

func (s service) readExplorationTurn(ctx context.Context, scope explorationTurnScope) (exploreTurn, error) {
	rows, err := s.db.Query(ctx, q.Exploration["Turns"], scope.reader, scope.work, scope.session, scope.id)
	if err != nil {
		return exploreTurn{}, err
	}
	return pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[exploreTurn])
}

func (s service) explorationTurn(c *gin.Context) {
	scope, ok := requestExplorationTurn(c)
	if !ok {
		return
	}
	turn, err := s.readExplorationTurn(c.Request.Context(), scope)
	if err != nil {
		scopeError(c, err)
		return
	}
	c.JSON(200, gin.H{"work": scope.work, "sessionId": scope.session, "turn": turn})
}

func explorationCursor(r *http.Request) (int64, error) {
	value := r.Header.Get("Last-Event-ID")
	if len(r.Header.Values("Last-Event-ID")) == 0 {
		query, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			return 0, err
		}
		values, present := query["after"]
		if !present {
			return 0, nil
		}
		value = values[0]
	}
	if value == "" || strings.ContainsFunc(value, func(r rune) bool { return r < '0' || r > '9' }) {
		return 0, errors.New("invalid exploration cursor")
	}
	return strconv.ParseInt(value, 10, 64)
}

type explorationDurableEvent struct {
	Seq     int64
	Type    string
	Payload map[string]json.RawMessage
}

func terminalExplorationEvent(status string) string {
	switch status {
	case "completed":
		return "done"
	case "interrupted", "failed":
		return status
	default:
		return ""
	}
}

func (s service) explorationEvents(c *gin.Context) {
	scope, ok := requestExplorationTurn(c)
	if !ok {
		return
	}
	cursor, err := explorationCursor(c.Request)
	if err != nil {
		fail(c, 400, "这个回答的进度无效。")
		return
	}
	ctx := c.Request.Context()
	var run, responseLocale string
	var engine *string
	err = s.db.QueryRow(ctx, q.ExploreStreamScope, scope.reader, scope.work, scope.session, scope.id).Scan(&run, &engine, &responseLocale)
	if err != nil {
		scopeError(c, err)
		return
	}
	streamEnabled := strings.TrimSpace(os.Getenv("FOLIO_EXPLORATION_STREAM_ENABLED"))
	if engine == nil || *engine != "go_v1" || streamEnabled == "0" || strings.EqualFold(streamEnabled, "false") {
		c.AbortWithStatusJSON(409, gin.H{"code": "stream_unavailable", "error": "这个回答暂时无法实时显示。"})
		return
	}

	// Register before reading the replay window. A notification that arrives
	// during the query stays queued until the next pass.
	var sub *explorationSubscription
	var shutdown <-chan struct{}
	if s.runtime != nil {
		var unsubscribe func()
		sub, unsubscribe = s.runtime.stream.subscribe(run)
		if sub == nil {
			unavailable(c)
			return
		}
		defer unsubscribe()
		shutdown = s.runtime.stream.done
	} else {
		sub = &explorationSubscription{}
	}

	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "private, no-store, no-transform")
	c.Header("X-Accel-Buffering", "no")
	c.Header("X-Content-Type-Options", "nosniff")
	writer := http.NewResponseController(c.Writer)
	keepalive := time.NewTimer(15 * time.Second)
	defer keepalive.Stop()
	write := func(kind string, seq *int64, payload any) error {
		keepalive.Reset(15 * time.Second)
		_ = writer.SetWriteDeadline(time.Now().Add(5 * time.Second))
		defer writer.SetWriteDeadline(time.Time{})
		if kind == "" {
			if _, err := fmt.Fprint(c.Writer, ": keepalive\n\n"); err != nil {
				return err
			}
		} else {
			data, err := json.Marshal(payload)
			if err != nil {
				return err
			}
			if seq != nil {
				if _, err := fmt.Fprintf(c.Writer, "id: %d\n", *seq); err != nil {
					return err
				}
			}
			if _, err := fmt.Fprintf(c.Writer, "event: %s\ndata: %s\n\n", kind, data); err != nil {
				return err
			}
		}
		return writer.Flush()
	}
	if err := write("", nil, nil); err != nil {
		return
	}

	localeJSON := json.RawMessage(strconv.Quote(responseLocale))
	var attempt int
	advanceAttempt := func(next int) {
		if next > attempt {
			attempt = next
			if s.runtime != nil {
				s.runtime.stream.discardStalePreviews(sub, attempt)
			}
		}
	}
	replay := func() bool {
		for ctx.Err() == nil {
			select {
			case <-shutdown:
				return false
			default:
			}
			var status string
			var currentAttempt int
			var high int64
			var events []explorationDurableEvent
			read, cancel := context.WithTimeout(ctx, time.Second)
			err := s.db.QueryRow(read, q.ExploreStreamRead, run, cursor).Scan(&status, &currentAttempt, &high, &events)
			cancel()
			if err != nil {
				return false
			}
			advanceAttempt(currentAttempt)

			for _, event := range events {
				if event.Seq != cursor+1 {
					break
				}
				event.Payload["seq"] = json.RawMessage(strconv.Quote(strconv.FormatInt(event.Seq, 10)))
				switch event.Type {
				case "checkpoint", "done", "failed", "interrupted":
					event.Payload["response_locale"] = localeJSON
				}
				if write(event.Type, &event.Seq, event.Payload) != nil {
					return false
				}
				cursor = event.Seq
				if event.Type == "done" || event.Type == "interrupted" || event.Type == "failed" {
					return false
				}
			}
			if len(events) > 0 && cursor == events[len(events)-1].Seq && cursor < high {
				continue
			}
			if cursor == high && status == "running" {
				return true
			}

			// The cursor was out of range, events expired, or a pre-082 turn
			// reached a terminal state before events were written.
			read, cancel = context.WithTimeout(ctx, time.Second)
			turn, err := s.readExplorationTurn(read, scope)
			cancel()
			if err != nil || turn.Seq == nil {
				return false
			}
			if turn.StreamAttempt != nil {
				advanceAttempt(*turn.StreamAttempt)
			}
			snapshotSeq, err := strconv.ParseInt(*turn.Seq, 10, 64)
			if err != nil {
				return false
			}
			kind := terminalExplorationEvent(turn.Status)
			if kind == "" {
				kind = "snapshot"
			}
			id := &snapshotSeq
			if kind != "snapshot" && cursor == snapshotSeq {
				// The client already has this durable cursor. Close with a
				// terminal snapshot without replaying an acknowledged ID.
				id = nil
			}
			cursor = snapshotSeq
			return write(kind, id, gin.H{"seq": *turn.Seq, "turn": turn}) == nil && turn.Status == "running"
		}
		return false
	}
	if !replay() {
		return
	}
	poll := time.NewTicker(time.Second)
	defer poll.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-shutdown:
			return
		case <-sub.wakeup:
			if !replay() {
				return
			}
		case <-poll.C:
			if !replay() {
				return
			}
		case delta := <-sub.deltas:
			// Prefer the durable watermark when the same execution queued a
			// wakeup and a preview before this subscriber could read either.
			select {
			case <-sub.wakeup:
				if !replay() {
					return
				}
			default:
			}
			if delta.Attempt == attempt {
				payload := struct {
					explorationPreview
					ResponseLocale string `json:"response_locale"`
				}{delta, responseLocale}
				if write("delta", nil, payload) != nil {
					return
				}
			}
		case <-keepalive.C:
			if write("", nil, nil) != nil {
				return
			}
		}
	}
}
