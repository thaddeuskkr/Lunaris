package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"testing"
)

// Force a metadata rollback after the replacement has reached disk.
func TestMoveRetentionRecovery(t *testing.T) {
	for _, tc := range []struct {
		name   string
		inject bool
	}{{"normal", false}, {"metadata_write_failure", true}} {
		t.Run(tc.name, func(t *testing.T) {
			f := setup(t)
			const src, dest = "report.txt", "out/report.txt"
			check(os.Mkdir(f.file("out"), 0700))
			check(os.WriteFile(f.file(src), []byte("incoming"), 0600))
			check(os.WriteFile(f.file(dest), []byte("previous"), 0600))
			f.call("PUT", "rules?volume="+f.vid, driveRules{Retention: 7}, 200)
			// Real listings ensure both entries have durable IDs.
			f.call("GET", "files?volume="+f.vid, nil, 200)
			f.call("GET", "files?volume="+f.vid+"&path=out", nil, 200)
			op := f.op("move", src)
			op.To = "out"
			var plan mutationPlan
			check(json.Unmarshal(f.call("POST", "files/plan", op, 200).Body.Bytes(), &plan))
			if len(plan.Conflicts) != 1 || !plan.Conflicts[0].Replace {
				t.Fatal("expected one replaceable conflict")
			}
			op.Proof = plan.Proof
			op.Decisions = []string{"replace"}
			if tc.inject {
				run(f.s.db, `CREATE TRIGGER review_move_failure BEFORE UPDATE OF path ON files
                    WHEN OLD.path='report.txt' AND NEW.path='out/report.txt'
                    BEGIN SELECT RAISE(ABORT, 'simulated metadata write failure'); END`)
			}
			response := httptest.NewRecorder()
			f.s.ServeHTTP(response, f.request("POST", "files", op))
			if tc.inject {
				run(f.s.db, "DROP TRIGGER review_move_failure")
				if response.Code < 400 {
					t.Fatal("metadata failure did not reach the client")
				}
			} else if response.Code != 200 {
				t.Fatalf("normal move failed with HTTP %d", response.Code)
			}
			f.restart()
			f.s.sweep()
			read := func(p string) string {
				b, e := os.ReadFile(f.file(p))
				if os.IsNotExist(e) {
					return "<missing>"
				}
				check(e)
				return string(b)
			}
			before, after := read(src), read(dest)
			var history struct {
				Items []struct{ ID, Kind, Path string }
			}
			check(json.Unmarshal(f.call("GET", "history?volume="+f.vid, nil, 200).Body.Bytes(), &history))
			t.Logf("HTTP %d, source %q, destination %q, history entries %d", response.Code, before, after, len(history.Items))
			// A failed move may have rolled back or completed during recovery.
			// In both cases the user must be able to retrieve both files.
			if tc.inject && before == "incoming" && after == "previous" && response.Code >= 400 {
				return
			}
			if after != "incoming" {
				t.Fatalf("incoming data unavailable after restart")
			}
			for _, entry := range history.Items {
				if entry.Path != dest || entry.Kind != "version" {
					continue
				}
				var restored struct{ Path string }
				check(json.Unmarshal(f.call("POST", "history/"+entry.ID, object{"op": "restore"}, 200).Body.Bytes(), &restored))
				if read(restored.Path) == "previous" {
					return
				}
			}
			t.Fatal("the previous destination is gone and no retained version can restore it")
		})
	}
}
