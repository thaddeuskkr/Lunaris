package server

import (
	"database/sql"
	"slices"
	"testing"
)

// The two punctuation ranges before and after '/' are siblings even when
// the path contains multibyte characters or SQL pattern metacharacters.
func TestMetadataTreeBoundaries(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	check(err)
	defer db.Close()
	s := Server{db: db}
	run(db, schema)
	run(db, "INSERT INTO volumes(id) VALUES('a'),('b')")
	const src, dst = "写真/%_é", "moved/圖"
	suffixes := []string{"", "/sub/猫", "!", ".jpg", "-", "0", "1", "é"}
	for _, vid := range []string{"a", "b"} {
		for _, dir := range []string{src, dst} {
			for _, suffix := range suffixes {
				run(db, "INSERT INTO files VALUES(?,?,?)", vid+dir+suffix, vid, dir+suffix)
			}
		}
	}
	run(db, "INSERT INTO uploads(id,vid,target,state) SELECT id,vid,path,'done' FROM files")
	run(db, "INSERT INTO uploads(id,vid,target,state) VALUES('pending','a',?,'active')", src+"/sub/猫")
	s.tx(func(tx *sql.Tx) { moveMetadata(tx, "a", src, dst) })
	for _, suffix := range suffixes {
		target := src + suffix
		if suffix == "" || suffix == "/sub/猫" {
			target = dst + suffix
		}
		if !s.exists("SELECT 1 FROM files WHERE id=? AND path=?", "a"+src+suffix, target) ||
			!s.exists("SELECT 1 FROM uploads WHERE id=? AND target=?", "a"+src+suffix, target) {
			t.Fatalf("wrong target for %q", suffix)
		}
	}
	s.tx(func(tx *sql.Tx) { retireSource(tx, "a", dst) })
	for _, table := range []string{"files", "uploads"} {
		query := "SELECT id FROM " + table + " WHERE vid='a'"
		if table == "uploads" {
			query += " AND state='done'"
		}
		remaining := s.textColumn(query)
		if len(remaining) != 2*(len(suffixes)-2) {
			t.Fatal(table, remaining)
		}
		for _, suffix := range suffixes[2:] {
			if !slices.Contains(remaining, "a"+src+suffix) || !slices.Contains(remaining, "a"+dst+suffix) {
				t.Fatal("sibling changed", table, suffix)
			}
		}
	}
	if len(s.textColumn("SELECT id FROM files WHERE vid='b' AND id='b'||path")) != 2*len(suffixes) ||
		len(s.textColumn("SELECT id FROM uploads WHERE vid='b' AND id='b'||target AND state='done'")) != 2*len(suffixes) ||
		!s.exists("SELECT 1 FROM uploads WHERE id='pending' AND state='active' AND target=?", src+"/sub/猫") {
		t.Fatal("unrelated metadata changed")
	}
}
