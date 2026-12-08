package knowledge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	q "anime-agent/api/internal/repository/queries/knowledge"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const DefaultCompanionImageModel = "doubao-seedream-5-5-261028"

var companionCoordinate = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
var companionRevision = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,96}$`)
var companionDigest = regexp.MustCompile(`^[a-f0-9]{64}$`)

type CompanionReference struct {
	Usage     string `json:"usage"`
	Target    string `json:"target"`
	AssetID   string `json:"asset_id,omitempty"`
	PublicSHA string `json:"public_sha,omitempty"`
}

type CompanionMediaTarget struct {
	Work                 string               `json:"work"`
	Usage                string               `json:"usage"`
	Target               string               `json:"target"`
	Chapter              string               `json:"chapter"`
	Scene                string               `json:"scene"`
	Block                string               `json:"block"`
	SourceHref           string               `json:"source_href"`
	DisplayBasis         string               `json:"display_basis"`
	ReferenceBasis       string               `json:"reference_basis"`
	OutputReferenceBasis string               `json:"output_reference_basis,omitempty"`
	References           []CompanionReference `json:"references"`
	RecipeVersion        string               `json:"recipe_version"`
	Brief                string               `json:"brief"`
	ReservedMicros       int64                `json:"reserved_micros"`
	Required             bool                 `json:"required"`
	Reveals              bool                 `json:"reveals"`
}

func RegisterCompanionMedia(ctx context.Context, db *pgxpool.Pool, t CompanionMediaTarget) error {
	if !planSlug.MatchString(t.Work) || !companionRevision.MatchString(t.RecipeVersion) || strings.TrimSpace(t.Brief) == "" ||
		len([]rune(t.Brief)) > 500 || strings.TrimSpace(t.DisplayBasis) == "" || t.ReservedMicros < 1 || t.ReservedMicros > 1_000_000_000 ||
		len(t.References) > 2 || len(t.References) > 0 && strings.TrimSpace(t.ReferenceBasis) == "" {
		return errors.New("invalid target, recipe, rights or reserved cost")
	}
	kind, slug := "scene", t.Scene
	if slug == "" {
		slug = t.Chapter
	}
	placement := "scene"
	if t.Usage == "portrait" {
		kind, slug, placement = "portrait", t.Target, "portrait"
		if !planSlug.MatchString(slug) || t.Scene != "" || t.Block != "" || t.Chapter != "" && !planSlug.MatchString(t.Chapter) ||
			(t.SourceHref != "/work/"+t.Work+"/character/"+slug && t.SourceHref != "/character/"+slug) {
			return errors.New("invalid portrait target or source")
		}
	} else if t.Usage != "scene" || !planSlug.MatchString(t.Chapter) || t.Scene != "" && !planSlug.MatchString(t.Scene) ||
		!companionCoordinate.MatchString(t.Block) || t.Target != strings.Join([]string{t.Chapter, t.Scene, t.Block}, "/") ||
		(t.SourceHref != "/work/"+t.Work+"/scene/"+t.Scene || t.Scene == "") &&
			t.SourceHref != "/work/"+t.Work+"/chapter/"+t.Chapter+"#reading-"+t.Block &&
			t.SourceHref != "/story/"+t.Chapter+"#reading-"+t.Block {
		return errors.New("invalid scene target or source")
	}
	if t.Reveals && t.Chapter == "" {
		return errors.New("revealing art needs an earliest chapter")
	}
	seen := map[string]bool{}
	for _, ref := range t.References {
		key := ref.Usage + "/" + ref.Target
		if (ref.Usage != "portrait" && ref.Usage != "scene") || ref.Target == "" || seen[key] ||
			ref.Usage == t.Usage && ref.Target == t.Target ||
			(ref.AssetID != "" || ref.PublicSHA != "") && (!companionDigest.MatchString(ref.AssetID) || !companionDigest.MatchString(ref.PublicSHA)) {
			return errors.New("invalid or duplicate reference")
		}
		seen[key] = true
	}
	if t.References == nil {
		t.References = []CompanionReference{}
	}
	spec := map[string]any{"kind": kind, "placement": placement, "brief": t.Brief, "title": slug, "sourceHref": t.SourceHref}
	tag, err := db.Exec(ctx, q.CompanionMediaRegister, t.Work, t.Usage, t.Target, slug, t.Chapter, t.Scene, t.Block,
		t.SourceHref, t.DisplayBasis, nullableCompanionBasis(t.ReferenceBasis), t.References, t.RecipeVersion, spec,
		t.ReservedMicros, t.Required, t.Reveals, nullableCompanionBasis(t.OutputReferenceBasis))
	if err == nil && tag.RowsAffected() != 1 {
		return errors.New("target is outside the published release")
	}
	return err
}

func nullableCompanionBasis(basis string) *string {
	basis = strings.TrimSpace(basis)
	if basis == "" {
		return nil
	}
	return &basis
}

type CompanionScanOptions struct {
	Work, Target, Batch, Model string
	MaxJobs                    int
	MaxMicros                  int64
	DryRun                     bool
}

type CompanionScanResult struct {
	Work           string `json:"work"`
	Usage          string `json:"usage"`
	Target         string `json:"target"`
	RefDigest      string `json:"ref_digest"`
	Recipe         string `json:"recipe_version"`
	Slot           int    `json:"slot,omitempty"`
	Reason         string `json:"reason"`
	ReservedMicros int64  `json:"reserved_micros"`
}

type companionScanRow struct {
	Version                                                                                                          int64
	Work, Usage, Target, JobSlug, Chapter, Scene, Block, SourceHref, DisplayBasis, ReferenceBasis, Recipe, RefDigest string
	ReservedMicros                                                                                                   int64
	Spec                                                                                                             json.RawMessage
	Slot                                                                                                             int
	Reason                                                                                                           string
}

func ScanCompanionMedia(ctx context.Context, db *pgxpool.Pool, opts CompanionScanOptions) ([]CompanionScanResult, error) {
	out := []CompanionScanResult{}
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var err error
		out, err = scanCompanionMedia(ctx, tx, opts)
		return err
	})
	return out, err
}

func scanCompanionMedia(ctx context.Context, tx pgx.Tx, opts CompanionScanOptions) ([]CompanionScanResult, error) {
	if opts.MaxJobs < 1 || opts.MaxJobs > 100 || opts.MaxMicros < 1 || opts.MaxMicros > 100_000_000_000 ||
		opts.Batch != "" && !companionRevision.MatchString(opts.Batch) {
		return nil, errors.New("positive daily job and cost ceilings are required")
	}
	if opts.Model == "" {
		opts.Model = DefaultCompanionImageModel
	}
	if !companionRevision.MatchString(opts.Model) {
		return nil, errors.New("invalid Ark model")
	}
	if _, err := tx.Exec(ctx, q.CompanionMediaScanLock); err != nil {
		return nil, err
	}
	var jobs int
	var total int64
	if err := tx.QueryRow(ctx, q.CompanionMediaBudget).Scan(&jobs, &total); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, q.CompanionMediaScan, opts.Work, opts.Target)
	if err != nil {
		return nil, err
	}
	prepared, err := pgx.CollectRows(rows, pgx.RowToStructByPos[companionScanRow])
	if err != nil {
		return nil, err
	}
	result := make([]CompanionScanResult, 0, len(prepared))
	for _, p := range prepared {
		item := CompanionScanResult{p.Work, p.Usage, p.Target, p.RefDigest, p.Recipe, p.Slot, p.Reason, p.ReservedMicros}
		switch p.Reason {
		case "new_chapter", "observed_gap", "approved_gap", "reference_changed":
			if jobs >= opts.MaxJobs || p.ReservedMicros > opts.MaxMicros-total {
				item.Reason = "daily_budget_exhausted"
			} else {
				item.Reason = "selected_" + p.Reason
				jobs++
				total += p.ReservedMicros
				if !opts.DryRun {
					err = tx.QueryRow(ctx, q.CompanionMediaAdmit, p.Version, p.Work, p.Usage, p.Target, p.JobSlug,
						p.RefDigest, p.Usage, p.Recipe, opts.Batch, p.ReservedMicros, p.Spec, p.SourceHref, p.DisplayBasis, p.ReferenceBasis, opts.Model).Scan(&item.Slot)
					if err != nil {
						return nil, err
					}
				}
			}
		}
		result = append(result, item)
	}
	return result, nil
}

func RevokeCompanionMedia(ctx context.Context, db *pgxpool.Pool, slot, round int, asset string) error {
	if (slot > 0) == (asset != "") || slot > 0 && round != 1 && round != 2 || asset != "" && !companionDigest.MatchString(asset) {
		return errors.New("use slot and round, or the public asset SHA")
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, q.CompanionMediaScanLock); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, q.CompanionMediaFindRevoked, slot, round, asset).Scan(&slot); err != nil {
			return err
		}
		for _, statement := range []string{q.CompanionMediaRevoke, q.CompanionMediaRestore, q.CompanionMediaClearRevokedPointer} {
			if _, err := tx.Exec(ctx, statement, slot); err != nil {
				return err
			}
		}
		return nil
	})
}

func CompanionMediaCost(ctx context.Context, db *pgxpool.Pool, batch string, from, to time.Time, environment string) (map[string]any, error) {
	if batch == "" || !from.Before(to) || to.Sub(from) > 366*24*time.Hour ||
		(environment != "production" && environment != "test" && environment != "development") {
		return nil, errors.New("invalid batch, observation window or environment")
	}
	var r struct {
		Request   int64 `json:"request_count"`
		Priced    int64 `json:"priced_count"`
		Cost      int64 `json:"known_cost_micros"`
		Qualified int64 `json:"qualified"`
		Exposed   int64 `json:"exposed"`
	}
	var raw json.RawMessage
	if err := db.QueryRow(ctx, q.CompanionMediaCost, batch, from, to, environment).Scan(&raw); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	out["currency"] = "CNY"
	out["unexposed_qualified"] = r.Qualified - r.Exposed
	out["missing_costs"] = r.Request - r.Priced
	switch {
	case r.Exposed == 0:
		out["unit_cost_status"] = "暂无曝光"
	case r.Request != r.Priced || r.Request == 0:
		out["unit_cost_status"] = "费用待核对"
	default:
		out["unit_cost_micros"] = float64(r.Cost) / float64(r.Exposed)
	}
	return out, nil
}

func RecordCompanionSceneGap(ctx context.Context, db *pgxpool.Pool, version int64, target string) error {
	_, err := db.Exec(ctx, q.CompanionMediaObserveGap, version, "scene", target)
	if err != nil {
		return fmt.Errorf("record exact scene gap: %w", err)
	}
	return nil
}
