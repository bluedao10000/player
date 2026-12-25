package storysession

import (
	"context"
	"errors"
	"testing"

	"folio.local/apps/api/global/internal/agentclient"
)

func TestSceneJobSettlement(t *testing.T) {
	for _, tc := range []struct {
		name         string
		err          error
		shutdown     bool
		failures     int
		status       string
		count, delay int
		stage        string
	}{
		{"legacy pending", ErrPending, false, 2, "queued", 2, 2, ""},
		{"busy", &BusyError{Delay: 120}, false, 0, "queued", 0, 120, ""},
		{"busy near limit", &BusyError{Delay: 400}, false, 3, "queued", 3, 300, ""},
		{"not admitted shutdown", context.Canceled, true, 3, "queued", 3, 2, ""},
		{"stage first failure", ErrDeadline, false, 0, "queued", 1, 15, ""},
		{"stage second failure", ErrDeadline, false, 1, "queued", 2, 30, ""},
		{"local deadline third failure", context.DeadlineExceeded, false, 2, "queued", 3, 60, ""},
		{"stage fourth failure", ErrDeadline, false, 3, "failed", 4, 0, "generation"},
		{"auth missing", &AuthError{Lane: agentclient.ReaderCN, Status: 401}, false, 0, "failed", 0, 0, "agent_auth"},
		{"auth scope", &AuthError{Lane: agentclient.ReaderGlobal, Status: 403}, false, 1, "failed", 1, 0, "agent_auth"},
		{"ordinary failure", errors.New("fixed"), false, 1, "queued", 2, 2, ""},
		{"interrupted response", agentclient.ErrReadReply, false, 0, "queued", 1, 2, ""},
		{"historical diagnostic", NewDiagnostic("review", []string{"private"}), false, 0, "failed", 0, 0, "review"},
		{"finished", nil, false, 0, "done", 0, 0, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := settleJob(tc.err, tc.failures, tc.shutdown)
			var stage string
			if result.diagnostic != nil {
				stage = result.diagnostic.Stage
			}
			if result.status != tc.status || result.failures != tc.count || result.delay != tc.delay || stage != tc.stage ||
				(result.status == "failed") != (result.code != nil) ||
				(stage == "agent_auth") != (result.operatorError != nil) {
				t.Fatalf("unexpected settlement: %+v", result)
			}
		})
	}
}
