package knowledge

import (
	"testing"
	"time"
)

func TestJapanCalendarCutoff(t *testing.T) {
	now := time.Date(2026, 12, 13, 15, 0, 0, 0, time.UTC)
	for _, s := range []string{"2026-12-14", "2026-12-35", "2025-01-02", ""} {
		if _, ok := japanDate(s, now); ok {
			t.Fatal(s)
		}
	}
	if _, ok := japanDate("2026-12-13", now.Add(-1)); ok {
		t.Fatal("day not over")
	}
	if _, ok := japanDate("2026-12-13", now); !ok {
		t.Fatal("JST cutoff")
	}
}
