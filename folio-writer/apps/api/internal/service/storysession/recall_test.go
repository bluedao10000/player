package storysession

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestSceneRecallPreservesRelevantScopedMemoriesAndBounds(t *testing.T) {
	all := map[string]Memory{}
	for i := 0; i < 80; i++ {
		id := fmt.Sprint(i)
		all[id] = Memory{MemoryChange: MemoryChange{ID: id, Scope: "character", Subject: "Rin", Text: strings.Repeat("雪", 500)}, Revision: int64(i)}
	}
	for id, scope := range map[string]string{"promise": "user", "meeting": "session", "gate": "character"} {
		all[id] = Memory{MemoryChange: MemoryChange{ID: id, Scope: scope, Subject: "小林", Text: "记住打开大门", Quote: "记住打开大门"}, Evidence: []string{"w/1/a"}}
	}
	picked := recallForScene(all, "小林怎么打开大门？")
	raw, err := json.Marshal(picked)
	if err != nil || len(picked) > 48 || len(raw) > 64<<10 || len(all) != 83 {
		t.Fatal(len(raw), len(picked), err)
	}
	for _, id := range []string{"gate", "promise", "meeting"} {
		if picked[id].Quote != "记住打开大门" || len(picked[id].Evidence) != 1 {
			t.Fatal("lost source for", id)
		}
	}
	if _, ok := picked["0"]; ok {
		t.Fatal("old unrelated entry displaced recent memories")
	}
}
