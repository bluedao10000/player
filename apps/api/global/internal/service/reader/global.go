package reader

import (
	"context"
	"net/url"
	"os"
	"regexp"
	"strings"

	q "folio.local/apps/api/global/internal/repository/queries/reader"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type globalContextKey struct{}

// WithGlobal marks work admitted through the private global reader adapter.
func WithGlobal(ctx context.Context, sepoliaSandbox bool) context.Context {
	chain := BaseMainnet
	if sepoliaSandbox {
		chain = BaseSepolia
	}
	return context.WithValue(ctx, globalContextKey{}, chain)
}

func GlobalChain(ctx context.Context) int {
	chain, _ := ctx.Value(globalContextKey{}).(int)
	return chain
}

func Global(ctx context.Context) bool {
	return GlobalChain(ctx) != 0
}

type paypalSandboxKey struct{}

func WithPayPalSandbox(ctx context.Context, enabled bool) context.Context {
	return context.WithValue(ctx, paypalSandboxKey{}, enabled)
}

func SetPayPalSandbox(ctx context.Context, tx pgx.Tx) error {
	setting := "off"
	if enabled, _ := ctx.Value(paypalSandboxKey{}).(bool); enabled && Global(ctx) {
		setting = "on"
	}
	_, err := tx.Exec(ctx, q.SetPayPalSandbox, setting)
	return err
}

func WithGlobalView(ctx context.Context, db *pgxpool.Pool, read func(pgx.Tx) error) error {
	return pgx.BeginTxFunc(ctx, db, pgx.TxOptions{AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := SetPayPalSandbox(ctx, tx); err != nil {
			return err
		}
		return read(tx)
	})
}

func GlobalOrigin() *url.URL {
	raw := os.Getenv("GLOBAL_SITE_URL")
	if raw == "" {
		raw = os.Getenv("SITE_URL")
	}
	return ParseGlobalOrigin(raw)
}

func ParseGlobalOrigin(raw string) *url.URL {
	origin, err := url.Parse(raw)
	if err != nil || origin.Scheme != "https" || origin.Hostname() == "" || origin.User != nil ||
		(origin.EscapedPath() != "" && origin.EscapedPath() != "/") || origin.RawQuery != "" ||
		origin.ForceQuery || strings.Contains(raw, "#") {
		return nil
	}
	origin.Host = strings.TrimSuffix(strings.ToLower(origin.Host), ":443")
	origin.Path, origin.RawPath = "", ""
	return origin
}

var (
	localizedPath       = regexp.MustCompile(`^/(en|zh|ja|ko)(/|$)`)
	readerPath          = regexp.MustCompile(`^/(?:|me|shelf|works|characters|stories|play/[a-z0-9][a-z0-9-]*|knowledge(?:/[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})?|anime/[a-z0-9]+(?:-[a-z0-9]+)*(?:/(?:character|chapter|scene)/[a-z0-9]+(?:-[a-z0-9]+)*)?)$`)
	legacyStory         = regexp.MustCompile(`^/story/([a-z0-9]+(?:-[a-z0-9]+)*)$`)
	unsafePathCharacter = regexp.MustCompile(`[\\\x00-\x1f\x7f]`)
	unsafePathEscape    = regexp.MustCompile(`(?i)%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f|25)`)
)

func ReaderLocale(locale string) string {
	switch locale {
	case "en", "zh", "ja", "ko":
		return locale
	default:
		return "en"
	}
}

func ReaderReturnPath(raw, locale string) string {
	prefix := "/" + ReaderLocale(locale)
	fallback := prefix + "/me"
	if len(raw) > 2048 || raw == "" || raw[0] != '/' || unsafePathCharacter.MatchString(raw) || unsafePathEscape.MatchString(raw) {
		return fallback
	}
	path, suffix := raw, ""
	if i := strings.IndexAny(raw, "?#"); i >= 0 {
		path, suffix = raw[:i], raw[i:]
	}
	if strings.Contains(path, "//") || strings.Contains(path, "%") {
		return fallback
	}
	if match := localizedPath.FindStringSubmatch(path); match != nil {
		path = strings.TrimPrefix(path, "/"+match[1])
		if path == "/account" || path == "/account/" {
			path = "/me"
		}
	}
	path = strings.TrimSuffix(path, "/")
	switch {
	case path == "":
		path = "/"
	case path == "/character/mio":
		path = "/anime/tidepost/character/mio"
	case strings.HasPrefix(path, "/work/"):
		path = "/anime/" + strings.TrimPrefix(path, "/work/")
	default:
		if match := legacyStory.FindStringSubmatch(path); match != nil {
			path = "/anime/tidepost/chapter/" + match[1]
		}
	}
	if !readerPath.MatchString(path) {
		return fallback
	}
	return prefix + path + suffix
}
