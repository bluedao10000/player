package knowledge

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

func TestEditionsScope(t *testing.T) {
	path := t.TempDir() + "/live.json"
	t.Setenv("OPS_EDITION_MANIFEST", path)
	raw := []byte(`{"chapter":{"slug":"a","href":"/work/show/chapter/a"}}`)
	if err := os.WriteFile(path, []byte(`{"show/a":{"title":"new","intro":"summary","image":"/i/`+strings.Repeat("a", 64)+`","guide":{"questions":["Why?","When?","Who?","invalid"]}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	detail := string(withEditions(raw, "show", true))
	if !strings.Contains(detail, `"edition_hook":"summary"`) || !strings.Contains(detail, `"edition_question":"Who?"`) ||
		!strings.Contains(detail, `"guide"`) || strings.Contains(string(withEditions(raw, "other", true)), "new") ||
		strings.Contains(string(withEditions([]byte(`{}`), "show", true)), "new") {
		t.Fatal("visibility mismatch")
	}
	world := []byte(`{"chapters":[{"slug":"a","href":"/work/show/chapter/a"},{"slug":"a","href":"/private/a"}]}`)
	if decorated := string(withEditions(world, "show", false)); strings.Count(decorated, `"edition_question":"Who?"`) != 1 || strings.Contains(decorated, `"guide"`) {
		t.Fatalf("incorrect chapter cards: %s", decorated)
	}
}

func TestEditionQuestion(t *testing.T) {
	want := strings.Repeat("问", 89) + "？"
	guide := json.RawMessage(fmt.Sprintf(`{"questions":[
		"第一问？", "第二问？", %q, "", "只是一段备注", %q, "开头\n换行？", "末尾换行？\n", "分段\u2029问题？",
		"打开 HTTPS://private.example/ 吗？", "打开 www.example.com 吗？", "<em>为什么？</em>？", {"question":"私稿？"}, 23
	]}`, " "+want+"　", strings.Repeat("问", 90)+"？"))
	if got := (edition{Guide: guide}).question(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	for _, raw := range []string{`{}`, `null`, `{"questions":["　 ","没有问号",null]}`, `{"questions":"错误的结构？"}`} {
		if got := (edition{Guide: json.RawMessage(raw)}).question(); got != "" {
			t.Fatalf("invalid guide %s produced %q", raw, got)
		}
	}
}
