# Lunaris

Lunaris serves existing filesystem directories through a versioned HTTP API and a React client embedded in one Go binary. SQLite holds identities, permissions, settings, file IDs and transfer state. File contents stay on the volumes. Keep authorization and file semantics in the API so future clients can reuse them.

Read [README.md](README.md) for setup and operational limits and [docs/API.md](docs/API.md) for v1 permissions and wire formats.

For questions about libraries, frameworks, SDKs, APIs, CLI tools or cloud services, use Context7 before web search. Call `resolve-library-id` unless given an exact ID, then `query-docs` with the best match and full question. Skip this for refactoring, scripts from scratch, business logic debugging, code review and general programming concepts.

## Build and run

Run commands from the repository root on macOS or Linux with Go 1.27+ (`go.mod`) and Node.js 24+ with npm. Storage relies on Unix inode and link counts, hard links and atomic rename.

| Task                                               | Command                                         |
| -------------------------------------------------- | ----------------------------------------------- |
| Install with `npm ci`, typecheck, build and embed  | `make build`                                    |
| Run the built app on loopback port 8080 by default | `./lunaris`                                     |
| Install and build just the UI                      | `make frontend`                                 |
| Rebuild UI after dependencies are installed        | `(cd web && npm run build)`                     |
| Compile Go with the current `web/dist/`            | `CGO_ENABLED=0 go build -trimpath -o lunaris .` |

`main.go` embeds `all:web/dist` at compile time. A lone `.keep` or stale bundle can compile. Build the UI before compiling or testing the root package. To serve UI edits in the binary, rebuild both layers and restart it. Edit `web/src/`, `web/index.html` and `web/public/`. Treat `web/dist/`, `web/node_modules/` and the binary as generated.

**Protect live data.** Paths resolve from the working directory. Running from the repository root shares the default `./data` and `./storage` paths with Compose. Use one instance per data directory. Check inherited `LUNARIS_*` overrides. Keep data, storage, logs and setup tokens private.

For isolated live development after the first build, use two terminals with ports 8080 and 5173 free. Enter the printed storage path in the wizard.

```sh
dev=$(mktemp -d) && mkdir "$dev/storage" && echo "$dev/storage" && \
  LUNARIS_DATA_DIR="$dev/data" LUNARIS_STORAGE_BASE="$dev/storage" \
  LUNARIS_LISTEN=127.0.0.1:8080 LUNARIS_PUBLIC_URL=http://127.0.0.1:5173 go run .
# Second terminal
(cd web && npm run dev -- --host 127.0.0.1)
```

Browse the exact Vite origin above. `web/vite.config.ts` proxies only `/api` to port 8080. A different origin can break mutations, cookies or OIDC callbacks. Check branded HTML and direct admin URLs against the embedded server too.

## Follow a change through the stack

Go paths below are under `internal/server/` and client paths under `web/src/`.

- **HTTP.** `New` in `server.go` registers feature routes. `s.route` authenticates and `s.storageRoute` also holds `rootsMu` for reading through the request. Check admin or volume rights inside the handler. `ServeHTTP` checks mutation headers and recovers panics from `require`, `fail` and `check`. Defer cleanup, group SQL writes with `s.tx` and `run(t, ...)`, and validate before streaming.
- **Wire format.** In `api.ts`, use `api<T>` for JSON responses and `request` for raw responses. Both handle `/api/v1`, `X-Lunaris: 1`, blobs and `ApiError`. A 401 outside `/login` triggers a reload. Go's `decode` rejects unknown fields. `/me` returns `user.ID` and boolean `user.Admin`, while `/admin` user rows use `id` and numeric `admin`.
- **Workspace.** `main.tsx` polls public `/me` while visible, applies appearance and reloads on signed-in user changes. Keep `Browser.tsx` mounted during administration to preserve folder state and transfer callbacks. New admin pages span `navigation.tsx` (`sections`, `pathFor`), `Panels.tsx` and the SPA route list in `server.go`. Favourites and Trash and versions are workspace pages. Use the existing SaveBar for draft settings, including private and shared drive rules. Check hard reload and back navigation.
- **UI.** Reuse `controls.tsx` for actions, segments and sliders (`Button` defaults to `type="button"`), `ui.tsx` for Radix dialogs, themes and file icons, and `FileToolbar.tsx` for breadcrumbs and responsive actions. Use Tailwind, Lucide and the theme variables and rem sizing in `style.css`. Its drawer breakpoint also appears in `Browser.tsx`.

## Settings and identity

- `environment()` in `settings.go` reads deployment variables. The old `config.yaml` is ignored. Missing SQLite runtime settings trigger setup (`Revision == 0`), even on upgrades. Preserve the `hasAdmin` and `hasVolumes` paths in `Settings.tsx`.
- Startup loads stored JSON over `defaults()`. `saveSettings` decodes into a zero-valued struct, so send the complete snapshot with its current `Revision` and handle 409 conflicts. Update defaults, validation and `Settings.tsx` together. For public fields check `/me` in `auth.go` and `Profile` in `api.ts`.
- Serialize writes with `settingsMu`, persist before publishing and treat published snapshots as immutable. Image endpoints advance the revision immediately. Merge just the returned image URL and revision into unsaved edits. All of `Appearance` and its images are public. Keep secrets out of `/me` and `settingsView`.
- `branding.go` replaces literal markup from `web/index.html` before JavaScript runs. Keep escaping and public fallbacks aligned with `Branding.tsx` and signed-in titles in `navigation.tsx`. Substitute folder tokens once. Names can contain braces.
- `auth.go` keys OIDC accounts by issuer and subject. Preserve local memberships during provider sync. Allowed groups also apply to admins. Provider display changes must preserve sessions and pending flows. See `saveSettings` for invalidation on identity changes and secret retention for the same issuer and client.

## Files and permissions

- **Access.** `admin.go` unions user and group grants. Folder rules in `rules.go` intersect these grants. Keep List/Read/Write/Delete/Share/Move bits aligned with `Browser.tsx` and `Panels.tsx`. Call `s.access` even for known IDs. It reads `s.roots` under the caller's lock.
- **Volumes.** SQLite's `volumes.root` is the key in `s.roots` and can differ from the volume ID on upgrades. `/admin` exposes `volumes.location` as `root`. `changeVolume` in `roots.go` returns 409 if storage is busy. Disabling preserves identity. Replacement needs confirmation and a fresh ID to isolate grants, undo and expiry.
- **Paths.** `files.go` uses volume-relative paths separated by `/` with `""` for the root. Validate before joining or cleaning. Use `safeName`, `valid`, `v.inspect` and `v.Root` to exclude traversal, symlinks, special files and reserved `.lunaris*` names. `v.walk` filters entries, but recursive deletion removes the entire subtree.
- **Listing and preview.** Use the same comparator for ordering and cursors in `list`. Preserve bounded paging and stale-response checks in the main listing. Keep `previewTypes`, `kind` in `api.ts`, `Preview` and `FileIcon` aligned. Retain sandboxed responses.
- **Mutations.** Trace menus, shortcuts and internal drops through `act` → `readOp` → `mutate`. Adding an operation only to the rights map can send it into the `v.Root.Rename` branch. Handle it explicitly. Listing assigns IDs by volume and path. Moves preserve IDs and update completed upload targets throughout the subtree. Refresh even after partial failure.

## Transfers

- **Queue.** `engine.ts` owns per-tab tasks. In `Browser.tsx`, `engine.update` redraws progress and `engine.changed` refreshes listings, quota and history. Tab titles count confirmed bytes separately from hashing. Resuming from `Panels.tsx` history rehashes a reselected file for `?resume=<id>`. Preserve chunk boundaries.
- **Writes.** Use `owned` in `transfers.go`. PUTs share a job read lock and serialize writes to the same chunk. Finish and cancellation take the job write lock before `s.mu`. Stream with bounded buffers. Verify and sync chunks, then recheck session and rights before recording `parts` and again after final verification. Require Delete for replacement or positive TTL. Expose only the contiguous acknowledged prefix.
- **Completion.** Even a 200 from `finish` can report missing chunks. Retry within the engine's limit until `state: done` and use the returned `target`. Reuse can also use unowned indexed files with List and Read. Check current path rights and verify sources before reuse. Follow the drive’s Deduplication rule. Recheck hard-link eligibility at publication and never write through a linked part. Trash snapshots linked files before moving the original, including inside folders. Quotas reserve pending sizes and count hard links separately.
- **Recovery.** SQLite and filesystem changes cannot commit together. Record `publishing`, target and stamp before link/rename. Preserve stamp checks in `recoverOne` and `erase`. `sweep` handles recovery, abandoned jobs and expiry at startup and periodically. Use `?cancel` to avoid undoing an upload that just completed.
- **Downloads.** Preserve Range, ETag and If-Range for managed file resume. Archives restart from zero. `Engine.save` uses `POST /archive` with a save picker or `POST /archives` then `GET /archives/{id}` for browser-managed archives. Both require List and Read.

## Verification

| Scope               | Command and coverage                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend only        | `go test ./internal/...` works before a UI build. For one test use `go test ./internal/server -run '^TestAuthorization$'`.                                                                                                     |
| Frontend types      | `(cd web && npx tsc --noEmit)` after installing dependencies.                                                                                                                                                                  |
| Build and Go checks | `make test` rebuilds, runs `go vet ./...` and `go test ./...`. For concurrency changes also run `go test -race -timeout 30m ./...` with CGO enabled.                                                                                        |
| Formatting          | `gofmt -l main.go internal/server` and `(cd web && npx prettier --check src e2e.mjs)`                                                                                                                                          |
| Browser             | `make browser` rebuilds first. `(cd web && npm test)` launches the existing `../lunaris`. After installing dependencies, run `(cd web && npx playwright install chromium)` or set `CHROME` to an existing Chromium executable. |

`setup(t)` in `server_test.go` signs in an admin with the default settings. `f.call` adds the cookie, mutation header and `/api/v1/` prefix. Use `f.restart()` to check persistence.

- Extend `TestAuthorization` for denied or revoked rights, `TestRootReplacement` for volume changes and `TestFileLifecycleAndQuota` for files, paging or expiry.
- `TestRecoveryAndIntegrity` covers upload retries and reuse. `TestLargeOffsetsAndParallel` uses sparse files for multi-GiB offsets.
- `oidc_test.go` uses a local signed provider. Verify real claims and redirects separately for deployment changes.

`web/e2e.mjs` checks desktop/mobile Chromium, upload recovery after abrupt restart, corrupt chunk retry, hashes, timestamps and download resume with a simulated picker. Set `SHOTS` to a screenshot directory (relative paths resolve from `web/`) or run `TRANSFER_MB=512 make browser` for a larger transfer. Check affected layouts in both themes and list/grid modes. Verify Safari-specific behavior separately.

## Maintenance

- **Persistence.** `schema.go` uses `CREATE TABLE IF NOT EXISTS`. Handle upgrades to existing tables explicitly and check positional `INSERT ... VALUES` statements when changing columns. Test restart and existing data using `TestExistingDatabaseSetup` in `settings_test.go` as a reference.
- **Contracts and dependencies.** Update `docs/API.md` for v1 changes and `README.md` for operational changes. Keep `go.mod`/`go.sum` and `web/package.json`/`web/package-lock.json` paired. Review `THIRD_PARTY.md` when changing bundled dependencies or assets.
- **Deployment.** Both `.dockerignore` and `Dockerfile` explicitly select build inputs. Check both when adding files outside existing source trees. Check `compose.yaml` for mount, UID/GID and environment changes. Its read-only container needs writable data and storage mounts.
