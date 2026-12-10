package reader

import (
	"context"
	"strings"
	"testing"
)

func TestGlobalLoginEmail(t *testing.T) {
	t.Setenv("FOLIO_GLOBAL_READER", "true")
	subject, plain, rich := loginCodeEmail("<123>")
	if subject != "Folio Global · Your sign-in code" ||
		!strings.Contains(plain, "<123>") ||
		!strings.Contains(rich, `<html lang="en">`) ||
		!strings.Contains(rich, "&lt;123&gt;") {
		t.Fatalf("unexpected English login mail: %q, %q, %q", subject, plain, rich)
	}
}

func TestEmailProviderSelection(t *testing.T) {
	t.Setenv("READER_LOCAL_MAIL", "mailpit")
	t.Setenv("AUTH_EMAIL_FROM", "reader@example.test")
	t.Setenv("AUTH_RESEND_API_KEY", "legacy-test-key")
	t.Setenv("EMAIL_PROVIDER_API_KEY", "")
	t.Setenv("EMAIL_PROVIDER", "")
	if _, ok := configuredEmailProvider().(localSMTP); !ok {
		t.Fatal("expected legacy local mail provider")
	}

	t.Setenv("EMAIL_PROVIDER", "resend")
	if MailConfigured() {
		t.Fatal("explicit provider should require its configured key")
	}
	t.Setenv("EMAIL_PROVIDER_API_KEY", "example-test-key")
	if _, ok := configuredEmailProvider().(resendEmail); !ok {
		t.Fatal("expected explicit Resend provider")
	}

	t.Setenv("EMAIL_PROVIDER", "unknown")
	if MailConfigured() || SendLoginCode(context.Background(), "reader@example.test", "123456") == nil {
		t.Fatal("unsupported provider should disable mail")
	}
}
