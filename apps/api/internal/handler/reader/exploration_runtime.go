package reader

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"reflect"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	q "folio.local/apps/api/internal/repository/queries/reader"
	domain "folio.local/apps/api/internal/service/exploration"
	"folio.local/apps/api/internal/service/roleplayrun"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func ExplorationSlots() int {
	slots, err := strconv.Atoi(os.Getenv("FOLIO_EXPLORATION_SLOTS"))
	if err != nil || slots < 1 {
		return 4
	}
	return slots
}

// TurnExecutor receives the frozen scope and can publish only through its attempt.
// Execute must return when its context is cancelled.
type TurnExecutor interface {
	Execute(context.Context, *TurnExecution) (TurnResult, error)
}

type TurnResult = domain.TurnResult

type unavailableTurnExecutor struct{}

func (unavailableTurnExecutor) Execute(context.Context, *TurnExecution) (TurnResult, error) {
	return TurnResult{ErrorCode: "executor_unavailable"}, errors.New("Go exploration executor is unavailable")
}

type FrozenExploreMember = domain.FrozenMember

type ExplorationJob struct {
	Run, ClientID, Reader, Work, SessionID, Question, Chapter, Scene string
	Version                                                          int64
	ReadingAnchor                                                    string
	EffectiveChapter, EffectiveScene                                 string
	Members                                                          []FrozenExploreMember
	PolicyVersion                                                    string
	Attempt                                                          int
	PackSetID                                                        *int64
	ContextKind                                                      string
	CreatedAt                                                        time.Time
	ResponseLocale                                                   string
	OpsDigest                                                        string
}

type executionKey struct {
	run     string
	attempt int
}

func (j ExplorationJob) key() executionKey { return executionKey{j.Run, j.Attempt} }

// ExplorationRuntime coordinates API instances through PostgreSQL. The wake
// channel and cancellation table are local hints. Ownership always lives in PG.
type ExplorationRuntime struct {
	db       *pgxpool.Pool
	executor TurnExecutor
	owner    pgtype.UUID
	slots    int
	wakeup   chan struct{}
	mu       sync.Mutex
	active   map[executionKey]context.CancelFunc
	workers  sync.WaitGroup
	stream   explorationBroker
}

func NewExplorationRuntime(db *pgxpool.Pool, slots int, executor TurnExecutor) *ExplorationRuntime {
	if executor == nil {
		executor = unavailableTurnExecutor{}
	}
	owner := pgtype.UUID{Valid: true}
	if _, err := rand.Read(owner.Bytes[:]); err != nil {
		panic(err)
	}
	owner.Bytes[6] = owner.Bytes[6]&0x0f | 0x40
	owner.Bytes[8] = owner.Bytes[8]&0x3f | 0x80
	return &ExplorationRuntime{db: db, executor: executor, owner: owner, slots: max(1, slots),
		wakeup: make(chan struct{}, 1), active: make(map[executionKey]context.CancelFunc),
		stream: explorationBroker{done: make(chan struct{})}}
}

func (r *ExplorationRuntime) wake() {
	select {
	case r.wakeup <- struct{}{}:
	default:
	}
}

func (r *ExplorationRuntime) cancelRun(run string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for key, cancel := range r.active {
		if key.run == run {
			cancel()
		}
	}
}

// Run stops claiming on shutdown and waits for its local executions to exit.
func (r *ExplorationRuntime) Run(ctx context.Context) {
	context.AfterFunc(ctx, r.stream.close)
	listenerDone := make(chan struct{})
	go func() {
		defer close(listenerDone)
		r.listen(ctx)
	}()
	defer func() {
		<-listenerDone
		r.workers.Wait()
	}()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	prune := time.NewTicker(time.Minute)
	defer prune.Stop()
	r.wake()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			r.checkActive(ctx)
			scan, cancel := context.WithTimeout(ctx, time.Second)
			_, err := r.db.Exec(scan, q.GoRecoverLost)
			if err == nil {
				_, err = r.db.Exec(scan, q.Exploration["RetireLegacy"])
			}
			if err == nil {
				err = roleplayrun.Recover(scan, r.db)
			}
			cancel()
			if err != nil && ctx.Err() == nil {
				log.Printf("exploration Go recovery: %v", err)
			}
		case <-prune.C:
			scan, cancel := context.WithTimeout(ctx, time.Second)
			_, err := r.db.Exec(scan, q.GoPruneExplorationEvents)
			cancel()
			if err != nil && ctx.Err() == nil {
				log.Printf("exploration Go event cleanup: %v", err)
			}
		case <-r.wakeup:
		}
		if ctx.Err() == nil {
			r.claim(ctx)
		}
	}
}

func (r *ExplorationRuntime) listen(ctx context.Context) {
	const initialBackoff = time.Second
	backoff := initialBackoff
	for ctx.Err() == nil {
		// Use a dedicated connection so LISTEN cannot consume a worker pool slot.
		connect, cancel := context.WithTimeout(ctx, 5*time.Second)
		conn, err := pgx.ConnectConfig(connect, r.db.Config().ConnConfig)
		if err == nil {
			_, err = conn.Exec(connect, q.ListenExplorationEvents)
			if err == nil {
				_, err = conn.Exec(connect, q.ListenExplorationStop)
			}
		}
		cancel()
		if conn != nil {
			if err == nil {
				backoff = initialBackoff
			}
			for err == nil {
				var notice *pgconn.Notification
				notice, err = conn.WaitForNotification(ctx)
				if err == nil {
					if notice.Channel == "folio_exploration_stop" {
						r.cancelRun(notice.Payload)
					} else {
						r.stream.wake(notice.Payload)
					}
				}
			}
			closeCtx, cancel := context.WithTimeout(context.Background(), time.Second)
			_ = conn.Close(closeCtx)
			cancel()
		}
		if ctx.Err() != nil {
			return
		}
		if !errors.Is(err, context.Canceled) {
			log.Printf("exploration Go LISTEN: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(2*backoff, 30*time.Second)
	}
}

func (r *ExplorationRuntime) checkActive(ctx context.Context) {
	r.mu.Lock()
	active := make(map[executionKey]context.CancelFunc, len(r.active))
	ids := make([]string, 0, len(r.active))
	for key, cancel := range r.active {
		active[key] = cancel
		ids = append(ids, key.run)
	}
	r.mu.Unlock()
	if len(ids) == 0 {
		return
	}
	check, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	rows, err := r.db.Query(check, q.GoActive, r.owner, ids)
	if err != nil {
		return
	}
	current, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (key executionKey, err error) {
		err = row.Scan(&key.run, &key.attempt)
		return
	})
	if err != nil {
		return
	}
	for _, key := range current {
		delete(active, key)
	}
	for _, cancel := range active {
		cancel()
	}
}

func (r *ExplorationRuntime) claim(ctx context.Context) {
	r.mu.Lock()
	available := r.slots - len(r.active)
	r.mu.Unlock()
	if available <= 0 {
		return
	}
	scan, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	rows, err := r.db.Query(scan, q.GoClaim, r.owner, available)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("exploration Go claim: %v", err)
		}
		return
	}
	jobs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ExplorationJob])
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("exploration Go claim rows: %v", err)
		}
		return
	}
	for _, job := range jobs {
		r.stream.wake(job.Run)
		run, stop := context.WithCancel(ctx)
		r.mu.Lock()
		r.active[job.key()] = stop
		r.mu.Unlock()
		r.workers.Add(1)
		go r.execute(run, stop, job)
	}
}

func (r *ExplorationRuntime) execute(ctx context.Context, cancel context.CancelFunc, job ExplorationJob) {
	defer r.workers.Done()
	defer func() {
		r.mu.Lock()
		delete(r.active, job.key())
		r.mu.Unlock()
		r.wake()
	}()
	leaseDone := make(chan struct{})
	go func() {
		defer close(leaseDone)
		tick := time.NewTicker(5 * time.Second)
		defer tick.Stop()
		lastRenew := time.Now()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				renew, stop := context.WithTimeout(ctx, 3*time.Second)
				tag, err := r.db.Exec(renew, q.GoRenew, job.Run, job.Attempt, r.owner)
				stop()
				if ctx.Err() != nil {
					return
				}
				if err != nil {
					log.Printf("exploration Go renew run_id=%s attempt=%d: %v", job.Run, job.Attempt, err)
					if time.Since(lastRenew) < 12*time.Second {
						continue
					}
					cancel()
					return
				}
				if tag.RowsAffected() == 0 {
					cancel()
					return
				}
				lastRenew = time.Now()
			}
		}
	}()
	defer func() {
		cancel()
		<-leaseDone
	}()
	turn := &TurnExecution{Job: job, db: r.db, owner: r.owner, key: job.key(), ctx: ctx, cancel: cancel, stream: &r.stream}
	result, err := turn.run(r.executor)
	if err != nil {
		result.Outcome = "runtime_error"
		result.AnswerStatus = ""
		result.ErrorCode = explorationErrorCode(result.ErrorCode)
		log.Printf("exploration Go execution failed run_id=%s attempt=%d error_code=%s", job.Run, job.Attempt, result.ErrorCode)
	}
	if ctx.Err() != nil {
		return
	}
	finish, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	if err := turn.finish(finish, result); err != nil && ctx.Err() == nil {
		log.Printf("exploration Go finish run=%s attempt=%d: %v", job.Run, job.Attempt, err)
	}
}

var (
	ErrExplorationLeaseLost      = errors.New("exploration execution no longer owns the lease")
	ErrExplorationReceiptNotOpen = errors.New("exploration tool receipt is not open")
	errExplorationSearchReceipt  = errors.New("exploration web receipt unavailable")
)

// TurnExecution is bound to one lease. All mutations go through the locked
// turn, which also serializes them with Stop and the recovery scan.
type TurnExecution struct {
	guide  *opsGuide
	Job    ExplorationJob
	db     *pgxpool.Pool
	owner  pgtype.UUID
	key    executionKey
	ctx    context.Context
	cancel context.CancelFunc
	stream *explorationBroker
}

func (t *TurnExecution) run(executor TurnExecutor) (result TurnResult, err error) {
	defer func() {
		if r := recover(); r != nil {
			// A panic value may contain user or model text. Log its type and stack.
			log.Printf("exploration Go executor panic run_id=%s attempt=%d panic_type=%T\n%s", t.key.run, t.key.attempt, r, debug.Stack())
			result = TurnResult{}
			err = errors.New("exploration executor panicked")
		}
	}()
	if err := t.Job.validateScope(t.ctx, t.db); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return TurnResult{ErrorCode: "scope_changed"}, err
		}
		return TurnResult{}, err
	}
	if t.Job.OpsDigest != "" {
		g, err := readGuide(t.ctx, t.Job.Work, t.Job.Chapter)
		if err == nil && g.digest() != t.Job.OpsDigest {
			legacy := g.paragraphsOnly()
			if legacy.digest() != t.Job.OpsDigest {
				return TurnResult{ErrorCode: "scope_changed"}, pgx.ErrNoRows
			}
			g = &legacy
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return TurnResult{ErrorCode: "scope_changed"}, pgx.ErrNoRows
		}
		if err != nil {
			return TurnResult{}, err
		}
		t.guide = g
	}
	return executor.Execute(t.ctx, t)
}

func (j ExplorationJob) validateScope(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) error {
	if j.OpsDigest != "" {
		if len(j.Members) != 1 || j.Members[0].Chapter != j.Chapter || j.Members[0].Episode == nil || j.ContextKind != "chapter" || j.Scene != "" || j.PackSetID != nil {
			return pgx.ErrNoRows
		}
		var version int64
		err := db.QueryRow(ctx, q.Exploration["OpsVersion"], j.Work, j.Chapter, *j.Members[0].Episode).Scan(&version)
		if err == nil && version != j.Version {
			return pgx.ErrNoRows
		}
		return err
	}
	var members []FrozenExploreMember
	err := db.QueryRow(ctx, q.Exploration["FrozenExploreScope"], j.Version, j.Work, j.Chapter, j.Scene).Scan(&members)
	if err == nil && !slices.EqualFunc(members, j.Members, sameExploreMember) {
		return pgx.ErrNoRows
	}
	return err
}

func sameExploreMember(a, b FrozenExploreMember) bool {
	return a.Chapter == b.Chapter && a.Position == b.Position && sameValue(a.Episode, b.Episode) && sameValue(a.AcceptanceID, b.AcceptanceID)
}

func sameValue[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

type lockedExploreTurn struct {
	answer       string
	cards        json.RawMessage
	presentation CompanionPresentation
}

func (t *TurnExecution) write(ctx context.Context, terminal bool, change func(pgx.Tx, lockedExploreTurn) error) error {
	err := pgx.BeginFunc(ctx, t.db, func(tx pgx.Tx) error {
		var previous lockedExploreTurn
		err := tx.QueryRow(ctx, q.GoLock, t.key.run, t.key.attempt, t.owner).Scan(&previous.answer, &previous.cards, &previous.presentation)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrExplorationLeaseLost
		}
		if err != nil {
			return err
		}
		if err = change(tx, previous); err != nil || terminal {
			return err
		}
		var owned bool
		if err = tx.QueryRow(ctx, q.GoStillOwned, t.key.run, t.key.attempt, t.owner).Scan(&owned); err != nil {
			return err
		}
		if !owned {
			return ErrExplorationLeaseLost
		}
		return nil
	})
	if errors.Is(err, ErrExplorationLeaseLost) {
		t.cancel()
	} else if err == nil && t.stream != nil {
		t.stream.wake(t.key.run)
	}
	return err
}

type ExplorationToolReceipt = domain.ToolReceipt

// BeginTool records dispatch before its caller starts work. A completed web
// receipt from a previous attempt may be reused.
func (t *TurnExecution) BeginTool(tool, query string) (receipt ExplorationToolReceipt, err error) {
	if tool == "" || tool == "report_progress" {
		return receipt, errors.New("invalid exploration tool")
	}
	if tool == "search_web" {
		query = strings.Join(strings.Fields(query), " ")
		if query == "" || utf8.RuneCountInString(query) > 240 {
			return receipt, errors.New("invalid exploration search query")
		}
	}
	err = t.write(t.ctx, false, func(tx pgx.Tx, _ lockedExploreTurn) error {
		if tool != "search_web" {
			receipt.Status = "searching"
			receipt.Dispatch = true
			if err := tx.QueryRow(t.ctx, q.GoBeginTool, t.key.run, t.key.attempt, tool, query).Scan(&receipt.ID); err != nil {
				return err
			}
			return t.toolEvent(tx, receipt.ID, tool, query, receipt.Status, nil)
		}
		err := tx.QueryRow(t.ctx, q.GoBeginWeb, t.key.run, t.key.attempt, query).
			Scan(&receipt.ID, &receipt.Status, &receipt.Cards)
		if errors.Is(err, pgx.ErrNoRows) {
			err = tx.QueryRow(t.ctx, q.GoWebSnapshot, t.key.run, t.key.attempt, query).
				Scan(&receipt.ID, &receipt.Status, &receipt.Cards)
			if errors.Is(err, pgx.ErrNoRows) {
				return errExplorationSearchReceipt
			}
		} else if err == nil {
			receipt.Dispatch = receipt.Status == "searching"
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(t.ctx, q.GoUsedWeb, t.key.run, t.key.attempt, t.owner)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrExplorationLeaseLost
		}
		return t.toolEvent(tx, receipt.ID, tool, query, receipt.Status, receipt.Cards)
	})
	if err != nil {
		receipt = ExplorationToolReceipt{}
	}
	return receipt, err
}

func (t *TurnExecution) EndTool(id int64, cards []domain.Card, errorCode, perspective string, storyAt *int) error {
	status := "completed"
	if errorCode != "" {
		status = "failed"
		cards = nil
	}
	if cards == nil {
		cards = []domain.Card{}
	}
	raw, err := json.Marshal(cards)
	if err != nil {
		return err
	}
	return t.write(t.ctx, false, func(tx pgx.Tx, _ lockedExploreTurn) error {
		var tool, query string
		err := tx.QueryRow(t.ctx, q.GoEndTool, t.key.run, t.key.attempt, id, status, raw, errorCode, perspective, storyAt).Scan(&tool, &query)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrExplorationReceiptNotOpen
		}
		if err != nil {
			return err
		}
		return t.toolEvent(tx, id, tool, query, status, cards)
	})
}

// Publish stores a verified snapshot. The executor owns fact and media
// verification. This boundary enforces the attempt and published references.
func (t *TurnExecution) Publish(answer string, cards []domain.Card, presentation *CompanionPresentation) error {
	return t.publish(answer, cards, presentation, false)
}

func (t *TurnExecution) PublishMedia(answer string, cards []domain.Card, presentation *CompanionPresentation) error {
	return t.publish(answer, cards, presentation, true)
}

func (t *TurnExecution) publish(answer string, cards []domain.Card, presentation *CompanionPresentation, mediaOnly bool) error {
	if cards == nil {
		cards = []domain.Card{}
	}
	return t.write(t.ctx, false, func(tx pgx.Tx, previous lockedExploreTurn) error {
		if err := t.Job.validateScope(t.ctx, tx); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return domain.ErrScopeChanged
			}
			return err
		}
		if !strings.HasPrefix(answer, previous.answer) {
			return errors.New("exploration snapshot removed published text")
		}
		rows, err := tx.Query(t.ctx, q.GoEvidence, t.key.run, t.key.attempt)
		if err != nil {
			return err
		}
		receipts, err := pgx.CollectRows(rows, pgx.RowTo[[]domain.Card])
		if err != nil {
			return err
		}
		raw, projected, err := explorationProjection(answer, cards, presentation, previous.cards, receipts)
		if err != nil {
			return err
		}
		snapshot := previous.presentation
		if projected != nil {
			if err := json.Unmarshal(projected, &snapshot); err != nil {
				return err
			}
		}
		if mediaOnly && (answer != previous.answer || !reflect.DeepEqual(snapshot.Bindings, previous.presentation.Bindings) ||
			!reflect.DeepEqual(snapshot.FollowUps, previous.presentation.FollowUps) || len(previous.presentation.Media) > 0) {
			return errors.New("exploration media cannot change the final text checkpoint")
		}
		tag, err := tx.Exec(t.ctx, q.GoPublish, t.key.run, t.key.attempt, t.owner, answer, raw, projected)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrExplorationLeaseLost
		}
		if mediaOnly {
			return t.appendEvent(tx, "media", map[string]any{"media": snapshot.Media})
		}
		if err := t.appendEvent(tx, "checkpoint", explorationCheckpoint{
			Answer: answer, Cards: cards, CompanionPresentation: snapshot,
		}); err != nil {
			return err
		}
		if len(snapshot.Media) > 0 && !reflect.DeepEqual(snapshot.Media, previous.presentation.Media) {
			return t.appendEvent(tx, "media", map[string]any{"media": snapshot.Media})
		}
		return nil
	})
}

func explorationProjection(answer string, cards []domain.Card, presentation *CompanionPresentation, previous json.RawMessage, receipts [][]domain.Card) ([]byte, []byte, error) {
	verified := make(map[string][][]byte)
	for _, receipt := range receipts {
		for _, card := range receipt {
			raw, err := json.Marshal(card)
			if err != nil {
				return nil, nil, err
			}
			verified[card.ID] = append(verified[card.ID], raw)
		}
	}
	published := make(map[string][]byte, len(cards))
	for _, card := range cards {
		raw, err := json.Marshal(card)
		if err != nil {
			return nil, nil, err
		}
		if card.ID == "" || published[card.ID] != nil || !slices.ContainsFunc(verified[card.ID], func(v []byte) bool { return bytes.Equal(v, raw) }) {
			return nil, nil, errors.New("exploration card does not match a current tool receipt")
		}
		published[card.ID] = raw
	}
	var old []domain.Card
	if err := json.Unmarshal(previous, &old); err != nil {
		return nil, nil, err
	}
	for _, card := range old {
		raw, err := json.Marshal(card)
		if err != nil {
			return nil, nil, err
		}
		if !bytes.Equal(published[card.ID], raw) {
			return nil, nil, errors.New("exploration snapshot removed or changed a published card")
		}
	}
	raw, err := json.Marshal(cards)
	if err != nil || presentation == nil {
		return raw, nil, err
	}
	if strings.TrimSpace(answer) == "" && len(cards) == 0 &&
		(len(presentation.Media) > 0 || len(presentation.Bindings) > 0 || len(presentation.FollowUps) > 0) {
		return nil, nil, errors.New("exploration presentation requires an answer or cards")
	}
	projected := *presentation
	if projected.Media == nil {
		projected.Media = []ExplorationMedia{}
	}
	if projected.Bindings == nil {
		projected.Bindings = []AnswerBinding{}
	}
	if projected.FollowUps == nil {
		projected.FollowUps = []string{}
	}
	paragraphs := countAnswerParagraphs(answer)
	valid := func(paragraph int, ids []string) bool {
		return paragraph > 0 && paragraph <= paragraphs && len(ids) > 0 &&
			!slices.ContainsFunc(ids, func(id string) bool { return published[id] == nil })
	}
	bound := make(map[int]map[string]bool)
	for _, b := range projected.Bindings {
		if !valid(b.Paragraph, b.CardIDs) {
			return nil, nil, errors.New("exploration binding references an unpublished paragraph or card")
		}
		if bound[b.Paragraph] == nil {
			bound[b.Paragraph] = make(map[string]bool)
		}
		for _, id := range b.CardIDs {
			bound[b.Paragraph][id] = true
		}
	}
	validPerson := func(person MediaPerson) bool { return person.Name != "" && person.Href != "" }
	for _, m := range projected.Media {
		validShape := false
		switch m.Kind {
		case "person", "relation", "scene":
			validShape = domain.ValidSettingMedia(m) && !slices.ContainsFunc(m.CardIDs, func(id string) bool {
				return !bound[m.AfterParagraph][id]
			})
		case "character_card":
			validShape = m.Person != nil && validPerson(*m.Person)
		case "cast_strip":
			validShape = len(m.People) > 0 && !slices.ContainsFunc(m.People, func(person MediaPerson) bool {
				return !validPerson(person)
			})
		case "still":
			validShape = m.Image != "" && m.Href != "" && m.Caption != ""
		}
		if m.ID == "" || !validShape {
			return nil, nil, errors.New("invalid exploration media")
		}
		if !valid(m.AfterParagraph, m.CardIDs) {
			return nil, nil, errors.New("exploration media references an unpublished paragraph or card")
		}
	}
	p, err := json.Marshal(projected)
	return raw, p, err
}

func countAnswerParagraphs(answer string) int { return len(answerParagraphs(answer)) }

func answerParagraphs(answer string) []string {
	var paragraphs []string
	var lines []string
	for line := range strings.SplitSeq(strings.ReplaceAll(answer, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			if len(lines) > 0 {
				paragraphs = append(paragraphs, strings.Join(lines, "\n"))
				lines = lines[:0]
			}
		} else {
			lines = append(lines, line)
		}
	}
	if len(lines) > 0 {
		paragraphs = append(paragraphs, strings.Join(lines, "\n"))
	}
	return paragraphs
}

func explorationErrorCode(code string) string {
	switch code {
	case "executor_unavailable", "model_busy", "search_unavailable", "upstream_timeout",
		"invalid_model_stream", "unsafe_output", "scope_changed":
		return code
	default:
		return "execution_failed"
	}
}

func (t *TurnExecution) finish(ctx context.Context, result TurnResult) error {
	status := "completed"
	switch result.Outcome {
	case "local_answer", "web_fallback":
		if result.AnswerStatus != "full" && result.AnswerStatus != "limited" {
			result = TurnResult{Outcome: "runtime_error", ErrorCode: "execution_failed"}
		}
	case "runtime_error":
	default:
		result.Outcome = "runtime_error"
	}
	if result.Outcome == "runtime_error" {
		status = "failed"
		result.AnswerStatus = ""
		result.ErrorCode = explorationErrorCode(result.ErrorCode)
	} else {
		result.ErrorCode = ""
	}
	return t.write(ctx, true, func(tx pgx.Tx, previous lockedExploreTurn) error {
		if status == "completed" {
			if err := t.Job.validateScope(ctx, tx); errors.Is(err, pgx.ErrNoRows) {
				status = "failed"
				result = TurnResult{Outcome: "runtime_error", ErrorCode: "scope_changed"}
			} else if err != nil {
				return err
			}
		}
		var finished bool
		err := tx.QueryRow(ctx, q.GoFinish, t.key.run, t.key.attempt, t.owner, status,
			result.AnswerStatus, result.Outcome, result.ErrorCode, nil).Scan(&finished, nil)
		if err != nil {
			return fmt.Errorf("write terminal state: %w", err)
		}
		if !finished {
			return ErrExplorationLeaseLost
		}
		return nil
	})
}
