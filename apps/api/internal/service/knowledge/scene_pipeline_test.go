package knowledge

import (
	"anime-agent/api/internal/agentclient"
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/repository/catalog"
	queries "anime-agent/api/internal/repository/queries/knowledge"
	release "anime-agent/api/internal/repository/queries/release"
	"anime-agent/api/internal/testsupport"
	sqltest "anime-agent/api/internal/testsupport/fixtures"
)

func fixturePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// Model replies are deterministic fixtures. The real Agent HTTP endpoint,
// Pi SQLite, shared media volume, Go scheduler and PostgreSQL publish pointer
// all run on their production code paths.
func TestConfiguredSceneMediaPipeline(t *testing.T) {
	if os.Getenv("FOLIO_RUN_MEDIA_INTEGRATION") != "1" {
		t.Skip("set FOLIO_RUN_MEDIA_INTEGRATION=1 with Node 24 workspace dependencies installed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	db := testsupport.Database(t)
	dir, archive := t.TempDir(), t.TempDir()
	t.Setenv("FOLIO_MEDIA_DIR", dir)
	t.Setenv("KNOWLEDGE_ARCHIVE_DIR", archive)
	configDir := t.TempDir()
	t.Setenv("EPISODE_PLAN_DIR", configDir)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	source := fixturePNG(t, 64, 64)
	sourceSHA := digest(source)[7:]
	reference := "https://www.folio.example/art/portraits/" + sourceSHA + ".webp"
	check(os.WriteFile(filepath.Join(dir, sourceSHA+".webp"), source, 0600))

	raw, err := os.ReadFile("testdata/naruto-tv-2002.json")
	check(err)
	var plan editionPlan
	check(json.Unmarshal(raw, &plan))
	var sceneSpec map[string]any
	check(json.Unmarshal(plan.Episodes[0], &sceneSpec))
	art := sceneSpec["art"].(map[string]any)
	art["placement"], art["referenceURL"], art["sourceSHA"] = "scene", reference, sourceSHA
	art["anchor"] = map[string]any{
		"chapter": sceneSpec["slug"], "scene": sceneSpec["sceneSlug"], "place": sceneSpec["place"],
		"source": "guide-1#2", "quote": "stealing a scroll", "cast": []string{"鸣人"},
	}
	sceneSpec["publishToReader"] = true
	scene, err := json.Marshal(sceneSpec)
	check(err)
	plan.Episodes = []json.RawMessage{scene}
	for i := range plan.People {
		person := &plan.People[i]
		person.Portrait, err = json.Marshal(map[string]any{
			"referenceURL": reference, "sourceSHA": sourceSHA, "brief": person.Name,
		})
		check(err)
	}
	raw, err = json.Marshal(plan)
	check(err)
	check(os.WriteFile(filepath.Join(configDir, "plan.json"), raw, 0600))
	_, err = db.Exec(ctx, sqltest.CreateNarutoEdition)
	check(err)
	check(LoadEpisodePlans(ctx, db))

	var spec episodeSpec
	check(json.Unmarshal(scene, &spec))
	topic := plan.World + "-ep-001"
	var version int64
	check(db.QueryRow(ctx, queries.FindWorldVersion, plan.World).Scan(&version))
	var researchID string
	check(db.QueryRow(ctx, queries.StartResearch, topic, version, 1, 1).Scan(&researchID))
	guide := researchDocument{Episode: 1, ID: "guide-1", URL: spec.Guide, Locator: "episode-1", Fetched: time.Now()}
	official := researchDocument{Episode: 1, ID: "official-1", URL: spec.Official, Locator: "story-1", Fetched: time.Now(),
		Sentences: []string{"第一份测试快照用来验证独立来源和分集编号。", "第二句话用来验证同一段落可以引用两份快照。"}}
	var claims []researchClaim
	for i, beat := range spec.Beats {
		guide.Sentences = append(guide.Sentences, "For test evidence, the story includes "+beat.Needle+".")
		cites := []researchCitation{{ID: guide.ID, Sentence: i + 1}}
		if beat.OfficialSentence > 0 {
			cites = append(cites, researchCitation{ID: official.ID, Sentence: beat.OfficialSentence})
		}
		claims = append(claims, researchClaim{Episode: 1, Kind: beat.Kind, Cites: cites,
			Text: fmt.Sprintf("第%d段测试正文，包含鸣人、伊鲁卡和火影作为验收定位。", i+1)})
	}
	docs := []researchDocument{guide, official}
	for i := range docs {
		docs[i].Text = strings.Join(docs[i].Sentences, "\n")
		docs[i].SHA = digest([]byte(docs[i].Text))[7:]
	}
	_, err = db.Exec(ctx, queries.SaveEvidence, researchID, "fixture", docs)
	check(err)
	_, err = db.Exec(ctx, queries.FinishResearch, researchID, "fixture", claims)
	check(err)
	_, err = db.Exec(ctx, sqltest.PauseBuiltinMedia)
	check(err)
	_, err = db.Exec(ctx, queries.EnqueueEpisodeArt, topic)
	check(err)

	landscape, portrait := fixturePNG(t, 1536, 1024), fixturePNG(t, 1024, 1024)
	var sceneReviews atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/images/edits":
			b := landscape
			if r.FormValue("size") == "1024x1024" {
				b = portrait
			}
			json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]string{"b64_json": base64.StdEncoding.EncodeToString(b)}}})
		case "/v1/responses":
			var review struct {
				Input []struct {
					Content []struct {
						ImageURL string `json:"image_url"`
					}
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&review); err != nil || len(review.Input) != 1 || len(review.Input[0].Content) != 7 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			encoded := strings.TrimPrefix(review.Input[0].Content[6].ImageURL, "data:image/jpeg;base64,")
			raw, err := base64.StdEncoding.DecodeString(encoded)
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
			if err != nil || !(cfg.Width == 358 && cfg.Height == 430 || cfg.Width == 550 && cfg.Height == 581) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if cfg.Width == 550 {
				sceneReviews.Add(1)
			}
			verdict := `{"violations":[],"reason":"本地验图回执","focus":50}`
			json.NewEncoder(w).Encode(map[string]any{"output": []any{map[string]any{"content": []any{map[string]string{"text": verdict}}}}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer provider.Close()

	cmd := exec.CommandContext(ctx, "node", "src/server.ts")
	cmd.Dir = "../../../../agent"
	cmd.Env = append(os.Environ(), "AGENT_PORT=0", "AGENT_HOST=127.0.0.1", "AGENT_DB_PATH="+filepath.Join(t.TempDir(), "agent.sqlite"),
		"MEDIA_AI_MODE=direct", "MEDIA_AI_API_KEY=fixture", "VISION_AI_API_KEY=fixture",
		"MEDIA_AI_BASE_URL="+provider.URL+"/v1", "VISION_AI_BASE_URL="+provider.URL+"/v1")
	logs, err := cmd.StdoutPipe()
	check(err)
	cmd.Stderr = os.Stderr
	check(cmd.Start())
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	listening := make(chan string, 1)
	go func() {
		scan := bufio.NewScanner(logs)
		port := regexp.MustCompile(`Agent listening .*port: ([0-9]+)`)
		for scan.Scan() {
			if match := port.FindStringSubmatch(scan.Text()); match != nil {
				listening <- match[1]
			}
		}
		close(listening)
	}()
	var agentURL string
	select {
	case port := <-listening:
		if port == "" {
			t.Fatal("Agent exited before listening")
		}
		agentURL = "http://127.0.0.1:" + port
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}

	target, err := agentclient.NewTarget(agentclient.Legacy, agentURL, "", nil)
	check(err)
	for {
		check(SyncMedia(ctx, db, target))
		var count int
		check(db.QueryRow(ctx, sqltest.FinishedConfiguredMedia).Scan(&count))
		if count == 5 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	var states []byte
	check(db.QueryRow(ctx, sqltest.ConfiguredMediaStates).Scan(&states))
	t.Logf("Agent/Go shared-volume media receipts: %s", states)
	if sceneReviews.Load() != 3 || strings.Contains(string(states), "failed") || strings.Contains(string(states), "held") {
		t.Fatalf("unexpected candidate result: %s (reviewed %d scene montages)", states, sceneReviews.Load())
	}
	var selection []byte
	var batch, stage, reason string
	var published bool
	check(db.QueryRow(ctx, queries.AcceptanceState, topic).Scan(&selection, &batch, &stage, &reason, &published))
	var input scopeInput
	check(db.QueryRow(ctx, queries.AcceptanceInputs, topic, batch, []string{}, 1, 1).Scan(&selection))
	check(json.Unmarshal(selection, &input))
	candidate := input.Images[0]
	_, _, gap := sceneOriginal(candidate, batch)
	if gap != "" {
		t.Fatal(gap)
	}
	preview, err := os.ReadFile(filepath.Join(dir, candidate.Review.ReviewPreview))
	check(err)
	phone := filepath.Join(dir, candidate.Review.Phone)
	phoneBytes, err := os.ReadFile(phone)
	check(err)
	check(os.WriteFile(phone, preview, 0600))
	if _, _, gap := sceneOriginal(candidate, batch); !strings.Contains(gap, "358 × 225 JPEG") {
		t.Fatalf("accepted swapped review image: %q", gap)
	}
	check(os.WriteFile(phone, phoneBytes, 0600))
	legacy := candidate
	legacy.Review.Desktop, legacy.Review.ReviewPreview = "", ""
	if _, _, gap := sceneOriginal(legacy, batch); gap != "" {
		t.Fatalf("rejected historical receipt: %s", gap)
	}

	check(AcceptPlannedEpisodes(ctx, db))
	var accepted int64
	var picks []scenePick
	if err := db.QueryRow(ctx, sqltest.SceneFixtureAcceptance, topic).Scan(&accepted, &picks); err != nil {
		var gaps []byte
		_ = db.QueryRow(ctx, sqltest.SceneFixtureGaps, topic).Scan(&gaps)
		t.Fatalf("Go did not publish accepted scope: %v\n%s", err, gaps)
	}
	if len(picks) != 1 || picks[0].PhoneSHA != digest(phoneBytes)[7:] {
		t.Fatalf("unexpected published picks: %+v", picks)
	}
	world, err := catalog.World(ctx, db, plan.World)
	check(err)
	if !bytes.Contains(world, []byte(picks[0].Image)) || !bytes.Contains(world, []byte(spec.SceneSlug)) {
		t.Fatal("accepted illustration missing from public read model")
	}
	var bundle []byte
	check(db.QueryRow(ctx, release.ExportRelease, topic, accepted).Scan(&bundle))
	var valid bool
	check(db.QueryRow(ctx, release.ValidateRelease, bundle, plan.World, 1, spec.Slug, spec.SceneSlug, topic).Scan(&valid))
	if !valid {
		t.Fatal("accepted illustration cannot be exported to the reader release")
	}
	if _, err := os.Stat(filepath.Join(archive, strings.TrimSuffix(filepath.Base(picks[0].Image), ".jpg"))); err != nil {
		t.Fatal(err)
	}
}
