package server

import (
	"database/sql"
	"fmt"
	"image"
	"image/png"
	"math/rand/v2"
	"net/http/httptest"
	"os"
	"testing"
)

// Measure operations on a small selection surrounded by unrelated records.
func BenchmarkDriveMetadata(b *testing.B) {
	db, err := sql.Open("sqlite", ":memory:")
	check(err)
	defer db.Close()
	run(db, schema)
	run(db, "INSERT INTO volumes(id) VALUES('v')")
	run(db, "INSERT INTO files VALUES('root','v','trip'),('child','v','trip/photo.jpg')")
	run(db, `WITH RECURSIVE entries(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM entries WHERE n<20000)
 INSERT INTO files SELECT n,'v','other/'||n FROM entries`)
	run(db, "INSERT INTO uploads(id,vid,target,state) SELECT id,vid,path,'done' FROM files")
	run(db, `INSERT INTO retained(id,vid,actor,path,kind,dir,size,created,expires,state,stamp,job)
 SELECT printf('%048x',rowid),vid,'owner',path,'trash',0,1,0,?,'stored','','' FROM files`, now()+3600)
	s := Server{db: db}
	b.Run("Move", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			tx, err := db.Begin()
			check(err)
			moveMetadata(tx, "v", "trip", "album")
			check(tx.Rollback())
		}
	})
	b.Run("History", func(b *testing.B) {
		u := user{ID: "owner"}
		v := volume{ID: "v", Rights: All, restricted: []folderRule{{Path: "trip", Rights: List | Read}}}
		b.ReportAllocs()
		for b.Loop() {
			s.historyTargets(b.Context(), u, v, historySelection{All: true})
		}
	})
}

func BenchmarkIndexMedia(b *testing.B) {
	f, err := os.CreateTemp(b.TempDir(), "*.png")
	check(err)
	defer f.Close()
	check(png.Encode(f, image.NewRGBA(image.Rect(0, 0, 32, 32))))
	check(f.Truncate(1 << 20))
	var s Server
	b.ReportAllocs()
	for b.Loop() {
		s.indexMedia(b.Context(), f, f.Name())
	}
}

func BenchmarkTaskPaths(b *testing.B) {
	var p taskPlan
	p.Operation = operation{Op: "move", Volume: "drive", To: "album/all"}
	for i := range 5000 {
		p.Operation.Paths = append(p.Operation.Paths, fmt.Sprintf("trips/2026/12/31/originals/IMG_%04d.jpg", i))
	}
	b.ReportAllocs()
	for b.Loop() {
		p.paths()
	}
}

// BenchmarkSelectPage covers reverse order, where every candidate can enter
// the page. Exercise the more common cases where most names are discarded.
func BenchmarkPageOrder(b *testing.B) {
	items := make([]item, 20000)
	for i := range items {
		name := fmt.Sprintf("DSC_%05d.JPG", i)
		items[i] = item{Name: name, Path: name}
	}
	r := httptest.NewRequest("GET", "/files", nil)
	walk := func(visit func(item)) {
		for _, it := range items {
			visit(it)
		}
	}
	bench := func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			volume{}.selectPage(r, false, nil, walk)
		}
	}
	b.Run("Sorted", bench)
	rand.New(rand.NewPCG(0, 42)).Shuffle(len(items), func(i, j int) { items[i], items[j] = items[j], items[i] })
	b.Run("Shuffled", bench)
}

func BenchmarkTaskPathOverlap(b *testing.B) {
	var left, right taskPaths
	for i := range 1000 {
		dir := fmt.Sprintf("photos/2026/12/31/event/%04d", i)
		left.add("v", dir+"/one")
		right.add("v", dir+"/two")
	}
	b.ReportAllocs()
	for b.Loop() {
		left.overlaps(right)
	}
}
