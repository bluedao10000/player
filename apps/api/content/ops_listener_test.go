package content

import (
	"context"
	"testing"
)

func TestPrivateOpsBind(t *testing.T) {
	t.Setenv("CONTENT_PUBLISH_DATABASE_URL", "")
	for _, addr := range []string{"0.0.0.0:4325", "[::]:4325", "public.example:4325", "192.0.2.1:4325", "[::ffff:192.0.2.1]:4325", "127.0.0.1:0"} {
		t.Setenv("KNOWLEDGE_OPS_LISTEN", addr)
		_, _, err := OpenOperations(context.Background(), true)
		if err == nil || err.Error() != "embedded KNOWLEDGE_OPS_LISTEN requires a private or loopback IP and port" {
			t.Errorf("%q: %v", addr, err)
		}
	}
	for _, addr := range []string{"", "127.0.0.1:4325", "[::1]:4325", "127.0.0.2:4325"} {
		t.Setenv("KNOWLEDGE_OPS_LISTEN", addr)
		_, _, err := OpenOperations(context.Background(), true)
		if err == nil || err.Error() != "set CONTENT_PUBLISH_DATABASE_URL" {
			t.Errorf("%q: %v", addr, err)
		}
	}
}
