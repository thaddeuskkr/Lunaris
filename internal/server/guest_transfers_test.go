package server

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestResumableShare(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("inbox"), 0700))
	check(os.WriteFile(f.file("inbox/test.bin"), []byte("previous"), 0600))
	var folder struct{ FolderID string }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid+"&path=inbox", nil, 200).Body.Bytes(), &folder))
	share, link := f.shareLink(folder.FolderID, "")
	f.call("PUT", "shares/"+share, object{"permissions": guestWrite}, 200)
	secret := token()
	call := func(method, endpoint string, data any, want int) string {
		req := f.request(method, link+"/uploads"+endpoint+"?name=test.bin", data)
		req.Header.Del("Cookie")
		req.Header.Set("X-Lunaris-Resume", secret)
		w := httptest.NewRecorder()
		f.s.ServeHTTP(w, req)
		if w.Code != want || strings.Contains(w.Body.String(), "(1)") || strings.Contains(w.Body.String(), "inbox") {
			t.Fatalf("guest %s %s: %d %s", method, endpoint, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	invalid := object{"size": 1, "chunk": 2 * mib, "hashes": []string{strings.Repeat("A", 64)}}
	if !strings.Contains(call("POST", "", invalid, 400), "Invalid digest") {
		t.Fatal("wrong guest digest error")
	}
	body := bytes.Repeat([]byte("a"), 2*mib)
	in := object{"size": len(body) + 1, "chunk": len(body), "hashes": []string{digest(string(body)), digest("z")}}
	var res struct {
		ID      string
		Missing []int
	}
	check(json.Unmarshal([]byte(call("POST", "", in, 200)), &res))
	id := res.ID
	url := "/" + id
	if len(res.Missing) != 2 {
		t.Fatal("unexpected guest dedup")
	}
	if !strings.Contains(call("GET", url+"/0", nil, 200), `"confirmed":false`) {
		t.Fatal("confirmed unsent guest chunk")
	}
	call("PUT", url+"/0", body, 200)
	if !strings.Contains(call("GET", url+"/0", nil, 200), `"confirmed":true`) {
		t.Fatal("missing guest acknowledgement")
	}
	correct := secret
	secret = token()
	call("GET", url+"/0", nil, 404)
	secret = correct
	call("GET", url+"/2", nil, 400)
	call("PUT", url+"/1", []byte("x"), 422)
	f.restart()
	check(json.Unmarshal([]byte(call("POST", "", in, 200)), &res))
	if res.ID != id || len(res.Missing) != 1 || res.Missing[0] != 1 {
		t.Fatal("lost acknowledged chunk")
	}
	f.call("GET", "uploads/"+id, nil, 404)
	f.call("GET", "uploads/"+id+"/content", nil, 404)
	if strings.Contains(f.call("GET", "uploads", nil, 200).Body.String(), id) {
		t.Fatal("guest appeared in signed-in queue")
	}
	good := secret
	secret = token()
	call("PUT", url+"/1", []byte("z"), 404)
	call("DELETE", url, nil, 404)
	secret = good
	call("PUT", url+"/1", []byte("z"), 200)
	// The guest must be able to resume with the same key after damage.
	part := f.file(f.s.load(id).part())
	check(os.Truncate(part, int64(len(body))))
	check(json.Unmarshal([]byte(call("POST", url+"/finish", nil, 200)), &res))
	if len(res.Missing) != 1 || res.Missing[0] != 1 {
		t.Fatal("truncated guest upload", res)
	}
	call("PUT", url+"/1", []byte("z"), 200)
	check(os.Truncate(part, int64(len(body))+2))
	check(json.Unmarshal([]byte(call("POST", url+"/finish", nil, 200)), &res))
	if len(res.Missing) != 2 {
		t.Fatal("oversized guest upload", res)
	}
	call("PUT", url+"/0", body, 200)
	call("PUT", url+"/1", []byte("z"), 200)
	if !strings.Contains(call("POST", url+"/finish", nil, 200), "done") {
		t.Fatal("not published")
	}
	call("POST", url+"/finish", nil, 200)
	call("POST", "", in, 200)
	b, e := os.ReadFile(f.file("inbox/test (1).bin"))
	check(e)
	if !bytes.Equal(b, append(body, 'z')) {
		t.Fatal("guest content")
	}
	if _, e := os.Stat(f.file("inbox/test (2).bin")); !os.IsNotExist(e) {
		t.Fatal("lost response caused duplicate")
	}
	secret = token()
	check(json.Unmarshal([]byte(call("POST", "", in, 200)), &res))
	f.call("DELETE", "shares/"+share, nil, 200)
	call("PUT", "/"+res.ID+"/0", body, 404)
	f.s.sweep()
	if len(f.s.rows("SELECT 1 FROM uploads WHERE id=?", res.ID)) != 0 {
		t.Fatal("revocation retained guest reservation")
	}
}
