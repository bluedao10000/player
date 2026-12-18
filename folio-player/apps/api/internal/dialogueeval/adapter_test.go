package dialogueeval

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"
)

type modelReceipt struct {
	ID             string `json:"id"`
	Model          string `json:"model"`
	Text           string `json:"text"`
	InputTokens    *int   `json:"input_tokens,omitempty"`
	OutputTokens   *int   `json:"output_tokens,omitempty"`
	TTFTMS         *int64 `json:"ttft_ms,omitempty"`
	SettingsSHA256 string `json:"settings_sha256,omitempty"`
}

type modelSample func(context.Context, string, string) (modelReceipt, error)

type adapterInput struct {
	System string          `json:"system"`
	Input  json.RawMessage `json:"input"`
}

func modelRequestBytes(system, input string) ([]byte, error) {
	return json.Marshal(adapterInput{System: system, Input: json.RawMessage(input)})
}

func sha256Hex(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func (r modelReceipt) validate() error {
	if invalidReceiptLabel(r.ID) || invalidReceiptLabel(r.Model) || strings.TrimSpace(r.Text) == "" || !utf8.ValidString(r.Text) {
		return errors.New("receipt requires nonblank id, model and text")
	}
	if (r.InputTokens != nil && *r.InputTokens < 0) || (r.OutputTokens != nil && *r.OutputTokens < 0) {
		return errors.New("receipt token counts cannot be negative")
	}
	if r.TTFTMS != nil && *r.TTFTMS < 0 {
		return errors.New("receipt ttft_ms cannot be negative")
	}
	if digest := r.SettingsSHA256; digest != "" {
		if _, err := hex.DecodeString(digest); err != nil || len(digest) != 64 || strings.ToLower(digest) != digest {
			return errors.New("receipt settings_sha256 must be a lowercase SHA-256 hex digest")
		}
	}
	return nil
}

func invalidReceiptLabel(label string) bool {
	return label == "" || label != strings.TrimSpace(label) || len(label) > 256 || strings.ContainsAny(label, "\r\n\x00")
}

func commandSample(executable string) modelSample {
	return func(ctx context.Context, system, input string) (modelReceipt, error) {
		data, err := modelRequestBytes(system, input)
		if err != nil {
			return modelReceipt{}, fmt.Errorf("encode adapter request: %w", err)
		}
		dir, err := os.MkdirTemp("", "folio-dialogue-call-")
		if err != nil {
			return modelReceipt{}, fmt.Errorf("create adapter work directory: %w", err)
		}
		defer os.RemoveAll(dir)

		cmd := exec.CommandContext(ctx, executable)
		cmd.Dir = dir
		cmd.WaitDelay = 2 * time.Second
		cmd.Stdin = bytes.NewReader(append(data, '\n'))
		for _, entry := range os.Environ() {
			key, _, _ := strings.Cut(entry, "=")
			if strings.HasPrefix(key, "FOLIO_DIALOGUE_") || strings.HasPrefix(key, "FOLIO_CHOICE_") {
				continue
			}
			switch key {
			case "PWD", "OLDPWD", "KNOWLEDGE_TEST_DATABASE_URL", "DATABASE_URL",
				"PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPASSFILE",
				"PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGREQUIREAUTH", "PGREQUIREPEER",
				"PGREQUIRESSL", "PGSSLMODE", "PGSSLNEGOTIATION", "PGSSLCOMPRESSION", "PGSSLCERTMODE",
				"PGSSLCERT", "PGSSLKEY", "PGSSLROOTCERT", "PGSSLCRL", "PGSSLCRLDIR", "PGSSLSNI",
				"PGSSLMINPROTOCOLVERSION", "PGSSLMAXPROTOCOLVERSION", "PGCHANNELBINDING",
				"PGGSSENCMODE", "PGGSSDELEGATION", "PGGSSLIB", "PGKRBSRVNAME", "PGOPTIONS",
				"PGAPPNAME", "PGCONNECT_TIMEOUT", "PGTARGETSESSIONATTRS", "PGLOADBALANCEHOSTS":
				continue
			}
			cmd.Env = append(cmd.Env, entry)
		}
		if cmd.Env == nil {
			cmd.Env = []string{}
		}
		var stdout receiptBuffer
		cmd.Stdout = &stdout
		if err := cmd.Run(); err != nil {
			if ctx.Err() != nil {
				return modelReceipt{}, ctx.Err()
			}
			return modelReceipt{}, fmt.Errorf("adapter command: %w", err)
		}
		var receipt modelReceipt
		if err := decodeFixtureJSON(stdout.buffer.Bytes(), &receipt, false); err != nil {
			return modelReceipt{}, errors.New("adapter stdout is not one valid receipt object")
		}
		if err := receipt.validate(); err != nil {
			return modelReceipt{}, err
		}
		return receipt, nil
	}
}

type receiptBuffer struct{ buffer bytes.Buffer }

func (b *receiptBuffer) Write(p []byte) (int, error) {
	const maxReceiptSize = 1 << 20
	if b.buffer.Len()+len(p) > maxReceiptSize {
		return 0, errors.New("adapter receipt exceeds 1 MiB")
	}
	return b.buffer.Write(p)
}

func offlineModelSample() modelSample {
	calls := 0
	return func(ctx context.Context, _ string, input string) (modelReceipt, error) {
		if err := ctx.Err(); err != nil {
			return modelReceipt{}, err
		}
		calls++
		line := "离线模拟回合。"
		var role struct{ Reader *string }
		if err := json.Unmarshal([]byte(input), &role); err != nil {
			return modelReceipt{}, err
		}
		if role.Reader != nil {
			text, err := json.Marshal(map[string]string{"line": line, "mood": "calm", "cue": ""})
			if err != nil {
				return modelReceipt{}, err
			}
			line = string(text)
		}
		return modelReceipt{ID: fmt.Sprintf("offline-%03d", calls), Model: "offline-simulation", Text: line}, nil
	}
}
