package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCancelUploadsDisconnected(t *testing.T) {
	f := setup(t)
	s := f.s
	keep := f.post("uploads", f.upload("another tab", []byte("keep")))
	uid := s.load(keep).UID
	done := f.post("uploads", f.upload("published", []byte("done")))
	f.call("PUT", "uploads/"+done+"/0", []byte("done"), 200)
	f.call("POST", "uploads/"+done+"/finish", nil, 200)

	// More than one history page. All 667 have actual reservations, staged
	// bytes and acknowledged parts, unlike files still in the browser queue.
	ids := make([]string, 667)
	s.tx(func(tx *sql.Tx) {
		for i := range ids {
			id := token()
			ids[i] = id
			m := f.upload(fmt.Sprint(i), []byte("x"))
			insertManifest(tx, id, uid, f.vid, m, m.Hashes[0], manifestKey(1, mib, m.Hashes[0]))
			run(tx, "INSERT INTO parts VALUES(?,0)", id)
			check(os.WriteFile(f.file(job{ID: id}.part()), []byte("x"), 0600))
		}
	})
	if got := s.accountReservations(uid, ""); got != 671 {
		t.Fatal(got)
	}
	f.call("POST", "uploads/cancel", object{"ids": []string{ids[0], ""}}, 400)
	f.call("POST", "uploads/cancel", object{"ids": make([]string, 1001)}, 400)
	f.call("POST", "uploads/cancel", []byte(`{"ids":["`+ids[0]+`",`), 400)
	if s.load(ids[0]).State != "active" {
		t.Fatal("invalid selection partially applied")
	}

	in := object{"ids": append(ids, ids[0], done, token())}
	ctx, disconnect := context.WithCancel(t.Context())
	r := f.request("POST", "uploads/cancel", in).WithContext(ctx)
	disconnect()
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"failed":{}}` {
		t.Fatal(w.Code, w.Body)
	}
	f.call("POST", "uploads/cancel", in, 200)
	if got := s.accountReservations(uid, ""); got != 4 || s.load(keep).State != "active" {
		t.Fatal("incorrect reservation after replay", got)
	}
	if s.exists("SELECT 1 FROM uploads WHERE id NOT IN (?,?)", keep, done) || s.exists("SELECT 1 FROM parts") {
		t.Fatal("cancelled jobs or parts left behind")
	}
	for _, id := range ids {
		if _, err := os.Stat(f.file(job{ID: id}.part())); !os.IsNotExist(err) {
			t.Fatal("staging file survived", err)
		}
	}
	if data, err := os.ReadFile(f.file("published")); err != nil || string(data) != "done" || s.load(done).State != "done" {
		t.Fatal("cancel undid a published file")
	}
}

func TestCancelUploadRegistration(t *testing.T) {
	f := setup(t)
	m := f.upload("file", []byte("data"))
	start := func(key string, want int) string {
		t.Helper()
		r := f.request("POST", "uploads", m)
		r.Header.Set("X-Lunaris-Start", key)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("start: %d %s", w.Code, w.Body)
		}
		var result struct{ ID string }
		check(json.Unmarshal(w.Body.Bytes(), &result))
		return result.ID
	}
	key, late, resume := token(), token(), token()
	start("bad", 400)
	id := start(key, 200)
	if start(key, 200) != id || start(resume, 200) != id {
		t.Fatal("registration retry did not reuse the active job")
	}
	in := object{"starts": []string{resume, late}}
	f.call("POST", "uploads/cancel", in, 200)
	f.call("GET", "uploads/"+id, nil, 404)
	f.restart()
	// The late request and both retries must stay cancelled. A fresh
	// selection of the same file must remain independent of all three.
	for _, key := range []string{key, late, resume} {
		start(key, 409)
	}
	newID := start(token(), 200)
	f.call("POST", "uploads/cancel", in, 200)
	if f.s.load(newID).State != "active" {
		t.Fatal("replay cancelled a new upload")
	}
}

func TestCancelDuringChunkAndRestart(t *testing.T) {
	f := setup(t)
	id := f.post("uploads", f.upload("slow", []byte("ab")))
	j := f.s.load(id)
	rd, wr := io.Pipe()
	defer wr.Close()
	r := f.request("PUT", "uploads/"+id+"/0", nil)
	r.Body, r.ContentLength = rd, 2
	w := httptest.NewRecorder()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		defer rd.Close()
		f.s.ServeHTTP(w, r)
	}()
	_, err := wr.Write([]byte("a"))
	check(err)
	f.call("POST", "uploads/cancel", object{"ids": []string{id}}, 200)
	f.s.sweep()
	if f.s.load(id).State != "abandoned" || f.s.accountReservations(j.UID, "") != 0 {
		t.Fatal("cancellation did not commit while PUT was busy")
	}
	_, err = wr.Write([]byte("b"))
	check(err)
	check(wr.Close())
	<-finished
	if w.Code != 409 || f.s.exists("SELECT 1 FROM parts WHERE id=?", id) {
		t.Fatal("late acknowledgement", w.Code, w.Body)
	}
	f.call("POST", "uploads/"+id+"/finish", nil, 409)
	// Restart after the durable decision, before the next cleanup sweep.
	f.restart()
	deadline := time.Now().Add(5 * time.Second)
	for f.s.exists("SELECT 1 FROM uploads WHERE id=?", id) {
		if time.Now().After(deadline) {
			t.Fatal("startup did not finish cancellation")
		}
		time.Sleep(10 * time.Millisecond)
	}
	for _, name := range []string{j.part(), j.Path} {
		if _, err := os.Stat(f.file(name)); !os.IsNotExist(err) {
			t.Fatal("file survived restart", name, err)
		}
	}
}

func TestCancelUploadPublishing(t *testing.T) {
	f := setup(t)
	for _, published := range []bool{false, true} {
		id := f.post("uploads", f.upload("final", []byte("ok")))
		f.call("PUT", "uploads/"+id+"/0", []byte("ok"), 200)
		part := f.file(f.s.load(id).part())
		info, err := os.Stat(part)
		check(err)
		if published {
			check(os.Link(part, f.file("final")))
		}
		run(f.s.db, "UPDATE uploads SET state='publishing',stamp=?,target=path WHERE id=?", stamp(info), id)
		f.call("POST", "uploads/cancel", object{"ids": []string{id}}, 200)
		if published {
			data, err := os.ReadFile(f.file("final"))
			if err != nil || string(data) != "ok" || f.s.load(id).State != "done" {
				t.Fatal("lost publication")
			}
		} else if f.s.exists("SELECT 1 FROM uploads WHERE id=?", id) {
			t.Fatal("kept interrupted upload")
		}
		if _, err := os.Stat(part); !os.IsNotExist(err) {
			t.Fatal("part survived recovery", err)
		}
	}
}

func TestCancelUploadPermissions(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	foreign := f.post("uploads", f.upload("other", []byte("admin")))
	uid := f.post("admin/user", object{"name": "writer", "password": "a long test secret"})
	f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": Write})
	writer := f.call("POST", "login", object{"name": "writer", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	f.cookie = writer
	blocked := f.post("uploads", f.upload("restricted/file", []byte("private")))
	allowed := f.post("uploads", f.upload("allowed", []byte("ok")))
	f.cookie = admin
	f.call("PUT", "rules?volume="+f.vid, driveRules{Folders: []folderRule{{Path: "restricted", Principal: uid, Rights: 0}}}, 200)
	f.cookie = writer
	var result struct{ Failed map[string]string }
	body := object{"ids": []string{blocked, allowed, foreign}}
	check(json.Unmarshal(f.call("POST", "uploads/cancel", body, 200).Body.Bytes(), &result))
	if len(result.Failed) != 1 || result.Failed[blocked] == "" || f.s.load(blocked).State != "active" || f.s.load(foreign).State != "active" {
		t.Fatal("wrong jobs cancelled", result.Failed)
	}
	f.call("GET", "uploads/"+allowed, nil, 404)
}

// Trigger a real cancellation as the verifier checks the first chunk.
// This runs after finish has read the active job, before it takes mu.
type cancelOnVerify struct {
	context.Context
	cancel func()
}

func (c *cancelOnVerify) Err() error {
	if c.cancel != nil {
		c.cancel()
		c.cancel = nil
	}
	return c.Context.Err()
}

func TestCancelDuringVerification(t *testing.T) {
	f := setup(t)
	id := f.post("uploads", f.upload("finishing", []byte("ok")))
	f.call("PUT", "uploads/"+id+"/0", []byte("ok"), 200)
	ctx := &cancelOnVerify{t.Context(), func() {
		f.call("POST", "uploads/cancel", object{"ids": []string{id}}, 200)
	}}
	r := f.request("POST", "uploads/"+id+"/finish", nil).WithContext(ctx)
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != 409 || f.s.load(id).State != "abandoned" {
		t.Fatal("published despite cancellation", w.Code, w.Body)
	}
	if _, err := os.Stat(f.file("finishing")); !os.IsNotExist(err) {
		t.Fatal("cancelled file appeared", err)
	}
}
