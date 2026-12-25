package storysession

import (
	"errors"
	"folio.local/apps/api/global/internal/service/exploration"
	"reflect"
	"testing"
)

func TestReducePrivateMemoriesAndContinuity(t *testing.T) {
	const scene = "凛收起车票。绫望着她。"
	cards := []exploration.Card{{ID: "work/1/1"}}
	f := Finalization{Events: []Event{{"凛收起车票。"}}, StateChanges: []Change{{"凛", "ticket", "", "held"}},
		RelationshipChanges: []RelationshipChange{{"凛", "绫", "trust", "", "low"}},
		Memories:            []MemoryChange{{"a", "character", "凛", "收起车票", "凛收起车票。", "memorize", []string{}}, {"b", "character", "凛", "车票", "凛收起车票。", "memorize", []string{}}},
		Questions:           []string{"她要去哪？"}, Evidence: []string{"work/1/1"}}
	initial := Empty()
	one, err := Reduce(initial, "first", 1, "继续", scene, cards, f)
	if err != nil {
		t.Fatal(err)
	}
	if len(initial.Characters) > 0 || len(initial.Memories) > 0 {
		t.Fatal("changed upstream snapshot")
	}
	if one.Relationships["凛"]["绫"]["trust"] != "low" || one.Memories["a"].Turn != "first" {
		t.Fatal(one)
	}
	f.StateChanges = []Change{}
	f.RelationshipChanges = []RelationshipChange{}
	ops := []MemoryChange{{"a", "character", "凛", "凛收起车票", "凛收起车票。", "revise", []string{}},
		{"b", "character", "凛", "车票", "凛收起车票。", "associate", []string{"a"}},
		{"c", "character", "凛", "车票", "凛收起车票。", "consolidate", []string{"a", "b"}}}
	f.Memories = ops
	two, err := Reduce(one, "second", 2, "继续", scene, cards, f)
	if err != nil {
		t.Fatal(err)
	}
	f.Memories = []MemoryChange{{"a", "character", "凛", "车票", "凛收起车票。", "forget", []string{}}}
	three, err := Reduce(two, "third", 3, "继续", scene, cards, f)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := three.Memories["a"]; ok || len(three.Memories["b"].Related) != 0 || !reflect.DeepEqual(three.Memories["c"].Related, []string{"b"}) {
		t.Fatal(three)
	}
	f.Memories = []MemoryChange{}
	f.Questions = []string{}
	for _, tc := range []func(*Finalization){
		func(x *Finalization) { x.Events = []Event{{"无此事件"}} },
		func(x *Finalization) { x.Evidence = []string{"another/2"} },
		func(x *Finalization) { x.StateChanges = []Change{{"凛", "ticket", "lost", "gone"}} },
		func(x *Finalization) {
			x.RelationshipChanges = []RelationshipChange{{"外人", "凛", "trust", "", "low"}}
		},
		func(x *Finalization) {
			x.Memories = []MemoryChange{{"d", "work", "world", "车票", "车票", "memorize", []string{}}}
		},
		func(x *Finalization) {
			x.Memories = []MemoryChange{{"d", "user", "user", "车票", "车票", "memorize", []string{}}}
		},
		func(x *Finalization) {
			x.Memories = []MemoryChange{{"d", "session", "session", "新动机", "车票", "memorize", []string{}}}
		},
	} {
		bad := f
		tc(&bad)
		if _, err := Reduce(one, "bad", 2, "继续", scene, cards, bad); !errors.Is(err, ErrInvalid) {
			t.Fatalf("accepted %+v: %v", bad, err)
		}
	}
}
