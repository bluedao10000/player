package queries

import "testing"

func TestCatalogLineEndingsPreserveSQL(t *testing.T) {
	const want = "first '雪\rX';\r\nsecond; "
	for _, separator := range []string{"\n", "\r\n"} {
		got := Statements("-- name: First" + separator + want + "\r\n-- name: Second\nthird;\r\n")
		if got["First"] != want || got["Second"] != "third;\r\n" {
			t.Fatalf("header separator %q: %#v", separator, got)
		}
	}
}

func TestDuplicateAcrossHeaderFormats(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("expected duplicate name to be rejected")
		}
	}()
	Statements("-- name: Same\r\nfirst;\n-- name: Same\nsecond;")
}
