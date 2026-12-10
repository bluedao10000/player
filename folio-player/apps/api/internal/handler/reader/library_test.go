package reader

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	model "anime-agent/api/internal/model/reader"
	"github.com/jackc/pgx/v5"
)

type testReaderLibrary struct {
	Pending, MobileWechatLinked, AppleLinked, WechatLinked *bool
	Bookmarks, Positions                                   []model.Entry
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

func (a explorationTestAPI) checkRestrictedProgress(t *testing.T, legacy model.Entry) {
	t.Helper()
	position := model.Entry{Href: "/story/last-ferry", Title: "末班渡船", Work: "白帆港", RecordedAt: legacy.RecordedAt + 1,
		Localized: &model.PositionText{Title: "Last Ferry", Work: "Tidepost", Excerpt: "灯がともる。",
			TitleLang: "en", WorkLang: "en", ExcerptLang: "ja"}}
	post := func() {
		t.Helper()
		response := a.readerRequest("POST", "progress", position)
		if response.Code != http.StatusNoContent {
			t.Fatalf("restricted progress: %d %s", response.Code, response.Body)
		}
		state := a.libraryState(t)
		if !slices.Equal(state.Positions, []model.Entry{position.WithLocalizedText(), legacy}) {
			t.Fatalf("restricted state positions: %+v", state.Positions)
		}
	}
	post()
	position.RecordedAt++
	position.Localized = &model.PositionText{Title: "마지막 배", Work: "항구 우체국", TitleLang: "ko", WorkLang: "ko", ExcerptLang: "und"}
	post()
}

func TestReaderProgressLanguageParity(t *testing.T) {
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
		if !slices.Equal(state.Positions, want) {
			t.Fatalf("stored positions: %+v, want %+v", state.Positions, want)
		}
	}
	legacy := model.Entry{Href: "/story/night-courier", Title: "夜班邮差", Work: "白帆港",
		Excerpt: "邮局的灯亮了。", Anchor: "passage-letter", RecordedAt: 1000, Percent: 25}
	post("progress", legacy, http.StatusNoContent)
	legacyStored := legacy
	legacyStored.TitleLang, legacyStored.WorkLang, legacyStored.ExcerptLang = "zh-CN", "zh-CN", "zh-CN"
	checkPositions(legacyStored)

	english := legacy
	english.RecordedAt++
	english.Localized = &model.PositionText{Title: "Night Courier", Work: "Tidepost", Excerpt: "「待って」",
		TitleLang: "en", WorkLang: "en", ExcerptLang: "ja"}
	post("progress", english, http.StatusNoContent)
	checkPositions(english.WithLocalizedText())
	equal := legacy
	equal.RecordedAt = english.RecordedAt
	post("progress", equal, http.StatusNoContent)
	post("progress", legacy, http.StatusNoContent)
	checkPositions(english.WithLocalizedText())

	japanese := model.Entry{Href: "/story/last-ferry", Title: "末班渡船", Work: "白帆港", Anchor: "reading-ferry",
		RecordedAt: 2000, Percent: 50, Localized: &model.PositionText{Title: "最終便", Work: "潮の郵便局", Excerpt: "灯がともる。",
			TitleLang: "ja", WorkLang: "ja", ExcerptLang: "ja"}}
	korean := model.Entry{Href: "/story/lighthouse", Title: "灯塔", Work: "白帆港", Anchor: "reading-beacon",
		RecordedAt: 3000, Percent: 65, Localized: &model.PositionText{Title: "등대", Work: "항구 우체국",
			TitleLang: "ko", WorkLang: "ko", ExcerptLang: "und"}}
	merge := struct {
		Choice    string        `json:"choice"`
		Bookmarks []model.Entry `json:"bookmarks"`
		Positions []model.Entry `json:"positions"`
	}{"merge", []model.Entry{japanese}, []model.Entry{japanese, korean}}
	korean.Localized.ExcerptLang = "ko-kr"
	post("progress", korean, http.StatusBadRequest)
	post("merge", merge, http.StatusBadRequest)
	checkPositions(english.WithLocalizedText())
	korean.Localized.ExcerptLang = "und"
	post("merge", merge, http.StatusNoContent)
	checkPositions(korean.WithLocalizedText(), japanese.WithLocalizedText(), english.WithLocalizedText())
	state := a.libraryState(t)
	if state.Pending == nil || *state.Pending || state.MobileWechatLinked == nil || state.AppleLinked == nil || state.WechatLinked == nil ||
		len(state.Bookmarks) != 1 || state.Bookmarks[0].Title != japanese.Title {
		t.Fatalf("unexpected imported library: %+v", state)
	}

	if err := pgx.BeginFunc(a.ctx, a.db, func(tx pgx.Tx) error {
		var err error
		a.token, err = newSession(a.ctx, tx, a.reader)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	merge.Positions = []model.Entry{equal, {Href: "/story/unsent-letter", Title: "未寄出的信", Work: "白帆港", RecordedAt: 5000}}
	post("merge", merge, http.StatusNoContent)
	checkPositions(korean.WithLocalizedText(), japanese.WithLocalizedText(), english.WithLocalizedText())
}
