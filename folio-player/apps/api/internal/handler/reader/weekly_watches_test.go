package reader

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	q "anime-agent/api/internal/repository/queries/reader"
	"anime-agent/api/internal/testsupport"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func TestWeeklyWatchesAreRestrictedToAuthenticatedReaderAndRequestedEpisodes(t *testing.T) {
	db := testsupport.Database(t)
	ctx := context.Background()
	first, second := "", ""
	var firstToken, secondToken string
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, q.FindOrCreateReader, "first-weekly-watch@example.invalid").Scan(&first); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, q.FindOrCreateReader, "second-weekly-watch@example.invalid").Scan(&second); err != nil {
			return err
		}
		var err error
		firstToken, err = newSession(ctx, tx, first)
		if err != nil {
			return err
		}
		secondToken, err = newSession(ctx, tx, second)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, q.ConfirmEpisodeWatched, first, "test-series", "episode-four")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := service{db: db}
	router := gin.New()
	router.GET("/weekly-watches", s.authenticate, s.weeklyWatches)
	for _, tc := range []struct {
		query, token, reader, body string
		status                     int
	}{
		{"episode=test-series%2Fepisode-four&episode=test-series%2Fepisode-five", firstToken, first, `{"watched":["test-series/episode-four"]}`, http.StatusOK},
		{"episode=test-series%2Fepisode-five", firstToken, first, `{"watched":[]}`, http.StatusOK},
		{"episode=test-series%2Fepisode-four", secondToken, second, `{"watched":[]}`, http.StatusOK},
		{"episode=test-series%2Fepisode-four", secondToken, first, "", http.StatusConflict},
		{"episode=test-series%2Fepisode-four", "", "", "", http.StatusUnauthorized},
	} {
		request := httptest.NewRequest(http.MethodGet, "/weekly-watches?"+tc.query, nil)
		request.Header.Set("Authorization", "Bearer "+tc.token)
		request.Header.Set("X-Reader-ID", tc.reader)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != tc.status || tc.body != "" && response.Body.String() != tc.body {
			t.Errorf("%s status %d body %q, want %d and %q", tc.query, response.Code, response.Body.String(), tc.status, tc.body)
		}
	}
}
