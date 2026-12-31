package server

import (
	"strings"
	"testing"
)

func TestNormalizeCommit(t *testing.T) {
	for input, want := range map[string]string{
		"0123abc":               "0123abc",
		"FEDCBA9876543210":      "fedcba9876543210",
		strings.Repeat("A", 40): strings.Repeat("a", 40),
		strings.Repeat("b", 64): strings.Repeat("b", 64),
		"":                      "",
		"abcdef":                "",
		"abcdef0-dirty":         "",
		strings.Repeat("a", 65): "",
	} {
		if got := normalizeCommit(input); got != want {
			t.Errorf("normalizeCommit(%q) = %q, want %q", input, got, want)
		}
	}
}
