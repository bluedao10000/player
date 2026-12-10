// Package queries reads named SQL fragments from embedded text catalogs.
package queries

//go:generate python3 generate.py

import "strings"

func Statements(source string) map[string]string {
	result := make(map[string]string)
	sections := strings.Split("\n"+source, "\n-- name: ")[1:]
	for i, section := range sections {
		// Split consumed the LF before the next header. Leave all SQL-internal bytes intact.
		if i+1 < len(sections) {
			section = strings.TrimSuffix(section, "\r")
		}
		name, query, ok := strings.Cut(section, "\n")
		name = strings.TrimSuffix(name, "\r")
		if !ok || name == "" || strings.TrimSpace(query) == "" || result[name] != "" {
			panic("invalid SQL resource: " + name)
		}
		result[name] = query
	}
	return result
}
