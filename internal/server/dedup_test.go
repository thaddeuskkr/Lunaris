package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func (f *fixture) duplicateUpload(m manifest, data []byte, reuse bool) string {
	f.Helper()
	id := f.post("uploads", m)
	if reuse {
		if !strings.Contains(f.call("GET", "uploads/"+id, nil, 200).Body.String(), `"missing":[]`) {
			f.Fatal("did not reuse matching bytes", m.Path)
		}
	} else {
		f.call("PUT", "uploads/"+id+"/0", data, 200)
	}
	return id
}

func TestDriveDeduplication(t *testing.T) {
	f := setup(t)
	home := f.home()
	route := "rules?volume=" + f.vid
	private := "rules?volume=" + home
	mode := func(url string) string {
		var r driveRules
		check(json.Unmarshal(f.call("GET", url, nil, 200).Body.Bytes(), &r))
		return r.Deduplication
	}
	run(f.s.db, "INSERT INTO drive_rules VALUES(?,?)", f.vid, `{"Revision":1,"Retention":7}`)
	if mode(route) != "automatic" || mode(private) != "automatic" {
		t.Fatal("unexpected default on existing or new drive")
	}
	f.call("PUT", route, driveRules{Revision: 1, Deduplication: "symlink"}, 400)
	f.call("PUT", route, driveRules{Revision: 1, Deduplication: "hardlink"}, 200)
	f.call("PUT", route, driveRules{Revision: 1, Deduplication: "disabled"}, 409)
	f.call("PUT", private, driveRules{Deduplication: "disabled"}, 200)
	f.restart()
	if mode(route) != "hardlink" || mode(private) != "disabled" {
		t.Fatal("drive settings did not persist independently")
	}
	data := []byte("verified bytes")
	upload := func(vid, p string, reuse bool) {
		m := f.upload(p, data)
		m.Volume = vid
		id := f.duplicateUpload(m, data, reuse)
		f.call("POST", "uploads/"+id+"/finish", nil, 200)
	}
	upload(f.vid, "source", false)
	v := f.s.access(user{Admin: true}, f.vid, All)
	src, e := v.Root.Open("source")
	check(e)
	probe := stage + "-probe"
	clone := clonePart(v, src, probe)
	check(src.Close())
	if clone {
		check(v.Root.Remove(probe))
	}
	t.Log("filesystem clone available:", clone)
	upload(f.vid, "second", true)
	upload(f.vid, "third", true)
	upload(home, "source", false)
	upload(home, "second", true)
	compare := func(root, a, b string, linked bool) {
		t.Helper()
		first, err := os.Stat(f.file(filepath.Join(root, a)))
		check(err)
		other, err := os.Stat(f.file(filepath.Join(root, b)))
		check(err)
		if os.SameFile(first, other) != linked || !first.ModTime().Equal(other.ModTime()) {
			t.Fatal("unexpected link or mtime", a, b, linked)
		}
	}
	compare("", "source", "second", !clone)
	compare("", "source", "third", !clone)
	compare(filepath.Join(personalDir, home), "source", "second", false)
	f.usage(5*int64(len(data)), 0)
	f.call("PUT", private, driveRules{Revision: 1, Deduplication: "hardlink"}, 200)
	upload(home, "third", true)
	privateRoot := filepath.Join(personalDir, home)
	third, err := os.Stat(f.file(filepath.Join(privateRoot, "third")))
	check(err)
	if (linkCount(third) == 1) != clone {
		t.Fatal("private hard link fallback")
	}
	f.call("PUT", route, driveRules{Revision: 2, Deduplication: "disabled"}, 200)
	upload(f.vid, "independent", true)
	compare("", "source", "independent", false)
	compare("", "source", "second", !clone)

	// Retention must also protect links created in an earlier drive mode.
	f.call("PUT", route, driveRules{Revision: 3, Retention: 7, Deduplication: "disabled"}, 200)
	f.call("POST", "files", f.op("delete", "source"), 200)
	check(os.WriteFile(f.file("second"), []byte("changed"), 0600))
	id := f.s.textColumn("SELECT id FROM retained WHERE path='source' AND kind='trash'")[0]
	f.call("POST", "history/"+id, object{"op": "restore"}, 200)
	if restored, err := os.ReadFile(f.file("source")); err != nil || string(restored) != string(data) {
		t.Fatal("external edit changed a retained duplicate", err)
	}
}

func TestHardLinkEligibility(t *testing.T) {
	f := setup(t)
	group := f.post("admin/group", object{"name": "Staff"})
	route := "rules?volume=" + f.vid
	rules := driveRules{Deduplication: "hardlink"}
	f.call("PUT", route, rules, 200)
	for _, scenario := range []string{"eligible", "busy-source", "disabled", "restricted", "public", "unknown-link", "mtime", "unowned", "overwrite", "corruption"} {
		t.Run(scenario, func(t *testing.T) {
			data := []byte("upload " + scenario)
			source, dest := scenario+".txt", "copy-"+scenario+".txt"
			m := f.upload(source, data)
			id := f.duplicateUpload(m, data, false)
			f.call("POST", "uploads/"+id+"/finish", nil, 200)
			m.Path = dest
			if scenario == "overwrite" {
				check(os.WriteFile(f.file(dest), []byte("old"), 0600))
				m.Policy = "replace"
			}
			if scenario == "mtime" {
				m.Mtime++
			}
			id = f.duplicateUpload(m, data, true)
			// Simulate a pending hard link even on a clone-capable host.
			part := f.file(f.s.load(id).part())
			check(os.Remove(part))
			check(os.Link(f.file(source), part))
			switch scenario {
			case "busy-source":
				// A job can be snapshotting this inode outside Server.mu.
				q := &f.s.tasks
				slot := &taskSlot{}
				slot.paths.add(f.vid, source)
				q.mu.Lock()
				q.running["snapshot"] = slot
				q.mu.Unlock()
				defer func() {
					q.mu.Lock()
					delete(q.running, "snapshot")
					q.mu.Unlock()
				}()
			case "disabled":
				rules.Deduplication = "disabled"
			case "restricted":
				rules.Folders = []folderRule{{Principal: group, Path: dest, Rights: List}}
			case "public":
				f.shareLink(f.s.textColumn("SELECT id FROM files WHERE vid=? AND path=?", f.vid, source)[0], "")
			case "unknown-link":
				check(os.Link(f.file(source), f.file("external")))
			case "unowned":
				run(f.s.db, "DELETE FROM ownership WHERE fid=(SELECT id FROM files WHERE vid=? AND path=?)", f.vid, source)
			case "corruption":
				check(os.WriteFile(f.file(source), []byte("unrelated"), 0600))
			}
			rules.Revision++
			f.call("PUT", route, rules, 200)
			if scenario == "eligible" {
				f.restart()
			}
			endpoint := "uploads/" + id
			w := f.call("POST", endpoint+"/finish", nil, 200)
			if scenario == "corruption" {
				if !strings.Contains(w.Body.String(), `"missing":[0]`) {
					t.Fatal(w.Body)
				}
				f.call("PUT", endpoint+"/0", data, 200)
				f.call("POST", endpoint+"/finish", nil, 200)
				if b, err := os.ReadFile(f.file(source)); err != nil || string(b) != "unrelated" {
					t.Fatal("repair changed the source")
				}
			}
			a, err := os.Stat(f.file(source))
			check(err)
			b, err := os.Stat(f.file(dest))
			check(err)
			if os.SameFile(a, b) != (scenario == "eligible") || !b.ModTime().Equal(time.UnixMilli(m.Mtime)) {
				t.Fatal("wrong link or time", a, b)
			}
			if scenario == "mtime" && a.ModTime().Equal(b.ModTime()) {
				t.Fatal("source time changed")
			}
			rules = driveRules{Revision: rules.Revision + 1, Deduplication: "hardlink"}
			f.call("PUT", route, rules, 200)
		})
	}
}
