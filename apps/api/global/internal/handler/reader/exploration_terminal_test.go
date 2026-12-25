package reader

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"folio.local/apps/api/internal/service/aiprovider"
)

func TestCompanionDeliversTerminalResponseWithoutDeltas(t *testing.T) {
	a := newExplorationTestAPI(t, true)
	work := "tidepost"
	id := eventID()
	session := exploreTestResponse(t, a.request("POST", work+"/sessions", exploreInput{ID: eventID()}), 200)
	path := work + "?session=" + session.SessionID
	exploreTestResponse(t, a.request("POST", path, exploreInput{ID: id, Question: "这一章的信是什么样的？", Chapter: "night-courier", ContextKind: "chapter"}), 200)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ Input []struct{ Content string } }
		var pack struct {
			Passages []struct{ Citation, Text string } `json:"public_passages"`
		}
		if r.URL.Path != "/responses" || json.NewDecoder(r.Body).Decode(&request) != nil || len(request.Input) != 2 ||
			json.Unmarshal([]byte(request.Input[1].Content), &pack) != nil || len(pack.Passages) == 0 {
			http.Error(w, "invalid reader request", 400)
			return
		}
		expected := pack.Passages[0].Text
		out := map[string]any{"type": "response.completed", "response": map[string]any{"status": "completed", "output": []any{
			map[string]any{"type": "message", "role": "assistant", "status": "completed", "content": []any{
				map[string]any{"type": "output_text", "text": expected + "〔" + pack.Passages[0].Citation + "〕"}}}}}}
		raw, _ := json.Marshal(out)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: %s\n\n", raw)
	}))
	defer gateway.Close()
	t.Setenv("TERMINAL_TEST_BASE_URL", gateway.URL)
	t.Setenv("TERMINAL_TEST_MODEL", "local-test")
	t.Setenv("TERMINAL_TEST_ALLOW_PRIVATE_HTTP", "1")
	client, err := aiprovider.StreamConfig("TERMINAL_TEST")
	if err != nil {
		t.Fatal(err)
	}
	completeExploration(t, a, NewExplorationRuntime(a.db, 1, NewExplorationExecutor(client)))
	turn := exploreTestResponse(t, a.request("GET", path, exploreInput{}), 200).Turns[0]
	var cards []struct{ ID, Text string }
	if json.Unmarshal(turn.Cards, &cards) != nil || turn.Status != "completed" || turn.Answer == "" || len(cards) != 1 || turn.Answer != cards[0].Text ||
		turn.Bindings == nil || len(*turn.Bindings) != 1 || (*turn.Bindings)[0].Paragraph != 1 || len((*turn.Bindings)[0].CardIDs) != 1 || (*turn.Bindings)[0].CardIDs[0] != cards[0].ID {
		t.Fatalf("unexpected delivery: %+v", turn)
	}
}
