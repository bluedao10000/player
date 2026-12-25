// A channel publishes a complete work. Each subscriber advances its own head in
// a local transaction. Database identities for individual editions are local.
package knowledge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strconv"

	catalog "folio.local/apps/api/content/internal/repository/queries/catalog"
	cq "folio.local/apps/api/content/internal/repository/queries/companion"
	q "folio.local/apps/api/content/internal/repository/queries/knowledge"
	"folio.local/apps/api/content/internal/service/companion"
	"github.com/jackc/pgx/v5"
)

type publishedPack struct {
	Digest   string                  `json:"digest"`
	Manifest companion.Manifest      `json:"manifest"`
	Base     companion.Base          `json:"base"`
	Episodes []companion.EpisodePack `json:"episodes"`
}
type publicWork struct {
	Assets        map[string]feedAsset       `json:"assets,omitempty"`
	SourceVersion int64                      `json:"source_version"`
	Pack          *publishedPack             `json:"companion,omitempty"`
	ID            string                     `json:"id"`
	Kind          string                     `json:"format"`
	Origin        string                     `json:"origin"`
	World         worldManifest              `json:"edition"`
	Pages         map[string]json.RawMessage `json:"pages"`
}

type editionSnapshot struct {
	Schema   int         `json:"schema"`
	Market   string      `json:"market"`
	Work     string      `json:"work"`
	Revision int64       `json:"revision"`
	Content  *publicWork `json:"content"` // nil is an explicit withdrawal.
}
type KnowledgeRelease struct {
	Snapshot editionSnapshot `json:"snapshot"`
	SHA256   string          `json:"sha256"`
}

func checksum(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}
func validMarket(m string) bool { return m == "cn" }

func PublishKnowledge(ctx context.Context, db *pgx.Conn, market, slug string, withdraw bool) (KnowledgeRelease, error) {
	var out KnowledgeRelease
	if !validMarket(market) || !worldSlug.MatchString(slug) {
		return out, errors.New("expected cn and a work slug")
	}
	err := pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead}, func(tx pgx.Tx) error {
		snap := editionSnapshot{Schema: 1, Market: market, Work: slug}
		if !withdraw {
			work, err := publicEdition(ctx, tx, slug)
			if err != nil {
				return err
			}
			snap.Content = work
		}
		hash, err := checksum(snap.Content)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, q.UpsertChannelHead, market, slug, hash).Scan(&snap.Revision)
		if err != nil {
			return err
		}
		out.Snapshot = snap
		out.SHA256, err = checksum(snap)
		return err
	})
	return out, err
}

func publicEdition(ctx context.Context, tx pgx.Tx, slug string) (*publicWork, error) {
	var w publicWork
	var manifest []byte
	err := tx.QueryRow(ctx, q.ReadPublicEdition, slug).Scan(&w.SourceVersion, &w.ID, &w.Kind, &w.Origin, &manifest)
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(manifest, &w.World); err != nil {
		return nil, err
	}
	if err = w.World.validate(); err != nil {
		return nil, err
	}
	w.Pages, err = publicPages(ctx, tx, slug)
	if err != nil {
		return nil, err
	}
	var members json.RawMessage
	if err = tx.QueryRow(ctx, q.ReadEditionMembers, w.SourceVersion).Scan(&members); err != nil {
		return nil, err
	}
	w.Pages["members"] = members
	var set int64
	err = tx.QueryRow(ctx, cq.ActiveSet, w.SourceVersion).Scan(&set)
	if err == nil {
		pack := &publishedPack{}
		if err = tx.QueryRow(ctx, cq.PackSet, set, w.SourceVersion).Scan(&pack.Digest, &pack.Manifest, &pack.Base); err != nil {
			return nil, err
		}
		pack.Episodes, err = companion.Episodes(ctx, tx, set)
		if err != nil {
			return nil, err
		}
		w.Pack = pack
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if err = collectAssets(&w, os.Getenv("KNOWLEDGE_ARCHIVE_DIR")); err != nil {
		return nil, err
	}
	return &w, nil
}

func publicPages(ctx context.Context, tx pgx.Tx, slug string) (map[string]json.RawMessage, error) {
	pages := map[string]json.RawMessage{}
	fetch := func(key, sql string, args ...any) error {
		var b []byte
		if err := tx.QueryRow(ctx, sql, args...).Scan(&b); err != nil {
			return err
		}
		if !json.Valid(b) || bytes.Equal(b, []byte("null")) {
			return fmt.Errorf("missing public projection %s", key)
		}
		pages[key] = b
		return nil
	}
	if err := fetch("world", catalog.World, slug); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, q.ListPublicResources, slug)
	if err != nil {
		return nil, err
	}
	type resource struct{ Kind, Item string }
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[resource])
	if err != nil {
		return nil, err
	}
	queries := map[string]string{"chapter": catalog.Chapter, "character": catalog.Character, "scene": catalog.Scene}
	for _, v := range items {
		if err = fetch(v.Kind+"/"+v.Item, queries[v.Kind], slug, v.Item); err != nil {
			return nil, err
		}
	}
	for key, query := range map[string]string{"home": catalog.HomeWorlds, "discovery": catalog.Discovery} {
		err = fetch(key, fmt.Sprintf(q.FeedPageBySlug, query), slug)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
	}
	return pages, nil
}

func InstallKnowledge(ctx context.Context, db *pgx.Conn, market string, r KnowledgeRelease) error {
	s := r.Snapshot
	if !validMarket(market) || s.Schema != 1 || s.Market != market || s.Revision < 1 || !worldSlug.MatchString(s.Work) {
		return errors.New("incompatible knowledge release")
	}
	hash, err := checksum(s)
	if err != nil || hash != r.SHA256 {
		return errors.New("knowledge release checksum mismatch")
	}
	if s.Content != nil {
		if s.Content.World.Slug != s.Work || len(s.Content.Pages["world"]) == 0 {
			return errors.New("work identity mismatch")
		}
		if err = s.Content.World.validate(); err != nil {
			return err
		}
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.LockFeedInstallation, s.Work); err != nil {
			return err
		}
		var revision int64
		var current, priorMarket string
		err := tx.QueryRow(ctx, q.ReadSiteHead, s.Work).Scan(&revision, &current, &priorMarket)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if revision > 0 && priorMarket != market {
			return errors.New("site subscription market differs")
		}
		if revision > s.Revision {
			return errors.New("stale knowledge release")
		}
		if revision == s.Revision {
			if current == r.SHA256 {
				return nil
			}
			return errors.New("conflicting knowledge revision")
		}
		if s.Content == nil {
			_, err = tx.Exec(ctx, q.DeactivateSiteWork, s.Work)
		} else {
			err = installPublicEdition(ctx, tx, s)
		}
		if err != nil {
			return err
		}
		var pages any = "{}"
		var upstreamID *string
		if w := s.Content; w != nil {
			upstreamID = &w.ID
			var local string
			if err = tx.QueryRow(ctx, q.WorldIDBySlug, s.Work).Scan(&local); err != nil {
				return err
			}
			pages = w.Pages
			if local != w.ID {
				mapped, err := mapPageIDs(w.Pages, w.ID, local)
				if err != nil {
					return err
				}
				pages = mapped
			}
		}
		tag, err := tx.Exec(ctx, q.UpsertSiteHead, s.Work, market, s.Revision, r.SHA256, pages, upstreamID)
		if err == nil && tag.RowsAffected() != 1 {
			return errors.New("another source owns this work slug")
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, q.ClearSiteAssetRefs, s.Work); err != nil {
			return err
		}
		if s.Content != nil {
			for id, a := range s.Content.Assets {
				if err = a.validate(id); err != nil {
					return err
				}
				if _, err = tx.Exec(ctx, q.InsertSiteAsset, id, a.MIME, a.Bytes); err != nil {
					return err
				}
				if _, err = tx.Exec(ctx, q.InsertSiteAssetRef, s.Work, id); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func installPublicEdition(ctx context.Context, tx pgx.Tx, s editionSnapshot) error {
	w := s.Content
	edition := w.World
	var source int
	err := tx.QueryRow(ctx, q.EnsureFeedSource, "feed/"+s.Market+"/"+s.Work, s.Work).Scan(&source)
	if err != nil {
		return err
	}
	var run string
	err = tx.QueryRow(ctx, q.InsertFeedSyncRun, source).Scan(&run)
	if err != nil {
		return err
	}
	var v int64
	releaseHash, err := checksum(w)
	if err != nil {
		return err
	}
	ver := strconv.FormatInt(s.Revision, 10)
	err = tx.QueryRow(ctx, q.InsertFeedSourceVersion, source, ver, releaseHash, run).Scan(&v)
	if err != nil {
		return err
	}
	// Preserve an existing installation's work UUID so reader bookmarks retain their owner.
	id := w.ID
	err = tx.QueryRow(ctx, q.WorldIDBySlug, s.Work).Scan(&id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if _, err = tx.Exec(ctx, q.UpsertFeedWork, id, edition.Name, w.Kind, edition.Intro); err != nil {
		return err
	}
	var other bool
	if err = tx.QueryRow(ctx, q.HasOtherWorldSlug, id, s.Work).Scan(&other); err != nil {
		return err
	}
	if other {
		return errors.New("work UUID is already bound to another slug")
	}
	if _, err = tx.Exec(ctx, q.PublishWorldRelease, v, id); err != nil {
		return err
	}
	if err = storeWorldGraph(ctx, tx, edition, v, w.Origin == "external"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, q.SaveWorld, id, s.Work, v, edition.Name, edition.Edition, edition.Intro, edition.CastTitle, edition.Image, w.Origin); err != nil {
		return err
	}
	if pack := w.Pack; pack != nil {
		manifest := pack.Manifest
		manifest.Members = slices.Clone(manifest.Members)
		manifest.Sources = maps.Clone(manifest.Sources)
		for i := range manifest.Members {
			manifest.Members[i].AcceptanceID = nil
		}
		for k, src := range manifest.Sources {
			if src.Edition == fmt.Sprintf("%s@%d", s.Work, w.SourceVersion) {
				src.Edition = fmt.Sprintf("%s@%d", s.Work, v)
				manifest.Sources[k] = src
			}
		}
		var set int64
		if err = tx.QueryRow(ctx, cq.StageSet, v, pack.Digest, manifest, pack.Base).Scan(&set); err != nil {
			return err
		}
		for _, ep := range pack.Episodes {
			x := ep.EpisodeData
			if _, err = tx.Exec(ctx, cq.StageEpisode, set, ep.Chapter, ep.Episode, ep.Position, x.Summary, x.Entities, x.SearchTags, x.Body); err != nil {
				return err
			}
		}
		if _, err = tx.Exec(ctx, cq.Activate, v, set); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(ctx, `LOCK TABLE home_world_slots IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	if _, onHome := w.Pages["home"]; onHome {
		_, err = tx.Exec(ctx, q.AssignFeedHomeSlot, edition.Position, id)
	} else {
		_, err = tx.Exec(ctx, q.ClearFeedHomeSlot, id)
	}
	return err
}

// Keep old reader URLs and work detail requests on the same local UUID when a
// previously seeded station adopts the upstream edition.
func mapPageIDs(pages map[string]json.RawMessage, upstream, local string) (map[string]json.RawMessage, error) {
	out := make(map[string]json.RawMessage, len(pages))
	var visit func(any)
	visit = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for key, child := range x {
				if key == "work_id" && child == upstream {
					x[key] = local
				} else {
					visit(child)
				}
			}
		case []any:
			for _, child := range x {
				visit(child)
			}
		}
	}
	for key, raw := range pages {
		var value any
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		if err := d.Decode(&value); err != nil {
			return nil, err
		}
		visit(value)
		b, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		out[key] = b
	}
	return out, nil
}
