package reader

import (
	"anime-agent/api/internal/agentclient"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	catalog "anime-agent/api/internal/handler/knowledge"
	domain "anime-agent/api/internal/service/exploration"
	"anime-agent/api/internal/service/knowledge"
	fixture "anime-agent/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
)

// This opt-in drill exercises the production queue, publisher and reader
// routes against a disposable schema and a local, clearly marked fixture.
func TestCompanionMediaSingleGapDrill(t *testing.T) {
	dir := os.Getenv("COMPANION_MEDIA_DRILL_DIR")
	if dir == "" {
		t.Skip("set COMPANION_MEDIA_DRILL_DIR to run the isolated Node/Go drill")
	}
	a := newExplorationTestAPI(t, true)
	t.Setenv("FOLIO_ANALYTICS_ENV", "test")
	t.Setenv("FOLIO_EXPLORATION_STREAM_ENABLED", "1")
	now := time.Now().UTC()
	const target = "night-courier/unstamped-letter/mailbox"
	const chapter = "night-courier"
	const scene = "unstamped-letter"
	const href = "/work/tidepost/scene/unstamped-letter"
	const quote = "红邮筒里有一封没贴邮票的信。"
	const batch = "m2-isolated-fixture"
	spec := knowledge.CompanionMediaTarget{
		Work: "tidepost", Usage: "scene", Target: target, Chapter: chapter, Scene: scene, Block: "mailbox",
		SourceHref: href, DisplayBasis: "原创作品本地验收夹具", RecipeVersion: "scene-guide-v1",
		Brief: "测试用环境图", ReservedMicros: 5_000_000, Required: true,
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	register := func(s knowledge.CompanionMediaTarget) { must(knowledge.RegisterCompanionMedia(a.ctx, a.db, s)) }
	scan := func(opts knowledge.CompanionScanOptions) []knowledge.CompanionScanResult {
		t.Helper()
		found, err := knowledge.ScanCompanionMedia(a.ctx, a.db, opts)
		must(err)
		return found
	}
	register(spec)
	opts := knowledge.CompanionScanOptions{Work: spec.Work, Target: target, Batch: batch, MaxJobs: 1, MaxMicros: 5_000_000}
	first := scan(opts)
	if len(first) != 1 || first[0].Reason != "selected_approved_gap" || first[0].Slot == 0 {
		t.Fatalf("first scan: %+v", first)
	}
	job := first[0]
	if repeat := scan(opts); len(repeat) != 1 || repeat[0].Reason != "existing" || repeat[0].Slot != job.Slot {
		t.Fatalf("repeated scan: %+v", repeat)
	}
	t.Logf("repeat reused slot=%d", job.Slot)

	program := `
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { companionRenditions } from './apps/agent/src/companion-card-media.ts'
const [slot, dir] = process.argv.slice(1)
const original = await sharp(await readFile('apps/web/public/art/letter.webp')).png().toBuffer()
const sha = createHash('sha256').update(original).digest('hex')
const renditions = await companionRenditions(original, sha, Number(slot), 1, false, 'isolated-fixture-no-provider')
for (const r of renditions) await writeFile(join(dir, r.kind+'.webp'), Buffer.from(r.body,'base64'))
await writeFile(join(dir,'receipt.json'), JSON.stringify({sha,renditions}))
`
	root, err := filepath.Abs("../../../../..")
	must(err)
	cmd := exec.Command("node", "--input-type=module", "-e", program, strconv.Itoa(job.Slot), dir)
	cmd.Dir = root
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("prepare audited renditions: %v: %s", err, output)
	}
	encoded, err := os.ReadFile(filepath.Join(dir, "receipt.json"))
	must(err)
	var assets struct {
		SHA        string
		Renditions []struct {
			Kind          string
			SHA           string
			Width, Height int
		}
	}
	must(json.Unmarshal(encoded, &assets))
	var review map[string]json.RawMessage
	must(json.Unmarshal(encoded, &review))
	review["decision"] = json.RawMessage(`"pass"`)
	review["checks"] = json.RawMessage(`{"identity":true,"scene":true,"anatomy":true,"clean":true,"crop":true}`)
	reply, err := json.Marshal(review)
	must(err)
	review["checks"] = json.RawMessage(`{"identity":true,"scene":true,"anatomy":true,"clean":true,"crop":false}`)
	rejected, err := json.Marshal(review)
	must(err)
	var stages []string
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Step string
			Slot int
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Slot != job.Slot {
			w.WriteHeader(400)
			return
		}
		stages = append(stages, input.Step)
		result := reply
		if input.Step == "generate" {
			result, _ = json.Marshal(map[string]any{"image": "fixture", "sha": assets.SHA,
				"reference_sha": job.RefDigest, "model": knowledge.DefaultCompanionImageModel,
				"receipt": map[string]string{"outcome": "isolated_fixture", "produce_id": "isolated-fixture-no-provider"}})
		} else if len(stages) == 2 {
			result = rejected
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"state": "done", "result": json.RawMessage(result)})
	}))
	defer agent.Close()
	agentTarget, err := agentclient.NewTarget(agentclient.Legacy, agent.URL, "", nil)
	must(err)
	must(knowledge.SyncCompanionMediaSlot(a.ctx, a.db, agentTarget, job.Slot))
	must(knowledge.SyncCompanionMediaSlot(a.ctx, a.db, agentTarget, job.Slot))
	var heldSlot int
	must(a.db.QueryRow(a.ctx, fixture.CompanionDrillRetryReview, job.Slot).Scan(&heldSlot))
	must(knowledge.SyncCompanionMediaSlot(a.ctx, a.db, agentTarget, job.Slot))
	if strings.Join(stages, ",") != "generate,review,review" {
		t.Fatalf("worker stages: %v", stages)
	}
	t.Log("rejected crop rolled back; compliant fixture published with all five checks")
	var assetID string
	for _, art := range assets.Renditions {
		if art.Kind == "desktop" {
			assetID = art.SHA
		}
	}
	request := func(method, path, ua, purpose string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/reader/"+path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+a.token)
		req.Header.Set("X-Reader-ID", a.reader)
		req.Header.Set("User-Agent", ua)
		if purpose != "" {
			req.Header.Set("Sec-Purpose", purpose)
		}
		out := httptest.NewRecorder()
		a.router.ServeHTTP(out, req)
		return out
	}
	variantPath := func(variant string) string { return "companion-art/" + assetID + "/" + variant }
	for _, art := range assets.Renditions {
		out := request("GET", variantPath(art.Kind), "", "", nil)
		sum := sha256.Sum256(out.Body.Bytes())
		if out.Code != 200 || out.Header().Get("Content-Type") != "image/webp" ||
			out.Header().Get("Cache-Control") != "no-store, no-transform" || hex.EncodeToString(sum[:]) != art.SHA {
			t.Fatalf("%s delivery: %d %s", art.Kind, out.Code, out.Header())
		}
		t.Logf("%s %dx%d sha256=%s", art.Kind, art.Width, art.Height, art.SHA)
	}
	session := exploreTestResponse(t, a.request("POST", "tidepost/sessions", exploreInput{ID: eventID(), Chapter: chapter}), 200).SessionID
	id := a.submit(t, session)
	presentation := CompanionPresentation{Media: []ExplorationMedia{
		{ID: "scene-fixture", Kind: "scene", SourceHref: href, Quote: quote, Chapter: chapter, Scene: scene, Block: "mailbox",
			Art: &domain.MediaArt{AssetID: assetID, Image: "/art/companion/" + assetID + ".webp", SourceKind: "ai_guide", Credit: "Fixture"}},
	}}
	a.exec(t, fixture.CompanionDrillTurn, id, presentation)
	assertCounts := func(orders, testExposures, prodExposures int) {
		t.Helper()
		var aOrders, aTest, aProd, withdrawals int
		must(a.db.QueryRow(a.ctx, fixture.CompanionDrillCounts).Scan(&aOrders, &aTest, &aProd, &withdrawals))
		if aOrders != orders || aTest != testExposures || aProd != prodExposures || withdrawals != 0 {
			t.Fatalf("counts orders=%d test=%d production=%d episode withdrawals=%d", aOrders, aTest, aProd, withdrawals)
		}
	}
	event, err := json.Marshal(map[string]any{"asset_id": assetID, "turn_id": id, "consent_since": now})
	must(err)
	for _, sample := range [][2]string{{"Mozilla/5.0 HeadlessChrome", ""}, {"Mozilla/5.0 Safari/605.1.15", "prefetch"}} {
		if response := request("POST", "companion-exposure", sample[0], sample[1], event); response.Code != 204 {
			t.Fatalf("rejected traffic response: %d %s", response.Code, response.Body)
		}
	}
	assertCounts(1, 0, 0)
	runCompanionMediaBrowser(t, a, assetID, dir, quote, href)
	assertCounts(1, 1, 0)
	for range 2 {
		if response := request("POST", "companion-exposure", "Mozilla/5.0 Safari/605.1.15", "", event); response.Code != 204 {
			t.Fatalf("exposure response: %d %s", response.Code, response.Body)
		}
	}
	assertCounts(1, 1, 0)
	for _, env := range []string{"production", "test"} {
		cost, err := knowledge.CompanionMediaCost(a.ctx, a.db, batch, now.Add(-time.Minute), now.Add(time.Minute), env)
		must(err)
		want := 0.0
		if env == "test" {
			want = 1
		}
		if cost["qualified"] != 1.0 || cost["exposed"] != want {
			t.Fatalf("cost for %s: %v", env, cost)
		}
		serialized, err := json.MarshalIndent(cost, "", "  ")
		must(err)
		must(os.WriteFile(filepath.Join(dir, "cost-"+env+".json"), serialized, 0600))
	}
	// Copy/layout changes live on the presentation and have no request identity.
	presentation.Media[0].AfterParagraph = 3
	presentation.Media[0].Caption = "不同的卡片显示文案"
	presentation.Media = append(presentation.Media, ExplorationMedia{ID: "relation-fixture", Kind: "relation",
		Line: "更新展示用的关系句", AfterParagraph: 2})
	a.exec(t, fixture.CompanionDrillPresentation, id, presentation)
	repeat := scan(opts)
	if len(repeat) != 1 || repeat[0].Slot != job.Slot || repeat[0].Reason != "existing" {
		t.Fatalf("presentation-only changes generated a job: %+v", repeat)
	}
	t.Log("display copy/template changed; 0 new generation jobs")
	reference := strings.Repeat("a", 64)
	a.exec(t, fixture.CompanionDrillCatalog, "portrait", "fixture-reference", reference, "", "")
	spec.ReferenceBasis = "只限隔离验收夹具"
	spec.References = []knowledge.CompanionReference{{Usage: "portrait", Target: "fixture-reference", AssetID: reference, PublicSHA: strings.Repeat("b", 64)}}
	register(spec)
	register(knowledge.CompanionMediaTarget{
		Work: "tidepost", Usage: "portrait", Target: "mio", SourceHref: "/work/tidepost/character/mio",
		RecipeVersion: "portrait-guide-v1", DisplayBasis: "仅隔离夹具", Brief: "不需要出图", ReservedMicros: 5_000_000,
	})
	opts.DryRun = true
	opts.Target = ""
	opts.MaxJobs = 2
	opts.MaxMicros *= 2
	changed := scan(opts)
	if len(changed) != 2 || changed[0].Target != target || changed[0].Reason != "selected_reference_changed" ||
		changed[0].RefDigest == job.RefDigest || changed[0].Slot != 0 || changed[1].Reason != "text_sufficient" {
		t.Fatalf("reference-only preview: %+v", changed)
	}
	t.Logf("reference change selected only %s ref_digest=%s; preview created 0 jobs", changed[0].Target, changed[0].RefDigest)
	path := func(suffix string) string {
		return fmt.Sprintf("exploration/tidepost/turns/%s%s?session=%s", id, suffix, session)
	}
	if out := request("GET", path("/events"), "", "", nil); out.Code != 200 || !strings.Contains(out.Body.String(), assetID) {
		t.Fatalf("published durable media: %d %s", out.Code, out.Body)
	}
	must(knowledge.RevokeCompanionMedia(a.ctx, a.db, job.Slot, 1, ""))
	for _, route := range []string{path(""), path("/events")} {
		if out := request("GET", route, "", "", nil); out.Code != 200 || strings.Contains(out.Body.String(), assetID) ||
			!strings.Contains(out.Body.String(), quote) {
			t.Fatalf("revoked replay %s: %d %s", route, out.Code, out.Body)
		}
	}
	if out := request("GET", variantPath("phone"), "", "", nil); out.Code != 404 {
		t.Fatalf("revoked image returned %d", out.Code)
	}
	// Replay the pointer update with a qualified predecessor in the catalog.
	predecessor := strings.Repeat("c", 64)
	a.exec(t, fixture.CompanionDrillCatalog, "scene", target, predecessor, chapter, scene)
	a.exec(t, fixture.CompanionDrillReinstateFixturePointer, job.Slot)
	must(knowledge.RevokeCompanionMedia(a.ctx, a.db, 0, 0, assetID))
	var restored string
	must(a.db.QueryRow(a.ctx, fixture.CompanionDrillActiveAsset, job.Slot).Scan(&restored))
	if restored != predecessor {
		t.Fatalf("active digest after restoration: %s", restored)
	}
	if out := request("GET", path("/events"), "", "", nil); !strings.Contains(out.Body.String(), predecessor) ||
		strings.Contains(out.Body.String(), assetID) {
		t.Fatalf("restored replay %d %s", out.Code, out.Body)
	}
	assertCounts(1, 1, 0)
	t.Log("replay falls back to quote or previous asset; withdrawn image 404; test exposure=1; production exposure=0; episode withdrawals=0")
}

func runCompanionMediaBrowser(t *testing.T, a explorationTestAPI, assetID, dir, quote, href string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(a.ctx, 75*time.Second)
	deliver := make(chan struct{}, 1)
	publish := make(chan struct{}, 1)
	runtime := NewExplorationRuntime(a.db, 1, exploreTestExecutor(func(ctx context.Context, turn *TurnExecution) (TurnResult, error) {
		if err := turn.Stage("compose"); err != nil {
			return TurnResult{}, err
		}
		select {
		case <-deliver:
		case <-ctx.Done():
			return TurnResult{}, ctx.Err()
		}
		turn.EmitPreview(quote, 0)
		select {
		case <-publish:
		case <-ctx.Done():
			return TurnResult{}, ctx.Err()
		}
		tool, err := turn.BeginTool("get_context", "红邮筒")
		if err != nil {
			return TurnResult{}, err
		}
		card := domain.Card{ID: "mailbox", Kind: "scene", Title: "红邮筒", Text: quote, Href: href}
		cards := []domain.Card{card}
		if err := turn.EndTool(tool.ID, cards, "", "", nil); err != nil {
			return TurnResult{}, err
		}
		p := &CompanionPresentation{Bindings: []AnswerBinding{{Paragraph: 1, CardIDs: []string{card.ID}}}}
		if err := turn.Publish(quote, cards, p); err != nil {
			return TurnResult{}, err
		}
		p.Media = []ExplorationMedia{{
			ID: "scene-fixture", Kind: "scene", AfterParagraph: 1, CardIDs: []string{card.ID}, SourceHref: href,
			Quote: quote, Chapter: "night-courier", Scene: "unstamped-letter", Block: "mailbox",
			Art: &domain.MediaArt{AssetID: assetID, Image: "/art/companion/" + assetID + ".webp", SourceKind: "ai_guide", Credit: "Fixture"},
		}}
		if err := turn.PublishMedia(quote, cards, p); err != nil {
			return TurnResult{}, err
		}
		return TurnResult{Outcome: "local_answer", AnswerStatus: "full"}, nil
	}))
	done := make(chan struct{})
	go func() { defer close(done); runtime.Run(ctx) }()
	defer func() { cancel(); <-done }()
	router := gin.New()
	Routes(router, a.db, runtime)
	catalog.Routes(router, a.db)
	router.POST("/fixture-deliver", func(c *gin.Context) {
		deliver <- struct{}{}
		c.Status(http.StatusNoContent)
	})
	router.POST("/fixture-publish", func(c *gin.Context) {
		publish <- struct{}{}
		c.Status(http.StatusNoContent)
	})
	api := httptest.NewServer(router)
	defer api.Close()
	browser := exec.CommandContext(ctx, "node", "../../../../web/test/companion-media-browser.mjs")
	browser.Env = append(os.Environ(), "KNOWLEDGE_API_URL="+api.URL, "FOLIO_TEST_READER_TOKEN="+a.token,
		"FOLIO_TEST_ASSET="+assetID, "VITE_FOLIO_ANALYTICS=1", "COMPANION_MEDIA_DRILL_DIR="+dir)
	output, err := browser.CombinedOutput()
	if err != nil {
		t.Fatalf("H5 browser: %v\n%s", err, output)
	}
	t.Logf("H5 browser: %s", output)
}
