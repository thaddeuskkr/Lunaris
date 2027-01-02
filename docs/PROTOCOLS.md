# WebDAV and SFTP

Enable [WebDAV](#webdav), [SFTP](#sftp) or both, then restart Lunaris. Both are off by default. Find the addresses under **Settings → My account → App passwords**. Connect as `lunaris` with an [app password](BROWSER.md#app-passwords).

Revocation stops new requests, subsequent SFTP reads and pending publication. Mounts have no administrative or public sharing commands. For resumable transfers and sync, use [lunarisctl](CLI.md).

The root lists accessible drives by name. Lunaris adjusts characters that cannot be used in folder names and adds a number when names conflict with each other or with the site. Both protocols also accept stable `/<drive-id>/` paths across renames.

## WebDAV

Set `LUNARIS_WEBDAV=true` or `LUNARIS_WEBDAV=1`. With Docker Compose, add the setting to the `.env` file beside `compose.yaml` and run `docker compose up -d`.

Forward WebDAV requests at the site root (`/`) and drive paths without rewriting the URL.

HTTP Basic authentication sends a reusable secret. Use an HTTPS public origin and terminate TLS at your [reverse proxy](DEPLOYMENT.md#reverse-proxy-with-caddy). Keep the backend listener private. Preserve the Host, Authorization, Destination, If, Lock-Token, Timeout and Overwrite headers, forward WebDAV methods including LOCK and UNLOCK and replace any incoming `X-Forwarded-Proto` value with the actual client scheme. Allow streaming request bodies of the desired size.

With [automatic or configured origins](DEPLOYMENT.md#public-origins), WebDAV still requires evidence of HTTPS before issuing a Basic challenge. Lunaris accepts a single `X-Forwarded-Proto: https` from loopback, the configured Unix socket, any direct peer matching [`LUNARIS_TRUSTED_PROXIES`](DEPLOYMENT.md#trusted-proxies) or the single IP set in `LUNARIS_DAV_PROXY`. The latter grants WebDAV transport trust only. Limit socket access to the proxy and Lunaris. Plain HTTP requires a loopback public origin, loopback Host and loopback TCP peer.

Available methods are OPTIONS, PROPFIND (Depth 0 or 1), GET, HEAD, PUT, MKCOL, COPY, MOVE, DELETE, LOCK and UNLOCK. File GET supports byte ranges. Prefer conditional PUT with `If-None-Match: *` to create or `If-Match` with the current ETag to replace. PUT needs a complete body. Arbitrary property edits and partial PUT are unsupported.

COPY and MOVE stay on the same drive. COPY needs an unused name. MOVE can replace a regular file with another regular file when the request includes `Overwrite: T` or when macOS WebDAVFS omits that header during a save. Use `Overwrite: F` to prevent replacement. The server checks permissions and keeps a version if retention is enabled. DELETE of a folder includes its contents.

### Finder metadata

**Administration → Server → General → WebDAV → Store Finder metadata separately** is on by default. Lunaris saves new `.DS_Store` files and their `._.DS_Store` companions from macOS WebDAVFS in the private `finder/` directory under the Lunaris data directory. Finder can copy folders and recover view settings after remounting or restarting Lunaris. The metadata stays out of drive listings, storage quotas and version history. Other AppleDouble files such as `._photo.jpg` stay on the drive because they can contain resource forks.

Views belong to the account, drive and folder. A new app password for the same account can read them with the appropriate permissions. Finder also stores drive view settings one level above the drives. That layout is private to the account and the set of drives visible to the mount. Finder can inherit the current window’s view mode when you navigate between folders. Switching back to a view restores its saved settings, such as icon size or sort order.

The two fields under the toggle control stored layouts across all accounts.

- **Finder metadata limit (MiB)** defaults to 256. Enter a whole number from 1 to 1,048,576. Lunaris removes the oldest unlocked layouts first when it needs space.
- **Expire after (days)** defaults to 90 days since the last save. Enter 1 to 3,650 days or 0 to disable age-based expiry. The storage limit still applies.

Saving a change starts cleanup in the background. Lowering either limit can remove existing views. Locked files stay in place until they are unlocked or their locks expire. Individual metadata files still have a 16 MiB limit. Larger uploads return 413. A save that cannot fit within the configured storage limit returns 507.

Existing drive files take precedence. With separate storage enabled, WebDAV rejects writes to actual `.DS_Store` files in any letter case, including file COPY and MOVE destinations and LOCK requests that would create a file. You can still read, rename or delete existing files with the usual permissions. SFTP, the browser and the CLI are unaffected.

Clear the setting and save to allow WebDAV to write metadata directly to drives. The change takes effect immediately. Toggling the setting leaves existing drive files in place and preserves private layouts until they expire or a drive file supersedes them.

### File locks

File management credentials advertise `DAV: 1, 2`. PROPFIND reports `supportedlock` and `lockdiscovery`. Lunaris supports exclusive write locks on individual files. Locking a missing file creates an empty file under the existing parent. Unlocking leaves the file in place.

Use the same app password and send `If: (<token>)` for writes and bodyless LOCK refreshes. Use `Lock-Token: <token>` for UNLOCK. A competing write receives 423 and an unsatisfied condition receives 412. A successful MOVE or DELETE releases locks at the source. A lock on an overwritten destination remains in effect.

The web app marks locked files with a padlock and shows the expiry time in the preview. Reads and copies to unused names remain available. Lunaris blocks conflicting edits, replacements, moves and deletions through WebDAV, SFTP, the web app, shared links and the API. This includes moving or deleting a parent folder.

Locks last ten minutes by default, up to one hour per refresh or until the app password expires, whichever comes first. Lunaris stores them in SQLite and restores unexpired locks before background jobs and automatic expiry resume. Time spent offline counts toward the deadline. Clients can use the same app password and lock token after a restart. Revoking the app password releases its locks. Turning off WebDAV leaves existing locks in force until they expire or the credential is revoked.

Opening a document alone does not lock it. Programs writing directly to the filesystem bypass these locks.

## SFTP

Set `LUNARIS_SFTP_LISTEN=127.0.0.1:2022` for local access. To accept remote clients, bind a specific reachable interface and allow the chosen TCP port through the firewall. With [Compose](DEPLOYMENT.md#docker-compose), add the listener to `environment`, bind inside the container and publish the port on the intended host interface. SFTP uses its own encrypted SSH connection, separate from the HTTP proxy.

Keep the private `sftp-ed25519.seed` in the data directory backed up with owner-only permissions. If the key is missing, Lunaris generates a new identity when SFTP starts. Stop and verify unexpected fingerprint changes.

The server provides one SFTP subsystem per connection. It supports listing, reading, creating folders, uploading, appending, renaming, deleting files and removing empty folders. It offers no SSH shell, forwarding, links, ownership or permission changes. Disable options to preserve remote permissions and timestamps. Upload sequentially. Pipelined packets can arrive out of order within an 8 MiB window. Random overwrites, sparse writes and renaming over another item are rejected.

## Transfer behavior and limits

- The mount requires List in addition to the relevant file operation permissions. Reading requires Read, creation requires Write, replacement requires Write and Delete, and moving requires Write and Move. Reopening a file for append also requires Read. Drive rules, quotas, hidden items and restricted folders apply. Mounted writes keep the requested path.
- Lunaris reserves space, verifies the staged bytes and rechecks access and the destination before publishing. A disconnect discards incomplete work. If the connection drops after publication, the file may already be in place. Check before retrying.
- A mounted listing is limited to 100,000 entries per folder. The server accepts up to 32 SSH connections, 24 simultaneous mounted uploads and six simultaneous directory listings. For larger listings or interrupted transfer recovery use [lunarisctl](CLI.md).
