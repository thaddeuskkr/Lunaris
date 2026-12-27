package server

import (
	"encoding/json"
	"os"
	"testing"
)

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
	id := f.post("uploads", in)
	f.call("PUT", "uploads/"+id+"/0", payload, 200)
	check(os.WriteFile(f.file(filename), []byte("newer on disk"), 0600))
	f.call("POST", "uploads/"+id+"/finish", nil, 409)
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
