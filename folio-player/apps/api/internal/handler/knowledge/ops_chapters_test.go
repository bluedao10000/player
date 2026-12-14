package knowledge

import (
	"strings"
	"testing"
)

func TestEditorialOverlay(t *testing.T) {
	local := []byte(`{"chapters":[{"slug":"opening","episode":1,"image":"original"}]}`)
	remote := []byte(`{"chapters":[{"slug":"episode-1","episode":1,"href":"/work/show/chapter/episode-1"},{"slug":"episode-2","episode":2,"href":"/work/show/chapter/episode-2"},{"slug":"episode-3","episode":3,"href":"https://example.org"}]}`)
	next := mergeOps(local, remote, "show")
	if !strings.Contains(string(next), "original") || !strings.Contains(string(next), "episode-2") || strings.Contains(string(next), "episode-1") || strings.Contains(string(next), "episode-3") || string(mergeOps(next, remote, "show")) != string(next) {
		t.Fatal(string(next))
	}
}
