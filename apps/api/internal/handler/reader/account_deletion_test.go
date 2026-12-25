package reader

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio.local/apps/api/internal/repository/queries/reader"
	"folio.local/apps/api/internal/testsupport"
	fixture "folio.local/apps/api/internal/testsupport/fixtures"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestDeleteNativeAccount(t *testing.T) {
	ensureReaderAppRole(t)
	ctx := context.Background()
	admin := testsupport.Database(t)
	if _, err := admin.Exec(ctx, fixture.ReaderSessionPermissions); err != nil {
		t.Fatal(err)
	}
	type account struct{ id, token, otherToken string }
	create := func(email string) (a account) {
		t.Helper()
		err := pgx.BeginFunc(ctx, admin, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, reader.FindOrCreateReader, email).Scan(&a.id); err != nil {
				return err
			}
			var err error
			if a.token, err = newSession(ctx, tx, a.id); err != nil {
				return err
			}
			a.otherToken, err = newSession(ctx, tx, a.id)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	deleting := create("delete-me@example.test")
	other := create("keep-me@example.test")
	for _, a := range []account{deleting, other} {
		for _, query := range []string{fixture.AddAccountDeletionHistory, fixture.AddAccountDeletionSession, fixture.AddAccountDeletionPayment} {
			if _, err := admin.Exec(ctx, query, a.id); err != nil {
				t.Fatal(err)
			}
		}
	}

	config := admin.Config()
	config.ConnConfig.RuntimeParams["role"] = "reader_app"
	restricted, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restricted.Close)
	engine := gin.New()
	Routes(engine, restricted)
	request := func(token, expectedReader, body string, want int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/reader/native/account/delete", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Reader-ID", expectedReader)
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		engine.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("status %d, want %d: %s", res.Code, want, res.Body)
		}
	}
	request(deleting.token, other.id, `{"confirm":true}`, http.StatusConflict)
	request(deleting.token, deleting.id, `{"confirm":false}`, http.StatusBadRequest)
	request(deleting.token, deleting.id, `{"confirm":true}`, http.StatusNoContent)
	request(deleting.otherToken, deleting.id, `{"confirm":true}`, http.StatusUnauthorized)
	verify := func(a account, wantDeleted bool, wantSessions, wantBookmarks, wantConversations int) {
		t.Helper()
		var deleted bool
		var sessions, bookmarks, conversations, payments int
		err := admin.QueryRow(ctx, fixture.AccountDeletionOutcome, a.id).Scan(&deleted, &sessions, &bookmarks, &conversations, &payments)
		if err != nil || deleted != wantDeleted || sessions != wantSessions || bookmarks != wantBookmarks || conversations != wantConversations || payments != 1 {
			t.Fatalf("deleted=%t sessions=%d bookmarks=%d conversations=%d payments=%d err=%v", deleted, sessions, bookmarks, conversations, payments, err)
		}
	}
	verify(deleting, true, 0, 0, 0)
	verify(other, false, 2, 1, 1)
	if _, err := admin.Exec(ctx, fixture.AddAccountDeletionHistory, deleting.id); err == nil {
		t.Fatal("accepted a stale bookmark write after deletion")
	}
	if fresh := create("delete-me@example.test"); fresh.id == deleting.id {
		t.Fatal("new account reused deleted identity")
	}
}
