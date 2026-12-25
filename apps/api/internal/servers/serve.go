// Package servers starts the API's public and optional private listeners together.
package servers

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"
)

// Serve binds every address before serving. A failed bind or an unexpected
// listener exit must not leave the other half of the API serving alone.
func Serve(ctx context.Context, servers ...*http.Server) error {
	listeners := make([]net.Listener, len(servers))
	for i, server := range servers {
		l, err := net.Listen("tcp", server.Addr)
		if err != nil {
			for _, open := range listeners[:i] {
				open.Close()
			}
			return err
		}
		listeners[i] = l
	}
	done := make(chan error, len(servers))
	for i, server := range servers {
		go func() { done <- server.Serve(listeners[i]) }()
	}
	var result error
	select {
	case result = <-done:
	case <-ctx.Done():
	}
	deadline, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	stopped := make(chan error, len(servers))
	for _, server := range servers {
		go func() {
			err := server.Shutdown(deadline)
			if err != nil {
				server.Close()
			}
			stopped <- err
		}()
	}
	for range servers {
		result = errors.Join(result, <-stopped)
	}
	return result
}
