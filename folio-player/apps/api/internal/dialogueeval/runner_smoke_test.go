package dialogueeval

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio.local/agent/exploration"
)

func TestDialogueOfflineReplay(t *testing.T) {
	fixture, err := loadLabFixture(fixtureDir)
	if err != nil {
		t.Fatal(err)
	}
	sample, calls, count := offlineModelSample(), 0, 0
	rows := map[[2]string][]captureRow{}
	err = runLab(t.Context(), fixture, func(ctx context.Context, system, input string) (modelReceipt, error) {
		calls++
		return sample(ctx, system, input)
	}, func(row captureRow) error {
		count++
		key := [2]string{row.Variant, row.CaseID}
		rows[key] = append(rows[key], row)
		return nil
	})
	if err != nil || calls != 235 || count != 240 || len(rows) != 60 {
		t.Fatalf("offline replay: %d calls, %d rows, %d case groups, error %v", calls, count, len(rows), err)
	}
	for _, arm := range []string{"A", "B", "C", "D", "E"} {
		for _, c := range fixture.Cases {
			turns := rows[[2]string{arm, c.ID}]
			if len(turns) != 4 {
				t.Fatalf("%s/%s has %d turns", arm, c.ID, len(turns))
			}
			for i, row := range turns {
				if row.Turn != i+1 || row.Question != c.Turns[i].Reader || row.Receipt == nil ||
					(row.ModelCalls == 0) != (c.ID == "R03" && i == 0) {
					t.Fatalf("%s/%s turn %d invalid capture", arm, c.ID, i+1)
				}
			}
		}
		left, right := rows[[2]string{arm, "R02"}], rows[[2]string{arm, "R03"}]
		if right[0].ReusedFrom != "R02" || left[0].Answer != right[0].Answer || left[0].RequestSHA256 != right[0].RequestSHA256 ||
			!reflect.DeepEqual(left[0].Receipt, right[0].Receipt) || left[1].Receipt.ID == right[1].Receipt.ID {
			t.Fatalf("arm %s did not share only the first paired turn", arm)
		}
		if arm == "A" || arm == "B" {
			continue
		}
		for _, id := range []string{"Q01", "Q05"} {
			turns := rows[[2]string{arm, id}]
			material := fixture.Cuts[turns[0].Anchor]
			replayCompanionTone(t, arm, id, turns, material, sample)
		}
	}
}

func replayCompanionTone(t *testing.T, arm, id string, turns []captureRow, material cut, sample modelSample) {
	t.Helper()
	memeIDs := map[string]bool{}
	for _, card := range material.Cards {
		memeIDs[card.ID] = card.Kind == "meme"
	}
	hasMeme := func(groups ...[]string) bool {
		return slices.ContainsFunc(groups, func(ids []string) bool {
			return slices.ContainsFunc(ids, func(id string) bool { return memeIDs[id] })
		})
	}
	if !hasMeme(turns[0].Trace.Selected, turns[1].Trace.Selected) {
		t.Fatalf("%s/%s did not retrieve a meme before the tone change", arm, id)
	}
	var prior session
	for i, turn := range turns {
		if i >= 2 && hasMeme(turn.Trace.Flat, turn.Trace.Related, turn.Trace.Selected) {
			t.Fatalf("%s/%s turn %d still retrieved a meme", arm, id, i+1)
		}
		prior.History = append(prior.History, exploration.HistoryEntry{Question: turn.Question, Answer: turn.Answer})
	}
	r := request{Mode: "companion", Anchor: turns[0].Anchor, Variant: arm, Cut: material, Prior: prior, Question: "现在可以继续开玩笑了。" + turns[0].Question}
	_, trace, err := play(t.Context(), r, func(ctx context.Context, system, input string) (string, error) {
		receipt, err := sample(ctx, system, input)
		return receipt.Text, err
	})
	if err != nil || !hasMeme(trace.Selected) || (arm != "C" && !strings.HasPrefix(trace.State, "可接梗（本轮）")) {
		t.Fatalf("%s/%s reopening the joke failed: trace %+v, error %v", arm, id, trace, err)
	}
}
