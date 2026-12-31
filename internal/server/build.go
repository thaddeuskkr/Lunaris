package server

import (
	"runtime/debug"
	"strings"
)

// Container builds set this with -ldflags because their context excludes .git.
var gitCommit string

func buildCommit() string {
	if gitCommit != "" {
		return normalizeCommit(gitCommit)
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, setting := range info.Settings {
			if setting.Key == "vcs.revision" {
				return normalizeCommit(setting.Value)
			}
		}
	}
	return ""
}

// Keep the full SHA for copying. Custom builds can supply an abbreviated ID.
func normalizeCommit(sha string) string {
	sha = strings.ToLower(sha)
	if len(sha) < 7 || len(sha) > 64 || strings.Trim(sha, "0123456789abcdef") != "" {
		return ""
	}
	return sha
}
