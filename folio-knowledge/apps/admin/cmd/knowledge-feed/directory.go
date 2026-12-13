package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"time"

	"anime-agent/api/internal/service/knowledge"
	"github.com/jackc/pgx/v5"
)

const maxBytes = 64 << 20

var releaseName = regexp.MustCompile(`^([a-z0-9]+(?:-[a-z0-9]+)*)\.([1-9][0-9]*)\.json$`)

func readRelease(r io.Reader) (knowledge.KnowledgeRelease, error) {
	var v knowledge.KnowledgeRelease
	b, err := io.ReadAll(io.LimitReader(r, maxBytes+1))
	if err != nil {
		return v, err
	}
	if len(b) > maxBytes {
		return v, errors.New("work exceeds 64 MiB")
	}
	err = json.Unmarshal(b, &v)
	return v, err
}
func saveRelease(dir string, v knowledge.KnowledgeRelease) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(data) > maxBytes {
		return errors.New("work exceeds 64 MiB")
	}
	if err = os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	final := filepath.Join(dir, fmt.Sprintf("%s.%d.json", v.Snapshot.Work, v.Snapshot.Revision))
	f, err := os.CreateTemp(dir, ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0644)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Link(f.Name(), final); errors.Is(err, os.ErrExist) {
		old, e := os.ReadFile(final)
		if e != nil {
			return e
		}
		if !bytes.Equal(old, data) {
			return errors.New("published revision already exists with different bytes")
		}
		return nil
	}
	return err
}

type head struct {
	rev  int64
	name string
}

func catchUp(ctx context.Context, db *pgx.Conn, market, dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	latest := map[string]head{}
	for _, e := range entries {
		m := releaseName.FindStringSubmatch(e.Name())
		if m == nil || !e.Type().IsRegular() {
			continue
		}
		rev, err := strconv.ParseInt(m[2], 10, 64)
		if err != nil {
			return err
		}
		if rev > latest[m[1]].rev {
			latest[m[1]] = head{rev, e.Name()}
		}
	}
	works := make([]string, 0, len(latest))
	for w := range latest {
		works = append(works, w)
	}
	sort.Strings(works)
	var failures []error
	for _, w := range works {
		h := latest[w]
		var seen int64
		err = db.QueryRow(ctx, `SELECT coalesce((SELECT revision FROM site_knowledge_heads WHERE work=$1 AND market=$2),0)`, w, market).Scan(&seen)
		if err != nil {
			return err
		}
		if h.rev <= seen {
			continue
		}
		err = func() error {
			f, err := os.Open(filepath.Join(dir, h.name))
			if err != nil {
				return err
			}
			defer f.Close()
			v, err := readRelease(f)
			if err != nil {
				return err
			}
			if v.Snapshot.Work != w || v.Snapshot.Revision != h.rev {
				return errors.New("release filename disagrees with envelope")
			}
			return knowledge.InstallKnowledge(ctx, db, market, v)
		}()
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", h.name, err))
		}
	}
	return errors.Join(failures...)
}
func subscribe(ctx context.Context, db *pgx.Conn, market, dir string, watch bool) error {
	if dir == "" || (market != "global" && market != "cn") {
		return errors.New("set a channel directory and market")
	}
	for {
		err := catchUp(ctx, db, market, dir)
		if !watch || db.IsClosed() {
			return err
		}
		if err != nil {
			log.Print(err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(15 * time.Second):
		}
	}
}
