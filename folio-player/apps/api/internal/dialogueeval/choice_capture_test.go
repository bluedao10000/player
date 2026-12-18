package dialogueeval

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio.local/agent/roleplay"
)

type choiceCaptureRow struct {
	Probe         string `json:"probe"`
	Variant       string `json:"variant"`
	Anchor        string `json:"anchor"`
	RequestSHA256 string `json:"request_sha256"`
	ProbesSHA256  string `json:"probes_sha256"`
	CutsSHA256    string `json:"cuts_sha256"`
	Mode          string `json:"mode"`
}

type choiceRequestRow struct {
	choiceCaptureRow
	System string          `json:"system"`
	Input  json.RawMessage `json:"input"`
}

type choiceResultRow struct {
	choiceCaptureRow
	Answer    string        `json:"answer"`
	Cue       string        `json:"cue"`
	Mood      roleplay.Mood `json:"mood"`
	Receipt   *modelReceipt `json:"receipt"`
	ElapsedMS int64         `json:"elapsed_ms"`
}

var errChoiceRequestCaptured = errors.New("request captured without generation")

type choiceTurn func(context.Context, string, choiceProbe, cut, invoke) (roleplay.Exchange, error)

type choiceCapture func(context.Context, []choiceProbe, string, labFixture, string, modelSample, func(any) error) error

func TestMaomaoChoiceCapture(t *testing.T) {
	captureMaomao(t, loadChoiceProbes, runChoiceCapture)
}

func TestMaomaoStageCapture(t *testing.T) {
	captureMaomao(t, loadStageProbes, runStageCapture)
}

func TestMaomaoCareCapture(t *testing.T) {
	captureMaomao(t, loadCareProbes, runCareCapture)
}

func captureMaomao(t *testing.T, loadProbes func() ([]choiceProbe, string, error), capture choiceCapture) {
	t.Helper()
	runFlag := "^" + t.Name() + "$"
	if flag.Lookup("test.run").Value.String() != runFlag {
		t.Skipf("capture requires -run '%s'", runFlag)
	}
	if _, sqlMode := os.LookupEnv("FOLIO_DIALOGUE_SOURCE_DATABASE_URL"); sqlMode {
		t.Fatal("choice capture does not support SQL replay")
	}
	output, mode := os.Getenv("FOLIO_CHOICE_OUTPUT"), os.Getenv("FOLIO_CHOICE_MODE")
	if output == "" {
		t.Fatal("set FOLIO_CHOICE_OUTPUT to a new file")
	}
	var sample modelSample
	switch mode {
	case "requests":
	case "simulate":
		sample = offlineModelSample()
	case "adapter":
		adapter := os.Getenv("FOLIO_DIALOGUE_ADAPTER")
		if !filepath.IsAbs(adapter) {
			t.Fatal("FOLIO_DIALOGUE_ADAPTER must be an absolute executable path")
		}
		info, err := os.Stat(adapter)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			t.Fatal("FOLIO_DIALOGUE_ADAPTER must be an executable file")
		}
		sample = commandSample(adapter)
	default:
		t.Fatal("set FOLIO_CHOICE_MODE to requests, simulate or adapter")
	}
	var fixture labFixture
	var err error
	bundle, bundleSet := os.LookupEnv("FOLIO_DIALOGUE_BUNDLE")
	bundleSHA, bundleSHASet := os.LookupEnv("FOLIO_DIALOGUE_BUNDLE_SHA256")
	if bundleSet || bundleSHASet {
		fixture, _, err = loadReviewedLabFixture(bundle, bundleSHA)
	} else {
		fixture, err = loadLabFixture(fixtureDir)
	}
	if err != nil {
		t.Fatal(err)
	}
	probes, probesSHA, err := loadProbes()
	if err != nil {
		t.Fatal(err)
	}
	for _, probe := range probes {
		if _, exists := fixture.Cuts[probe.Anchor]; !exists {
			t.Fatalf("probe %s has unknown anchor %s", probe.ID, probe.Anchor)
		}
	}
	file, err := os.OpenFile(output, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(file)
	captureErr := capture(t.Context(), probes, probesSHA, fixture, mode, sample, encoder.Encode)
	if err := errors.Join(captureErr, file.Close()); err != nil {
		t.Fatal(err)
	}
}

func runChoiceCapture(ctx context.Context, probes []choiceProbe, probesSHA string, fixture labFixture, mode string, sample modelSample, emit func(any) error) error {
	return runMaomaoCapture(ctx, probes, probesSHA, fixture, mode, sample, emit, "ABCD", runChoice)
}

func runStageCapture(ctx context.Context, probes []choiceProbe, probesSHA string, fixture labFixture, mode string, sample modelSample, emit func(any) error) error {
	return runMaomaoCaptureWithPreflight(ctx, probes, probesSHA, fixture, mode, sample, emit, "stage", "AN", runStage)
}

func runCareCapture(ctx context.Context, probes []choiceProbe, probesSHA string, fixture labFixture, mode string, sample modelSample, emit func(any) error) error {
	return runMaomaoCaptureWithPreflight(ctx, probes, probesSHA, fixture, mode, sample, emit, "care", "AR", runCare)
}

func runMaomaoCaptureWithPreflight(ctx context.Context, probes []choiceProbe, probesSHA string, fixture labFixture, mode string, sample modelSample, emit func(any) error, experiment, variants string, turn choiceTurn) error {
	if mode == "adapter" {
		discard := func(any) error { return nil }
		if err := runMaomaoCapture(ctx, probes, probesSHA, fixture, "requests", nil, discard, variants, turn); err != nil {
			return fmt.Errorf("%s capture preflight: %w", experiment, err)
		}
	}
	return runMaomaoCapture(ctx, probes, probesSHA, fixture, mode, sample, emit, variants, turn)
}

func runMaomaoCapture(ctx context.Context, probes []choiceProbe, probesSHA string, fixture labFixture, mode string, sample modelSample, emit func(any) error, variants string, turn choiceTurn) error {
	model := captureModel{Sample: sample}
	for _, probe := range probes {
		for _, variant := range variants {
			row := choiceCaptureRow{
				Probe: probe.ID, Variant: string(variant), Anchor: probe.Anchor, Mode: mode,
				ProbesSHA256: probesSHA, CutsSHA256: fixture.CutsSHA256,
			}
			if err := captureChoiceTurn(ctx, probe, fixture.Cuts[probe.Anchor], row, &model, emit, turn); err != nil {
				return fmt.Errorf("choice capture stopped at %s/%s: %w", probe.ID, row.Variant, err)
			}
		}
	}
	return nil
}

func captureChoiceTurn(ctx context.Context, probe choiceProbe, material cut, row choiceCaptureRow, model *captureModel, emit func(any) error, turn choiceTurn) error {
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	request := choiceRequestRow{choiceCaptureRow: row}
	result := choiceResultRow{choiceCaptureRow: row}
	calls := 0
	exchange, err := turn(ctx, row.Variant, probe, material, func(ctx context.Context, system, input string) (string, error) {
		calls++
		if calls != 1 {
			return "", errors.New("turn attempted a second generation")
		}
		if strings.TrimSpace(system) == "" || !strings.HasPrefix(strings.TrimSpace(input), "{") {
			return "", errors.New("expected a system prompt and JSON input object")
		}
		encoded, err := modelRequestBytes(system, input)
		if err != nil {
			return "", fmt.Errorf("encode model request: %w", err)
		}
		request.RequestSHA256 = sha256Hex(encoded)
		if row.Mode == "requests" {
			request.System, request.Input = system, json.RawMessage(input)
			return "", errChoiceRequestCaptured
		}
		result.RequestSHA256 = request.RequestSHA256
		receipt, err := model.Sample(ctx, system, input)
		if err != nil {
			return "", err
		}
		result.Receipt = &receipt
		if err := model.check(receipt); err != nil {
			return "", err
		}
		return receipt.Text, nil
	})
	if calls != 1 && err == nil {
		err = errors.New("expected exactly one model call")
	}
	if row.Mode == "requests" {
		if calls == 1 && errors.Is(err, errChoiceRequestCaptured) {
			return emit(request)
		}
		if err == nil {
			return errors.New("request capture did not stop generation")
		}
		return err
	}
	result.ElapsedMS = time.Since(started).Milliseconds()
	if err == nil {
		if exchange.Text != probe.Reader || strings.TrimSpace(exchange.Answer) == "" || !exchange.Mood.Valid() {
			err = errors.New("turn did not accept the current question and reply")
		} else {
			result.Answer, result.Cue, result.Mood = exchange.Answer, exchange.Cue, exchange.Mood
		}
	}
	return errors.Join(emit(result), err)
}
