package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio.local/apps/agent/roleplay"
	"folio.local/apps/api/content/internal/handler/content"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
)

func TestEpisodeEditorWorkflow(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	// Use the existing, bundled episodes without the fixture's optional upstream enrichment.
	if _, err := db.Exec(ctx, `UPDATE knowledge_sources SET type='world-original' WHERE name='bebop-tv-guide'`); err != nil {
		t.Fatal(err)
	}
	if err := knowledge.Sweep(ctx, db, "bebop-tv-guide", true, false); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(content.Handler(db, "test-only-roleplay-token"))
	t.Cleanup(server.Close)
	read := func(url, token string, status int) []byte {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, server.URL+url, nil)
		if err != nil {
			t.Fatal(err)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("%s: got %d, want %d: %s (%v)", url, res.StatusCode, status, body, err)
		}
		return body
	}
	run := func(out any, in string, args ...string) {
		t.Helper()
		var result bytes.Buffer
		if err := edit(ctx, db, args, strings.NewReader(in), &result); err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		if out != nil {
			if err := json.Unmarshal(result.Bytes(), out); err != nil {
				t.Fatalf("%v: %v: %s", args, err, &result)
			}
		}
	}
	fail := func(match, in string, args ...string) {
		t.Helper()
		err := edit(ctx, db, args, strings.NewReader(in), io.Discard)
		if err == nil || !strings.Contains(err.Error(), match) {
			t.Fatalf("%v: expected %q, got %v", args, match, err)
		}
	}

	const work = "cowboy-bebop-tv"
	const chapter = "asteroid-blues"
	const fixture = "testdata/bebop-episode-1.json"
	const token = "test-only-roleplay-token"
	const worldPath = "/api/v1/knowledge/worlds/" + work
	const private = worldPath + "/episodes/" + chapter + "/roleplay"
	const public = worldPath + "/chapters/" + chapter
	var draft knowledge.EpisodeDraft
	run(&draft, "", "draft-save", work, chapter, "0", fixture)
	run(&draft, "", "draft-save", work, chapter, "0", fixture)
	if draft.Revision != 1 {
		t.Fatalf("a repeat save advanced the draft: %d", draft.Revision)
	}
	run(&draft, "", "draft-show", work, chapter)
	if draft.Body.Scenes[1].Character != "asimov" {
		t.Fatal("recovering the draft lost a scene")
	}
	var drafts []struct{ Revision int64 }
	run(&drafts, "", "drafts", work)
	if len(drafts) != 1 || drafts[0].Revision != 1 {
		t.Fatalf("incorrect draft list: %+v", drafts)
	}
	read(private, token, 404)

	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer r.Body.Close()
		var request struct {
			Messages []struct{ Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 2 {
			t.Errorf("unexpected provider request: %+v (%v)", request, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		instructions, prompt := request.Messages[0].Content, request.Messages[1].Content
		if strings.Contains(instructions, "追捕者在酒吧外的具体安排") {
			t.Error("unknown knowledge reached the character")
		}
		if strings.Contains(prompt, "别替我决定") && !strings.Contains(prompt, "走哪条路") {
			t.Error("the previous reader statement was lost on resume")
		}
		answer := "价钱得先说清。"
		if strings.Contains(instructions, "卡特琳娜") && !strings.Contains(instructions, "把成交当成") {
			answer = "我想确认还有路能一起出去。"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", answer)
	}))
	t.Cleanup(model.Close)
	t.Setenv("EDITOR_ROLEPLAY_MODEL_BASE_URL", model.URL)
	t.Setenv("EDITOR_ROLEPLAY_MODEL_MODEL", "isolated-fixture")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_API", "chat-completions")
	t.Setenv("EDITOR_ROLEPLAY_MODEL_ALLOW_PRIVATE_HTTP", "1")

	var first, other, resumed previewResult
	run(&first, `[{"action":"speak","text":"走哪条路？"}]`, "preview", work, chapter, "ask-katerina")
	run(&other, `[{"action":"speak","text":"走哪条路？"}]`, "preview", work, chapter, "ask-asimov")
	if first.Session.State.Turns[0].Answer == other.Session.State.Turns[0].Answer {
		t.Fatal("preview did not bind the selected character")
	}
	input, err := json.Marshal(previewInput{Session: first.Session, Turns: []roleplay.Input{
		{Action: roleplay.Speak, Text: "别替我决定。"},
		{Action: roleplay.Speak, Text: "这是原台词？"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	run(&resumed, string(input), "preview", work, chapter, "ask-katerina")
	if resumed.Session.State.Mode != roleplay.Acting || len(resumed.Session.State.Turns) != 3 || len(resumed.Evidence) != 1 {
		t.Fatalf("preview lost context or evidence: %+v", resumed.Session)
	}
	fail("different draft revision or scene", string(input), "preview", work, chapter, "ask-asimov")

	var release knowledge.EpisodeRelease
	run(&release, "", "episode-publish", work, chapter, "1")
	if release.Revision != 1 || !release.Published || release.Href != "/work/"+work+"/chapter/"+chapter {
		t.Fatalf("incorrect first release: %+v", release)
	}
	run(&release, "", "episode-publish", work, chapter, "1")
	if release.Revision != 1 {
		t.Fatal("a repeat publication advanced the release")
	}
	read(private, "", 404)
	read(private, "wrong-token", 404)
	const privatePhrase = "很难承认她已经开始怀疑"
	published := read(private, token, 200)
	chapterBefore := read(public, "", 200)
	if !bytes.Contains(published, []byte(privatePhrase)) || bytes.Contains(chapterBefore, []byte(privatePhrase)) {
		t.Fatal("roleplay notes did not stay in the private projection")
	}

	draft.Body.Scenes[0].Hesitation = "她担心眼前人会把出口堵住。"
	draft.Body.Scenes[0].UnlockTurns = 5
	draft.Body.Scenes[0].InteractionHabits = []string{"让对方先选位置"}
	draft.Body.Scenes[0].MoodPortraits = map[roleplay.Mood]string{roleplay.MoodSharp: "/i/" + strings.Repeat("a", 64)}
	draft.Body.Scenes[1].Hesitation = ""
	draft.Body.Editorial.Predictions[0].Title = "更正过的走向"
	updated, err := json.Marshal(draft.Body)
	if err != nil {
		t.Fatal(err)
	}
	fail("unknown field", strings.Replace(string(updated), "unlockTurns", "unlockTurn", 1), "draft-save", work, chapter, "1", "-")
	fail("draft revision changed", string(updated), "draft-save", work, chapter, "0", "-")
	run(&draft, string(updated), "draft-save", work, chapter, "1", "-")
	if draft.Revision != 2 || !bytes.Equal(read(private, token, 200), published) {
		t.Fatal("a saved draft affected the live publication")
	}
	if _, err := db.Exec(ctx, `ALTER TABLE knowledge_content_pages ADD CONSTRAINT block_fixture_revision
CHECK (page <> 'roleplay/asteroid-blues' OR body->>'revision' <> '2')`); err != nil {
		t.Fatal(err)
	}
	fail("block_fixture_revision", "", "episode-correct", work, chapter, "1", "2")
	if !bytes.Equal(read(private, token, 200), published) {
		t.Fatal("the failed correction changed roleplay content")
	}
	if _, err := db.Exec(ctx, `ALTER TABLE knowledge_content_pages DROP CONSTRAINT block_fixture_revision`); err != nil {
		t.Fatal(err)
	}
	run(&release, "", "episode-correct", work, chapter, "1", "2")
	if release.Revision != 2 || bytes.Contains(read(private, token, 200), []byte(privatePhrase)) {
		t.Fatal("the correction did not update the roleplay projection")
	}
	var corrected roleplay.Publication
	if err := json.Unmarshal(read(private, token, 200), &corrected); err != nil || len(corrected.Scenes) != 2 ||
		len(corrected.Scenes[0].InteractionHabits) != 1 || corrected.Scenes[0].InteractionHabits[0] != "让对方先选位置" ||
		corrected.Scenes[0].UnlockTurns != 5 || corrected.Scenes[0].Entry().MoodPortraits[roleplay.MoodSharp] == "" ||
		corrected.Scenes[1].Hesitation != "" {
		t.Fatalf("scene settings lost on publication: %+v (%v)", corrected.Scenes, err)
	}
	run(nil, "", "publish", work)
	if bytes.Contains(read(private, token, 200), []byte(privatePhrase)) {
		t.Fatal("legacy work publication discarded the episode correction")
	}
	var history []knowledge.EpisodeRelease
	run(&history, "", "history", work, chapter)
	if len(history) != 2 || history[0].Revision != 2 {
		t.Fatalf("incorrect release history: %+v", history)
	}
	run(&release, "", "release-show", work, chapter, "1")
	if !bytes.Contains(release.Publication, []byte(privatePhrase)) {
		t.Fatal("the earlier publication was changed")
	}

	// The next chapter resolves the first historical prediction, not the corrected one.
	next := draft.Body
	next.Episode = 2
	next.Editorial.Facts = nil
	next.Editorial.Commentary = nil
	const nextChapter = "stray-dog-strut"
	anchor := roleplay.Evidence{Chapter: nextChapter, Label: "唐人街的追逐", URL: "/work/" + work + "/scene/chinatown-chase"}
	next.Scenes[0].Evidence = []roleplay.Evidence{anchor}
	next.Scenes[1].Evidence = []roleplay.Evidence{anchor}
	next.Editorial.Followups = []roleplay.Followup{{
		Chapter: chapter, Revision: 1, Outcome: "open", Reason: "下一集换了一桩悬赏。", Evidence: []roleplay.Evidence{anchor},
	}}
	nextBody, err := json.Marshal(next)
	if err != nil {
		t.Fatal(err)
	}
	var nextDraft knowledge.EpisodeDraft
	run(&nextDraft, string(nextBody), "draft-save", work, nextChapter, "0", "-")
	run(&release, "", "episode-publish", work, nextChapter, "1")
	var followup roleplay.Publication
	if err := json.Unmarshal(release.Publication, &followup); err != nil {
		t.Fatalf("followup: %v", err)
	}
	resolved := followup.Editorial.Followups[0].Prediction
	if resolved == nil || resolved.Title != "两人会为脱身暂时继续合作" {
		t.Fatalf("followup lost the original prediction: %+v", resolved)
	}

	run(&release, "", "episode-withdraw", work, chapter, "2")
	run(&release, "", "episode-withdraw", work, chapter, "2")
	if release.Revision != 3 || release.Published {
		t.Fatalf("incorrect withdrawal: %+v", release)
	}
	read(private, token, 404)
	read(worldPath+"/episodes/"+nextChapter+"/roleplay", token, 200)
	if !bytes.Equal(chapterBefore, read(public, "", 200)) {
		t.Fatal("the existing chapter projection changed after withdrawing the editorial release")
	}
	run(nil, "", "publish", work)
	read(private, token, 404)

	if _, err := db.Exec(ctx, `INSERT INTO work_sources(work_id,provider,external_id,url)
SELECT work_id,'bangumi','54321','https://bgm.tv/subject/54321' FROM work_worlds WHERE slug='cowboy-bebop-tv';
INSERT INTO anime_follow_source_status(source,scope,last_attempt_at,last_success_at)
VALUES ('bangumi','calendar',now(),now()),('bangumi','episodes:54321',now(),now());
INSERT INTO anime_follow_records
(source,scope,record_key,external_work_id,episode,region,kind,source_url,fetched_at,payload) VALUES
('bangumi','calendar','54321:work','54321',NULL,'und','work','https://bgm.tv/subject/54321',now(),'{"title":"Cowboy Bebop"}'),
('bangumi','episodes:54321','54321:episode:3','54321',3,'und','episode','https://bgm.tv/ep/3',now(),'{"title":"sample"}')`); err != nil {
		t.Fatal(err)
	}
	var bound knowledge.EditorialWork
	run(&bound, "", "work-bind", work, "bangumi", "54321")
	if bound.LegacyWorkID == nil || *bound.LegacyWorkID != bound.ID {
		t.Fatalf("existing catalogue identity was not retained: %+v", bound)
	}
	newChapter := func(number int) string {
		t.Helper()
		body := draft.Body
		body.Episode = number
		body.Editorial = roleplay.Editorial{}
		body.Reading = &knowledge.EpisodeReading{Introduction: "本集观看入口。", Paragraphs: []string{"目录追加的公开正文。"}}
		for i := range body.Scenes {
			body.Scenes[i].Evidence = []roleplay.Evidence{{Label: "本集资料", Chapter: fmt.Sprintf("episode-%d", number), URL: "https://bgm.tv/ep/3"}}
		}
		serialized, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return string(serialized)
	}
	run(nil, newChapter(1), "draft-save", work, "episode-1", "0", "-")
	fail("already represented", "", "episode-publish", work, "episode-1", "1")
	run(nil, newChapter(3), "draft-save", work, "episode-3", "0", "-")
	run(&release, "", "episode-publish", work, "episode-3", "1")
	if !bytes.Contains(read(worldPath+"/chapters/episode-3", "", 200), []byte("目录追加的公开正文。")) ||
		!bytes.Equal(chapterBefore, read(public, "", 200)) {
		t.Fatal("new collected episode is missing or changed old chapter copy")
	}
	run(nil, "", "publish", work)
	read(worldPath+"/chapters/episode-3", "", 200)
}

func TestEditorialChangesCursor(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, `INSERT INTO anime_follow_source_status
(source,scope,last_attempt_at,last_success_at,error) VALUES
('bangumi','calendar','2026-12-11 12:00:00Z','2026-12-10 12:00:00Z','upstream unavailable');
INSERT INTO anime_follow_records
(source,scope,record_key,external_work_id,season_year,season,region,kind,source_url,fetched_at,payload) VALUES
('bangumi','calendar','work:123','123',2026,'FALL','und','work','https://bgm.tv/subject/123','2026-12-10 12:00:00Z','{"title":"Sample"}');
INSERT INTO anime_follow_changes
(source,scope,record_key,external_work_id,season_year,season,episode,region,kind,source_url,fetched_at,previous,payload) VALUES
('bangumi','episodes:123','schedule:123:2','123',2026,'FALL',2,'und','schedule','https://bgm.tv/ep/2','2026-12-10 12:00:00Z',
 '{"air_date":"2026-12-11"}','{"air_date":"2026-12-18"}'),
('bangumi','episodes:123','episode:123:2','123',2026,'FALL',2,'und','episode','https://bgm.tv/ep/2','2026-12-11 11:00:00Z',NULL,'{"title":"Second episode"}')`); err != nil {
		t.Fatal(err)
	}
	type changePage struct {
		Items []struct {
			ID             int64
			Title, Kind    string
			Previous       json.RawMessage
			ExternalWorkID string `json:"external_work_id"`
		}
		NextAfter int64
		Sources   []struct {
			Error       string
			LastSuccess string `json:"last_success_at"`
		}
	}
	read := func(flags ...string) changePage {
		t.Helper()
		var out bytes.Buffer
		if err := edit(ctx, db, append([]string{"changes"}, flags...), strings.NewReader(""), &out); err != nil {
			t.Fatal(err)
		}
		var result changePage
		if err := json.Unmarshal(out.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := read("--source", "bangumi", "--external-work-id", "123", "--limit", "1")
	if len(first.Items) != 1 || first.Items[0].Title != "Sample" || first.Items[0].ExternalWorkID != "123" ||
		first.Items[0].Kind != "schedule" || first.NextAfter != first.Items[0].ID ||
		!bytes.Contains(first.Items[0].Previous, []byte("2026-12-11")) ||
		len(first.Sources) != 1 || first.Sources[0].LastSuccess == "" || first.Sources[0].Error != "upstream unavailable" {
		t.Fatalf("incorrect change or stale-source status: %+v", first)
	}
	second := read("--after", fmt.Sprint(first.NextAfter), "--since", "2026-12-11T00:00:00Z")
	if len(second.Items) != 1 || second.Items[0].Kind != "episode" || second.Items[0].Title != "Sample" || second.NextAfter <= first.NextAfter {
		t.Fatalf("incorrect continuation page: %+v", second)
	}
	last := read("--after", fmt.Sprint(second.NextAfter))
	if len(last.Items) != 0 || last.NextAfter != second.NextAfter {
		t.Fatalf("incorrect empty continuation page: %+v", last)
	}
}

func TestPublishCollectedWorkAndSecondEpisode(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, `INSERT INTO anime_follow_source_status(source,scope,last_attempt_at,last_success_at)
VALUES ('bangumi','calendar',now(),now()),('bangumi','episodes:123',now(),now());
INSERT INTO anime_follow_records
(source,scope,record_key,external_work_id,episode,region,kind,source_url,fetched_at,payload) VALUES
('bangumi','calendar','123:work','123',NULL,'und','work','https://bgm.tv/subject/123',now(),'{"title":"Studio test","title_zh":"月台试映"}'),
('bangumi','episodes:123','123:episode:1','123',1,'und','episode','https://bgm.tv/ep/1',now(),'{"title":"upstream episode 1 upstream-only"}'),
('bangumi','episodes:123','123:episode:2','123',2,'und','episode','https://bgm.tv/ep/2',now(),'{"title":"upstream episode 2 upstream-only"}'),
('bangumi','calendar','456:schedule:1','456',1,'und','schedule','https://bgm.tv/ep/456',now(),'{"air_date":"2026-12-11"}');
INSERT INTO anime_follow_changes
(source,scope,record_key,external_work_id,episode,region,kind,source_url,fetched_at,payload)
SELECT source,scope,record_key,external_work_id,episode,region,kind,source_url,fetched_at,payload FROM anime_follow_records`); err != nil {
		t.Fatal(err)
	}
	if err := (knowledge.Catalog{Files: testsupport.WorldFiles}).Sweep(ctx, db, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	run := func(out any, input string, args ...string) error {
		t.Helper()
		var result bytes.Buffer
		err := edit(ctx, db, args, strings.NewReader(input), &result)
		if err == nil && out != nil {
			err = json.Unmarshal(result.Bytes(), out)
		}
		return err
	}
	must := func(out any, input string, args ...string) {
		t.Helper()
		if err := run(out, input, args...); err != nil {
			t.Fatalf("%v: %v", args, err)
		}
	}
	reject := func(want, input string, args ...string) {
		t.Helper()
		if err := run(nil, input, args...); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%v: expected %q, got %v", args, want, err)
		}
	}
	const work = "station-screening"
	const fixture = "testdata/bebop-episode-1.json"
	var bind, repeated knowledge.EditorialWork
	reject("different catalogue identity", "", "work-bind", "tidepost", "bangumi", "123")
	reject("collect a named work", "", "work-bind", "unseen", "bangumi", "99")
	reject("collect a named work", "", "work-bind", "unseen", "bangumi", "99", "未经采集的作品")
	var titleFallback knowledge.EditorialWork
	must(&titleFallback, "", "work-bind", "schedule-only-work", "bangumi", "456", "核对过的番名")
	if titleFallback.Title != "核对过的番名" || titleFallback.SourceURL != "https://bgm.tv/ep/456" {
		t.Fatalf("registration lost fallback title or collected provenance: %+v", titleFallback)
	}
	must(&bind, "", "work-bind", work, "bangumi", "123")
	must(&repeated, "", "work-bind", work, "bangumi-data", "123")
	if bind.ID != repeated.ID || bind.Title != "月台试映" || bind.LegacyWorkID != nil {
		t.Fatalf("work registration is unstable: %+v / %+v", bind, repeated)
	}
	reject("already bound to a work", "", "work-bind", "duplicate", "bangumi", "123")
	var changes struct{ Items []json.RawMessage }
	must(&changes, "", "changes", "--work", work)
	if len(changes.Items) != 3 {
		t.Fatalf("the newly bound work lost collection events: %+v", changes)
	}

	server := content.Handler(db, "isolated-secret")
	const workAPI = "/api/v1/knowledge/worlds/" + work
	read := func(target string, status int, private bool) []byte {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, target, nil)
		if private {
			req.Header.Set("Authorization", "Bearer isolated-secret")
		}
		response := httptest.NewRecorder()
		server.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s returned %d, wanted %d: %s", target, response.Code, status, response.Body)
		}
		return response.Body.Bytes()
	}
	read(workAPI, 404, false)

	var fixtureDraft knowledge.EpisodeDraft
	must(&fixtureDraft, "", "draft-save", "cowboy-bebop-tv", "asteroid-blues", "0", fixture)
	episodeDraft := func(episode int, paragraph string) string {
		t.Helper()
		body := fixtureDraft.Body
		body.Episode = episode
		chapterSlug := fmt.Sprintf("episode-%d", episode)
		body.Reading = &knowledge.EpisodeReading{Introduction: "只介绍读者入口和收看提示。", Paragraphs: []string{paragraph}}
		body.Editorial.Facts = nil
		body.Editorial.Commentary = nil
		for i := range body.Scenes {
			body.Scenes[i].Evidence = []roleplay.Evidence{
				{Chapter: chapterSlug, Label: "本集资料", URL: "https://bgm.tv/ep/" + fmt.Sprint(episode)},
			}
		}
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	must(nil, episodeDraft(1, "正文甲"), "draft-save", work, "episode-1", "0", "-")
	must(nil, episodeDraft(2, "正文乙"), "draft-save", work, "episode-2", "0", "-")
	must(nil, episodeDraft(3, "还缺来源"), "draft-save", work, "episode-3", "0", "-")
	reject("collect episode or schedule data", "", "episode-publish", work, "episode-3", "1")
	var preview previewResult
	must(&preview, `[]`, "preview", work, "episode-1", "ask-katerina")
	if preview.Reading == nil || preview.Href != "/work/"+work+"/chapter/episode-1" || preview.Opening == "" {
		t.Fatalf("preview is missing new chapter copy, link, or shared runtime: %+v", preview)
	}
	read(workAPI+"/chapters/episode-1", 404, false)

	var release knowledge.EpisodeRelease
	must(&release, "", "episode-publish", work, "episode-1", "1")
	if !release.Published || release.Revision != 1 || release.Href != preview.Href {
		t.Fatalf("incorrect first release: %+v", release)
	}
	read(workAPI+"/chapters/episode-2", 404, false)
	must(&release, "", "episode-publish", work, "episode-2", "1")
	for _, tc := range []struct{ path, want string }{
		{workAPI, "月台试映"},
		{workAPI + "/chapters/episode-1", "正文甲"},
		{workAPI + "/chapters/episode-2", "正文乙"},
		{"/api/v1/knowledge/sitemap-entries", "/work/" + work + "/chapter/episode-2"},
	} {
		payload := read(tc.path, 200, false)
		if !bytes.Contains(payload, []byte(tc.want)) || bytes.Contains(payload, []byte("upstream-only")) ||
			bytes.Contains(payload, []byte("卡特琳娜")) {
			t.Fatalf("%s: unexpected or private content %s", tc.path, payload)
		}
	}
	read(workAPI+"/episodes/episode-2/roleplay", 200, true)
	initialChapter := read(workAPI+"/chapters/episode-1", 200, false)
	if !bytes.Contains(initialChapter, []byte(`"next_chapter": {`)) {
		t.Fatalf("release did not link the next episode: %s", initialChapter)
	}

	must(nil, episodeDraft(1, "修订后的正文"), "draft-save", work, "episode-1", "1", "-")
	must(&release, "", "episode-correct", work, "episode-1", "1", "2")
	if !bytes.Contains(read(workAPI+"/chapters/episode-1", 200, false), []byte("修订后的正文")) {
		t.Fatal("correction did not release revised public copy")
	}
	must(&release, "", "release-show", work, "episode-1", "1")
	if !bytes.Contains(release.Reading, []byte("正文甲")) {
		t.Fatal("correction changed original chapter revision")
	}

	must(nil, "", "withdraw", work)
	read(workAPI, 404, false)
	read(workAPI+"/chapters/episode-2", 404, false)
	read(workAPI+"/episodes/episode-1/roleplay", 404, true)
	must(&release, "", "episode-withdraw", work, "episode-1", "2")
	must(nil, "", "publish", work)
	read(workAPI, 200, false)
	read(workAPI+"/chapters/episode-1", 404, false)
	read(workAPI+"/chapters/episode-2", 200, false)
	read(workAPI+"/episodes/episode-1/roleplay", 404, true)
	must(&release, "", "episode-withdraw", work, "episode-2", "1")
	read(workAPI+"/chapters/episode-2", 404, false)
	must(nil, "", "publish", work)
	if bytes.Contains(read("/api/v1/knowledge/sitemap-entries", 200, false), []byte("/work/"+work+"/chapter/")) {
		t.Fatal("withdrawal left a chapter sitemap entry")
	}
	must(&release, "", "episode-correct", work, "episode-1", "3", "2")
	if release.Revision != 4 {
		t.Fatalf("unexpected restored release: %+v", release)
	}
	read(workAPI+"/chapters/episode-1", 200, false)
}
