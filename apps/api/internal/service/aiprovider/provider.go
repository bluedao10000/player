// Package aiprovider preserves the existing API call sites while the Agent
// owns provider routing, transports, and usage receipts.
package aiprovider

import provider "folio.local/apps/agent/aiprovider"

type Client = provider.Client

var ErrStreamNotConfigured = provider.ErrStreamNotConfigured

func CompanionConfig() (Client, error)           { return provider.CompanionConfig() }
func StreamConfig(prefix string) (Client, error) { return provider.StreamConfig(prefix) }

type StreamError = provider.StreamError

func Config(prefix string) (Client, error) { return provider.Config(prefix) }
func TypeSafe() (Client, error)            { return provider.TypeSafe() }
