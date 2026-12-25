package main

import "testing"

func TestPrivateBind(t *testing.T) {
	for _, tc := range []struct {
		addr, cert, key string
		valid           bool
	}{
		{"", "", "", true},
		{"[::1]:4326", "", "", true},
		{"0.0.0.0:4326", "cert", "key", false},
		{"203.0.113.1:4326", "cert", "key", false},
		{"10.2.3.4:4326", "", "", false},
		{"10.2.3.4:4326", "cert", "", false},
		{"10.2.3.4:4326", "cert", "key", true},
	} {
		if _, err := bind(tc.addr, tc.cert, tc.key); (err == nil) != tc.valid {
			t.Errorf("%+v: %v", tc, err)
		}
	}
}
