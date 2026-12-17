package dialogueeval

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestLabCaptureFailedPrefixStaysInItsPair(t *testing.T) {
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	fake := offlineModelSample()
	failure := errors.New("synthetic adapter failure")
	calls := 0
	var nextCaseInput string
	sample := func(ctx context.Context, system, input string) (modelReceipt, error) {
		calls++
		switch calls {
		case 5: // A, R02, first turn
			return modelReceipt{}, failure
		case 6: // A, R04, first turn
			nextCaseInput = input
		}
		return fake(ctx, system, input)
	}
	var rows []captureRow
	err = runLab(t.Context(), fixture, sample, func(row captureRow) error {
		rows = append(rows, row)
		return nil
	})
	if !errors.Is(err, failure) || len(rows) != 240 || calls != 229 {
		t.Fatalf("capture rows=%d calls=%d err=%v", len(rows), calls, err)
	}
	for _, row := range rows {
		want := ""
		if row.Variant == "A" && (row.CaseID == "R02" || row.CaseID == "R03") {
			want = "blocked"
			if row.Turn == 1 {
				want = "adapter"
			}
			if row.Answer != "" || row.Receipt != nil || (row.CaseID == "R03" && row.ModelCalls != 0) {
				t.Fatalf("failed pair retained generation: %+v", row)
			}
		}
		if row.ErrorType != want {
			t.Fatalf("%s/%s turn %d error=%q want %q", row.Variant, row.CaseID, row.Turn, row.ErrorType, want)
		}
	}
	if strings.Contains(nextCaseInput, rows[4].Question) || !strings.Contains(nextCaseInput, rows[12].Question) {
		t.Fatal("failed pair changed the next independent case input")
	}
}

func TestLabAdapterReceiptBufferLimitsCopy(t *testing.T) {
	const limit = 1 << 20
	var buffer receiptBuffer
	source := io.LimitReader(strings.NewReader(strings.Repeat("x", limit+1)), limit+1)
	if copied, err := io.Copy(&buffer, source); err == nil || copied != limit || buffer.buffer.Len() != limit {
		t.Fatalf("oversize receipt copied %d bytes, buffer size %d, err=%v", copied, buffer.buffer.Len(), err)
	}
}
