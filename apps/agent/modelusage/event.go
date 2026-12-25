// Package modelusage defines the immutable dispatch identity and final model receipt.
// Business databases retain their own storage and recovery policies.
package modelusage

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"time"
)

type Event struct {
	IdempotencyKey string          `json:"idempotency_key,omitempty"`
	Account        string          `json:"account"`
	Size           string          `json:"size,omitempty"`
	Quality        string          `json:"quality,omitempty"`
	ID             string          `json:"id"`
	Purpose        string          `json:"purpose"`
	Operation      string          `json:"operation"`
	Subject        string          `json:"subject"`
	Endpoint       string          `json:"endpoint"`
	Model          string          `json:"model"`
	Started        time.Time       `json:"started"`
	Finished       *time.Time      `json:"finished,omitempty"`
	Outcome        string          `json:"outcome"`
	Status         int             `json:"status,omitempty"`
	Request        string          `json:"request,omitempty"`
	Response       string          `json:"response,omitempty"`
	Resolved       string          `json:"resolved,omitempty"`
	Usage          json.RawMessage `json:"usage,omitempty"`
	Images         *int            `json:"images,omitempty"`
	TextParameters *TextParameters `json:"text_parameters,omitempty"`
}

type TextParameters struct {
	ReasoningEffort string   `json:"reasoning_effort,omitempty"`
	Temperature     *float64 `json:"temperature,omitempty"`
}

func NewID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&15 | 64
	b[8] = b[8]&63 | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
