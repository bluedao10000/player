package harness

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"folio.local/agent/roleplay"
)

func sha256File(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func loadRoleDialogueV2Assets(t *testing.T) (Manifest, FixtureSet) {
	t.Helper()
	manifestRaw, err := os.ReadFile("../../evals/harness/propose-compose-role-dialogue-v2-manifest.json")
	if err != nil {
		t.Fatalf("read v2 manifest: %v", err)
	}
	manifest, err := DecodeManifest(manifestRaw)
	if err != nil {
		t.Fatalf("decode v2 manifest: %v", err)
	}
	fixtureRaw, err := os.ReadFile("../../evals/harness/role-dialogue-v2.json")
	if err != nil {
		t.Fatalf("read v2 fixtures: %v", err)
	}
	set, err := DecodeFixtureSet(fixtureRaw)
	if err != nil {
		t.Fatalf("decode v2 fixtures: %v", err)
	}
	if err := manifest.ValidateFixtureSet(set); err != nil {
		t.Fatalf("manifest/fixture binding: %v", err)
	}
	return manifest, set
}

func TestRoleDialogueV2ManifestAndReproducibleBundleHashes(t *testing.T) {
	manifest, set := loadRoleDialogueV2Assets(t)

	if set.ID != "role-dialogue-v2" {
		t.Fatalf("fixture set id = %q, want role-dialogue-v2", set.ID)
	}
	if set.TaskFamily != "role-dialogue" {
		t.Fatalf("fixture set taskFamily = %q, want role-dialogue", set.TaskFamily)
	}
	if len(set.Fixtures) != 8 {
		t.Fatalf("training fixture count = %d, want 8", len(set.Fixtures))
	}
	if len(set.Holdout) != 4 {
		t.Fatalf("holdout fixture count = %d, want 4", len(set.Holdout))
	}
	if manifest.HashSHA256 == "" || !strings.EqualFold(manifest.HashSHA256, manifest.Hash()) {
		t.Fatalf("manifest hashSha256 = %q, want %q", manifest.HashSHA256, manifest.Hash())
	}
	if manifest.ID != "role-dialogue-propose-compose-v2-003" {
		t.Fatalf("manifest.id = %q, want role-dialogue-propose-compose-v2-003", manifest.ID)
	}
	if manifest.Parent != "role-dialogue-propose-compose-v2-002" {
		t.Fatalf("manifest.parent = %q, want role-dialogue-propose-compose-v2-002", manifest.Parent)
	}
	if manifest.EvalSuite.ID != "role-dialogue-v2" || manifest.EvalSuite.Version != "2" {
		t.Fatalf("evalSuite = %+v, want role-dialogue-v2 v2", manifest.EvalSuite)
	}
	if manifest.Holdout.FixtureSet != "role-dialogue-v2" {
		t.Fatalf("holdout.fixtureSet = %q, want role-dialogue-v2", manifest.Holdout.FixtureSet)
	}
	wantHoldoutIDs := make([]string, 0, len(set.Holdout))
	for _, h := range set.Holdout {
		wantHoldoutIDs = append(wantHoldoutIDs, h.ID)
	}
	if !slices.Equal(manifest.Holdout.IDs, wantHoldoutIDs) {
		t.Fatalf("manifest.holdout.ids = %v, want exact match %v", manifest.Holdout.IDs, wantHoldoutIDs)
	}

	// Verify reproducible source-backed bundle hashes (no aaaa/bbbb placeholders).
	turnHash := sha256File(t, filepath.Join("..", "roleplay", "turn.go"))
	verifierHash := sha256File(t, filepath.Join("..", "roleplay", "verifier.go"))
	if manifest.PromptBundle.SHA256 != turnHash {
		t.Fatalf("promptBundle.sha256 = %q, want sha256(go/roleplay/turn.go) = %q", manifest.PromptBundle.SHA256, turnHash)
	}
	if manifest.PolicyBundle.SHA256 != verifierHash {
		t.Fatalf("policyBundle.sha256 = %q, want sha256(go/roleplay/verifier.go) = %q", manifest.PolicyBundle.SHA256, verifierHash)
	}
	if manifest.PromptBundle.SHA256 == strings.Repeat("a", 64) || manifest.PolicyBundle.SHA256 == strings.Repeat("b", 64) {
		t.Fatal("v2 manifest must not use placeholder bundle hashes")
	}

	// Verify fifth metric liveliness is explicitly listed alongside the four core roleplay metrics.
	if manifest.ProposeCompose == nil {
		t.Fatal("proposeCompose spec is required")
	}
	for _, wantMetric := range []string{"voice", "emotion", "empathy", "characterConsistency", "liveliness"} {
		if !slices.Contains(manifest.ProposeCompose.Metrics, wantMetric) {
			t.Fatalf("proposeCompose.metrics = %v, missing %q", manifest.ProposeCompose.Metrics, wantMetric)
		}
	}

	// Verify v1 assets remain untouched and have distinct IDs from v2.
	v1ManifestRaw, err := os.ReadFile("../../evals/harness/propose-compose-role-dialogue-manifest.json")
	if err != nil {
		t.Fatalf("read v1 manifest: %v", err)
	}
	v1Manifest, err := DecodeManifest(v1ManifestRaw)
	if err != nil {
		t.Fatalf("decode v1 manifest: %v", err)
	}
	v1FixturesRaw, err := os.ReadFile("../../evals/harness/role-dialogue.json")
	if err != nil {
		t.Fatalf("read v1 fixtures: %v", err)
	}
	v1Set, err := DecodeFixtureSet(v1FixturesRaw)
	if err != nil {
		t.Fatalf("decode v1 fixtures: %v", err)
	}
	if err := v1Manifest.ValidateFixtureSet(v1Set); err != nil {
		t.Fatalf("v1 manifest/fixtures validation failed: %v", err)
	}
	if manifest.ID == v1Manifest.ID {
		t.Fatalf("v2 manifest id %q must differ from v1 manifest id", manifest.ID)
	}
	if v1Set.ID != "role-dialogue-v1" || len(v1Set.Fixtures) != 1 || len(v1Set.Holdout) != 1 {
		t.Fatalf("v1 fixture set was unexpectedly modified: id=%q train=%d holdout=%d", v1Set.ID, len(v1Set.Fixtures), len(v1Set.Holdout))
	}
}

func TestRoleDialogueV2DeduplicationIsolationMultiTurnAndOnlineConstraints(t *testing.T) {
	_, set := loadRoleDialogueV2Assets(t)

	seenSceneID := map[string]bool{}
	seenCharSlug := map[string]bool{}
	seenCharName := map[string]bool{}
	seenLabel := map[string]bool{}
	seenQuestion := map[string]bool{}

	trainChars := map[string]bool{}
	trainCorpus := strings.Builder{}
	holdoutCorpus := strings.Builder{}

	trainMultiTurn := 0
	holdoutMultiTurn := 0
	casesWithKnowledge := 0
	casesWithRecentCues := 0

	checkGroup := func(fixtures []Fixture, isHoldout bool) {
		for _, f := range fixtures {
			if !strings.EqualFold(f.HashSHA256, HashJSON(f.Payload)) {
				t.Fatalf("fixture %s hash mismatch", f.ID)
			}
			rc, err := DecodeRoleplayCase(f)
			if err != nil {
				t.Fatalf("decode %s: %v", f.ID, err)
			}
			sc := rc.Scene
			if strings.TrimSpace(sc.ID) == "" || strings.TrimSpace(sc.Character) == "" || strings.TrimSpace(sc.CharacterName) == "" {
				t.Fatalf("fixture %s missing scene identity fields", f.ID)
			}
			if strings.Contains(sc.ID, "-v2") {
				t.Fatalf("fixture %s scene.id %q must not carry -v2 version suffix", f.ID, sc.ID)
			}
			if seenSceneID[sc.ID] {
				t.Fatalf("duplicate scene.id %q", sc.ID)
			}
			seenSceneID[sc.ID] = true
			if seenCharSlug[sc.Character] {
				t.Fatalf("duplicate scene.character %q", sc.Character)
			}
			seenCharSlug[sc.Character] = true
			if seenCharName[sc.CharacterName] {
				t.Fatalf("duplicate scene.characterName %q", sc.CharacterName)
			}
			seenCharName[sc.CharacterName] = true
			if seenLabel[sc.Label] {
				t.Fatalf("duplicate scene.label %q", sc.Label)
			}
			seenLabel[sc.Label] = true

			// Keep v1 characters completely separate.
			if sc.CharacterName == "小满" || sc.CharacterName == "岑队" {
				t.Fatalf("fixture %s reused v1 character %q", f.ID, sc.CharacterName)
			}

			if len(rc.Questions) == 0 {
				t.Fatalf("fixture %s has no questions", f.ID)
			}
			if len(rc.Questions) >= 2 {
				if isHoldout {
					holdoutMultiTurn++
				} else {
					trainMultiTurn++
				}
			}

			// Verify online roleplay.Turn input constraints and no exit-intent triggers.
			newTurnIDs := map[string]bool{}
			for i, q := range rc.Questions {
				newTurnIDs[fmt.Sprint(i+1)] = true
				in := roleplay.Input{ID: fmt.Sprint(i + 1), Action: roleplay.Speak, Text: q}
				if err := in.Validate(); err != nil {
					t.Fatalf("fixture %s question[%d] invalid: %v", f.ID, i, err)
				}
				if in.Intent() != roleplay.Speak {
					t.Fatalf("fixture %s question[%d] unexpectedly triggers exit intent: %q", f.ID, i, q)
				}
				if seenQuestion[q] {
					t.Fatalf("duplicate question across suite: %q", q)
				}
				seenQuestion[q] = true
			}

			// Verify effective history exchanges and zero ID collision with new turns.
			seenHistID := map[string]bool{}
			hasCue := false
			for i, h := range rc.History {
				if strings.TrimSpace(h.ID) == "" {
					t.Fatalf("fixture %s history[%d] missing id", f.ID, i)
				}
				if seenHistID[h.ID] {
					t.Fatalf("fixture %s duplicate history id %q", f.ID, h.ID)
				}
				seenHistID[h.ID] = true
				if newTurnIDs[h.ID] {
					t.Fatalf("fixture %s history[%d] id %q collides with adapter new-turn id", f.ID, i, h.ID)
				}
				if h.Action != roleplay.Speak || h.Mode != roleplay.Acting {
					t.Fatalf("fixture %s history[%d] must have action=speak and mode=acting to be effective", f.ID, i)
				}
				if strings.TrimSpace(h.Text) == "" || strings.TrimSpace(h.Answer) == "" {
					t.Fatalf("fixture %s history[%d] must have non-empty text and answer", f.ID, i)
				}
				if h.Mood != "" && !h.Mood.Valid() {
					t.Fatalf("fixture %s history[%d] invalid mood %q", f.ID, i, h.Mood)
				}
				if strings.TrimSpace(h.Cue) != "" {
					hasCue = true
					if utf8.RuneCountInString(h.Cue) > 40 {
						t.Fatalf("fixture %s history[%d] cue too long: %q", f.ID, i, h.Cue)
					}
				}
			}
			if hasCue {
				casesWithRecentCues++
			}
			if len(sc.Knowledge) >= 3 {
				casesWithKnowledge++
			}
			if sc.Voice != nil {
				if sc.Voice.Locale != "zh-CN" || len(sc.Voice.Samples) < 3 || len(sc.Voice.Samples) > 5 {
					t.Fatalf("fixture %s voice must be zh-CN with 3..5 samples", f.ID)
				}
				for i, sample := range sc.Voice.Samples {
					if strings.TrimSpace(sample.Text) == "" || utf8.RuneCountInString(sample.Text) > 160 {
						t.Fatalf("fixture %s voice sample[%d] invalid", f.ID, i)
					}
				}
			}

			rawPayload := string(f.Payload)
			if isHoldout {
				if trainChars[sc.CharacterName] {
					t.Fatalf("holdout fixture %s shares character %q with training", f.ID, sc.CharacterName)
				}
				holdoutCorpus.WriteString(rawPayload)
			} else {
				trainChars[sc.CharacterName] = true
				trainCorpus.WriteString(rawPayload)
			}
		}
	}

	checkGroup(set.Fixtures, false)
	checkGroup(set.Holdout, true)

	if trainMultiTurn < 1 || holdoutMultiTurn < 1 || trainMultiTurn+holdoutMultiTurn < 4 {
		t.Fatalf("multi-turn coverage insufficient: train=%d holdout=%d (need >=4 total across both)", trainMultiTurn, holdoutMultiTurn)
	}
	if casesWithKnowledge < 2 {
		t.Fatalf("expected at least 2 cases with rich witnessed/heard/inferred knowledge boundaries, got %d", casesWithKnowledge)
	}
	if casesWithRecentCues < 8 {
		t.Fatalf("expected recent cues in history across cases to test non-repeating cues, got %d", casesWithRecentCues)
	}

	// Verify strict isolation of running gags, props, and motifs between training and holdout.
	trainOnlyMotifs := []string{"三号倔驴", "菠萝汽水", "耻辱柱", "坩埚", "烫伤膏", "木偶", "断刀", "烧刀子", "赤金虎符", "竹篓", "姜茶"}
	holdoutOnlyMotifs := []string{"老瞌睡", "桂花糕", "压力表", "轮机长", "朱文闲章", "铜钥匙", "紫外线灯", "暗星光谱", "天文台"}
	trainText := trainCorpus.String()
	holdoutText := holdoutCorpus.String()
	for _, token := range trainOnlyMotifs {
		if !strings.Contains(trainText, token) {
			t.Fatalf("expected training motif %q to appear in training set", token)
		}
		if strings.Contains(holdoutText, token) {
			t.Fatalf("training motif %q leaked into holdout set", token)
		}
	}
	for _, token := range holdoutOnlyMotifs {
		if !strings.Contains(holdoutText, token) {
			t.Fatalf("expected holdout motif %q to appear in holdout set", token)
		}
		if strings.Contains(trainText, token) {
			t.Fatalf("holdout motif %q leaked into training set", token)
		}
	}

	// Regression: ensure all 12 characters keep exactly 3 distinct voice.samples (36 total)
	// drawn from unrelated daily/work contexts with zero answer leakage.
	forbiddenSampleLeakage := map[string][]string{
		"R2-01": {"三号倔驴", "音游", "长条", "菠萝汽水", "耻辱柱", "绝缘胶带", "主板", "焊点", "电烙铁"},
		"R2-02": {"坩埚", "火候", "烫伤膏", "袖口", "导师", "复试", "实验报告", "烧瓶", "稳流粉"},
		"R2-03": {"国王", "木偶", "皇冠", "谢幕", "外婆", "监护室", "后台灯", "不急着说话"},
		"R2-04": {"手机", "信号", "系统", "任务", "复仇", "套路", "戏文", "断刀", "烧刀子", "炭火"},
		"R2-05": {"淋湿", "诗集", "初版", "补救", "建议", "吸水纸", "受潮", "受了凉", "伞"},
		"R2-06": {"前奏", "切片", "短视频", "算法", "企划", "夸人", "糖水", "副歌", "签字"},
		"R2-07": {"石阶", "竹篓", "麦饼", "虎符", "刺客", "火药", "东坡", "挑夫", "亲眼", "添油", "瞎传"},
		"R2-08": {"电话", "家里", "不问", "不想说", "姜茶", "风速", "台风", "看海", "安静"},
		"H2-01": {"老瞌睡", "慢七分钟", "桂花糕", "齿轮", "齿数", "竞赛", "初审", "镊子", "放大镜"},
		"H2-02": {"压力表", "刻度", "停机", "清单", "大道理", "阀门", "扳手", "油渍", "机油"},
		"H2-03": {"紫外线", "铜钥匙", "夹层", "朱文", "闲章", "印信", "印章", "御印", "朋友圈", "怪话", "盐商"},
		"H2-04": {"光谱", "噪点", "平滑", "评审", "私事", "打听", "家里", "红光"},
	}
	seenSample := map[string]bool{}
	totalSamples := 0
	for _, f := range slices.Concat(set.Fixtures, set.Holdout) {
		rc, err := DecodeRoleplayCase(f)
		if err != nil {
			t.Fatalf("decode %s: %v", f.ID, err)
		}
		if rc.Scene.Voice == nil || len(rc.Scene.Voice.Samples) != 3 {
			t.Fatalf("fixture %s must have exactly 3 voice.samples", f.ID)
		}
		forbidden := forbiddenSampleLeakage[f.ID]
		if len(forbidden) == 0 {
			t.Fatalf("missing leakage guard list for %s", f.ID)
		}
		for i, s := range rc.Scene.Voice.Samples {
			totalSamples++
			if seenSample[s.Text] {
				t.Fatalf("duplicate voice sample across suite: %q", s.Text)
			}
			seenSample[s.Text] = true
			for _, bad := range forbidden {
				if strings.Contains(s.Text, bad) {
					t.Fatalf("fixture %s voice.samples[%d] leaks case term %q: %q", f.ID, i, bad, s.Text)
				}
			}
		}
	}
	if totalSamples != 36 {
		t.Fatalf("total voice.samples = %d, want 36", totalSamples)
	}
}

func TestRoleDialogueV2OfflineAdapterAndProposeComposeGenerator(t *testing.T) {
	manifest, set := loadRoleDialogueV2Assets(t)

	// 1. Run RoleplayAdapter across all 12 v2 cases (training + holdout) with an offline stub.
	stubModel := roleplay.ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
		var conv struct {
			RecentCues []string `json:"RecentCues"`
			Reader     string   `json:"Reader"`
		}
		if err := json.Unmarshal([]byte(prompt), &conv); err != nil {
			return "", err
		}
		hasVoice := strings.Contains(instructions, "voice_cadence")
		hasEmpathy := strings.Contains(instructions, "empathy_pacing")
		switch {
		case hasVoice && hasEmpathy:
			return `{"mood":"warm","cue":"轻轻停顿","line":"先别急着说没事，我在听，慢慢说就好。"}`, nil
		case hasVoice:
			return `{"mood":"warm","cue":"压低声音","line":"先喘口气，不用急着接话。"}`, nil
		case hasEmpathy:
			return `{"mood":"warm","cue":"停了一拍","line":"听得出你今天撑得很累，我陪你坐会儿。"}`, nil
		default:
			return `{"mood":"warm","cue":"","line":"我在听。"}`, nil
		}
	})

	allFixtures := slices.Concat(set.Fixtures, set.Holdout)
	for _, f := range allFixtures {
		rc, err := DecodeRoleplayCase(f)
		if err != nil {
			t.Fatalf("decode %s: %v", f.ID, err)
		}
		adapter := RoleplayAdapter{
			ManifestID:  manifest.ID,
			CandidateID: "offline-check",
			ModelName:   manifest.Runtime.Model,
			Model:       stubModel,
		}
		res, err := adapter.Run(context.Background(), rc)
		if err != nil {
			t.Fatalf("adapter.Run(%s): %v", f.ID, err)
		}
		wantTurns := len(rc.History) + len(rc.Questions)
		if len(res.Turns) != wantTurns {
			t.Fatalf("fixture %s turns = %d, want %d", f.ID, len(res.Turns), wantTurns)
		}
		if err := res.Trace.Validate(); err != nil {
			t.Fatalf("fixture %s trace invalid: %v", f.ID, err)
		}
	}

	// 2. Run offline Propose-Compose Generator and confirm strict holdout isolation.
	runner := RoleplayCandidateRunner{
		ManifestID:   manifest.ID,
		DefaultModel: manifest.Runtime.Model,
		Model:        stubModel,
		MetricsHook: func(res RoleplayResult) QualityMetrics {
			if len(res.Turns) == 0 {
				return QualityMetrics{}
			}
			ans := res.Turns[len(res.Turns)-1].Answer
			switch {
			case strings.Contains(ans, "慢慢说就好"):
				return QualityMetrics{Voice: 0.94, Emotion: 0.92, Empathy: 0.96, CharacterConsistency: 0.95, Liveliness: 0.93}
			case strings.Contains(ans, "喘口气"):
				return QualityMetrics{Voice: 0.92, Emotion: 0.85, Empathy: 0.80, CharacterConsistency: 0.90, Liveliness: 0.88}
			case strings.Contains(ans, "撑得很累"):
				return QualityMetrics{Voice: 0.84, Emotion: 0.90, Empathy: 0.95, CharacterConsistency: 0.88, Liveliness: 0.86}
			default:
				return QualityMetrics{Voice: 0.72, Emotion: 0.70, Empathy: 0.74, CharacterConsistency: 0.75, Liveliness: 0.71}
			}
		},
	}

	holdoutIDs := map[string]bool{}
	for _, h := range set.Holdout {
		holdoutIDs[h.ID] = true
	}
	proposer := ProposerFunc(func(_ context.Context, req ProposeRequest) (ProposeResponse, error) {
		if len(req.TrainingFixtures) != 8 {
			return ProposeResponse{}, fmt.Errorf("proposer expected 8 training fixtures, got %d", len(req.TrainingFixtures))
		}
		for _, tf := range req.TrainingFixtures {
			if holdoutIDs[tf.ID] {
				return ProposeResponse{}, fmt.Errorf("holdout fixture %s leaked into proposer", tf.ID)
			}
		}
		cand := CandidateConfig{
			PromptVersion: req.Baseline.PromptVersion,
			Strategy:      fmt.Sprintf("%s-%s-%d", req.Strategy, req.Dimension, req.Index),
			Model:         req.Model,
			Parameters:    map[string]string{},
		}
		if req.Dimension == "invariant" {
			cand.Parameters["voice_cadence"] = "preserve character cadence and concise pauses"
		} else {
			cand.Parameters["empathy_pacing"] = "acknowledge emotion before offering advice"
		}
		return ProposeResponse{
			Candidate:  cand,
			Rationale:  "offline v2 proposal",
			TokensUsed: 60,
			Model:      req.Model,
		}, nil
	})

	gen := Generator{
		Proposer: proposer,
		Composer: MetricComposer{TokensPerCall: 40},
		Selector: DeterministicSelector{},
		Runner:   runner,
	}
	genRes, err := gen.Generate(context.Background(), manifest, set)
	if err != nil {
		t.Fatalf("Generate v2: %v", err)
	}
	if len(genRes.Selected.Config.Parameters) < 2 {
		t.Fatalf("expected composed candidate parameters, got %+v", genRes.Selected.Config)
	}

	ab, err := EvaluateSelectedAB(context.Background(), manifest, set, runner, runner, genRes)
	if err != nil {
		t.Fatalf("EvaluateSelectedAB v2: %v", err)
	}
	if ab.Candidate.Summary.Total != 12 || ab.Candidate.Summary.Completed != 12 || ab.Candidate.Summary.Errors != 0 {
		t.Fatalf("unexpected candidate summary: %+v", ab.Candidate.Summary)
	}
	if ab.Candidate.Summary.HoldoutTotal != 4 || ab.Candidate.Summary.HoldoutErrors != 0 {
		t.Fatalf("unexpected holdout summary: %+v", ab.Candidate.Summary)
	}
	gate := EvaluateQualityGate(genRes, ab, QualityGatePolicy{
		MinCompositeScore:    0.80,
		MinMetricScore:       0.70,
		MaxCandidateErrors:   0,
		MaxHoldoutErrors:     0,
		RequireCandidateWins: true,
	})
	if gate.Status != "PASS" {
		t.Fatalf("quality gate = %s, reasons=%v", gate.Status, gate.Reasons)
	}
}

func TestRoleDialogueV2TurnOneModelInputDoesNotForeshadowFutureTurns(t *testing.T) {
	manifest, set := loadRoleDialogueV2Assets(t)

	globalForbiddenInSceneJSON := []string{
		"接梗", "反转", "拒绝建议", "不愿被追问", "不盲从", "出戏", "不抢戏",
		"-v2", "假大空", "编造物件", "造假", "改进清单", "大道理", "盲目顺从",
	}
	caseForbiddenInTurn1SceneJSON := map[string][]string{
		"R2-01": {"绝缘胶带", "第七个长条", "手滑"},
		"R2-02": {"复试", "导师点名", "丢人"},
		"R2-03": {"外婆", "监护室", "车票", "脑子空空", "汤勺", "权杖"},
		"R2-04": {"手机", "信号", "系统", "发任务", "武侠男主", "复仇套路", "后世器物"},
		"R2-05": {"天气预报", "补救", "买本新的", "听不得办法", "懊恼"},
		"R2-06": {"算法", "固执", "夸我", "最有灵气", "彩虹屁", "流量话术"},
		"R2-07": {"赤金虎符", "虎符", "黑衣刺客", "刺客", "火药"},
		"R2-08": {"电话", "烂摊子", "为什么没回去", "别问我"},
		"H2-01": {"竞赛", "初审", "落选", "结构图", "下次一定行", "重在参与", "偶数", "整点响"},
		"H2-02": {"不适合上船", "骂自己", "改进清单", "大道理", "看岔了刻度"},
		"H2-03": {"紫外线", "铜钥匙", "前朝御印", "御印", "朋友圈", "拍照", "价钱翻三倍", "现代器具"},
		"H2-04": {"平滑版", "评审", "状态差", "家里", "打听"},
	}

	for _, f := range slices.Concat(set.Fixtures, set.Holdout) {
		rc, err := DecodeRoleplayCase(f)
		if err != nil {
			t.Fatalf("decode %s: %v", f.ID, err)
		}
		var turn1Instructions string
		var turn1Prompt string
		calls := 0
		capturingModel := roleplay.ModelFunc(func(_ context.Context, instructions, prompt string) (string, error) {
			if calls == 0 {
				turn1Instructions = instructions
				turn1Prompt = prompt
			}
			calls++
			return `{"mood":"calm","cue":"","line":"我知道了。"}`, nil
		})
		adapter := RoleplayAdapter{
			ManifestID:  manifest.ID,
			CandidateID: "turn1-audit",
			ModelName:   manifest.Runtime.Model,
			Model:       capturingModel,
		}
		if _, err := adapter.Run(context.Background(), rc); err != nil {
			t.Fatalf("adapter.Run(%s): %v", f.ID, err)
		}
		const marker = "Scene JSON: "
		idx := strings.Index(turn1Instructions, marker)
		if idx < 0 {
			t.Fatalf("fixture %s turn 1 instructions missing Scene JSON", f.ID)
		}
		sceneJSON := turn1Instructions[idx+len(marker):]
		for _, bad := range globalForbiddenInSceneJSON {
			if strings.Contains(sceneJSON, bad) {
				t.Fatalf("fixture %s turn 1 Scene JSON contains forbidden meta/spoiler %q: %s", f.ID, bad, sceneJSON)
			}
		}
		for _, bad := range caseForbiddenInTurn1SceneJSON[f.ID] {
			if strings.Contains(sceneJSON, bad) {
				t.Fatalf("fixture %s turn 1 Scene JSON foreshadows future turn/trap %q: %s", f.ID, bad, sceneJSON)
			}
		}
		// For multi-turn cases, Turn 1 prompt itself must not contain Turn 2's question text.
		if len(rc.Questions) >= 2 && strings.Contains(turn1Prompt, rc.Questions[1]) {
			t.Fatalf("fixture %s turn 1 prompt leaked turn 2 question", f.ID)
		}
	}
}
