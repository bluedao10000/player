package reader

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	domain "folio.local/apps/api/global/internal/service/exploration"
)

func TestCompanionPublicSupplementIsOneBoundedLookup(t *testing.T) {
	for _, test := range []struct {
		name, question, outcome string
		calls                   int
		offline                 bool
	}{
		{"metadata", "这部的导演是谁？我的邮箱是 reader@example.invalid", "web_fallback", 1, false},
		{"search failure", "这部的导演是谁？", "local_answer", 1, true},
		{"story", "信封递出去之前发生了什么？", "local_answer", 0, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			a := newExplorationTestAPI(t, true)
			id := eventID()
			exploreTestResponse(t, a.request("POST", "tidepost", exploreInput{ID: id, Question: test.question, Chapter: "night-courier"}), 200)
			searchCalls, modelCalls := 0, 0
			e := explorationExecutor{search: func(ctx context.Context, title, edition, query string) ([]domain.Card, error) {
				searchCalls++
				end, ok := ctx.Deadline()
				if !ok || time.Until(end) > 4*time.Second || title == "" || edition == "" || query != "导演" {
					t.Fatalf("bad search input or deadline: %q %q %q", title, edition, query)
				}
				if test.offline {
					return nil, fmt.Errorf("fixture lookup unavailable")
				}
				return []domain.Card{{ID: "web/fixture", Kind: "web", Title: "官方制作名单", Text: "导演的公开出处", Source: "Fixture", Href: "https://example.invalid/credits"}}, nil
			}, orchestrator: domain.Orchestrator{Model: fakeCompanionStream(func(_ context.Context, _, input string, emit func(string) error) error {
				modelCalls++
				wantSource := test.calls == 1 && !test.offline
				if strings.Contains(input, "官方制作名单") != wantSource {
					t.Fatalf("incorrect adjunct data: %s", input)
				}
				return emit("等一下，这段先从信封讲起。")
			})}}
			_ = completeExploration(t, a, NewExplorationRuntime(a.db, 1, e))
			actual := a.state(t, id)
			if modelCalls != 1 || searchCalls != test.calls || actual.outcome == nil || *actual.outcome != test.outcome || actual.usedWeb != (test.calls == 1) {
				t.Fatalf("state=%+v search=%d model=%d", actual, searchCalls, modelCalls)
			}
		})
	}
}
