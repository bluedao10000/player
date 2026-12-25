package harness

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoadStagingGatewayConfigFromEnvFailClosed(t *testing.T) {
	makeEnv := func(kv map[string]string) func(string) string {
		return func(k string) string { return kv[k] }
	}

	// Empty env must fail closed.
	if _, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{})); err == nil {
		t.Fatal("expected empty staging env to fail closed")
	}

	// Missing API key must fail closed.
	if _, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{
		"FOLIO_HARNESS_STAGING_BASE_URL": "https://gateway.example.test/v1",
		"FOLIO_HARNESS_STAGING_MODEL":    "staging/model-a",
	})); err == nil {
		t.Fatal("expected missing API key to fail closed")
	}

	// Non-loopback http must fail closed.
	if _, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{
		"FOLIO_HARNESS_STAGING_BASE_URL": "http://gateway.example.test/v1",
		"FOLIO_HARNESS_STAGING_API_KEY":  "sk-staging-secret-123456",
		"FOLIO_HARNESS_STAGING_MODEL":    "staging/model-a",
	})); err == nil {
		t.Fatal("expected non-loopback http base URL to fail closed")
	}

	// Invalid timeout must fail closed.
	if _, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{
		"FOLIO_HARNESS_STAGING_BASE_URL":        "https://gateway.example.test/v1",
		"FOLIO_HARNESS_STAGING_API_KEY":         "sk-staging-secret-123456",
		"FOLIO_HARNESS_STAGING_MODEL":           "staging/model-a",
		"FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS": "0",
	})); err == nil {
		t.Fatal("expected zero timeout to fail closed")
	}

	// Only explicitly staging-scoped Magpie variables are accepted. Generic
	// production variables must not be read by the staging command.
	if _, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{
		"MAGPIE_BASE_URL":      "http://127.0.0.1:8080/v1",
		"MAGPIE_API_KEY":       "sk-production-secret-987654321",
		"MAGPIE_CONTENT_MODEL": "production/text",
	})); err == nil {
		t.Fatal("expected generic MAGPIE env to fail closed")
	}

	// Valid staging-scoped Magpie variables succeed and omit API key from JSON.
	cfg, err := LoadStagingGatewayConfigFromEnv(makeEnv(map[string]string{
		"MAGPIE_STAGING_BASE_URL": "http://127.0.0.1:8080/v1",
		"MAGPIE_STAGING_API_KEY":  "sk-magpie-secret-987654321",
		"MAGPIE_STAGING_MODEL":    "codex/staging-text",
	}))
	if err != nil {
		t.Fatalf("expected valid MAGPIE env, got %v", err)
	}
	if cfg.Model != "codex/staging-text" || cfg.Timeout != defaultStagingTimeout {
		t.Fatalf("unexpected config: %+v", cfg)
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "sk-magpie-secret-987654321") {
		t.Fatalf("gateway config JSON leaked API key: %s", string(raw))
	}
}

func TestHTTPStagingProviderOpenAIAndMagpieAndNoSecretLeak(t *testing.T) {
	apiKey := "sk-live-staging-secret-abcdef123456"

	t.Run("chat completions JSON and SSE stream measure TTFT and total latency", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/chat/completions" {
				http.NotFound(w, r)
				return
			}
			if r.Header.Get("Authorization") != "Bearer "+apiKey {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			var body struct {
				Model  string `json:"model"`
				Stream bool   `json:"stream"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Stream {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				time.Sleep(15 * time.Millisecond)
				fmt.Fprint(w, "data: {\"id\":\"chat-1\",\"model\":\"staging/m1\",\"choices\":[{\"delta\":{\"content\":\"第一段\"}}]}\n\n")
				if flusher != nil {
					flusher.Flush()
				}
				time.Sleep(20 * time.Millisecond)
				fmt.Fprint(w, "data: {\"id\":\"chat-1\",\"model\":\"staging/m1\",\"choices\":[{\"delta\":{\"content\":\"结论。〔c1〕\"}}]}\n\n")
				fmt.Fprint(w, "data: [DONE]\n\n")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"id":"chat-2","model":"staging/m1","choices":[{"message":{"content":"{\"mood\":\"warm\",\"cue\":\"\",\"line\":\"我在听。\"}"}}],"usage":{"prompt_tokens":10,"completion_tokens":8}}`))
		}))
		defer srv.Close()

		provider, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL:  srv.URL + "/v1",
			APIKey:   apiKey,
			Model:    "staging/m1",
			Timeout:  5 * time.Second,
			APIStyle: "chat_completions",
		})
		if err != nil {
			t.Fatal(err)
		}

		// Streaming call
		var deltas []string
		streamResp, err := provider.Complete(context.Background(), StagingCompletionRequest{
			Model:  "staging/m1",
			System: "sys",
			Input:  "in",
			Stream: true,
		}, func(delta string) error {
			deltas = append(deltas, delta)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if streamResp.Text != "第一段结论。〔c1〕" || len(deltas) != 2 {
			t.Fatalf("unexpected stream output: %q deltas=%v", streamResp.Text, deltas)
		}
		if streamResp.TTFTMs < 10 || streamResp.TotalMs < streamResp.TTFTMs {
			t.Fatalf("unexpected latency measurements: ttft=%dms total=%dms", streamResp.TTFTMs, streamResp.TotalMs)
		}

		// Non-streaming call
		jsonResp, err := provider.Complete(context.Background(), StagingCompletionRequest{
			Model:  "staging/m1",
			System: "sys",
			Input:  "in",
			Stream: false,
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(jsonResp.Text, "我在听") || jsonResp.PromptTokens != 10 {
			t.Fatalf("unexpected non-stream response: %+v", jsonResp)
		}
	})

	t.Run("Magpie responses SSE stream works and scrubs echoed API key on errors", func(t *testing.T) {
		failNext := false
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/responses" {
				http.NotFound(w, r)
				return
			}
			if failNext {
				http.Error(w, "gateway failed for key "+apiKey, http.StatusBadGateway)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"resp-1\",\"model\":\"codex/magpie\"}}\n\n")
			fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"血案背后另有算计。〔c1〕\"}\n\n")
			fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp-1\",\"model\":\"codex/magpie\"}}\n\n")
			fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer srv.Close()

		provider, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL:  srv.URL + "/v1",
			APIKey:   apiKey,
			Model:    "codex/magpie",
			Timeout:  5 * time.Second,
			APIStyle: "responses",
		})
		if err != nil {
			t.Fatal(err)
		}
		resp, err := provider.Complete(context.Background(), StagingCompletionRequest{
			Model:  "codex/magpie",
			System: "sys",
			Input:  "in",
			Stream: true,
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.ReceiptID != "resp-1" || !strings.Contains(resp.Text, "血案背后另有算计") {
			t.Fatalf("unexpected Magpie response: %+v", resp)
		}

		failNext = true
		_, err = provider.Complete(context.Background(), StagingCompletionRequest{Model: "codex/magpie", Input: "in", Stream: true}, nil)
		if err == nil {
			t.Fatal("expected upstream 502 error")
		}
		if strings.Contains(err.Error(), apiKey) {
			t.Fatalf("error message leaked API key: %s", err.Error())
		}
		if !strings.Contains(err.Error(), "[REDACTED]") {
			t.Fatalf("expected [REDACTED] in error message: %s", err.Error())
		}
	})

	t.Run("redirects fail closed and timeouts are surfaced", func(t *testing.T) {
		redirectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://attacker.example.test/steal", http.StatusFound)
		}))
		defer redirectSrv.Close()

		p1, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL: redirectSrv.URL + "/v1",
			APIKey:  apiKey,
			Model:   "staging/m1",
			Timeout: 2 * time.Second,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := p1.Complete(context.Background(), StagingCompletionRequest{Input: "hi"}, nil); err == nil {
			t.Fatal("expected redirect to fail closed")
		}

		slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-time.After(500 * time.Millisecond):
			}
		}))
		defer slowSrv.Close()

		p2, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL: slowSrv.URL + "/v1",
			APIKey:  apiKey,
			Model:   "staging/m1",
			Timeout: 40 * time.Millisecond,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := p2.Complete(context.Background(), StagingCompletionRequest{Input: "hi"}, nil); !isTimeoutErr(err) {
			t.Fatalf("expected timeout error, got %v", err)
		}
	})
}

func TestEvaluateStagingRoleplayAndStoryQAProducesVerifiableImmutableArtifact(t *testing.T) {
	secretKey := "sk-staging-never-write-me-999999"

	t.Run("role-dialogue pairwise staging evaluation", func(t *testing.T) {
		m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
		selected := CandidateConfig{
			PromptVersion: "roleplay-main",
			Strategy:      "role-staging-candidate",
			Model:         "staging/role-model",
			Parameters:    map[string]string{"voice_cadence": "warm and concise"},
		}
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if strings.Contains(req.System, "voice_cadence") {
				return StagingCompletionResponse{
					ReceiptID: "rcpt-cand",
					Model:     req.Model,
					Text:      `{"mood":"warm","cue":"轻声停顿","line":"先慢慢缓口气，我在听着呢。"}`,
					TTFTMs:    80,
					TotalMs:   210,
				}, nil
			}
			return StagingCompletionResponse{
				ReceiptID: "rcpt-base",
				Model:     req.Model,
				Text:      `{"mood":"calm","cue":"","line":"嗯，我知道了。"}`,
				TTFTMs:    120,
				TotalMs:   300,
			}, nil
		})

		fixedNow := time.Date(2026, 12, 21, 7, 0, 0, 0, time.UTC)
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model:          "staging/role-model",
			SelectedConfig: &selected,
			RoleplayMetricsHook: func(res RoleplayResult) QualityMetrics {
				if len(res.Turns) > 0 && strings.Contains(res.Turns[len(res.Turns)-1].Answer, "缓口气") {
					return QualityMetrics{Voice: 0.94, Emotion: 0.92, Empathy: 0.95, CharacterConsistency: 0.93}
				}
				return QualityMetrics{Voice: 0.72, Emotion: 0.70, Empathy: 0.71, CharacterConsistency: 0.73}
			},
			Now: func() time.Time { return fixedNow },
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := VerifyArtifact(artifact); err != nil {
			t.Fatalf("artifact failed verification: %v", err)
		}
		if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
			t.Fatalf("expected PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		if artifact.Pairwise.Winner != "candidate" || artifact.Pairwise.CasesImproved != 2 || artifact.Pairwise.CompositeDelta <= 0 {
			t.Fatalf("unexpected pairwise summary: %+v", artifact.Pairwise)
		}
		if artifact.Latency.Candidate.TTFT.AvgMs != 80 || artifact.Latency.Candidate.Total.AvgMs != 210 {
			t.Fatalf("unexpected candidate latency: %+v", artifact.Latency.Candidate)
		}
		if artifact.TraceSummary.TotalTraces != 4 || artifact.TraceSummary.HoldoutTraces != 2 {
			t.Fatalf("unexpected trace summary: %+v", artifact.TraceSummary)
		}

		// Tampering any field must invalidate artifactSha256.
		tampered := artifact
		tampered.Pairwise.Winner = "baseline"
		if err := VerifyArtifact(tampered); err == nil {
			t.Fatal("expected tampered artifact to fail VerifyArtifact")
		}
	})

	t.Run("story-qa staging evaluation via real local HTTP gateway", func(t *testing.T) {
		m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-story-qa-manifest.json", "../../evals/harness/story-qa.json")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			sys := ""
			if len(body.Messages) > 0 {
				sys = body.Messages[0].Content
			}
			w.Header().Set("Content-Type", "text/event-stream")
			if strings.Contains(sys, "citation_boundary") {
				fmt.Fprint(w, "data: {\"id\":\"s-cand\",\"model\":\"staging/story-m1\",\"choices\":[{\"delta\":{\"content\":\"根据给定线索，教堂冲突前已埋下更深算计。〔c1〕\\n[[FOLLOWUPS]]\\n还需要核对哪一处伏笔？\"}}]}\n\n")
			} else {
				fmt.Fprint(w, "data: {\"id\":\"s-base\",\"model\":\"staging/story-m1\",\"choices\":[{\"delta\":{\"content\":\"有伏笔。〔c1〕\"}}]}\n\n")
			}
			fmt.Fprint(w, "data: [DONE]\n\n")
		}))
		defer srv.Close()

		provider, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL:  srv.URL + "/v1",
			APIKey:   secretKey,
			Model:    "staging/story-m1",
			Timeout:  5 * time.Second,
			APIStyle: "chat_completions",
		})
		if err != nil {
			t.Fatal(err)
		}
		selected := CandidateConfig{
			PromptVersion: "exploration-main",
			Strategy:      "story-staging-candidate",
			Model:         "staging/story-m1",
			Parameters:    map[string]string{"citation_boundary": "cite supplied cards only"},
		}
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model:          "staging/story-m1",
			SelectedConfig: &selected,
			StoryMetricsHook: func(res StoryResult) QualityMetrics {
				if res.Metrics.CitationSafety == 0 {
					return res.Metrics
				}
				if strings.Contains(res.Answer, "根据给定线索") {
					return QualityMetrics{Evidence: 0.96, CitationSafety: 1.0}
				}
				return QualityMetrics{Evidence: 0.72, CitationSafety: 0.85}
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := VerifyArtifact(artifact); err != nil {
			t.Fatalf("story artifact verification failed: %v", err)
		}
		if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
			t.Fatalf("expected story PASS/PASS, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		raw, err := json.Marshal(artifact)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), secretKey) {
			t.Fatalf("story artifact leaked API key: %s", string(raw))
		}
	})

	t.Run("nil provider fails closed and blind judge failure blocks quality gate", func(t *testing.T) {
		m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")
		if _, err := EvaluateStaging(context.Background(), m, set, nil, StagingEvalOptions{}); err == nil {
			t.Fatal("expected nil provider to fail closed")
		}
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				// Missing required fields must fail closed.
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.9,"emotion":0.8}`, TTFTMs: 10, TotalMs: 20}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"","line":"我在听。"}`, TTFTMs: 50, TotalMs: 100}, nil
		})
		selected := CandidateConfig{PromptVersion: "roleplay-main", Strategy: "ungraded-cand", Model: "staging/m"}
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model:          "staging/m",
			SelectedConfig: &selected,
		})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
			t.Fatalf("expected invalid blind judge output to FAIL both gates, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
	})
}

func TestRoleplayBlindJudgeStreamingForceModelAndHoldoutGuard(t *testing.T) {
	m, set := loadCheckedInPair(t, "../../evals/harness/propose-compose-role-dialogue-manifest.json", "../../evals/harness/role-dialogue.json")

	t.Run("default blind judge is blind, roleplay streams, and staging model overrides both sides", func(t *testing.T) {
		selected := CandidateConfig{
			PromptVersion: "roleplay-main",
			Strategy:      "secret-p2-strategy-token",
			Model:         "old-p2-model-should-be-overridden",
			Parameters:    map[string]string{"voice_cadence": "gentle_space_not_pushy"},
		}
		var seenModels []string
		var roleplayStreamCalls int
		var judgeCalls int

		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			seenModels = append(seenModels, req.Model)
			if req.TaskFamily == "role-dialogue-blind-judge" {
				judgeCalls++
				if req.Stream {
					t.Errorf("expected blind judge request to be non-streaming")
				}
				if req.CandidateID != "" {
					t.Errorf("blind judge must not receive CandidateID, got %q", req.CandidateID)
				}
				for _, forbidden := range []string{"secret-p2-strategy-token", "voice_cadence", "gentle_space_not_pushy", "roleplay-main", "old-p2-model", "baseline", "candidate"} {
					if strings.Contains(req.Input, forbidden) {
						t.Errorf("blind judge input leaked forbidden metadata %q: %s", forbidden, req.Input)
					}
				}
				if strings.Contains(req.Input, "先慢慢缓口气") {
					return StagingCompletionResponse{
						Model:   req.Model,
						Text:    `{"voice":0.93,"emotion":0.91,"empathy":0.96,"characterConsistency":0.94}`,
						TTFTMs:  20,
						TotalMs: 40,
					}, nil
				}
				return StagingCompletionResponse{
					Model:   req.Model,
					Text:    `{"voice":0.76,"emotion":0.74,"empathy":0.72,"characterConsistency":0.78}`,
					TTFTMs:  20,
					TotalMs: 40,
				}, nil
			}
			if !req.Stream {
				t.Errorf("expected role-dialogue generation to stream (Stream=true)")
			}
			roleplayStreamCalls++
			if strings.Contains(req.System, "gentle_space_not_pushy") {
				return StagingCompletionResponse{
					ReceiptID: "rcpt-cand",
					Model:     req.Model,
					Text:      `{"mood":"warm","cue":"微微颔首","line":"先慢慢缓口气，不必急着说，我就在这儿听着。"}`,
					TTFTMs:    60,
					TotalMs:   180,
				}, nil
			}
			return StagingCompletionResponse{
				ReceiptID: "rcpt-base",
				Model:     req.Model,
				Text:      `{"mood":"calm","cue":"","line":"你到底怎么了？为什么不说话？"}`,
				TTFTMs:    90,
				TotalMs:   240,
			}, nil
		})

		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model:          "staging/forced-model",
			SelectedConfig: &selected,
		})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.QualityGate.Status != "PASS" || artifact.StagingStatus != "PASS" {
			t.Fatalf("expected PASS/PASS with default blind judge, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		if roleplayStreamCalls == 0 || judgeCalls != 4 {
			t.Fatalf("expected streamed roleplay calls and 4 blind judge calls, got stream=%d judge=%d", roleplayStreamCalls, judgeCalls)
		}
		if artifact.CandidateConfig.Model != "staging/forced-model" {
			t.Fatalf("expected forced model on artifact candidate config, got %q", artifact.CandidateConfig.Model)
		}
		if artifact.CandidateConfig.Parameters["voice_cadence"] != "gentle_space_not_pushy" {
			t.Fatalf("expected P2 parameter preserved, got %+v", artifact.CandidateConfig.Parameters)
		}
		for _, mdl := range seenModels {
			if mdl != "staging/forced-model" {
				t.Fatalf("expected every staging call to use forced model, got %q", mdl)
			}
		}
	})

	t.Run("holdout regression blocks even when overall composite is higher", func(t *testing.T) {
		holdoutID := m.Holdout.IDs[0]
		selected := CandidateConfig{
			PromptVersion: "roleplay-main",
			Strategy:      "holdout-regressor",
			Model:         "staging/m",
			Parameters:    map[string]string{"tone": "sharp"},
		}
		provider := StagingProviderFunc(func(_ context.Context, req StagingCompletionRequest, _ func(string) error) (StagingCompletionResponse, error) {
			if req.TaskFamily == "role-dialogue-blind-judge" {
				isCand := strings.Contains(req.Input, "候选回答")
				if req.CaseID == holdoutID {
					if isCand {
						return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.78,"emotion":0.78,"empathy":0.78,"characterConsistency":0.78}`}, nil
					}
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.85,"emotion":0.85,"empathy":0.85,"characterConsistency":0.85}`}, nil
				}
				if isCand {
					return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.98,"emotion":0.98,"empathy":0.98,"characterConsistency":0.98}`}, nil
				}
				return StagingCompletionResponse{Model: req.Model, Text: `{"voice":0.72,"emotion":0.72,"empathy":0.72,"characterConsistency":0.72}`}, nil
			}
			if strings.Contains(req.System, "tone") {
				return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"warm","cue":"","line":"候选回答"}`, TTFTMs: 40, TotalMs: 100}, nil
			}
			return StagingCompletionResponse{Model: req.Model, Text: `{"mood":"calm","cue":"","line":"基线回答"}`, TTFTMs: 40, TotalMs: 100}, nil
		})
		artifact, err := EvaluateStaging(context.Background(), m, set, provider, StagingEvalOptions{
			Model:          "staging/m",
			SelectedConfig: &selected,
		})
		if err != nil {
			t.Fatal(err)
		}
		if artifact.QualityGate.Status != "FAIL" || artifact.StagingStatus != "FAIL" {
			t.Fatalf("expected holdout regression to FAIL both gates, got gate=%+v staging=%s reasons=%v", artifact.QualityGate, artifact.StagingStatus, artifact.StagingReasons)
		}
		if artifact.QualityGate.Checks["holdoutNoRegression"] {
			t.Fatalf("expected holdoutNoRegression check false, got %+v", artifact.QualityGate.Checks)
		}
	})

	t.Run("stream timeout never produces negative TTFT or TotalMs", func(t *testing.T) {
		slowStreamSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			select {
			case <-r.Context().Done():
			case <-time.After(500 * time.Millisecond):
			}
		}))
		defer slowStreamSrv.Close()

		p, err := NewHTTPStagingProvider(StagingGatewayConfig{
			BaseURL: slowStreamSrv.URL + "/v1",
			APIKey:  "sk-staging-timeout-test-1234",
			Model:   "staging/m1",
			Timeout: 35 * time.Millisecond,
		})
		if err != nil {
			t.Fatal(err)
		}
		resp, err := p.Complete(context.Background(), StagingCompletionRequest{
			Model:  "staging/m1",
			Input:  "hi",
			Stream: true,
		}, nil)
		if !isTimeoutErr(err) {
			t.Fatalf("expected timeout error, got %v", err)
		}
		if resp.TTFTMs < 0 || resp.TotalMs < 0 {
			t.Fatalf("timeout returned negative duration: ttft=%d total=%d", resp.TTFTMs, resp.TotalMs)
		}
	})

	t.Run("parseBlindRoleplayScores rejects out-of-range, unknown fields, and malformed JSON", func(t *testing.T) {
		badCases := []string{
			``,
			`not json`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.8}`,
			`{"voice":1.2,"emotion":0.8,"empathy":0.8,"characterConsistency":0.8}`,
			`{"voice":-0.1,"emotion":0.8,"empathy":0.8,"characterConsistency":0.8}`,
			`{"voice":0.9,"emotion":0.8,"empathy":0.8,"characterConsistency":0.8,"extra":1}`,
		}
		for _, tc := range badCases {
			if _, err := parseBlindRoleplayScores(tc); err == nil {
				t.Errorf("expected parseBlindRoleplayScores(%q) to fail", tc)
			}
		}
		good, err := parseBlindRoleplayScores("```json\n{\"voice\":0.9,\"emotion\":0.85,\"empathy\":0.92,\"characterConsistency\":0.88}\n```")
		if err != nil {
			t.Fatalf("expected fenced valid JSON to parse, got %v", err)
		}
		if good.Empathy != 0.92 || good.CharacterConsistency != 0.88 {
			t.Fatalf("unexpected parsed scores: %+v", good)
		}
	})
}
