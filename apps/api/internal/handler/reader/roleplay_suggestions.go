package reader

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/agent/suggestions"
	"folio.local/apps/api/internal/config"
	q "folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/service/aiprovider"
	"folio.local/apps/api/internal/service/modelusage"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/singleflight"
)

const (
	defaultSuggestionTimeout  = 8 * time.Second
	minSuggestionTimeout      = 500 * time.Millisecond
	maxSuggestionTimeout      = 15 * time.Second
	suggestionCacheTTL        = 5 * time.Minute
	suggestionCacheMaxEntries = 2048
	suggestionRateWindow      = time.Minute
	suggestionRateLimit       = 12
)

var (
	errSuggestionTurnStale   = errors.New("roleplay suggestion turn stale")
	errSuggestionRateLimited = errors.New("roleplay suggestion rate limited")
	errSuggestionBusy        = errors.New("roleplay suggestion service busy")

	// Separate concurrency pool so suggestion traffic never starves real roleplay replies.
	roleplaySuggestionSlots = make(chan struct{}, 4)

	roleplaySuggestionCache   = newPrivateSuggestionCache(suggestionCacheMaxEntries, suggestionCacheTTL)
	roleplaySuggestionLimiter = newReaderRateLimiter(suggestionRateLimit, suggestionRateWindow)
	roleplaySuggestionFlight  singleflight.Group

	// Test hook: nil in production, uses aiprovider.CompanionConfig().
	roleplaySuggestionsModelOverride suggestions.Model
)

type roleplaySuggestionsRequest struct {
	TurnID   string          `json:"turnId"`
	RerollID string          `json:"rerollId,omitempty"`
	Locale   json.RawMessage `json:"locale,omitempty"`
}

type roleplaySuggestionsResponse struct {
	TurnID      string   `json:"turnId"`
	RerollID    string   `json:"rerollId,omitempty"`
	Suggestions []string `json:"suggestions"`
}

func roleplaySuggestionTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv("ROLEPLAY_SUGGESTIONS_TIMEOUT_MS"))
	if raw == "" {
		return defaultSuggestionTimeout
	}
	ms, err := strconv.Atoi(raw)
	if err != nil {
		return defaultSuggestionTimeout
	}
	d := time.Duration(ms) * time.Millisecond
	if d < minSuggestionTimeout {
		return minSuggestionTimeout
	}
	if d > maxSuggestionTimeout {
		return maxSuggestionTimeout
	}
	return d
}

// ResetRoleplaySuggestionCachesForTest clears in-memory caches and rate limiters between tests.
func ResetRoleplaySuggestionCachesForTest() {
	roleplaySuggestionCache.clear()
	roleplaySuggestionLimiter.clear()
}

func (s service) roleplaySuggestions(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if expected := c.GetHeader("X-Reader-ID"); expected != "" && expected != c.GetString("reader") {
		fail(c, http.StatusConflict, "你切换了登录账户，请刷新后再试。")
		return
	}
	sessionID := c.Param("session")
	var input roleplaySuggestionsRequest
	if !uuid4.MatchString(sessionID) || c.ShouldBindJSON(&input) != nil || !uuid4.MatchString(input.TurnID) ||
		(input.RerollID != "" && !uuid4.MatchString(input.RerollID)) {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	locale := explorationResponseLocale(input.Locale)
	if locale == "" {
		roleplayFailure(c, roleplay.ErrInvalidTurn)
		return
	}
	if !config.RoleplayNextSuggestionsEnabled() {
		c.JSON(http.StatusOK, roleplaySuggestionsResponse{
			TurnID:      input.TurnID,
			RerollID:    input.RerollID,
			Suggestions: []string{},
		})
		return
	}

	ctx := c.Request.Context()
	scope := characterScope(c)

	// 1. Pre-inference verification (short reads only — NO DB transaction held during inference).
	snap, err := s.verifyRoleplaySuggestionState(ctx, scope, sessionID, input.TurnID, input.RerollID)
	if err != nil {
		roleplaySuggestionsFailure(c, err)
		return
	}

	// 2. Silence / quiet request short-circuit with zero model calls.
	if suggestions.IsQuietRequest(snap.lastTurn.Text, snap.lastTurn.Answer) {
		c.JSON(http.StatusOK, roleplaySuggestionsResponse{
			TurnID:      input.TurnID,
			RerollID:    input.RerollID,
			Suggestions: []string{},
		})
		return
	}

	// 3. Private per-reader cache key (never shared across readers or sessions).
	cacheKey := strings.Join([]string{
		scope.reader,
		scope.work,
		scope.chapter,
		sessionID,
		snap.scene.ID,
		strconv.FormatInt(snap.revision, 10),
		locale,
		input.TurnID,
		input.RerollID,
		suggestions.PolicyVersion,
	}, "|")

	if cached, ok := roleplaySuggestionCache.get(cacheKey); ok {
		c.JSON(http.StatusOK, roleplaySuggestionsResponse{
			TurnID:      input.TurnID,
			RerollID:    input.RerollID,
			Suggestions: cached,
		})
		return
	}

	// 4. Singleflight coalescing for concurrent identical clicks on the same private state.
	ch := roleplaySuggestionFlight.DoChan(cacheKey, func() (any, error) {
		if cached, ok := roleplaySuggestionCache.get(cacheKey); ok {
			return cached, nil
		}
		if !roleplaySuggestionLimiter.allow(scope.reader, time.Now()) {
			return nil, errSuggestionRateLimited
		}
		select {
		case roleplaySuggestionSlots <- struct{}{}:
			defer func() { <-roleplaySuggestionSlots }()
		default:
			return nil, errSuggestionBusy
		}
		genCtx, cancel := context.WithTimeout(context.Background(), roleplaySuggestionTimeout())
		defer cancel()

		nextIn, ok := suggestions.RoleplayNextInputFromSession(snap.publication, snap.scene, snap.state.Turns, locale)
		if !ok {
			return []string{}, nil
		}
		model, err := s.roleplaySuggestionModel(sessionID, input.TurnID)
		if err != nil {
			return nil, err
		}
		res, err := suggestions.GenerateRoleplayNext(genCtx, model, nextIn)
		if err != nil {
			return nil, err
		}
		out := res.Suggestions
		if out == nil {
			out = []string{}
		}
		// Post-inference re-verification before caching/returning so withdrawal,
		// revision bump, reroll, exit, or a newer turn invalidates stale output.
		if _, err := s.verifyRoleplaySuggestionState(genCtx, scope, sessionID, input.TurnID, input.RerollID); err != nil {
			return nil, err
		}
		roleplaySuggestionCache.set(cacheKey, out)
		return out, nil
	})

	var value any
	select {
	case res := <-ch:
		value, err = res.Val, res.Err
	case <-ctx.Done():
		c.AbortWithStatus(http.StatusRequestTimeout)
		return
	}
	if err != nil {
		roleplaySuggestionsFailure(c, err)
		return
	}

	// Final fast verification on the caller's request context before writing response.
	if _, err := s.verifyRoleplaySuggestionState(ctx, scope, sessionID, input.TurnID, input.RerollID); err != nil {
		roleplaySuggestionsFailure(c, err)
		return
	}

	items, _ := value.([]string)
	if items == nil {
		items = []string{}
	}
	c.JSON(http.StatusOK, roleplaySuggestionsResponse{
		TurnID:      input.TurnID,
		RerollID:    input.RerollID,
		Suggestions: items,
	})
}

type verifiedSuggestionSnapshot struct {
	publication roleplay.Publication
	scene       roleplay.Scene
	revision    int64
	state       roleplay.State
	lastTurn    roleplay.Exchange
}

func (s service) verifyRoleplaySuggestionState(
	ctx context.Context,
	scope roleplayScope,
	sessionID, turnID, rerollID string,
) (verifiedSuggestionSnapshot, error) {
	pub, err := scope.readerPublication(ctx, s.db)
	if err != nil {
		return verifiedSuggestionSnapshot{}, err
	}
	if !pub.Aired("cn", time.Now()) {
		return verifiedSuggestionSnapshot{}, roleplay.ErrPublicationUnavailable
	}
	var watched bool
	if err := s.db.QueryRow(ctx, q.CheckEpisodeWatched, scope.args()...).Scan(&watched); err != nil {
		return verifiedSuggestionSnapshot{}, err
	}
	if !watched {
		return verifiedSuggestionSnapshot{}, errRoleplayUnwatched
	}
	var sceneID string
	var revision int64
	var state roleplay.State
	if err := s.db.QueryRow(ctx, q.FindRoleplaySession, append(scope.args(), sessionID)...).Scan(&sceneID, &revision, &state); err != nil {
		return verifiedSuggestionSnapshot{}, err
	}
	if revision != pub.Revision {
		return verifiedSuggestionSnapshot{}, errRoleplayRevision
	}
	scene, ok := pub.Scene(sceneID)
	if !ok {
		return verifiedSuggestionSnapshot{}, errRoleplayRevision
	}
	if state.Mode == roleplay.Ended {
		return verifiedSuggestionSnapshot{}, roleplay.ErrEnded
	}
	last, found := latestCompletedSpeechTurn(state.Turns)
	if !found || last.ID != turnID || last.RerollID != rerollID {
		return verifiedSuggestionSnapshot{}, errSuggestionTurnStale
	}
	return verifiedSuggestionSnapshot{
		publication: pub,
		scene:       scene,
		revision:    revision,
		state:       state,
		lastTurn:    last,
	}, nil
}

func latestCompletedSpeechTurn(turns []roleplay.Exchange) (roleplay.Exchange, bool) {
	for i := len(turns) - 1; i >= 0; i-- {
		t := turns[i]
		if t.Mode == roleplay.Acting && t.Action == roleplay.Speak &&
			strings.TrimSpace(t.Text) != "" && strings.TrimSpace(t.Answer) != "" {
			return t, true
		}
	}
	return roleplay.Exchange{}, false
}

func (s service) roleplaySuggestionModel(sessionID, turnID string) (suggestions.Model, error) {
	if roleplaySuggestionsModelOverride != nil {
		return roleplaySuggestionsModelOverride, nil
	}
	provider, err := aiprovider.CompanionConfig()
	if err != nil {
		return nil, err
	}
	provider.Purpose = "content"
	provider.Subject = "roleplay-suggestions/" + sessionID + "/" + turnID
	provider.Record = func(ctx context.Context, event modelusage.Event) error {
		return modelusage.Save(ctx, s.db, event)
	}
	return suggestions.ModelFunc(func(ctx context.Context, instructions, prompt string) (string, error) {
		var answer strings.Builder
		err := provider.Stream(ctx, instructions, prompt, func(delta string) error {
			if answer.Len()+len(delta) > 4096 {
				return errors.New("suggestion reply too large")
			}
			_, werr := answer.WriteString(delta)
			return werr
		})
		return answer.String(), err
	}), nil
}

func roleplaySuggestionsFailure(c *gin.Context, err error) {
	switch {
	case errors.Is(err, errSuggestionTurnStale):
		c.AbortWithStatusJSON(http.StatusConflict, gin.H{"code": "turn_stale", "error": "对话已更新，请基于最新回复再看建议。"})
	case errors.Is(err, errSuggestionRateLimited):
		c.Header("Retry-After", "10")
		c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{"code": "suggestions_rate_limited", "error": "稍等一下再点吧，现在也可以直接写。"})
	case errors.Is(err, errSuggestionBusy):
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"code": "suggestions_busy", "error": "建议稍忙，直接写下你想说的话吧。"})
	case errors.Is(err, context.DeadlineExceeded):
		c.AbortWithStatusJSON(http.StatusGatewayTimeout, gin.H{"code": "suggestions_timeout", "error": "建议超时了，可以直接写下你想说的话。"})
	default:
		if errors.Is(err, roleplay.ErrPublicationUnavailable) || errors.Is(err, pgx.ErrNoRows) || errors.Is(err, errRoleplayUnwatched) ||
			errors.Is(err, errRoleplayRevision) || errors.Is(err, roleplay.ErrEnded) || errors.Is(err, roleplay.ErrInvalidTurn) {
			roleplayFailure(c, err)
			return
		}
		log.Printf("roleplay suggestions unavailable: %v", err)
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"code": "suggestions_unavailable", "error": "暂时没有合适的接话建议，直接写吧。"})
	}
}

type cachedSuggestionEntry struct {
	items     []string
	expiresAt time.Time
}

type privateSuggestionCache struct {
	mu      sync.Mutex
	max     int
	ttl     time.Duration
	entries map[string]cachedSuggestionEntry
}

func newPrivateSuggestionCache(max int, ttl time.Duration) *privateSuggestionCache {
	return &privateSuggestionCache{max: max, ttl: ttl, entries: make(map[string]cachedSuggestionEntry)}
}

func (c *privateSuggestionCache) get(key string) ([]string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return nil, false
	}
	if time.Now().After(entry.expiresAt) {
		delete(c.entries, key)
		return nil, false
	}
	out := make([]string, len(entry.items))
	copy(out, entry.items)
	return out, true
}

func (c *privateSuggestionCache) set(key string, items []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if len(c.entries) >= c.max {
		for k, v := range c.entries {
			if now.After(v.expiresAt) || len(c.entries) >= c.max {
				delete(c.entries, k)
				if len(c.entries) < c.max*3/4 {
					break
				}
			}
		}
	}
	cp := make([]string, len(items))
	copy(cp, items)
	c.entries[key] = cachedSuggestionEntry{items: cp, expiresAt: now.Add(c.ttl)}
}

func (c *privateSuggestionCache) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]cachedSuggestionEntry)
}

type readerRateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	history map[string][]time.Time
}

func newReaderRateLimiter(limit int, window time.Duration) *readerRateLimiter {
	return &readerRateLimiter{limit: limit, window: window, history: make(map[string][]time.Time)}
}

func (l *readerRateLimiter) allow(reader string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := now.Add(-l.window)
	times := l.history[reader]
	keep := times[:0]
	for _, ts := range times {
		if ts.After(cutoff) {
			keep = append(keep, ts)
		}
	}
	if len(keep) >= l.limit {
		l.history[reader] = keep
		return false
	}
	keep = append(keep, now)
	l.history[reader] = keep
	if len(l.history) > 4096 {
		for k, list := range l.history {
			if len(list) == 0 || !list[len(list)-1].After(cutoff) {
				delete(l.history, k)
			}
		}
	}
	return true
}

func (l *readerRateLimiter) clear() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.history = make(map[string][]time.Time)
}
