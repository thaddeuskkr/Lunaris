# Working on Lunaris

Keep permission checks and file operations in the Go server (`internal/server/`). The web app (`web/src/`), CLI (`cmd/lunarisctl/`) and mounted clients share this logic.

For questions about libraries, frameworks, SDKs, APIs, CLI tools or cloud services, use Context7 before web search. Call `resolve-library-id` unless given an exact ID, then `query-docs` with the best match and full question. Skip this for refactoring, scripts from scratch, business logic debugging, code review and general programming concepts.

## Work safely

- Use the [isolated development setup](docs/VERIFICATION.md#live-development). Check inherited `LUNARIS_*` variables first. Running from the repository root can open the same `data/` and `storage/` directories as Compose. Keep logs, credentials and setup tokens private.
- Edit `web/src/`, `web/index.html` and `web/public/`. Treat `web/dist/` and `web/node_modules/` as generated. A stale bundle or even `web/dist/.keep` can compile. Rebuild with `make build` and restart your test instance before checking the embedded UI.

## Server changes

- **Routes.** Use `s.route` for authenticated endpoints. It requires an administrator session under `/api/v1/admin`. For drive access, `s.storageRoute` adds a read lock on `rootsMu` for the whole request. App passwords have a separate allowlist in `devices.go`.
- **Paths.** For account requests, check drive rights with `s.access` even for known IDs. Validate relative paths before cleaning or joining them. Use `v.inspect` for folder permissions and link checks, then operate through `v.Root`.
- **Mutations.** Synchronous operations (`files.go`) and queued jobs (`task_mutation.go`) share `operationRights` in `mutation_plan.go` and `applySelection` in `files.go`. Handle new operations explicitly because the fallback in `mutateOne` moves the entry.
- **Uploads.** In `transfers.go`, verify and sync each chunk, then recheck access before recording it. Record the publication target and stamp before linking or renaming. Preserve the stamp checks in `recoverOne` and `erase` to protect replacement files.
- **Persistence.** When changing tables in `schema.go`, check positional inserts and migrate existing databases in `openServer` (`server.go`).
- **Settings.** Update defaults and validation in `settings.go` alongside `Settings.tsx`. Serialize runtime settings writes with `settingsMu` and persist before publishing.

## Web changes

- Use `api<T>` for JSON and `request` for raw responses in `api.ts`. Check callers in `cmd/lunarisctl/` when changing shared endpoints.
- Keep `navigation.tsx` and `workspacePaths` in `server.go` aligned so direct URLs survive reloads. Keep `Browser.tsx` mounted across settings and administration to preserve folder state and transfer callbacks.
- Follow [DESIGN.md](DESIGN.md). Reuse controls from `controls.tsx`, `useDialog` from `DialogLayer.tsx` for native dialogs and `SaveBar.tsx` for drafts. Preserve unrelated draft edits when an image update advances the settings revision.

## Verify changes

- Choose checks from [Development and testing](docs/VERIFICATION.md). Run the race detector for concurrency changes. Test persistence across restarts with `setup(t)`, `f.call` and `f.restart()` in `server_test.go`. Check affected UI flows on desktop and mobile.
- Format changed Go files with `gofmt` and web code with the project's [Prettier settings](web/.prettierrc).
- Check `.dockerignore` and `Dockerfile` when adding build inputs and `compose.yaml` when changing mounts or environment variables. Review [third-party notices](THIRD_PARTY.md) for bundled dependencies and assets.

## Documentation

- Document behavior changes in the relevant [topic guide](README.md#documentation). Update [the API reference](docs/API.md) for v1 changes and [the testing guide](docs/VERIFICATION.md) for test workflow changes. Link to existing guidance instead of repeating it. If no guide fits, add one under `docs/` and link it from the index.
- Keep [README.md](README.md) limited to the overview, quick start, first sign-in and documentation links. Leave out screenshots, walkthroughs and configuration details.
