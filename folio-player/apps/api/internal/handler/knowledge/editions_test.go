package knowledge

import (
	"os"
	"strings"
	"testing"
)

func TestEditionsScope(t *testing.T) {
	path := t.TempDir() + "/live.json"
	t.Setenv("OPS_EDITION_MANIFEST", path)
	raw := []byte(`{"chapter":{"slug":"a","href":"/work/show/chapter/a"}}`)
	os.WriteFile(path, []byte(`{"show/a":{"title":"new","intro":"summary","image":"/i/`+strings.Repeat("a", 64)+`","guide":{"questions":["why"]}}}`), 0600)
	if !strings.Contains(string(withEditions(raw, "show", true)), "why") || strings.Contains(string(withEditions(raw, "other", true)), "new") || strings.Contains(string(withEditions([]byte("{}"), "show", true)), "new") {
		t.Fatal("visibility mismatch")
	}
}
