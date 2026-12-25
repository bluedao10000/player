package modelusage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Replay imports an explicitly supplied directory. Its absence is an error.
func Replay(ctx context.Context, db *pgxpool.Pool, dir string) error {
	return replayDir(ctx, db, dir, false)
}

func replayDir(ctx context.Context, db *pgxpool.Pool, dir string, missingOK bool) error {
	files, err := os.ReadDir(dir)
	if missingOK && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, file := range files {
		if !file.Type().IsRegular() || !strings.HasSuffix(file.Name(), ".json") {
			continue
		}
		path := filepath.Join(dir, file.Name())
		b, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		var e Event
		if err = json.Unmarshal(b, &e); err != nil {
			return fmt.Errorf("decode %s: %w", path, err)
		}
		if err = Save(ctx, db, e); err != nil {
			return fmt.Errorf("save %s: %w", path, err)
		}
		if err = os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
