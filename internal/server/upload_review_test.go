package server

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

func legacyPublicUploadReview(in manifest, identity string) string {
	return digest(fmt.Sprintf("%s\x00%s\x00true\x00true\x00false\x00%d\x00%s", in.Volume, in.Path, 0, identity))
}

func TestUploadReview(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Linked"), 0700))
	filename := "Linked/brief"
	check(os.WriteFile(f.file(filename), []byte("old"), 0600))
	run(f.s.db, "INSERT INTO files VALUES('folder',?,'Linked')", f.vid)
	_, _ = f.shareLink("folder", "")
	body := object{"policy": "ask", "volume": f.vid, "files": []object{{"path": filename, "size": 6}}}
	var plan struct {
		Reviews, Warnings []string
		Conflicts         []fileConflict
	}
	check(json.Unmarshal(f.call("POST", "uploads/plan", body, 200).Body.Bytes(), &plan))
	if len(plan.Warnings) != 1 || len(plan.Conflicts) != 1 || !plan.Conflicts[0].Replace {
		t.Fatal(plan)
	}
	payload := []byte("source")
	in := f.upload(filename, payload)
	in.Policy = "replace"
	in.Review = plan.Reviews[0]
	original := linkIdentity(checked(os.Stat(f.file(filename))))
	id := f.post("uploads", in)
	f.call("PUT", "uploads/"+id+"/0", payload, 200)
	check(os.WriteFile(f.file(filename), []byte("newer on disk"), 0600))
	f.call("POST", "uploads/"+id+"/finish", nil, 409)
	f.call("POST", "uploads", in, 409)
	in.Review = legacyPublicUploadReview(in, original)
	f.call("POST", "uploads", in, 409)
	contents, e := os.ReadFile(f.file(filename))
	check(e)
	if string(contents) != "newer on disk" {
		t.Fatal("replaced after review")
	}
	uid := f.post("admin/user", object{"name": "writer", "password": "write only account"})
	f.call("POST", "admin/grant", object{"id": f.vid, "principal": uid, "rights": Write}, 200)
	f.cookie = f.call("POST", "login", object{"name": "writer", "password": "write only account"}, 200).Result().Cookies()[0].Value
	check(json.Unmarshal(f.call("POST", "uploads/plan", body, 200).Body.Bytes(), &plan))
	if len(plan.Warnings)+len(plan.Conflicts) != 0 || plan.Reviews[0] != "" {
		t.Fatal("disclosed to drop-only account")
	}
}

func TestUploadReviewSharing(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Album"), 0700))
	run(f.s.db, "INSERT INTO files VALUES('album',?,'Album')", f.vid)
	first, second := []byte("one"), []byte("two")
	active, queued := f.upload("Album/one", first), f.upload("Album/two", second)
	body := object{"volume": f.vid, "policy": "rename", "files": []object{
		{"path": active.Path, "size": active.Size}, {"path": queued.Path, "size": queued.Size},
	}}
	var plan struct{ Keep, Warnings []string }
	check(json.Unmarshal(f.call("POST", "uploads/plan", body, 200).Body.Bytes(), &plan))
	active.Review, queued.Review = plan.Keep[0], plan.Keep[1]
	if active.Review == "" || queued.Review == "" || len(plan.Warnings) != 0 {
		t.Fatal(plan)
	}
	id := f.post("uploads", active)
	f.call("PUT", "uploads/"+id+"/0", first, 200)
	link, _ := f.shareLink("album", "")
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	id = f.post("uploads", queued)
	if id == "" {
		t.Fatal("queued upload was refused")
	}
	f.call("PUT", "uploads/"+id+"/0", second, 200)
	check(json.Unmarshal(f.call("POST", "uploads/plan", body, 200).Body.Bytes(), &plan))
	if len(plan.Warnings) != 1 || plan.Keep[1] != queued.Review {
		t.Fatal("sharing should change the warning only", plan)
	}

	// A job saved by the previous server recorded the public folder in its review.
	queued.Review = legacyPublicUploadReview(queued, "")
	run(f.s.db, "UPDATE upload_reviews SET review=? WHERE id=?", queued.Review, id)
	f.call("DELETE", "shares/"+link, nil, 200)
	f.restart()
	if f.post("uploads?resume="+id, queued) != id {
		t.Fatal("did not resume the saved job")
	}
	f.call("POST", "uploads/"+id+"/finish", nil, 200)
	for path, want := range map[string]string{active.Path: "one", queued.Path: "two"} {
		if got := string(checked(os.ReadFile(f.file(path)))); got != want {
			t.Fatalf("%s: got %q, want %q", path, got, want)
		}
	}
}
