package knowledge

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"strings"
	"testing"

	queries "folio.local/apps/api/global/internal/repository/queries/knowledge"
	"folio.local/apps/api/global/internal/testsupport"
	sqltest "folio.local/apps/api/global/internal/testsupport/fixtures"
	"github.com/jackc/pgx/v5"
)

func TestAttachEpisodeSourceBundle(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, sqltest.CreateNarutoEdition); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("testdata/naruto-tv-2002.json")
	if err != nil {
		t.Fatal(err)
	}
	var edition editionPlan
	if err = json.Unmarshal(raw, &edition); err != nil {
		t.Fatal(err)
	}
	if err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return registerEdition(ctx, tx, edition) }); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, sqltest.SeedBlockedSourceBundleRequests); err != nil {
		t.Fatal(err)
	}
	rules := `{"version":1,"guide":"paired","officialRule":{"kind":"json_episode_list","episode":"episode","title":"title","body":"text"},"guideRule":{"kind":"html_episode_article","heading":"h1","body":"article > p"}}`
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(rules)))
	proof := fmt.Sprintf(`[{"episode":6,"pageSha256":%q,"textSha256":%q},{"episode":7,"pageSha256":%q,"textSha256":%q}]`, digest, digest, digest, digest)
	verified := fmt.Sprintf(`{"sourceRules":%s,"ruleSha256":%q,"sources":[
{"number":6,"title":"Episode Six","official":"https://naruto-official.com/en/anime/","guide":"https://skypenguin.net/fixture-6/"},
{"number":7,"title":"Episode Seven","official":"https://naruto-official.com/en/anime/","guide":"https://skypenguin.net/fixture-7/"}],
"proofs":{"official":%s,"guide":%s}}`, rules, digest, proof, proof)
	// An article headline may differ from the catalog title only with an
	// episode-specific link proof from the same publisher.
	indexed := strings.Replace(verified, `"title":"Episode Six",`,
		`"title":"Episode Six","guideTitle":"第6話 Review","guideIndex":"https://skypenguin.net/index/",`, 1)
	if _, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(indexed)); err == nil {
		t.Fatal("accepted alternate article title without its catalog link proof")
	}
	indexed = strings.Replace(indexed, `"proofs":{`, `"proofs":{"guideIndex":`+proof+`,`, 1)
	wrongHost := strings.Replace(indexed, "https://skypenguin.net/index/", "https://example.com/index/", 1)
	if _, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(wrongHost)); err == nil {
		t.Fatal("accepted a different publisher as the article index")
	}
	verified = indexed
	if _, err := db.Exec(ctx, sqltest.SeedUnreconciledSourceReservation); err != nil {
		t.Fatal(err)
	}
	// The unapproved hold blocks attachment only for its own episode.
	first, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(verified))
	if err != nil || first != 1 {
		t.Fatalf("unapproved hold: attached %d: %v", first, err)
	}
	if _, err := db.Exec(ctx, sqltest.AuthorizeRemainingSourceBudget); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int64{1, 0} {
		got, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(verified))
		if err != nil || got != want {
			t.Fatalf("updated %d, want %d: %v", got, want, err)
		}
	}
	var remaining int64
	var actual *int64
	if err := db.QueryRow(ctx, sqltest.RemainingSourceBudget).Scan(&remaining, &actual); err != nil || remaining != 28000 || actual != nil {
		t.Fatalf("unresolved reservation changed: remaining=%d actual=%v err=%v", remaining, actual, err)
	}
	var count int
	if err := db.QueryRow(ctx, sqltest.AttachedSourceBundleCount, digest).Scan(&count); err != nil || count != 2 {
		t.Fatalf("attached %d: %v", count, err)
	}
	if _, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(strings.Replace(verified, "article > p", "body", 1))); err == nil {
		t.Fatal("accepted a source rule changed after validation")
	}
	if _, err := db.Exec(ctx, sqltest.MoveSourceBundleToConfiguration); err != nil {
		t.Fatal(err)
	}
	var id, world, brief string
	var revision, number int
	var template []byte
	if err := db.QueryRow(ctx, queries.Configuration["Next"]).Scan(&id, &revision, &world, &number, &brief, &template); err != nil {
		t.Fatal(err)
	}
	var input struct {
		People       []struct{ Slug string }
		SourceBundle struct {
			Number     int
			RuleSHA256 string
		}
	}
	if err := json.Unmarshal(template, &input); err != nil || number != 6 || input.SourceBundle.Number != 6 || input.SourceBundle.RuleSHA256 != digest {
		t.Fatalf("configuration received wrong source bundle: number=%d err=%v", number, err)
	}
	// Iruka and Konohamaru last appeared before the nearest template (episode 5).
	counts := map[string]int{}
	for _, person := range input.People {
		counts[person.Slug]++
	}
	if counts["iruka"] != 1 || counts["konohamaru"] != 1 || counts["naruto"] != 1 {
		t.Fatalf("configuration cast dropped or duplicated a registered character: %v", counts)
	}
	checkpoint := json.RawMessage(`{"fingerprint":"example","draft":{"title":"测试提纲"}}`)
	for _, tc := range []struct {
		rev  int
		want int64
	}{{revision + 1, 0}, {revision, 1}} {
		tag, err := db.Exec(ctx, queries.Configuration["SaveOutline"], id, tc.rev, number, checkpoint)
		if err != nil || tag.RowsAffected() != tc.want {
			t.Fatalf("save configuration outline: %v %v", tag, err)
		}
	}
	if err := db.QueryRow(ctx, queries.Configuration["Next"]).Scan(&id, &revision, &world, &number, &brief, &template); err != nil {
		t.Fatal(err)
	}
	var saved struct{ ConfigurationOutline struct{ Fingerprint string } }
	if err := json.Unmarshal(template, &saved); err != nil || saved.ConfigurationOutline.Fingerprint != "example" {
		t.Fatalf("outline was not retained: %v", err)
	}

}

// 续作的来源集号带季偏移：回执按来源集号留证，配置沿用 bundle 声明的偏移。
func TestAttachEpisodeSourceBundleSourceOffset(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, sqltest.CreateNarutoEdition); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("testdata/naruto-tv-2002.json")
	if err != nil {
		t.Fatal(err)
	}
	var edition editionPlan
	if err = json.Unmarshal(raw, &edition); err != nil {
		t.Fatal(err)
	}
	if err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return registerEdition(ctx, tx, edition) }); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, sqltest.SeedBlockedSourceBundleRequests); err != nil {
		t.Fatal(err)
	}
	rules := `{"version":1,"guide":"paired","officialRule":{"kind":"json_episode_list","episode":"episode","title":"title","body":"text"},"guideRule":{"kind":"html_episode_article","heading":"h1","body":"article > p"}}`
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(rules)))
	verified := func(proofs string) string {
		return fmt.Sprintf(`{"sourceRules":%s,"ruleSha256":%q,"sources":[
{"number":6,"sourceNumber":16,"title":"Episode Six","official":"https://naruto-official.com/en/anime/","guide":"https://skypenguin.net/fixture-6/"},
{"number":7,"sourceNumber":17,"title":"Episode Seven","official":"https://naruto-official.com/en/anime/","guide":"https://skypenguin.net/fixture-7/"}],
"proofs":{"official":%s,"guide":%s}}`, rules, digest, proofs, proofs)
	}
	proofs := func(from int) string {
		row := fmt.Sprintf(`{"episode":%d,"pageSha256":%q,"textSha256":%q}`, from, digest, digest)
		return "[" + row + "," + fmt.Sprintf(`{"episode":%d,"pageSha256":%q,"textSha256":%q}`, from+1, digest, digest) + "]"
	}
	if _, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(verified(proofs(6)))); err == nil {
		t.Fatal("accepted proofs recorded at the world number instead of the source number")
	}
	for _, want := range []int64{2, 0} {
		got, err := AttachEpisodeSourceBundle(ctx, db, "naruto-tv-2002", strings.NewReader(verified(proofs(16))))
		if err != nil || got != want {
			t.Fatalf("updated %d, want %d: %v", got, want, err)
		}
	}
	if _, err := db.Exec(ctx, sqltest.MoveSourceBundleToConfiguration); err != nil {
		t.Fatal(err)
	}
	var id, world, brief string
	var revision, number int
	var template []byte
	if err := db.QueryRow(ctx, queries.Configuration["Next"]).Scan(&id, &revision, &world, &number, &brief, &template); err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	var bundle map[string]any
	if err := json.Unmarshal(template, &fields); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(fields["sourceBundle"], &bundle); err != nil || bundle["sourceNumber"] != float64(16) {
		t.Fatalf("source bundle lost the offset: %v %v", bundle, err)
	}
	register := func(sourceNumber int) error {
		spec := map[string]any{}
		maps.Copy(spec, bundle)
		spec["sourceNumber"] = sourceNumber
		raw, err := json.Marshal(spec)
		if err != nil {
			t.Fatal(err)
		}
		return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			return RegisterEpisodeConfiguration(ctx, tx, id, revision, number, template, EpisodeConfiguration{Spec: raw})
		})
	}
	if err := register(17); err == nil || err.Error() != "来源超出已登记的同版本规则" {
		t.Fatalf("configuration accepted a different offset: %v", err)
	}
	if err := register(16); err != nil && err.Error() == "来源超出已登记的同版本规则" {
		t.Fatal("configuration rejected the offset declared by the bundle")
	}
}
