package server

import (
	"context"
	"encoding/json"
	"testing"
	"testing/synctest"
)

func TestUploadConcurrency(t *testing.T) {
	f := setup(t)
	original := UploadConcurrency{Hashing: 2, RegisterAhead: 2, Parallel: 4, Verifying: 2, Chunks: 3, MaxParallel: 6, MaxChunks: 8, ServerVerifications: 4}
	profile := func(want UploadConcurrency, parallel, chunks int) {
		t.Helper()
		var me struct {
			UploadConcurrency UploadConcurrency
			Preferences       preferences
		}
		check(json.Unmarshal(f.call("GET", "me", nil, 200).Body.Bytes(), &me))
		p := me.Preferences.Transfers
		if me.UploadConcurrency != want || p.Parallel != parallel || p.Chunks != chunks {
			t.Fatalf("unexpected limits %+v or preferences %+v", me.UploadConcurrency, p)
		}
	}
	profile(original, 4, 3)
	// Editing an unrelated field must not freeze inherited speed defaults.
	f.call("PATCH", "preferences/transfers", object{"policy": "ask"}, 200)
	var view struct{ Settings object }
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &view))
	for _, invalid := range []object{
		{"Hashing": 0}, {"Hashing": 5}, {"RegisterAhead": -1}, {"RegisterAhead": 7},
		{"Parallel": 0}, {"Parallel": 7}, {"Verifying": 0}, {"Verifying": 5},
		{"Chunks": 5}, {"MaxParallel": 2}, {"MaxChunks": 2}, {"MaxChunks": 9},
		{"ServerVerifications": 0}, {"ServerVerifications": 33},
	} {
		view.Settings["UploadConcurrency"] = invalid
		f.call("PUT", "admin/settings", view.Settings, 400)
	}
	custom := original
	custom.Hashing, custom.RegisterAhead, custom.Parallel, custom.Verifying, custom.Chunks = 4, 0, 3, 1, 2
	custom.ServerVerifications = 2
	view.Settings["UploadConcurrency"] = custom
	f.call("PUT", "admin/settings", view.Settings, 200)
	f.call("PUT", "admin/settings", view.Settings, 409)
	profile(custom, 3, 2)
	pref := transferPreferences{Parallel: 6, Chunks: 8, Policy: "rename"}
	f.call("PUT", "preferences/transfers", pref, 200)
	c := *f.s.settings.Load()
	c.UploadConcurrency.MaxParallel, c.UploadConcurrency.MaxChunks = 3, 4
	f.call("PUT", "admin/settings", c, 200)
	f.call("PUT", "preferences/transfers", pref, 400)
	f.call("PATCH", "preferences/transfers", object{"parallel": 6}, 400)
	f.call("PATCH", "preferences/transfers", object{"chunks": 8}, 400)
	f.call("PATCH", "preferences/transfers", object{"chunks": 0}, 400)
	f.call("PATCH", "preferences/transfers", object{"policy": "ask", "uploadLimit": 64}, 200)
	profile(c.UploadConcurrency, 3, 4)
	f.restart()
	check(json.Unmarshal(f.call("GET", "admin/settings", nil, 200).Body.Bytes(), &view))
	delete(view.Settings, "UploadConcurrency")
	f.call("PUT", "admin/settings", view.Settings, 200)
	profile(c.UploadConcurrency, 3, 4)
	c = *f.s.settings.Load()
	c.UploadConcurrency = custom
	f.call("PUT", "admin/settings", c, 200)
	profile(custom, 6, 8)
	f.call("PATCH", "preferences/transfers", object{"uploadLimit": 0, "parallel": 5}, 200)
	profile(custom, 5, 8)
	f.call("PATCH", "preferences/transfers", object{"parallel": 6}, 200)
	// A database from before the setting existed inherits the new defaults.
	run(f.s.db, "UPDATE settings SET value=json_remove(value,'$.UploadConcurrency') WHERE key='runtime'")
	f.restart()
	profile(original, 6, 8)
}

func TestVerificationPool(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var pool verificationPool
		pool.configure(1)
		first := pool.acquire(t.Context())
		ready := make(chan func(), 1)
		go func() { ready <- pool.acquire(t.Context()) }()
		synctest.Wait()
		if len(ready) != 0 {
			t.Fatal("verification exceeded the limit")
		}
		pool.configure(2)
		second := <-ready
		pool.configure(1)
		first()
		ctx, cancel := context.WithCancel(t.Context())
		go func() {
			defer func() {
				if recover() != context.Canceled {
					t.Error("waiting verification did not stop on cancellation")
				}
			}()
			pool.acquire(ctx)()
		}()
		synctest.Wait()
		cancel()
		synctest.Wait()
		second()
		pool.acquire(t.Context())()
		if pool.active != 0 {
			t.Fatal("leaked verification slot")
		}
	})
}
