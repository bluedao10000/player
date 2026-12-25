package main

import (
	"encoding/json"
	"maps"
	"os"
	"testing"
)

func TestPortableExtractorParity(t *testing.T) {
	raw, err := os.ReadFile("../../../../web/sites/global/test/portable-translation-fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Page     map[string]any
		Portable map[string]string
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	unused := maps.Clone(fixture.Portable)
	unused["Nested string"] = "Unused"
	copy := maps.Clone(fixture.Page)
	// Decode again because translate mutates nested maps.
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if err := translate(copy, unused); err == nil {
		t.Fatal("bare array string accepted as a portable key")
	}
	if err := translate(fixture.Page, fixture.Portable); err != nil {
		t.Fatal(err)
	}
	if fixture.Page["translation_status"] != "complete" {
		t.Fatalf("portable table did not cover the direct members: %v", fixture.Page)
	}
}
