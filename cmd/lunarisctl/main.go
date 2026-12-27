// Command lunarisctl is a standalone client of Lunaris HTTP API v1.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const help = `lunarisctl — browse and transfer files on a Lunaris server

Usage
  lunarisctl drives
  lunarisctl ls DRIVE [FOLDER]
  lunarisctl search [options] DRIVE [NAME]
  lunarisctl match [--in FOLDER] DRIVE LOCAL_FILE...
  lunarisctl put [--to FOLDER] [--policy POLICY] [--chunks N] DRIVE SOURCE...
  lunarisctl get FILE_ID DESTINATION
  lunarisctl sync [--dry-run | --apply] [--replace] [--prune] [--chunks N] DRIVE LOCAL_DIR [FOLDER]

Use drive and file IDs from drives, ls, search or match. Remote paths are
relative to a drive. Repeating a transfer resumes it. Sync previews by
default and never changes the local tree. Run COMMAND --help for options.

Set LUNARIS_URL and one of LUNARIS_TOKEN_FILE (private file) or LUNARIS_TOKEN.
HTTPS is required except on loopback. See docs/CLI.md for examples.
`

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "lunarisctl:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, out, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		_, err := io.WriteString(out, help)
		return err
	}
	command := args[0]
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {
		for _, line := range strings.Split(help, "\n") {
			if strings.HasPrefix(line, "  lunarisctl "+command) {
				fmt.Fprintln(stderr, strings.TrimSpace(line))
			}
		}
		fs.PrintDefaults()
	}
	var dest, policy string
	var chunks int
	var apply, dryRun, replace, prune bool
	var duplicates, integrity bool
	filters := url.Values{}
	switch command {
	case "drives", "ls", "get":
	case "search", "match":
		fs.StringVar(&dest, "in", "", "search within this remote folder")
		if command == "search" {
			for k, usage := range map[string]string{
				"within": "path contains this string", "exclude": "exclude paths containing this string", "ext": "comma-separated extensions",
				"kind": "file or folder", "min": "minimum bytes", "max": "maximum bytes", "from": "modified since YYYY-MM-DD UTC or Unix milliseconds",
				"until": "modified before YYYY-MM-DD UTC or Unix milliseconds", "tags": "metadata terms", "taken": "capture date YYYY-MM-DD",
			} {
				fs.Func(k, usage, func(s string) error {
					if s == "" {
						return errors.New("filter must not be empty")
					}
					if k == "from" || k == "until" {
						if ts, err := time.Parse(time.DateOnly, s); err == nil {
							s = strconv.FormatInt(ts.UnixMilli(), 10)
						}
					}
					filters.Set(k, s)
					return nil
				})
			}
			fs.BoolVar(&duplicates, "duplicates", false, "find duplicate contents")
			fs.BoolVar(&integrity, "integrity", false, "find files flagged by integrity checks")
		}
	case "put", "sync":
		fs.IntVar(&chunks, "chunks", 3, "parallel chunk transfers per file (1–8)")
		if command == "put" {
			fs.StringVar(&dest, "to", "", "remote destination folder")
			fs.StringVar(&policy, "policy", "skip", "skip identical and keep both otherwise (skip), rename, fail, replace, different or newer")
		} else {
			fs.BoolVar(&apply, "apply", false, "apply this one-way sync (default is a dry run)")
			fs.BoolVar(&dryRun, "dry-run", false, "show planned operations only")
			fs.BoolVar(&replace, "replace", false, "replace different files at the same path")
			fs.BoolVar(&prune, "prune", false, "remove remote-only items after uploads; requires a non-root destination")
		}
	default:
		return errors.New("unknown command; run lunarisctl --help")
	}
	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return errors.New("invalid options")
	}
	args = fs.Args()
	n := len(args)
	bad := func() error { fs.Usage(); return errors.New("invalid arguments") }
	if (command == "drives" && n != 0) || (command == "get" && n != 2) || (command == "ls" && (n < 1 || n > 2)) ||
		(command == "search" && (n < 1 || n > 2)) || ((command == "put" || command == "match") && n < 2) ||
		(command == "sync" && (n < 2 || n > 3)) {
		return bad()
	}
	if dryRun && apply || (command == "sync" || command == "put") && (chunks < 1 || chunks > 8) {
		return bad()
	}
	if command == "put" {
		switch policy {
		case "skip", "rename", "fail", "replace", "different", "newer":
		default:
			return bad()
		}
	}
	if command == "sync" && n == 3 {
		dest = args[2]
	}
	if command == "ls" && n == 2 {
		dest = args[1]
	}
	if err := remotePath(dest); err != nil {
		return err
	}
	c, err := newClient(out, stderr)
	if err != nil {
		return err
	}
	defer c.http.CloseIdleConnections()
	if command == "drives" {
		return c.drives(ctx)
	}
	id := args[0]
	if !validID(id) {
		return errors.New("invalid drive or file ID")
	}
	switch command {
	case "get":
		return c.download(ctx, id, args[1])
	case "ls", "search":
		if command == "search" {
			if duplicates {
				filters.Set("duplicates", "1")
			}
			if integrity {
				filters.Set("integrity", "1")
			}
			if n == 2 && args[1] != "" {
				filters.Set("q", args[1])
			}
			if len(filters) == 0 {
				return errors.New("enter a name or at least one search filter")
			}
			if err := c.indexStatus(ctx, id); err != nil {
				return err
			}
		}
		return c.list(ctx, id, dest, filters, c.printItem)
	case "match":
		if err := c.indexStatus(ctx, id); err != nil {
			return err
		}
		for _, name := range args[1:] {
			if err := c.match(ctx, id, dest, name); err != nil {
				return err
			}
		}
		return nil
	case "sync":
		return c.sync(ctx, id, dest, args[1], chunks, apply, replace, prune)
	default:
		for _, name := range args[1:] {
			if err := c.put(ctx, id, dest, name, policy, chunks); err != nil {
				return err
			}
		}
		return nil
	}
}
