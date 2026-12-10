package knowledge

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
)

// The remaining /art names are frontend-bundled assets. Transfer dynamic
// publication references only from the configured local archive.
var publishedAsset = regexp.MustCompile(`^/art/(?:episode-scenes/([a-f0-9]{64})\.jpg|portraits/([a-f0-9]{64})\.webp)$`)

type feedAsset struct {
	MIME  string `json:"mime"`
	Bytes []byte `json:"bytes"`
}

func collectAssets(w *publicWork, archive string) error {
	var total int64
	var visit func(any) error
	visit = func(v any) error {
		switch t := v.(type) {
		case map[string]any:
			for _, x := range t {
				if err := visit(x); err != nil {
					return err
				}
			}
		case []any:
			for _, x := range t {
				if err := visit(x); err != nil {
					return err
				}
			}
		case string:
			parts := publishedAsset.FindStringSubmatch(t)
			if parts == nil {
				return nil
			}
			id := parts[1] + parts[2]
			if _, exists := w.Assets[id]; exists {
				return nil
			}
			if archive == "" {
				return fmt.Errorf("set KNOWLEDGE_ARCHIVE_DIR for asset %s", id)
			}
			f, err := os.Open(filepath.Join(archive, id))
			if err != nil {
				return err
			}
			defer f.Close()
			const max = 40 << 20
			b, err := io.ReadAll(io.LimitReader(f, max-total+1))
			if err != nil {
				return err
			}
			total += int64(len(b))
			if total > max {
				return fmt.Errorf("work media exceed %d bytes", max)
			}
			a := feedAsset{http.DetectContentType(b), b}
			if err = a.validate(id); err != nil {
				return err
			}
			if w.Assets == nil {
				w.Assets = make(map[string]feedAsset)
			}
			w.Assets[id] = a
		}
		return nil
	}
	data, err := json.Marshal(w)
	if err != nil {
		return err
	}
	var values any
	if err = json.NewDecoder(bytes.NewReader(data)).Decode(&values); err != nil {
		return err
	}
	return visit(values)
}
func (a feedAsset) validate(id string) error {
	sum := sha256.Sum256(a.Bytes)
	if hex.EncodeToString(sum[:]) != id || http.DetectContentType(a.Bytes) != a.MIME || (a.MIME != "image/webp" && a.MIME != "image/jpeg") {
		return fmt.Errorf("invalid published image %s", id)
	}
	return nil
}
