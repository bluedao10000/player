package dialogueeval

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStageCaptureRequests(t *testing.T) {
	checkPairedCaptureRequests(t, loadStageProbes, runStageCapture, "N", 16)
}

func TestCareCaptureRequests(t *testing.T) {
	checkPairedCaptureRequests(t, loadCareProbes, runCareCapture, "R", 24)
}

func checkPairedCaptureRequests(t *testing.T, loadProbes func() ([]choiceProbe, string, error), capture choiceCapture, variant string, wantRows int) {
	t.Helper()
	probes, probesSHA, err := loadProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	var requests []choiceRequestRow
	unexpectedSample := func(context.Context, string, string) (modelReceipt, error) {
		t.Fatal("requests mode invoked a model")
		return modelReceipt{}, nil
	}
	err = capture(t.Context(), probes, probesSHA, fixture, "requests", unexpectedSample, func(row any) error {
		requests = append(requests, row.(choiceRequestRow))
		return nil
	})
	if err != nil || len(requests) != wantRows || len(requests) != 2*len(probes) {
		t.Fatalf("got %d requests: %v", len(requests), err)
	}
	for i, probe := range probes {
		baseline, treatment := requests[2*i], requests[2*i+1]
		if baseline.Probe != probe.ID || treatment.Probe != probe.ID || baseline.Variant != "A" || treatment.Variant != variant {
			t.Fatalf("incorrect request pair for %s", probe.ID)
		}
		if !bytes.Equal(baseline.Input, treatment.Input) || baseline.System == treatment.System || baseline.RequestSHA256 == treatment.RequestSHA256 {
			t.Fatalf("A and %s must have identical input and different system prompts for %s", variant, probe.ID)
		}
	}
}

func TestCareCapturePreflightsAdapter(t *testing.T) {
	probes, probesSHA, err := loadCareProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	last := &probes[len(probes)-1]
	// Use the emotion cut for just the last probe, leaving every earlier request valid.
	last.Anchor = "S1-07b"
	sample := func(context.Context, string, string) (modelReceipt, error) {
		t.Fatal("adapter called before preflight passed")
		return modelReceipt{}, nil
	}
	emit := func(any) error {
		t.Fatal("row emitted before preflight passed")
		return nil
	}
	err = runCareCapture(t.Context(), probes, probesSHA, fixture, "adapter", sample, emit)
	if err == nil || !strings.Contains(err.Error(), last.ID+"/R") || !strings.Contains(err.Error(), "intrigue scene") {
		t.Fatalf("expected the last probe's R request to require an intrigue scene, got %v", err)
	}
}

func TestStageCapturePreflightsAdapter(t *testing.T) {
	probes, probesSHA, err := loadStageProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	last := probes[len(probes)-1]
	material := fixture.Cuts[last.Anchor]
	material.Scene.Hesitation = ""
	fixture.Cuts[last.Anchor] = material
	sample := func(context.Context, string, string) (modelReceipt, error) {
		t.Fatal("adapter called before preflight passed")
		return modelReceipt{}, nil
	}
	emit := func(any) error {
		t.Fatal("row emitted before preflight passed")
		return nil
	}
	err = runStageCapture(t.Context(), probes, probesSHA, fixture, "adapter", sample, emit)
	if err == nil || !strings.Contains(err.Error(), last.ID+"/N") || !strings.Contains(err.Error(), "Hesitation") {
		t.Fatalf("expected missing Hesitation in the last probe's N request, got %v", err)
	}
}

func TestChoiceCaptureRequestsAndSimulation(t *testing.T) {
	probes, probesSHA, err := loadChoiceProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	var requests []choiceRequestRow
	unexpectedSample := func(context.Context, string, string) (modelReceipt, error) {
		t.Fatal("requests mode invoked a model")
		return modelReceipt{}, nil
	}
	err = runChoiceCapture(t.Context(), probes, probesSHA, fixture, "requests", unexpectedSample, func(row any) error {
		requests = append(requests, row.(choiceRequestRow))
		return nil
	})
	if err != nil || len(requests) != 40 {
		t.Fatalf("got %d requests: %v", len(requests), err)
	}
	for i, request := range requests {
		probe := probes[i/4]
		var input struct{ Reader string }
		if err := json.Unmarshal(request.Input, &input); err != nil || input.Reader != probe.Reader {
			t.Fatalf("request %d does not include its probe reader: %v", i+1, err)
		}
		encoded, err := modelRequestBytes(request.System, string(request.Input))
		if err != nil || request.Probe != probe.ID || request.Anchor != probe.Anchor || request.Variant != string("ABCD"[i%4]) ||
			request.Mode != "requests" || request.RequestSHA256 != sha256Hex(encoded) || request.ProbesSHA256 != probesSHA || request.CutsSHA256 != fixture.CutsSHA256 {
			t.Fatalf("request %d has inconsistent identity or checksum: %v", i+1, err)
		}
	}
	i := 0
	err = runChoiceCapture(t.Context(), probes, probesSHA, fixture, "simulate", offlineModelSample(), func(row any) error {
		result := row.(choiceResultRow)
		expected := requests[i].choiceCaptureRow
		expected.Mode = "simulate"
		if result.choiceCaptureRow != expected || result.Answer != "离线模拟回合。" || result.Receipt == nil ||
			result.Receipt.ID != fmt.Sprintf("offline-%03d", i+1) || result.Receipt.Model != "offline-simulation" {
			t.Fatalf("result %d differs from the captured request or expected simulation", i+1)
		}
		i++
		return nil
	})
	if err != nil || i != len(requests) {
		t.Fatalf("got %d results: %v", i, err)
	}
}

func TestChoiceCaptureKeepsFailedRowAndStops(t *testing.T) {
	probes, probesSHA, err := loadChoiceProbes()
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, failure := range []string{"adapter", "model settings"} {
		t.Run(failure, func(t *testing.T) {
			simulate := offlineModelSample()
			sampleErr := errors.New("adapter call failed")
			calls := 0
			sample := func(ctx context.Context, system, input string) (modelReceipt, error) {
				calls++
				receipt, err := simulate(ctx, system, input)
				if calls == 3 {
					if failure == "adapter" {
						return modelReceipt{}, sampleErr
					}
					receipt.SettingsSHA256 = sha256Hex([]byte("changed settings"))
				}
				return receipt, err
			}
			var results []choiceResultRow
			err := runChoiceCapture(t.Context(), probes, probesSHA, fixture, "adapter", sample, func(row any) error {
				results = append(results, row.(choiceResultRow))
				return nil
			})
			if err == nil || calls != 3 || len(results) != 3 {
				t.Fatalf("expected stop after third row, got %d calls, %d rows, %v", calls, len(results), err)
			}
			row := results[2]
			if row.Probe != probes[0].ID || row.Variant != "C" || row.RequestSHA256 == "" || row.Answer != "" || row.Cue != "" || row.Mood != "" {
				t.Fatal("failed row did not retain its request identity or had an accepted reply")
			}
			if failure == "adapter" && (row.Receipt != nil || !errors.Is(err, sampleErr)) {
				t.Fatal("adapter error was not preserved")
			}
			if failure == "model settings" && row.Receipt == nil {
				t.Fatal("inconsistent receipt was not preserved")
			}
		})
	}
}

func TestChoiceAdapterEnvironment(t *testing.T) {
	t.Setenv("FOLIO_CHOICE_MODE", "adapter")
	t.Setenv("FOLIO_CHOICE_OUTPUT", "private-output")
	t.Setenv("FOLIO_CHOICE_OTHER", "private-configuration")
	adapter := filepath.Join(t.TempDir(), "adapter")
	script := `#!/bin/sh
[ -z "${FOLIO_CHOICE_MODE+x}${FOLIO_CHOICE_OUTPUT+x}${FOLIO_CHOICE_OTHER+x}" ] || exit 1
printf '%s\n' '{"id":"sample","model":"local-adapter","text":"local receipt"}'
`
	if err := os.WriteFile(adapter, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := commandSample(adapter)(t.Context(), "system", "{}"); err != nil {
		t.Fatal(err)
	}
}
