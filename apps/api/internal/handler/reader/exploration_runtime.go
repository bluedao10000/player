package reader

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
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

	q "anime-agent/api/internal/repository/queries/reader"
	domain "anime-agent/api/internal/service/exploration"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func explorationEngine(reader string) string {
	if percent := explorationGoPercent(); percent > 0 {
		hash := sha256.Sum256([]byte(strings.ToLower(reader)))
		if binary.BigEndian.Uint64(hash[:8])%100 < uint64(percent) {
			return "go_v1"
		}
	}
	return "legacy_pi"
}

func explorationGoPercent() int {
	percent, _ := strconv.Atoi(os.Getenv("FOLIO_EXPLORATION_GO_PERCENT"))
	if percent < 0 || percent > 100 {
		return 0
	}
	return percent
}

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
	AllowSpoilers                                                    bool
	EffectiveChapter, EffectiveScene                                 string
	Members                                                          []FrozenExploreMember
	StorySnapshot                                                    *string
	PolicyVersion                                                    string
	Attempt                                                          int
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
	ErrExplorationLeaseLost           = errors.New("exploration execution no longer owns the lease")
	ErrExplorationReceiptNotOpen      = errors.New("exploration tool receipt is not open")
	errExplorationLocalLookupRequired = errors.New("local exploration lookup required before web search")
)

// TurnExecution is bound to one lease. All mutations go through the locked
// turn, which also serializes them with Stop and the recovery scan.
type TurnExecution struct {
	Job      ExplorationJob
	db       *pgxpool.Pool
	owner    pgtype.UUID
	key      executionKey
	ctx      context.Context
	cancel   context.CancelFunc
	stream   *explorationBroker
	artifact *exploreArtifact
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
	return executor.Execute(t.ctx, t)
}

func (j ExplorationJob) validateScope(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) error {
	var chapter, scene string
	var members []FrozenExploreMember
	err := db.QueryRow(ctx, q.Exploration["FrozenExploreScope"], j.Version, j.Chapter, j.Scene, j.AllowSpoilers, j.Work).
		Scan(&chapter, &scene, &members)
	if err == nil && (chapter != j.EffectiveChapter || scene != j.EffectiveScene || !slices.EqualFunc(members, j.Members, sameExploreMember)) {
		return pgx.ErrNoRows
	}
	return err
}

func sameExploreMember(a, b FrozenExploreMember) bool {
	if a.Chapter != b.Chapter || a.Episode != b.Episode {
		return false
	}
	if a.AcceptanceID == nil || b.AcceptanceID == nil {
		return a.AcceptanceID == b.AcceptanceID
	}
	return *a.AcceptanceID == *b.AcceptanceID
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
// receipt from a previous attempt may be reused after a new local lookup.
func (t *TurnExecution) BeginTool(tool, query string) (receipt ExplorationToolReceipt, err error) {
	if tool == "" || tool == "report_progress" {
		return receipt, errors.New("invalid exploration tool")
	}
	if tool == "search_web" {
		if !t.Job.AllowSpoilers && !domain.PublicResearchQuestion(t.Job.Question) {
			return receipt, errors.New("exploration request does not permit web search")
		}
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
				return errExplorationLocalLookupRequired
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
	if cards == nil {
		cards = []domain.Card{}
	}
	return t.write(t.ctx, false, func(tx pgx.Tx, previous lockedExploreTurn) error {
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
		tag, err := tx.Exec(t.ctx, q.GoPublish, t.key.run, t.key.attempt, t.owner, answer, raw, projected)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrExplorationLeaseLost
		}
		snapshot := previous.presentation
		if projected != nil {
			if err := json.Unmarshal(projected, &snapshot); err != nil {
				return err
			}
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
	validPerson := func(person MediaPerson) bool { return person.Name != "" && person.Href != "" }
	for _, m := range projected.Media {
		validShape := false
		switch m.Kind {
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
	for _, b := range projected.Bindings {
		if !valid(b.Paragraph, b.CardIDs) {
			return nil, nil, errors.New("exploration binding references an unpublished paragraph or card")
		}
	}
	p, err := json.Marshal(projected)
	return raw, p, err
}

func countAnswerParagraphs(answer string) int {
	paragraphs := 0
	inParagraph := false
	for line := range strings.SplitSeq(strings.ReplaceAll(answer, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			inParagraph = false
		} else if !inParagraph {
			paragraphs++
			inParagraph = true
		}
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
	case "spoiler_blocked", "scope_consent_required", "no_evidence":
		result.AnswerStatus = "gap"
	case "runtime_error":
	default:
		result = TurnResult{Outcome: "runtime_error", ErrorCode: "execution_failed"}
	}
	if result.Outcome == "runtime_error" {
		status = "failed"
		result.AnswerStatus = ""
		result.ErrorCode = explorationErrorCode(result.ErrorCode)
	} else {
		result.ErrorCode = ""
	}
	return t.write(ctx, true, func(tx pgx.Tx, previous lockedExploreTurn) error {
		var appendix []byte
		if status == "completed" && t.artifact != nil {
			var cards []domain.Card
			if err := json.Unmarshal(previous.cards, &cards); err != nil {
				return err
			}
			if !t.artifact.valid(cards) {
				return errors.New("invalid exploration artifact")
			}
			var err error
			appendix, err = json.Marshal(t.artifact)
			if err != nil {
				return err
			}
		}
		var finished bool
		err := tx.QueryRow(ctx, q.GoFinish, t.key.run, t.key.attempt, t.owner, status,
			result.AnswerStatus, result.Outcome, result.ErrorCode, appendix).Scan(&finished, nil)
		if err != nil {
			return fmt.Errorf("write terminal state: %w", err)
		}
		if !finished {
			return ErrExplorationLeaseLost
		}
		return nil
	})
}
