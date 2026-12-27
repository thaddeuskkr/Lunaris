package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"syscall"
)

func replaces(policy string) bool {
	return policy == "replace" || policy == "newer" || policy == "different"
}

// Read the destination itself before promising that no upload is necessary.
// An index key or a matching timestamp is not proof of an identical file.
func identical(ctx context.Context, v volume, in manifest, hashes string) string {
	if !v.permits(in.Path, List|Read) || (in.Policy != "skip" && in.Policy != "newer" && in.Policy != "different") {
		return ""
	}
	st := v.inspect(in.Path, true)
	if st == nil || st.IsDir() || st.Size() != in.Size {
		return ""
	}
	f, e := v.Root.Open(in.Path)
	check(e)
	defer f.Close()
	current, e := f.Stat()
	check(e)
	if !os.SameFile(st, current) || !current.Mode().IsRegular() {
		return ""
	}
	j := job{Size: in.Size, Chunk: in.Chunk}
	if len(j.verify(ctx, f, hashes)) == 0 {
		return stamp(st)
	}
	return ""
}

// Called under the exclusive job lock. Only materialize a missing chunk
// from a verified part of this same job. Recheck the copied bytes before
// acknowledging, so damaged data never expands the verified prefix.
func (s *Server) repeatParts(ctx context.Context, v volume, j job, hashes string, missing []int) bool {
	if len(missing) == 0 || len(missing) == j.count() {
		return false
	}
	// Index the smaller side. For a nearly complete upload, only the
	// missing digests need a source. Keep the last confirmed match.
	fewMissing := len(missing) <= j.count()/2
	sources := make(map[string]int)
	absent := make([]bool, j.count())
	for _, n := range missing {
		absent[n] = true
		if fewMissing {
			sources[hashes[n*64:n*64+64]] = -1
		}
	}
	for n, skip := range absent {
		if skip {
			continue
		}
		key := hashes[n*64 : n*64+64]
		if _, needed := sources[key]; needed || !fewMissing {
			sources[key] = n
		}
	}
	for _, n := range missing {
		other, ok := sources[hashes[n*64:n*64+64]]
		if !ok || other < 0 || j.length(other) != j.length(n) {
			return false
		}
	}
	check(ctx.Err())
	st, e := v.Root.Lstat(j.part())
	check(e)
	require(st.Mode().IsRegular() && st.Sys().(*syscall.Stat_t).Nlink == 1, 409, "Staging file changed")
	f, e := v.Root.OpenFile(j.part(), os.O_RDWR, 0)
	check(e)
	defer f.Close()
	buf := make([]byte, 256<<10)
	h := sha256.New()
	copied := 0
	for _, n := range missing {
		check(ctx.Err())
		want := hashes[n*64 : n*64+64]
		other := sources[want]
		h.Reset()
		count, e := io.CopyBuffer(io.MultiWriter(io.NewOffsetWriter(f, int64(n)*j.Chunk), h), io.NewSectionReader(f, int64(other)*j.Chunk, j.length(n)), buf)
		check(e)
		if count == j.length(n) && hex.EncodeToString(h.Sum(nil)) == want {
			copied++
		}
	}
	if copied == 0 {
		return false
	}
	check(f.Sync())
	// Finish verifies every offset before publication. Missing parts remain
	// missing until then, including after a crash or a revoked session.
	return copied == len(missing)
}
