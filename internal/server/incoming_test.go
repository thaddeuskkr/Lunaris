package server

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestIncoming(t *testing.T) {
	f := setup(t)
	admin := f.cookie
	uid := f.post("admin/user", object{"name": "reader", "password": "a long test secret"})
	grant := func(n int) {
		f.cookie = admin
		f.post("admin/grant", object{"id": f.vid, "principal": uid, "rights": n})
	}
	grant(List | Read)
	reader := f.call("POST", "login", object{"name": "reader", "password": "a long test secret"}, 200).Result().Cookies()[0].Value
	endpoint := "rules?volume=" + f.vid
	before := f.post("uploads", f.upload("private.bin", []byte("private")))
	f.call("PUT", endpoint, driveRules{Live: true}, 200)
	a := bytes.Repeat([]byte{9}, mib)
	b := []byte("last")
	id := f.post("uploads", f.upload("movie.bin", a, b))
	f.call("PUT", "uploads/"+id+"/0", a, 200)
	f.cookie = reader
	list := f.call("GET", "incoming", nil, 200).Body.String()
	if !strings.Contains(list, "movie.bin") || strings.Contains(list, "private.bin") {
		t.Fatal(list)
	}
	f.call("GET", "incoming/"+before, nil, 404)
	f.call("GET", "activity?volume="+f.vid, nil, 403)
	ts := httptest.NewServer(f.s)
	defer ts.Close()
	begin := func(id string) *http.Response {
		req, e := http.NewRequest("GET", ts.URL+"/api/v1/incoming/"+id, nil)
		check(e)
		req.AddCookie(&http.Cookie{Name: "lunaris", Value: reader})
		res, e := ts.Client().Do(req)
		check(e)
		if res.StatusCode != 200 {
			data, _ := io.ReadAll(res.Body)
			res.Body.Close()
			t.Fatalf("unexpected status %d %s", res.StatusCode, data)
		}
		first := make([]byte, len(a))
		_, e = io.ReadFull(res.Body, first)
		check(e)
		if !bytes.Equal(first, a) {
			t.Fatal("wrong first block")
		}
		return res
	}
	stream := begin(id)
	f.cookie = admin
	f.call("PUT", "uploads/"+id+"/1", b, 200)
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	received, e := io.ReadAll(stream.Body)
	check(e)
	stream.Body.Close()
	if !bytes.Equal(received, b) {
		t.Fatal("wrong last block")
	}
	activity := f.call("GET", "activity?volume="+f.vid, nil, 200).Body.String()
	if !strings.Contains(activity, "movie.bin") || !strings.Contains(activity, "admin") {
		t.Fatal(activity)
	}
	id = f.post("uploads", f.upload("second.bin", a, []byte("different")))
	f.call("PUT", "uploads/"+id+"/0", a, 200)
	stream = begin(id)
	grant(List)
	_, e = io.ReadAll(stream.Body)
	stream.Body.Close()
	if e == nil {
		t.Fatal("unexpected complete stream after revocation")
	}
	f.cookie = reader
	if strings.Contains(f.call("GET", "incoming", nil, 200).Body.String(), "second.bin") {
		t.Fatal("revoked incoming")
	}
	grant(List | Read)
	check(os.WriteFile(f.file(job{ID: id}.part()), bytes.Repeat([]byte{1}, len(a)), 0600))
	f.cookie = reader
	f.call("GET", "incoming/"+id, nil, 409)
	f.cookie = admin
	f.call("PUT", endpoint, driveRules{Revision: 1}, 200)
	f.call("PUT", endpoint, driveRules{Revision: 2, Live: true}, 200)
	f.cookie = reader
	if strings.Contains(f.call("GET", "incoming", nil, 200).Body.String(), "second.bin") {
		t.Fatal("stale live job")
	}
}
