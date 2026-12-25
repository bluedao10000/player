package knowledge

import (
	"encoding/json"
	"testing"
)

func TestScopeConfiguredSceneArt(t *testing.T) {
	var spec episodeSpec
	if err := json.Unmarshal([]byte(`{"slug":"ep1","sceneSlug":"bar","sceneBeat":2,"number":1,"place":"小镇","people":[{"slug":"a","name":"甲","beat":2,"evidence":"甲乙"},{"slug":"b","name":"乙","beat":2,"evidence":"甲乙"},{"slug":"c","name":"丙","beat":3}],"beats":[{},{"OfficialSentence":1},{}]}`), &spec); err != nil {
		t.Fatal(err)
	}
	template := json.RawMessage(`{"portraitReferences":{"a":{"sourceSHA":"a","referenceURL":"https://images.test/a"},"b":{"sourceSHA":"b","referenceURL":"https://images.test/b"},"c":{"sourceSHA":"c","referenceURL":"https://images.test/c"}}}`)
	const input = `{"character":"a","referenceName":"甲","referenceURL":"https://images.test/a","sourceSHA":"a","placement":"scene","brief":"甲和乙进门","companion":{"name":"乙","character":"b","referenceURL":"https://images.test/b","sourceSHA":"b"},"anchor":{"chapter":"ep1","scene":"bar","place":"小镇","cast":["甲","乙"],"source":"guide-1#2","quote":"甲乙进店。"}}`
	verify := func(art map[string]any, kind string) error {
		spec.Art, _ = json.Marshal(art)
		narrative := []string{"开场。", "甲乙进店。", "三人分别。"}
		official := []string{"甲乙到达。", "后续。"}
		if kind == "official" {
			official = narrative
		}
		return validateConfiguredArt(spec, json.RawMessage("{}"), template, kind, narrative, official, []int{0, 1, 2})
	}
	read := func() map[string]any {
		var a map[string]any
		if err := json.Unmarshal([]byte(input), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	if err := verify(read(), "guide"); err != nil {
		t.Fatal(err)
	}
	a := read()
	a["anchor"].(map[string]any)["source"] = "official-1#1"
	a["anchor"].(map[string]any)["quote"] = "甲乙到达。"
	if err := verify(a, "guide"); err != nil {
		t.Fatal(err)
	}
	a = read()
	a["anchor"].(map[string]any)["source"] = "official-1#2"
	if err := verify(a, "official"); err != nil {
		t.Fatal(err)
	}
	a = read()
	delete(a, "companion")
	delete(a, "placement")
	delete(a, "anchor")
	delete(a, "referenceName")
	if err := verify(a, "guide"); err != nil {
		t.Fatal("old single-reference configuration failed:", err)
	}
	for _, field := range []string{"sourceSHA", "referenceURL", "character", "name", "box", "later-quote", "invented-quote", "wrong-source", "foreign-scene", "wrong-cast", "missing-anchor", "wrong-use", "wrong-lead"} {
		t.Run(field, func(t *testing.T) {
			a := read()
			c := a["companion"].(map[string]any)
			anchor := a["anchor"].(map[string]any)
			switch field {
			case "sourceSHA", "referenceURL", "name":
				c[field] = "changed"
			case "wrong-lead":
				a["referenceName"] = "乙"
			case "character":
				c["character"] = "c"
				c["name"] = "丙"
				c["referenceURL"] = "https://images.test/c"
				c["sourceSHA"] = "c"
				a["brief"] = "甲和丙进门"
			case "box":
				c["box"] = []float64{0, 0, .1, .1}
			case "later-quote":
				anchor["source"] = "guide-1#3"
				anchor["quote"] = "三人分别。"
			case "invented-quote":
				anchor["quote"] = "两人付款。"
			case "wrong-source":
				anchor["source"] = "guide-2#2"
			case "foreign-scene":
				anchor["scene"] = "departure"
			case "wrong-cast":
				anchor["cast"] = []string{"甲", "丙"}
			case "missing-anchor":
				delete(a, "anchor")
			case "wrong-use":
				a["placement"] = "hero"
			}
			if err := verify(a, "guide"); err == nil {
				t.Fatal("accepted changed reference or attribution")
			}
		})
	}
}
