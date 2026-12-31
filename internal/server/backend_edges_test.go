package server

import (
	"cmp"
	"database/sql"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestNameOrdering(t *testing.T) {
	names := []string{"", "ABC", "abc", "aBc!", "a0", "a01", "É", "é", "e\u0301", "K", "k", "İ", "猫", "a\xff", "a\xfe"}
	for _, left := range names {
		for _, right := range names {
			a, b := item{Name: left}, item{Name: right}
			want := strings.Compare(strings.ToLower(left), strings.ToLower(right))
			for range 2 {
				if got := cmp.Compare(compareNames(&a, &b), 0); got != want {
					t.Fatalf("comparing %q and %q gave %d, want %d", left, right, got, want)
				}
				a.sortName()
				b.sortName()
			}
		}
	}
}

func TestTaskPathOverlap(t *testing.T) {
	var running, waiting taskPaths
	running.add("v", "Photos/Café/one")
	waiting.add("v", "Photos/other")
	running.merge(waiting)
	for _, tc := range []struct {
		drive, path string
		conflict    bool
	}{
		{"v", "photos", true},
		{"v", "photos/CAFE\u0301/ONE", true},
		{"v", "Photos/other/file", true},
		{"v", "Photos/Café/two", false},
		{"v", "Photos/others", false},
		{"w", "Photos", false},
	} {
		var next taskPaths
		next.add(tc.drive, tc.path)
		if next.overlaps(running) != tc.conflict || running.overlaps(next) != tc.conflict {
			t.Errorf("wrong conflict for %s/%s", tc.drive, tc.path)
		}
	}
}

func TestGroupMatchOrder(t *testing.T) {
	groups := []string{"staff", "staff", "Admin"}
	for _, policy := range [][]string{nil, {"staff"}, {"admin"}, {"Admin", "admin", "staff", "Admin"}} {
		var want []string
		for _, name := range policy {
			if slices.Contains(groups, name) {
				want = append(want, name)
			}
		}
		if got := matchedGroups(policy, groups); (got == nil) != (want == nil) || !slices.Equal(got, want) {
			t.Fatalf("policy %v returned %#v, want %#v", policy, got, want)
		}
	}
}

// Tiny chunks exercise a long manifest and several repair batches without
// requiring a multi-gigabyte file.
func TestReuseAndRepairBatches(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	check(err)
	defer db.Close()
	run(db, schema)
	s := Server{db: db}
	root, err := os.OpenRoot(t.TempDir())
	check(err)
	defer root.Close()
	v := volume{ID: "drive", Rights: All, Root: root, rules: driveRules{Deduplication: "disabled"}}
	j := job{ID: "new", UID: "owner", Volume: v.ID, Size: 1025, Chunk: 1}
	hashes := strings.Repeat(digest("x"), j.count())
	check(root.WriteFile("source", []byte(strings.Repeat("x", j.count())), 0600))
	st, err := root.Stat("source")
	check(err)
	run(db, "INSERT INTO volumes(id) VALUES(?)", v.ID)
	run(db, "INSERT INTO uploads(id,uid,vid,key,target,stamp,state) VALUES('old',?,?,'key','source',?,'done')", j.UID, v.ID, stamp(st))
	run(db, "INSERT INTO uploads(id,uid,vid) VALUES(?,?,?)", j.ID, j.UID, v.ID)
	run(db, "INSERT INTO live_jobs VALUES(?,0)", j.ID)
	run(db, "CREATE TRIGGER interrupt BEFORE INSERT ON parts WHEN new.n=500 BEGIN SELECT raise(FAIL,'interrupted'); END")
	func() {
		defer func() {
			if failure := recover(); !strings.Contains(fmt.Sprint(failure), "interrupted") {
				t.Fatalf("expected insertion failure, got %v", failure)
			}
		}()
		s.reuse(t.Context(), v, j, "key", hashes)
	}()
	if s.exists("SELECT 1 FROM parts") || s.exists("SELECT 1 FROM live_jobs WHERE touched<>0") {
		t.Fatal("partial acknowledgement survived rollback")
	}
	removePart(v, j)
	run(db, "DROP TRIGGER interrupt")
	s.reuse(t.Context(), v, j, "key", hashes)
	if len(s.missingChunks(j)) != 0 || !s.exists("SELECT 1 FROM live_jobs WHERE touched>0") {
		t.Fatal("reuse did not record every part and update progress")
	}
	f, err := root.OpenFile(j.part(), os.O_RDWR, 0)
	check(err)
	defer f.Close()
	_, err = f.WriteAt([]byte("z"), 1)
	check(err)
	check(f.Truncate(512))
	info, err := f.Stat()
	check(err)
	bad := j.verify(t.Context(), f, hashes)
	if len(bad) != 514 || bad[0] != 1 || bad[1] != 512 || bad[len(bad)-1] != 1024 {
		t.Fatalf("unexpected corrupt and missing chunks %v", bad)
	}
	if !s.repairParts(v, j, info, bad) || !slices.Equal(s.missingChunks(j), bad) {
		t.Fatal("repair should invalidate only damaged or truncated chunks")
	}
}
