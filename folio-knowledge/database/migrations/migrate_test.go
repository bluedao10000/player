package migrations

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestMigrationRegistry(t *testing.T) {
	registered := make(map[string]bool)
	previous := ""
	for _, step := range versions() {
		if step.version <= previous || step.up == nil {
			t.Fatalf("migration %q after %q must be ordered, unique and executable", step.version, previous)
		}
		registered[step.version] = true
		previous = step.version
	}
	scripts, err := filepath.Glob("[0-9]*_*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sources := make(map[string]string)
	for _, script := range scripts {
		prefix, _, _ := strings.Cut(script, "_")
		if prior, exists := sources[prefix]; exists {
			t.Errorf("migration scripts %s and %s share version %s", prior, script, prefix)
		}
		sources[prefix] = script
		if !registered[prefix+".sql"] {
			t.Errorf("migration script %s has no registered version", script)
		}
	}
}
