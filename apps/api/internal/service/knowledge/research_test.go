package knowledge

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"anime-agent/api/internal/agentclient"
)

// The model supplies only sentence numbers. It cannot inject a link, an excerpt
// or support from the wrong episode into the reader's preview.
func TestResearchEvidenceBoundaries(t *testing.T) {
	var docs []researchDocument
	var claims []researchClaim
	sentence := "A bounty hunter follows a new lead, which takes him across the city."
	for ep := 1; ep <= 2; ep++ {
		for _, src := range []string{"official", "guide"} {
			address := "https://www.cowboy-bebop.net/story/"
			if src == "guide" {
				address = fmt.Sprintf("https://en.wikipedia.org/wiki/List_of_Cowboy_Bebop_episodes#ep%d", ep)
			}
			docs = append(docs, researchDocument{ID: fmt.Sprintf("%s-%d", src, ep), Episode: ep, URL: address, Locator: "section", Text: sentence, Sentences: []string{sentence}, Fetched: time.Now(), SHA: strings.TrimPrefix(digest([]byte(sentence)), "sha256:")})
		}
		for i, kind := range []string{"motive", "turn", "cause", "cause"} {
			claims = append(claims, researchClaim{Episode: ep, Kind: kind, Text: "一份新的委托让赏金猎人重新开始追查。", Cites: []researchCitation{{ID: docs[(ep-1)*2+i%2].ID, Sentence: 1, URL: "https://invalid.example", Quote: "invented quote"}}})
		}
	}
	if err := validateDocuments(docs); err != nil {
		t.Fatal(err)
	}
	if err := validateClaims(claims, docs); err != nil {
		t.Fatal(err)
	}
	if claims[0].Cites[0].Quote != sentence || !strings.HasPrefix(claims[0].Cites[0].URL, docs[0].URL+"#:~:text=") {
		t.Fatal("unbound evidence")
	}
	claims[0].Cites[0].ID = "official-2"
	if validateClaims(claims, docs) == nil {
		t.Fatal("cross-episode reference accepted")
	}
	claims[0].Cites[0].ID = "official-1"
	claims[0].Cites[0].Sentence = 2
	if validateClaims(claims, docs) == nil {
		t.Fatal("missing sentence accepted")
	}
	docs[0].Text += " changed"
	if validateDocuments(docs) == nil {
		t.Fatal("altered source snapshot accepted")
	}
	// 分集回顾常有上百句，索引上限只挡空索引与异常大的快照。
	long := make([]string, 200)
	for i := range long {
		long[i] = fmt.Sprintf("sentence %d.", i+1)
	}
	docs[0].Text = strings.Join(long, " ")
	docs[0].Sentences = long
	docs[0].SHA = strings.TrimPrefix(digest([]byte(docs[0].Text)), "sha256:")
	if err := validateDocuments(docs); err != nil {
		t.Fatalf("long recap rejected: %v", err)
	}
	docs[0].Text += " extra sentence."
	docs[0].Sentences = append(long, "extra sentence.")
	docs[0].SHA = strings.TrimPrefix(digest([]byte(docs[0].Text)), "sha256:")
	if err := validateDocuments(docs); err == nil || !strings.Contains(err.Error(), "句子索引") {
		t.Fatalf("oversized sentence index accepted: %v", err)
	}
}

func TestProducerResearchAndMediaWire(t *testing.T) {
	const id agentclient.UUID = "12345678-1234-4123-8765-123456789abc"
	const key = "fixture-producer-key-xxxxxxxxxxxxxxxxxxxxx"
	for _, tc := range []struct {
		name, path, reply   string
		phase               agentclient.Phase
		status, payloadSize int
		wantErr             bool
	}{
		{"collect", "/internal/research/" + string(id) + "/collect", `{"model":"fixture","documents":[{"id":"official-1"}]}`, agentclient.Collect, 200, 0, false},
		{"write", "/internal/research/" + string(id) + "/write", `{"model":"fixture","claims":[{"episode":1}]}`, agentclient.Write, 200, 0, false},
		{"research denied", "/internal/research/" + string(id) + "/collect", `{"error":"` + key + `"}`, agentclient.Collect, 403, 0, true},
		{"research upstream too large", "/internal/research/" + string(id) + "/write", key, agentclient.Write, 413, 0, true},
		{"research request preflight", "", "", agentclient.Collect, 0, (160 << 10) + 1, true},
		{"research oversized response", "/internal/research/" + string(id) + "/collect", "{}" + strings.Repeat(" ", 256<<10), agentclient.Collect, 200, 0, true},
		{"media done", "/internal/media", `{"state":"done","result":{"decision":"pass"}}`, "", 200, 0, false},
		{"media running", "/internal/media", `{"state":"running"}`, "", 200, 0, false},
		{"media failed", "/internal/media", `{"state":"failed","error":"` + key + `","result":{"provider_error":{"action":"retry","detail":"` + key + `"}}}`, "", 200, 0, false},
		{"media upstream too large", "/internal/media", key, "", 413, 0, true},
		{"media request preflight", "", "", "", 0, 4097, true},
		{"media oversize response", "/internal/media", `{"state":"running"}` + strings.Repeat(" ", 5<<20), "", 200, 0, true},
		{"media trailing data", "/internal/media", `{"state":"running"}{}`, "", 200, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Method != "POST" || r.URL.Path != tc.path || r.Header.Get("X-Folio-Agent-Token") != key ||
					r.Header.Get("Authorization") != "" || r.Header.Get("Content-Type") != "application/json" {
					t.Error("producer request failed route or credential check")
				}
				if tc.phase == "" {
					var job struct {
						ReviewVersion int
						Slot          int
						Attempt       int
					}
					if json.NewDecoder(r.Body).Decode(&job) != nil || job.ReviewVersion != 3 || job.Slot != 17 || job.Attempt != 2 {
						t.Error("media identity or review version changed")
					}
				}
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.reply)
			}))
			defer server.Close()
			target, err := agentclient.NewTarget(agentclient.Producer, server.URL, "", map[agentclient.Scope]string{agentclient.ProducerScope: key})
			if err != nil {
				t.Fatal(err)
			}
			if tc.phase != "" {
				body := []byte(`{"catalog":[]}`)
				if tc.payloadSize != 0 {
					body = bytes.Repeat([]byte(" "), tc.payloadSize)
				}
				var reply researchResult
				reply, err = callResearch(t.Context(), target, id, tc.phase, body)
				if !tc.wantErr && (reply.Model != "fixture" ||
					tc.phase == agentclient.Collect && len(reply.Documents) != 1 || tc.phase == agentclient.Write && len(reply.Claims) != 1) {
					t.Fatal("research envelope not preserved")
				}
			} else {
				job := mediaJob{Step: "review", Slot: 17, Attempt: 2, Art: json.RawMessage(`{"placement":"scene"}`)}
				job.Reason = strings.Repeat("x", tc.payloadSize)
				var reply mediaReply
				reply, err = pollMedia(t.Context(), target, job)
				if !tc.wantErr && reply.State == "" || strings.Contains(reply.Error, key) || strings.Contains(string(reply.Result), key) {
					t.Fatal("media envelope invalid or unsanitized")
				}
			}
			if (err != nil) != tc.wantErr || err != nil && strings.Contains(err.Error(), key) {
				t.Fatalf("producer response: %v", err)
			}
			if tc.payloadSize != 0 && (calls.Load() != 0 || !errors.Is(err, agentclient.ErrTooLarge)) {
				t.Fatal("oversized request reached producer")
			}
		})
	}
}
