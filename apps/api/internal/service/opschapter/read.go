package opschapter

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"folio.local/apps/api/internal/config"
)

var ErrMissing = errors.New("unpublished Ops chapter")
var client = http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func Read(ctx context.Context, path string) ([]byte, error) {
	origin := config.OpsChapterOrigin()
	if origin == nil {
		return nil, ErrMissing
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin.String()+"/api/v1/knowledge/"+path, nil)
	if err != nil {
		return nil, err
	}
	r, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer r.Body.Close()
	if r.StatusCode == http.StatusNotFound {
		return nil, ErrMissing
	}
	if r.StatusCode != 200 {
		return nil, errors.New("Ops content unavailable")
	}
	const limit = 8 << 20
	b, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || len(b) > limit || !json.Valid(b) {
		return nil, errors.New("invalid Ops content")
	}
	return b, nil
}
