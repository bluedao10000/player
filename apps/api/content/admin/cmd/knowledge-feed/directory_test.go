package main

import (
	_ "embed"
	"folio.local/apps/api/content/internal/service/knowledge"
	"folio.local/apps/api/content/internal/testsupport"
	sqltest "folio.local/apps/api/content/internal/testsupport/fixtures"
	"os"
	"path/filepath"
	"testing"
)

//go:embed testdata/site-v1.sql
var siteSchema string

func TestTwoIndependentSubscribers(t *testing.T) {
	ctx := t.Context()
	source := testsupport.Database(t)
	if err := (knowledge.Catalog{Files: testsupport.WorldFiles}).Sweep(ctx, source, "tidepost-original", true, false); err != nil {
		t.Fatal(err)
	}
	src, err := source.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Release()
	var local [2]func() int
	const market = "cn"
	for i := range 2 {
		db := testsupport.Database(t)
		dst, err := db.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(dst.Release)
		if _, err = dst.Exec(ctx, siteSchema); err != nil {
			t.Fatal(err)
		}
		out := t.TempDir()
		r, err := knowledge.PublishKnowledge(ctx, src.Conn(), market, "tidepost", false)
		if err != nil {
			t.Fatal(err)
		}
		if err = saveRelease(out, r); err != nil {
			t.Fatal(err)
		}
		if err = catchUp(ctx, dst.Conn(), market, out); err != nil {
			t.Fatal(err)
		}
		if err = knowledge.InstallKnowledge(ctx, dst.Conn(), market, r); err != nil {
			t.Fatal(err)
		}
		local[i] = func() int {
			var count int
			if err := dst.QueryRow(ctx, sqltest.CountPublishedTidepost).Scan(&count); err != nil {
				t.Fatal(err)
			}
			return count
		}
		if local[i]() != 1 {
			t.Fatal("work missing")
		}
		if err = knowledge.InstallKnowledge(ctx, dst.Conn(), "another", r); err == nil {
			t.Fatal("wrong market accepted")
		}
		damaged := r
		damaged.SHA256 = "invalid"
		if err = knowledge.InstallKnowledge(ctx, dst.Conn(), market, damaged); err == nil {
			t.Fatal("corrupt snapshot accepted")
		}
		// A failed transfer keeps the current head. The subscriber can recover by itself.
		if err = os.WriteFile(filepath.Join(out, "tidepost.2.json"), []byte("{"), 0600); err != nil {
			t.Fatal(err)
		}
		if err = catchUp(ctx, dst.Conn(), market, out); err == nil || local[i]() != 1 {
			t.Fatal("corrupt update changed live content")
		}
		if i == 1 {
			withdrawal, err := knowledge.PublishKnowledge(ctx, src.Conn(), market, "tidepost", true)
			if err != nil {
				t.Fatal(err)
			}
			if err = knowledge.InstallKnowledge(ctx, dst.Conn(), market, withdrawal); err != nil {
				t.Fatal(err)
			}
			if err = knowledge.InstallKnowledge(ctx, dst.Conn(), market, r); err == nil {
				t.Fatal("stale snapshot revived a withdrawal")
			}
		}
	}
	if local[0]() != 1 || local[1]() != 0 {
		t.Fatal("market withdrawal crossed subscription boundaries")
	}
}
