// Install reviewed reader-facing strings against one specific source revision.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	q "folio.local/apps/api/global/internal/repository/queries/catalog"
	"github.com/jackc/pgx/v5"
)

type review struct {
	Work     string            `json:"work"`
	Page     string            `json:"page"`
	Locale   string            `json:"locale"`
	Revision int64             `json:"revision"`
	Strings  map[string]string `json:"strings"`
}

func textField(key string) bool {
	switch key {
	case "title", "name", "label", "intro", "text", "role", "premise", "setting", "world_setting", "place", "edition_label", "cast_title", "caption", "description", "summary":
		return true
	}
	return false
}
func translate(page map[string]any, table map[string]string) error {
	used := map[string]bool{}
	missing := false
	var walk func(any)
	walk = func(value any) {
		switch x := value.(type) {
		case map[string]any:
			for key, v := range x {
				if source, ok := v.(string); ok && textField(key) && source != "" {
					translated, ok := table[source]
					if !ok {
						missing = true
						continue
					}
					x[key] = translated
					used[source] = true
				} else {
					walk(v)
				}
			}
		case []any:
			for _, v := range x {
				walk(v)
			}
		}
	}
	walk(page)
	if len(used) == 0 || len(used) != len(table) {
		return errors.New("translations must match reader-facing source strings")
	}
	status := "complete"
	if missing {
		status = "partial"
	}
	page["translation_status"] = status
	return nil
}
func run() error {
	data, err := io.ReadAll(io.LimitReader(os.Stdin, (4<<20)+1))
	if err != nil {
		return err
	}
	if len(data) > 4<<20 {
		return errors.New("translation file too large")
	}
	var r review
	if err = json.Unmarshal(data, &r); err != nil {
		return err
	}
	if r.Locale != "en" || r.Revision < 1 {
		return errors.New("expected en and the source revision")
	}
	for _, s := range r.Strings {
		if strings.TrimSpace(s) == "" {
			return errors.New("empty translation")
		}
	}
	if os.Getenv("GLOBAL_DATABASE_URL") == "" {
		return errors.New("set the writer GLOBAL_DATABASE_URL")
	}
	ctx := context.Background()
	db, err := pgx.Connect(ctx, os.Getenv("GLOBAL_DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close(ctx)
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var source []byte
		if err := tx.QueryRow(ctx, q.TranslationSource, r.Work, r.Page, r.Revision).Scan(&source); err != nil {
			return fmt.Errorf("source revision or page unavailable: %w", err)
		}
		var page map[string]any
		dec := json.NewDecoder(bytes.NewReader(source))
		dec.UseNumber()
		if err := dec.Decode(&page); err != nil {
			return err
		}
		if err := translate(page, r.Strings); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, q.SaveTranslatedPage, r.Work, r.Page, r.Locale, json.RawMessage(source), page)
		return err
	})
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
