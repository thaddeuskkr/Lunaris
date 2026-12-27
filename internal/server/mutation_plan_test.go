package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestMutationReview(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Delivery"), 0700))
	write := func(p, data string) { check(os.WriteFile(f.file(p), []byte(data), 0600)) }
	expect := func(p, data string) {
		b, e := os.ReadFile(f.file(p))
		if e != nil || string(b) != data {
			t.Fatalf("%q expected %q, got %q, %v", p, data, b, e)
		}
	}
	for _, p := range []string{"first", "second", "third"} {
		write(p, "incoming")
		write("Delivery/"+p, "existing")
	}
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 1}, 200)
	op := f.op("copy", "first", "second", "third")
	op.To = "Delivery"
	review := func() mutationPlan {
		var plan mutationPlan
		check(json.Unmarshal(f.call("POST", "files/plan", op, 200).Body.Bytes(), &plan))
		return plan
	}
	plan := review()
	if len(plan.Conflicts) != 3 || !plan.Conflicts[0].Replace || plan.Conflicts[1].Incoming.Size != 8 {
		t.Fatalf("%+v", plan)
	}
	op.Proof = plan.Proof
	op.Decisions = []string{"keep", "skip", "replace"}
	write("Delivery/third", "new version")
	f.call("POST", "files", op, 409)
	expect("Delivery/third", "new version")
	if _, e := os.Stat(f.file("Delivery/first (1)")); !os.IsNotExist(e) {
		t.Fatal("partial change before review")
	}
	op.Proof = review().Proof
	f.call("POST", "files", op, 200)
	expect("Delivery/first (1)", "incoming")
	expect("Delivery/first", "existing")
	expect("Delivery/second", "existing")
	expect("Delivery/third", "incoming")
	if got := f.call("GET", "history?volume="+f.vid, nil, 200).Body.String(); !strings.Contains(got, "Delivery/third") {
		t.Fatal(got)
	}
	op = f.op("move", "second")
	op.To = "Delivery"
	op.Proof = review().Proof
	op.Decisions = []string{"replace"}
	f.call("POST", "files", op, 200)
	expect("Delivery/second", "incoming")
	if _, e := os.Stat(f.file("second")); !os.IsNotExist(e) {
		t.Fatal("source remains")
	}
	var data struct{ Items []item }
	check(json.Unmarshal(f.call("GET", "files?volume="+f.vid, nil, 200).Body.Bytes(), &data))
	op = f.op("copy", "third")
	op.To = "Delivery"
	op.Proof = review().Proof
	op.Decisions = []string{"skip"}
	f.call("POST", "shares", object{"id": data.Items[0].ID, "permissions": 3}, 200)
	f.call("POST", "files", op, 409)
	if len(review().Warnings) == 0 {
		t.Fatal("no public exposure warning")
	}
}

func TestUndoFileChanges(t *testing.T) {
	f := setup(t)
	check(os.Mkdir(f.file("Source"), 0700))
	check(os.WriteFile(f.file("Source/a"), []byte("a"), 0600))
	check(os.WriteFile(f.file("Source/b"), []byte("b"), 0600))
	apply := func(op operation) string {
		key := f.call("POST", "files", op, 200).Header().Get("X-Lunaris-Undo")
		if key == "" {
			t.Fatal("undo not offered")
		}
		return "undo/" + key
	}
	op := f.op("rename", "Source")
	op.Name = "Updated"
	key := apply(op)
	f.restart()
	f.call("POST", key, nil, 200)
	f.call("POST", key, nil, 404)
	key = apply(f.op("move", "Source/a", "Source/b"))
	check(os.WriteFile(f.file("a"), []byte("changed"), 0600))
	f.call("POST", key, nil, 409)
	if _, e := os.Stat(f.file("b")); e != nil {
		t.Fatal("earlier steps ran before batch check")
	}
	f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 1}, 200)
	key = apply(f.op("delete", "a", "b"))
	check(os.WriteFile(f.file("b"), []byte("occupied"), 0600))
	f.call("POST", key, nil, 409)
	check(os.Remove(f.file("b")))
	f.call("POST", key, nil, 200)
	if b, e := os.ReadFile(f.file("a")); e != nil || string(b) != "changed" {
		t.Fatal("lost deletion")
	}
	uid := f.s.current(f.request("GET", "me", nil)).ID
	home := f.s.openHome(uid)
	defer home.Root.Close()
	op = f.op("move", "a")
	op.ToVolume = home.ID
	key = apply(op)
	f.call("POST", key, nil, 200)
	if b, e := os.ReadFile(f.file("a")); e != nil || string(b) != "changed" {
		t.Fatal("lost cross-drive move")
	}
}

func TestMoveAccessWarnings(t *testing.T) {
	v := volume{rules: driveRules{HideHidden: true, Folders: []folderRule{{Path: "Private/Clients"}}}}
	for _, tc := range []struct {
		from, to string
		warn     bool
	}{
		{"Private/Clients/a", "Private/Clients/b", false},
		{"Private/Clients/a", "Private/Clients-old/a", true},
		{"incoming", "PRIVATE/Clients/b", true},
		{"Private", "Archive", true},
		{"Archive", "Private", true},
		{"Visible", "Folder/.hidden", true},
		{"Private/a", "Private/b", false},
	} {
		if accessChanges(v, tc.from, tc.to) != tc.warn {
			t.Errorf("unexpected warning for %q to %q", tc.from, tc.to)
		}
	}
}
