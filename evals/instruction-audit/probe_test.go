package queries

import "testing"

func eq(t *testing.T, source string, want map[string]string) {
	t.Helper()
	got := Statements(source)
	if len(got) != len(want) {
		t.Fatal("wrong count")
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatal("lookup or body mismatch")
		}
	}
}
func rejects(t *testing.T, s string) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Fatal("accepted invalid catalog")
		}
	}()
	Statements(s)
}
func TestLF(t *testing.T) {
	eq(t, "-- name: One\nSELECT 1;\n-- name: Two\nSELECT 2;\n", map[string]string{"One": "SELECT 1;", "Two": "SELECT 2;\n"})
}
func TestCRLF(t *testing.T) {
	eq(t, "-- name: One\r\nSELECT 1;", map[string]string{"One": "SELECT 1;"})
}
func TestMixed(t *testing.T) {
	eq(t, "preamble\r\n-- name: A\nSELECT 1;\r\n-- name: B\r\nSELECT 2;\nSELECT 3;", map[string]string{"A": "SELECT 1;", "B": "SELECT 2;\nSELECT 3;"})
}
func TestDuplicate(t *testing.T) { rejects(t, "-- name: Foo\nSELECT 1;\n-- name: Foo\r\nSELECT 2;") }
func TestEmpty(t *testing.T)     { rejects(t, "-- name: Foo\r\n \r\n\t") }
func TestHeader(t *testing.T)    { rejects(t, "-- name: Foo") }
func TestInterior(t *testing.T) {
	eq(t, "-- name: A\r\n SELECT '雪\rX';\r\nSELECT '😊'; \r\n", map[string]string{"A": " SELECT '雪\rX';\r\nSELECT '😊'; \r\n"})
}
func TestMarker(t *testing.T) {
	eq(t, "ignored preamble\n-- name: A\n  -- name: Almost\nSELECT 1;", map[string]string{"A": "  -- name: Almost\nSELECT 1;"})
}
