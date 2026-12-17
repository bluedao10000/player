package dialogueeval

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"folio.local/agent/roleplay"
)

type captureRow struct {
	Variant       string        `json:"variant"`
	CaseID        string        `json:"case_id"`
	Mode          string        `json:"mode"`
	Anchor        string        `json:"anchor"`
	Turn          int           `json:"turn"`
	Question      string        `json:"question"`
	Answer        string        `json:"answer"`
	Mood          roleplay.Mood `json:"mood,omitempty"`
	Cue           string        `json:"cue,omitempty"`
	Model         string        `json:"model"`
	Trace         trace         `json:"trace"`
	Receipt       *modelReceipt `json:"receipt"`
	ElapsedMS     int64         `json:"elapsed_ms"`
	ModelCalls    int           `json:"model_calls"`
	ErrorType     string        `json:"error_type"`
	RequestSHA256 string        `json:"request_sha256"`
	CasesSHA256   string        `json:"cases_sha256"`
	CutsSHA256    string        `json:"cuts_sha256"`
	ReusedFrom    string        `json:"reused_from,omitempty"`
}

type captureModel struct {
	Sample modelSample
	Name   string
	Config string
}

func (m *captureModel) check(receipt modelReceipt) error {
	if err := receipt.validate(); err != nil {
		return err
	}
	if m.Name == "" {
		m.Name, m.Config = receipt.Model, receipt.SettingsSHA256
	}
	if receipt.Model != m.Name || receipt.SettingsSHA256 != m.Config {
		return errors.New("model or settings digest changed during capture")
	}
	return nil
}

func runLab(ctx context.Context, fixture labFixture, sample modelSample, emit func(captureRow) error) error {
	model := captureModel{Sample: sample}
	var firstErr error
	failed := 0
	for _, variant := range []string{"A", "B", "C", "D", "E"} {
		var fork session
		var prefix captureRow
		for _, c := range fixture.Cases {
			var prior session
			blocked := false
			for i, turn := range c.Turns {
				row := captureRow{
					Variant: variant, CaseID: c.ID, Mode: c.Mode, Anchor: c.Anchor,
					Turn: i + 1, Question: turn.Reader, CasesSHA256: fixture.CasesSHA256, CutsSHA256: fixture.CutsSHA256,
				}
				var err error
				switch {
				case c.ID == "R03" && i == 0:
					row, prior = prefix, cloneLabSession(fork)
					row.CaseID, row.ReusedFrom, row.ModelCalls = c.ID, prefix.CaseID, 0
				case blocked:
					row.ErrorType = "blocked"
				default:
					r := request{Mode: c.Mode, Anchor: c.Anchor, Variant: variant, Question: turn.Reader, Cut: fixture.Cuts[c.Anchor], Prior: prior}
					prior, err = captureTurn(ctx, r, &model, &row)
				}
				if c.ID == "R02" && i == 0 {
					prefix, fork = row, cloneLabSession(prior)
				}
				if row.ErrorType != "" {
					failed++
					blocked = true
					if firstErr == nil {
						firstErr = fmt.Errorf("%s/%s turn %d (%s): %w", variant, c.ID, i+1, row.ErrorType, err)
					}
				}
				if err := emit(row); err != nil {
					return err
				}
			}
		}
	}
	if firstErr != nil {
		return fmt.Errorf("%d unsuccessful rows; first failure: %w", failed, firstErr)
	}
	return nil
}

func cloneLabSession(prior session) session {
	prior.Role.Turns = slices.Clone(prior.Role.Turns)
	prior.History = slices.Clone(prior.History)
	return prior
}

func captureTurn(ctx context.Context, r request, model *captureModel, row *captureRow) (session, error) {
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	snapshot := cloneLabSession(r.Prior)
	next, details, err := play(ctx, r, func(ctx context.Context, system, input string) (string, error) {
		if row.ModelCalls != 0 {
			row.ErrorType = "model_calls"
			return "", errors.New("turn attempted a second generation")
		}
		encoded, err := modelRequestBytes(system, input)
		if err != nil {
			row.ErrorType = "request"
			return "", err
		}
		row.RequestSHA256 = sha256Hex(encoded)
		row.ModelCalls++
		receipt, err := model.Sample(ctx, system, input)
		if err != nil {
			row.ErrorType = "adapter"
			return "", err
		}
		row.Receipt, row.Model = &receipt, receipt.Model
		if err := model.check(receipt); err != nil {
			row.ErrorType = "receipt"
			return "", err
		}
		return receipt.Text, nil
	})
	row.Trace, row.ElapsedMS = details, time.Since(started).Milliseconds()
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			row.ErrorType = "timeout"
		} else if errors.Is(err, context.Canceled) {
			row.ErrorType = "canceled"
		} else if row.ErrorType == "" {
			row.ErrorType = "turn"
		}
		return snapshot, err
	}
	if row.ModelCalls != 1 || row.ErrorType != "" {
		row.ErrorType = "model_calls"
		return snapshot, errors.New("case turn did not generate exactly once")
	}
	if err := captureAnswer(row, snapshot, next); err != nil {
		row.ErrorType = "history"
		return snapshot, err
	}
	return next, nil
}

func captureAnswer(row *captureRow, prior, next session) error {
	switch row.Mode {
	case "roleplay":
		turns := next.Role.Turns
		if len(turns) != len(prior.Role.Turns)+1 || !slices.Equal(turns[:len(turns)-1], prior.Role.Turns) || len(next.History) != 0 {
			return errors.New("role turn did not append one exchange to its own prefix")
		}
		last := turns[len(turns)-1]
		if last.Text != row.Question || last.Answer == "" {
			return errors.New("role turn did not accept the current question and reply")
		}
		row.Answer, row.Mood, row.Cue = last.Answer, last.Mood, last.Cue
	case "companion":
		turns := next.History
		if len(turns) != len(prior.History)+1 || !slices.Equal(turns[:len(turns)-1], prior.History) || len(next.Role.Turns) != 0 {
			return errors.New("companion turn did not append one exchange to its own prefix")
		}
		last := turns[len(turns)-1]
		if last.Question != row.Question || last.Answer == "" {
			return errors.New("companion turn did not accept the current question and reply")
		}
		row.Answer = last.Answer
	default:
		return errors.New("unsupported case mode")
	}
	return nil
}

func TestDialogueCapture(t *testing.T) {
	if flag.Lookup("test.run").Value.String() != "^TestDialogueCapture$" {
		t.Skip("capture requires -run '^TestDialogueCapture$'")
	}
	adapter := os.Getenv("FOLIO_DIALOGUE_ADAPTER")
	simulate := os.Getenv("FOLIO_DIALOGUE_SIMULATE")
	output := os.Getenv("FOLIO_DIALOGUE_OUTPUT")
	if output == "" || (adapter == "" && simulate != "1") || (adapter != "" && simulate != "") {
		t.Fatal("set FOLIO_DIALOGUE_OUTPUT and exactly one of FOLIO_DIALOGUE_ADAPTER or FOLIO_DIALOGUE_SIMULATE=1")
	}
	var sample modelSample
	if simulate == "1" {
		sample = offlineModelSample()
	} else {
		if !filepath.IsAbs(adapter) {
			t.Fatal("FOLIO_DIALOGUE_ADAPTER must be an absolute executable path")
		}
		info, err := os.Stat(adapter)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			t.Fatal("FOLIO_DIALOGUE_ADAPTER must be an executable file")
		}
		sample = commandSample(adapter)
	}
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.OpenFile(output, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(file)
	captureErr := runLab(t.Context(), fixture, sample, func(row captureRow) error { return encoder.Encode(row) })
	if err := errors.Join(captureErr, file.Close()); err != nil {
		t.Fatal(err)
	}
}
