package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"
)

// Sync has two phases. First read both entire trees and classify conflicts.
// Then publish files, and only after a completely successful upload pass,
// revalidate the local source and conditionally remove individual remote items.
type syncAction struct {
	kind, dest string
	entry      localEntry
}

func (c *client) tree(ctx context.Context, vid, dest string) (map[string]item, error) {
	items := map[string]item{}
	var walk func(string) error
	walk = func(p string) error {
		var dirs []string
		err := c.list(ctx, vid, p, url.Values{"versions": {"1"}}, func(it item) error {
			if _, ok := items[it.Path]; ok {
				return errors.New("duplicate entry in remote tree")
			}
			items[it.Path] = it
			if it.Dir {
				dirs = append(dirs, it.Path)
			}
			return nil
		})
		if err != nil {
			if p == dest && p != "" && status(err) == 404 && len(items) == 0 {
				return nil
			}
			return err
		}
		for _, d := range dirs {
			if err := walk(d); err != nil {
				return err
			}
		}
		return nil
	}
	return items, walk(dest)
}

// The index is eventually consistent. A missing match is never proof that
// contents differ. Compare the bytes before planning a replacement.
func (c *client) sameFile(ctx context.Context, vid string, remote item, key string) (bool, error) {
	found := false
	folder := path.Dir(remote.Path)
	if folder == "." {
		folder = ""
	}
	err := c.list(ctx, vid, folder, url.Values{"match": {key}, "versions": {"1"}, "q": {path.Base(remote.Path)}}, func(it item) error {
		if it.Path == remote.Path && it.ID == remote.ID && it.Version == remote.Version {
			found = true
		}
		return nil
	})
	if err != nil || found {
		return found, err
	}
	resp, err := c.request(ctx, "GET", "files/"+url.PathEscape(remote.ID), nil, 0, nil)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || resp.ContentLength != remote.Size {
		return false, errors.New("file changed during comparison")
	}
	m, err := hashReader(ctx, resp.Body, remote.Size)
	if err != nil {
		return false, err
	}
	return m.fingerprint() == key, nil
}

func (c *client) sync(ctx context.Context, vid, dest, source string, chunks int, apply, replace, prune bool) error {
	if prune && dest == "" {
		return errors.New("refusing to prune the drive root; specify a remote subfolder")
	}
	local, err := c.openLocal(source)
	if err != nil {
		return err
	}
	defer local.root.Close()
	if !local.dir {
		return errors.New("sync requires a local directory")
	}
	if prune && len(local.entries) <= 1 {
		return errors.New("refusing to prune from an empty source")
	}
	remote, err := c.tree(ctx, vid, dest)
	if err != nil {
		return err
	}
	actions := []syncAction{}
	conflicts := 0
	unchangedCount := 0
	if !apply {
		fmt.Fprintln(c.out, "Dry run. No remote files will change.")
	}
	for i, e := range local.entries {
		name := path.Join(dest, e.name)
		if i == 0 {
			continue
		}
		if err := remotePath(name); err != nil {
			return err
		}
		r, ok := remote[name]
		delete(remote, name)
		kind := "upload"
		if e.info.IsDir() {
			kind = "mkdir"
		}
		if ok {
			if e.info.IsDir() != r.Dir {
				return fmt.Errorf("file/folder conflict at %q", name)
			}
			if r.Dir {
				continue
			}
			if e.info.Size() == r.Size {
				key, err := e.fingerprint(ctx, local.root)
				if err != nil {
					return err
				}
				same, err := c.sameFile(ctx, vid, r, key)
				if err != nil {
					return err
				}
				if same {
					unchangedCount++
					continue
				}
			}
			if !replace {
				fmt.Fprintf(c.out, "Conflict %q\n", name)
				conflicts++
				continue
			}
			kind = "replace"
		}
		actions = append(actions, syncAction{kind, name, e})
		fmt.Fprintf(c.out, "%s %q\n", kind, name)
	}
	var removals []string
	if prune {
		for name := range remote {
			removals = append(removals, name)
		}
		slices.Sort(removals)
		slices.Reverse(removals) // children before their parent
		for _, name := range removals {
			fmt.Fprintf(c.out, "prune %q\n", name)
		}
	}
	fmt.Fprintf(c.out, "%d unchanged, %d to create or update, %d to remove, %d conflicts\n", unchangedCount, len(actions), len(removals), conflicts)
	if conflicts > 0 {
		return errors.New("review conflicts; use --replace to overwrite different remote files")
	}
	if !apply {
		return nil
	}
	if dest != "" {
		if err := c.mkdir(ctx, vid, dest); err != nil {
			return err
		}
	}
	for _, a := range actions {
		if a.kind == "mkdir" {
			err = c.mkdir(ctx, vid, a.dest)
		} else {
			policy := "fail"
			if a.kind == "replace" {
				policy = "replace"
			}
			err = c.upload(ctx, local.root, a.entry, vid, a.dest, policy, chunks)
		}
		if err != nil {
			return fmt.Errorf("%s %q: %w", a.kind, a.dest, err)
		}
	}
	if len(removals) == 0 {
		return nil
	}

	// Fail closed if the source was unmounted, substituted, modified or is
	// unreadable. Walk it again and actually open each ordinary file.
	fresh, err := c.openLocal(source)
	if err != nil {
		return err
	}
	defer fresh.root.Close()
	if len(fresh.entries) != len(local.entries) {
		return errors.New("source changed; pruning aborted")
	}
	for i, e := range fresh.entries {
		if e.name != local.entries[i].name || !unchanged(e.info, local.entries[i].info) {
			return errors.New("source changed; pruning aborted")
		}
		if !e.info.IsDir() {
			f, err := e.open(fresh.root)
			if err != nil {
				return err
			}
			f.Close()
		}
	}
	for _, name := range removals {
		rel, ok := strings.CutPrefix(name, dest+"/")
		if !ok || rel == "" {
			return errors.New("remote path is outside the sync destination")
		}
		parent, err := os.Lstat(fresh.root.Name())
		if err != nil || !unchanged(fresh.entries[0].info, parent) {
			return errors.New("source directory changed; pruning aborted")
		}
		if _, err := fresh.root.Lstat(rel); !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("cannot establish absence of %q; pruning aborted", rel)
		}
		r := remote[name]
		err = c.api(ctx, "POST", "prune", map[string]string{"volume": vid, "id": r.ID, "path": name, "version": r.Version}, nil)
		if err != nil {
			return fmt.Errorf("prune %q: %w", name, err)
		}
		fmt.Fprintf(c.out, "Removed %q\n", name)
	}
	return nil
}
