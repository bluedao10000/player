package reader

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	model "folio.local/apps/api/internal/model/reader"
	"github.com/jackc/pgx/v5"
)

type storedPosition struct {
	model.Entry
	TitleLang, WorkLang, ExcerptLang string
}

type testReaderLibrary struct {
	Pending, MobileWechatLinked, AppleLinked, WechatLinked *bool
	Bookmarks                                              []model.Entry
	Positions                                              []storedPosition
}

func (a explorationTestAPI) libraryState(t *testing.T) testReaderLibrary {
	t.Helper()
	response := a.readerRequest("GET", "state", nil)
	var state testReaderLibrary
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &state) != nil {
		t.Fatalf("GET state: %d %s", response.Code, response.Body)
	}
	return state
}

func (a explorationTestAPI) checkRestrictedProgress(t *testing.T, legacy storedPosition) {
	t.Helper()
	position := model.Entry{Href: "/work/tidepost/chapter/last-ferry", Title: "末班渡船", Work: "白帆港", RecordedAt: legacy.RecordedAt + 1}
	for range 2 {
		response := a.readerRequest("POST", "progress", position)
		if response.Code != http.StatusNoContent {
			t.Fatalf("restricted progress: %d %s", response.Code, response.Body)
		}
		state := a.libraryState(t)
		if !slices.Equal(state.Positions, []storedPosition{{position, "zh-CN", "zh-CN", "zh-CN"}, legacy}) {
			t.Fatalf("restricted state positions: %+v", state.Positions)
		}
		position.RecordedAt++
	}
}

func TestReaderProgressAndOneTimeImport(t *testing.T) {
	a := newExplorationTestAPI(t, false)
	post := func(path string, input any, want int) {
		t.Helper()
		response := a.readerRequest("POST", path, input)
		if response.Code != want {
			t.Fatalf("POST %s: %d %s", path, response.Code, response.Body)
		}
	}
	checkPositions := func(want ...model.Entry) {
		t.Helper()
		state := a.libraryState(t)
		if len(state.Positions) != len(want) {
			t.Fatalf("stored positions: %+v, want %+v", state.Positions, want)
		}
		for i, expected := range want {
			if state.Positions[i].Entry != expected {
				t.Fatalf("stored position: %+v, want %+v", state.Positions[i], expected)
			}
		}
	}
	first := model.Entry{Href: "/work/pilot/chapter/episode-1", Title: "第一集", Work: "试播剧", RecordedAt: 1000, Percent: 25}
	post("progress", first, http.StatusNoContent)
	latest := first
	latest.RecordedAt++
	latest.Percent = 50
	post("progress", latest, http.StatusNoContent)
	equal := first
	equal.RecordedAt = latest.RecordedAt
	post("progress", equal, http.StatusNoContent)
	post("progress", first, http.StatusNoContent)
	checkPositions(latest)

	second := model.Entry{Href: "/work/pilot/chapter/episode-2", Title: "第二集", Work: "试播剧", RecordedAt: 2000, Percent: 50}
	merge := struct {
		Choice               string
		Bookmarks, Positions []model.Entry
	}{"merge", []model.Entry{second}, []model.Entry{first, second}}
	merge.Positions[1].Percent = 101
	post("merge", merge, http.StatusBadRequest)
	checkPositions(latest)
	merge.Positions[1] = second
	post("merge", merge, http.StatusNoContent)
	checkPositions(second, latest)
	state := a.libraryState(t)
	if state.Pending == nil || *state.Pending || state.MobileWechatLinked == nil || state.AppleLinked == nil || state.WechatLinked == nil ||
		len(state.Bookmarks) != 1 || state.Bookmarks[0].Title != second.Title {
		t.Fatalf("unexpected imported library: %+v", state)
	}

	if err := pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error {
		var err error
		a.token, err = newSession(a.ctx, tx, a.reader)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	merge.Positions[1].RecordedAt++
	post("merge", merge, http.StatusNoContent)
	checkPositions(second, latest)
}
