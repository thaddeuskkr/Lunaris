# Development and testing

Run commands from the repository root. [Build Lunaris](../README.md#build-from-source) before testing the root package or running browser tests. The binary embeds `web/dist/` at compile time.

## Run tests

| Scope | Command |
| --- | --- |
| Backend only, without a UI build | `go test ./internal/...` |
| CLI | `go test ./cmd/lunarisctl` |
| Rebuild, vet and run all Go tests | `make test` |
| Race detector with CGO enabled | `go test -race -timeout 30m ./...` |
| Frontend types after installing dependencies | `(cd web && npx tsc --noEmit)` |
| Rebuild and run the full Chromium suite | `make browser` |

Run one check with `go test ./internal/server -run '^TestAuthorization$'`. Find other test names with `go test -list . ./internal/server`.

### Browser tests

Run the following commands in `web/`. Install Chromium with `npx playwright install chromium` or set `CHROME` to an existing executable. The tests launch disposable servers with temporary storage. They use `../lunaris` by default. Rebuild after changing Go or frontend code, or set `LUNARIS_TEST_BINARY` to the binary you want to check.

| Command | Coverage |
| --- | --- |
| `npm test` | End-to-end workflow followed by all feature tests |
| `node e2e.mjs` | Desktop and mobile workflows, restart recovery, corrupt chunks and managed download resume |
| `npm run test:features` | All `*.test.mjs` files, two at a time |
| `node document-preview.test.mjs` | PDF ranges and rendering, page transitions and reduced motion at 375px, shared access, syntax detection and binary fallback |
| `node media.test.mjs` | Folder playback, shuffle, repeat, queuing albums across folders and drives, pagination and cancellation, queue navigation, reordering and removal, duplicate playlist entries, playback shortcuts and focus, touch controls and paused restoration. See [optional integrations](#optional-integrations) for cover art and conversion. |
| `node webdav-locks.test.mjs` | Lock conflicts, restart and draft preservation |
| `node webdav-finder.test.mjs` | Finder metadata toggle and limits, validation, desktop and mobile layout, concurrent edits and restart |
| `npm run test:ci` | The subset selected in [package.json](../web/package.json) for pushes and pull requests |

Set `TRANSFER_MB=512` for a larger end-to-end transfer or `SHOTS` to an existing directory for screenshots. To check a feature in Playwright WebKit, install it with `npx playwright install webkit` and run `LUNARIS_TEST_WEBKIT=1 node viewer.test.mjs`. Verify Safari-specific behavior separately.

The [Container workflow](../.github/workflows/container.yml) also checks the image as a non-root user. Manual runs split the full feature suite across three jobs and run `e2e.mjs` separately. To repeat a shard locally, use `NODE_OPTIONS=--test-shard=2/3 npm run test:features`.

## Live development

Use a fresh data directory and storage tree to avoid opening an existing installation. Check inherited `LUNARIS_*` variables and leave `LUNARIS_PUBLIC_URL` unset.

```sh
dev=$(mktemp -d) && mkdir "$dev/storage" && echo "$dev/storage" && \
  LUNARIS_DATA_DIR="$dev/data" LUNARIS_STORAGE_BASE="$dev/storage" \
  LUNARIS_LISTEN=127.0.0.1:8080 go run .
```

In a second terminal, run `(cd web && npm run dev -- --host 127.0.0.1)`. Open the Vite address and enter the printed storage path during setup. Vite proxies `/api` to the Go server. Check server-rendered branding and direct links against the rebuilt binary.

## Optional integrations

Run these from the repository root. Check the test output for skipped dependencies.

- **macOS WebDAV** requires `expect` and `mount_webdav`. Run `LUNARIS_TEST_WEBDAV=1 go test -count=1 ./internal/server -run '^TestWebDAVMacOS$'` to mount a loopback server, verify saved metadata and file locks across a restart, then unmount. To test Finder itself with [separate metadata storage](PROTOCOLS.md#finder-metadata) enabled, sort the test drive by Kind in list view and change a subfolder’s icon size. Close the window, unmount, restart Lunaris and remount with a new app password for the same account and drives. Check each setting in its corresponding view. Copy a local folder containing `.DS_Store` and a nested document to the mount, then duplicate it in Finder. Compare both documents with the source and check that neither `.DS_Store` nor `._.DS_Store` appeared on the drive.
- **OpenSSH** uses a local SFTP listener. Run `LUNARIS_TEST_OPENSSH=1 go test -count=1 ./internal/server -run '^TestMountOpenSSH$'`.
- **Media** uses [optional media tools](MEDIA.md#optional-media-tools). Run `go test -count=1 -v ./internal/server -run '^TestMediaOptionalTools$'` and `(cd web && MEDIA_TOOLS_TEST=1 node media.test.mjs)`.
