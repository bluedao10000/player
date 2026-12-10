package payment

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

type payPalTransportFunc func(*http.Request) (*http.Response, error)

func (f payPalTransportFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func paypalResponse(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func newPayPalTestClient(t *testing.T, transport http.RoundTripper) *PayPal {
	t.Helper()
	const api = "https://api-m.sandbox.example.test"
	t.Setenv("PAYPAL_API_ORIGIN", api)
	return NewPayPalWithTestOrigins(nil, transport, api, "https://checkout.sandbox.example.test")
}

func TestPayPalConcurrentTokenRefresh(t *testing.T) {
	t.Setenv("PAYPAL_ENV", "sandbox")
	t.Setenv("PAYPAL_CLIENT_ID", "test-client")
	t.Setenv("PAYPAL_CLIENT_SECRET", "test-secret")
	var tokens, calls atomic.Int32
	s := newPayPalTestClient(t, payPalTransportFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/v1/oauth2/token" {
			return paypalResponse(200, fmt.Sprintf(`{"access_token":"token-%d","expires_in":120}`, tokens.Add(1))), nil
		}
		calls.Add(1)
		if req.Header.Get("PayPal-Request-Id") != "operation-key" {
			t.Error("authorization retry changed the operation key")
		}
		switch req.Header.Get("Authorization") {
		case "Bearer token-1":
			return paypalResponse(401, "{}"), nil
		case "Bearer token-2":
			return paypalResponse(200, "{}"), nil
		default:
			t.Error("unexpected bearer token")
			return paypalResponse(401, "{}"), nil
		}
	}))
	ctx := t.Context()
	const requests = 12
	results := make(chan error, requests)
	start := make(chan struct{})
	for range requests {
		go func() {
			<-start
			status, _, err := s.call(ctx, http.MethodPost, paypalOrderAPI, "operation-key", []byte("{}"))
			if err == nil && status != 200 {
				err = fmt.Errorf("unexpected status %d", status)
			}
			results <- err
		}()
	}
	close(start)
	for range requests {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if tokens.Load() != 2 || calls.Load() <= requests || calls.Load() > 2*requests {
		t.Fatal("token refresh was not shared or operations retried too many times", tokens.Load(), calls.Load())
	}
}

func TestPayPalProviderRedirectAndResponseLimit(t *testing.T) {
	t.Setenv("PAYPAL_ENV", "sandbox")
	for _, tc := range []struct {
		name          string
		redirect      bool
		wantStatus    int
		wantTransport int32
	}{
		{"redirect", true, 307, 2},
		{"oversized", false, 200, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s := newPayPalTestClient(t, payPalTransportFunc(func(req *http.Request) (*http.Response, error) {
				calls.Add(1)
				switch req.URL.Path {
				case "/v1/oauth2/token":
					return paypalResponse(200, `{"access_token":"test-token","expires_in":120}`), nil
				case paypalOrderAPI:
					if tc.redirect {
						res := paypalResponse(307, "")
						res.Header.Set("Location", "https://other.example.test/unexpected")
						return res, nil
					}
					return paypalResponse(200, strings.Repeat(" ", paypalReplyLimit+1)), nil
				default:
					t.Error("client followed a redirect")
					return paypalResponse(500, ""), nil
				}
			}))
			status, _, err := s.call(t.Context(), http.MethodPost, paypalOrderAPI, "operation-key", []byte("{}"))
			if status != tc.wantStatus || calls.Load() != tc.wantTransport || (err == nil) != tc.redirect {
				t.Fatal(status, calls.Load(), err)
			}
		})
	}
}
