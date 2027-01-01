# Lunaris

Lunaris is a self-hosted file manager for existing directories. A single Go executable serves the embedded React interface and [versioned HTTP API](docs/API.md). SQLite stores identities, access rules, persistent IDs, and upload records. The files stay in their original directory trees.

![Lunaris list view](docs/desktop.png)

[Shared drives and private files](docs/empty.png) · [Dark list](docs/dark-list.png) · [Dark grid](docs/dark.png) · [Collapsed sidebar](docs/collapsed.png) · [Batch actions](docs/selection.png) · [Mobile layout](docs/mobile.png) · [Administration](docs/settings.png) · [Mobile settings](docs/settings-mobile.png)

On desktop, hover anywhere along the right edge of the sidebar or the left edge of **Details** to reveal the resize guide. Drag anywhere along that edge to resize the panel, or double-click to restore its default width. The browser remembers each width separately. With the guide focused, use the left and right arrow keys to resize, Home or End for the minimum or maximum width, and Enter to reset. Press Escape to cancel a drag.

Use the button beside the app name to collapse the sidebar to icons. The browser remembers whether the sidebar is collapsed. Opening a folder expands its path in the sidebar. From **Settings** or **Administration**, open the sidebar and choose **Back to files** below the app name. In **Transfers** and **File history**, use the arrow beside the page title. In a preview, the arrow beside the filename returns to the folder or **Favourites** where you opened it.

**Recent** and **Favourites** sit together below your locations. Select **Collections** to hide or show your saved collections and smart folders. The browser remembers this choice per account. The icon-only sidebar always shows their shortcuts. When available, **Trash and versions** sits above **Storage**. On short screens, both scroll with the folders.

## Feature guides

- [Search, duplicate matching, favourites, drive rules, Trash and versions](docs/DRIVES.md)
- [Batch rename and cross-drive clipboard](docs/ORGANIZING.md) · [Account sharing, public links and QR codes](docs/SHARING.md)
- [File colours and tags, photo review, RAW pairs and capture dates](docs/MEDIA.md#review-photos)
- [Thumbnails, metadata, music, playlists and conversion](docs/MEDIA.md) · [Text editor, Markdown and folder descriptions](docs/TEXT.md)
- [Archive formats and extraction](docs/EXPORT.md) · [Event hooks](docs/HOOKS.md)
- [Command-line transfers and one-way sync](docs/CLI.md) · [Optional WebDAV and SFTP access](docs/PROTOCOLS.md)

Build the standalone client with `make cli`. Create an app password under **Settings → My account**. The client uses the same HTTP API as the browser. WebDAV and SFTP can be enabled independently.

## First start

With a prebuilt executable, run `./lunaris` in the directory where you want to keep your data. To build the Linux server from source, use Go 1.27+ and Node.js 24+.

```sh
make build
./lunaris
```

Open [127.0.0.1:8080](http://127.0.0.1:8080) and enter the **one-time setup token** printed at startup. Keep the log private. The token changes each time an unconfigured instance starts. It stops working when setup succeeds.

1. Choose local accounts, OpenID Connect (OIDC), or both. To set up local authentication, choose an administrator username and a password of 12–72 UTF-8 bytes.
2. Add one or more shared volumes. The first defaults to **Shared storage**. Enter paths on the server. The default `./storage` is created if needed when running without a storage boundary. Other directories must exist. Paths resolve from the server working directory. Set **Default private storage location** to a writable directory, or leave it blank to use the first shared volume.
3. Review the selection or enter your identity provider details, then finish setup and sign in.

[Local sign-in](docs/login.png) · [OpenID Connect](docs/login-oidc.png) · [Mobile sign-in](docs/login-mobile.png) · [Desktop setup](docs/setup.png) · [Mobile setup](docs/setup-mobile.png) · [Appearance settings](docs/settings.png) · [Branding](docs/branding.png) · [Branded sign-in](docs/branded-login.png)

To check which build is running, look in the bottom-right corner of the sign-in screen or below **Sign out** in the account menu. Click the seven-character Git commit SHA to copy the full SHA, even before signing in. Published images and Go builds from a Git checkout include it automatically. Builds with only a short SHA show it as plain text. Builds without commit information omit the label.

## Environment

Lunaris stores runtime settings in SQLite. The process reads these deployment variables on startup. Boolean settings accept `true` or `1` to enable and `false` or `0` to disable. The words are case-insensitive.

| Variable               | Default                               | Purpose                                                                                                                                                                                        |
| ---------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LUNARIS_LISTEN`       | `127.0.0.1:8080`                      | HTTP listener. Use `host:port` or `unix:/absolute/path.sock`. See [Caddy](#reverse-proxy-with-caddy). |
| `LUNARIS_LOG_LEVEL`    | `info`                                | Minimum [server log](#server-logs) level. Choose `debug`, `info`, `warn` or `error`. |
| `LUNARIS_PUBLIC_URL`   | Request origin | Optional fixed origin or comma-separated list of [public origins](#public-origins). Leave unset for automatic domain selection. |
| `LUNARIS_TRUSTED_PROXIES` | Unset | Comma-separated IPv4 or IPv6 addresses, CIDRs and inclusive ranges for TCP, or `unix` for the configured socket. See [Trusted proxies](#trusted-proxies). |
| `LUNARIS_DATA_DIR`     | `./data`                              | Private directory containing lunaris.db and its SQLite sidecars.                                                                                                                               |
| `LUNARIS_STORAGE_BASE` | Unset                                 | Optional existing parent directory restricting the paths administrators can connect. Paths are checked after resolving symlinks.                                                               |
| `LUNARIS_QUOTA_RECHECK` | `30s` | Maximum age of usage totals for new reservations and upload completion. Use `0` to rescan every time. The upper limit is `5m`. |
| `LUNARIS_PORTABLE_IDENTITIES` | Off | Set to `true` or `1` for storage that changes device or inode numbers between clean restarts. Read [Backup and restore](#backup-and-restore) first. |
| `LUNARIS_WEBDAV` | Off | Set to `true` or `1` to serve [WebDAV](docs/PROTOCOLS.md#webdav) at the site root (`/`). [File locks](docs/PROTOCOLS.md#file-locks) survive restarts and apply to the web app, API and SFTP. |
| `LUNARIS_DAV_PROXY` | Unset | One additional trusted proxy IP for forwarded HTTPS with WebDAV. |
| `LUNARIS_SFTP_LISTEN` | Unset | Explicit SFTP listener address and port. Preserve the private host key in the data directory. |
| `LUNARIS_MEDIA_TOOLS` | On when installed | Leave unset or use `1` or `true` to detect [FFmpeg, FFprobe and ExifTool](docs/MEDIA.md#optional-media-tools). Set to `0` or `false` to disable them. An explicitly empty value also disables them. |
| `LUNARIS_EVENT_HOOK` | Unset | Absolute path to a trusted [shared-drive event handler](docs/HOOKS.md). |

**Treat administrators as trusted operators.** Without a storage boundary, they can connect accessible directories outside the data directory. Limit the service account’s filesystem permissions. Use a dedicated storage boundary or container mounts when other people administer the service. The database contains the OIDC client secret and password hashes. Restrict access to it and its backups.

### Server logs

Lunaris writes timestamped, single-line records to standard error. With Docker Compose, run `docker compose logs -f lunaris` to follow them.

| Level | What you see at this level and above |
| --- | --- |
| `info` (default) | Startup and shutdown, sign-ins, file listings, file and settings changes, transfers, background jobs, warnings and errors. |
| `debug` | Everything at `info` plus individual HTTP requests, including successful health checks, polling, upload chunks and client cancellations. |
| `warn` | Rejected requests, failed sign-ins, upload verification retries and server errors. |
| `error` | Server failures, including HTTP 5xx responses, failed jobs and maintenance errors. |

For request tracing, start the server with `LUNARIS_LOG_LEVEL=debug ./lunaris`. With Compose, set `LUNARIS_LOG_LEVEL=debug` in `.env` and run `docker compose up -d`. Return to `info` after troubleshooting to reduce log volume.

Request records show the route template, status, response bytes and duration. Use the short `actor`, `upload` and `job` identifiers to follow related events. Activity and request records omit account names, filenames, paths, query strings, headers and request bodies. Use [Administration → Audit log](#access-and-audit) for account names and shared drive details. **Keep the output private.** An unconfigured server prints its one-time setup token at every level.

### Public origins

Leave `LUNARIS_PUBLIC_URL` unset to use the domain and port you opened. Lunaris uses that origin for OIDC callbacks, public links, cookie security and browser request checks. Each domain has its own browser session. To switch an existing deployment to automatic selection, remove the old value and restart Lunaris.

- **Behind an HTTPS proxy**, set [trusted proxies](#trusted-proxies) and route only your own hostnames to Lunaris. Preserve the original `Host` including any port and overwrite `X-Forwarded-Proto` with the client scheme. Lunaris accepts a single `https` value from a trusted proxy and ignores `Forwarded` and `X-Forwarded-Host`.
- **Direct HTTP** accepts `localhost`, IP addresses and the configured listener hostname. Use HTTPS for remote access.
- **Explicit configuration** works when you cannot trust forwarding headers. A single `LUNARIS_PUBLIC_URL=https://files.example.com` keeps the fixed origin even if the proxy rewrites Host. For several sites, set `LUNARIS_PUBLIC_URL=https://files.example.com,https://drive.example.net:8443` and preserve Host. Lunaris uses the matching entry and rejects unknown hosts. Give each host and port one scheme. Serve each site at its root.

### Trusted proxies

Set `LUNARIS_TRUSTED_PROXIES` to the addresses of the proxies that connect directly to Lunaris. For TCP, you can mix single addresses, CIDR networks and inclusive ranges in one list.

```sh
export LUNARIS_TRUSTED_PROXIES="127.0.0.1,10.20.0.0/28,10.30.0.10-10.30.0.15,2001:db8:10::/64"
```

Use the narrowest ranges reserved for your proxies. Every address in the list can report HTTPS and the client IP. Each proxy must overwrite client-supplied forwarding headers. A range needs two full addresses of the same family, lowest first. Empty entries, invalid addresses and `/0` networks prevent startup. For a Unix socket, use `unix` alone and restrict socket access to trusted processes.

For password rate limits, Lunaris uses the client IP only when a trusted peer sends exactly one valid `X-Forwarded-For` address. Otherwise it applies the limit to the connecting peer. `LUNARIS_DAV_PROXY` separately grants WebDAV transport trust to one IP.

### Reverse proxy with Caddy

Lunaris serves precompressed JavaScript and CSS to browsers that accept gzip. Browsers can cache the versioned scripts, styles and fonts for a year. New builds change the URLs of changed assets. Preserve `Vary: Accept-Encoding` and the server's cache headers when configuring a proxy.

For Caddy and Lunaris on the same host, start with loopback TCP. Replace the [site addresses](https://caddyserver.com/docs/caddyfile/concepts#addresses) with the domains you serve.

```sh
LUNARIS_TRUSTED_PROXIES=127.0.0.1 \
LUNARIS_DATA_DIR=/var/lib/lunaris \
LUNARIS_STORAGE_BASE=/srv/files ./lunaris
```

Use this Caddyfile. The upstream keepalive is shorter than Lunaris’s 90-second idle timeout so Caddy can retire idle connections first.

```caddyfile
files.example.com, drive.example.net {
    reverse_proxy 127.0.0.1:8080 {
        header_up Host {hostport}
        transport http {
            keepalive 60s
            read_buffer 256KiB
        }
    }
}
```

**Unix socket.** To serve HTTP without opening a TCP port, replace `127.0.0.1:8080` in the Caddyfile with `unix//run/lunaris/lunaris.sock`. The two slashes in Caddy’s [Unix address](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#upstreams) are intentional.

Create the runtime directory before startup, outside the data and storage trees. On Linux, for service accounts named `lunaris` and `caddy`, run `install -d -o lunaris -g caddy -m 2750 /run/lunaris` as root at boot. The socket inherits the directory’s group. Only Lunaris should be able to write in that directory. Restrict group access to the proxy. Start Lunaris as its service user.

```sh
LUNARIS_LISTEN=unix:/run/lunaris/lunaris.sock \
LUNARIS_TRUSTED_PROXIES=unix \
LUNARIS_DATA_DIR=/var/lib/lunaris \
LUNARIS_STORAGE_BASE=/srv/files ./lunaris
```

Lunaris sets the socket mode to `0660`, removes it on shutdown and can reclaim a socket owned by the same user after a crash if the connection is refused. Run `LUNARIS_LISTEN=unix:/run/lunaris/lunaris.sock ./lunaris healthcheck` as the service user to test readiness.

For a single internet-facing Caddy instance, its [default forwarding headers](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults) suffice. Only trust loopback if you control the processes that can connect from that address.

**Upload speed**

- For Unix sockets, [Caddyfile.unix](Caddyfile.unix) is an optional alternative to the single proxy above. Replace `files.example.com` with your site name and use the same socket in both blocks. It sets `write_buffer 128KiB` only for signed-in and public upload PUTs. Downloads, upload completion and WebDAV keep the original transport settings. Measure both directions before adopting it.
- Leave [`request_buffers`](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming) unset so Lunaris can write while the upload is arriving. `flush_interval` controls responses. Allow each PUT up to 32 MiB and enough time for slow connections. WebDAV sends entire files in one PUT.
- For Unix socket uploads, Lunaris groups short reads into larger writes before syncing each verified chunk. Up to eight simultaneous chunk requests can reuse buffers of 512 KiB each. Small chunks and additional requests use at most 128 KiB each and never wait for a pooled buffer.
- Starting at 16 MiB, signed-in and guest uploads can verify separate ranges of chunks in parallel before publication. The server shares up to three extra workers across uploads, with at most four workers per file. Each chunk still gets a SHA-256 check.
- For a large file on a high-latency connection, try **Settings → Transfer settings → Advanced transfer settings → Chunks per file** at 4, then 6, starting from 3. Check both personal and administrator upload limits. Reduce concurrency if throughput falls or requests stall.
- The signed-in browser queue uses the configured file and chunk limits over HTTP/2 and HTTP/3. On HTTP/1 or when the browser cannot report the protocol, each tab sends up to five chunks at once so status checks and cancellations can still reach the server.
- Compare files of the same size with different contents to avoid reuse. Time the upload through final verification separately from browser hashing. Test TCP and Unix sockets on the target host before choosing for speed. See the [Linux measurements](#reference-checks).

**Download speed**

The example gives Caddy a [256 KiB read buffer](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#the-http-transport) per upstream connection. This helped large downloads on Linux. For many simultaneous clients, compare the memory cost against the default on your host. Leave [`response_buffers`](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming) unset. Preserve `Range` and `If-Range` headers for resume and check personal and administrator bandwidth limits.

### Upgrading from the YAML prototype

Back up your data first. Set the data directory to your existing SQLite directory and keep the same volume paths. The server no longer reads YAML, `LUNARIS_ADMIN_PASSWORD` or `LUNARIS_OIDC_SECRET`. An existing database without stored runtime settings goes through the token-protected wizard once. Existing accounts, groups, volumes, grants, IDs and uploads are preserved. Sessions are cleared. Re-enter provider settings and reapply appearance and session lifetime settings. If the database already has an enabled local administrator, the wizard keeps its password. Selecting a new empty data directory creates a separate installation.

## Docker Compose

The supplied [Compose deployment](compose.yaml) publishes port 8080 on host loopback and restricts roots to `/app/storage`. It builds the executable inside the image.

The image includes [FFmpeg, FFprobe and ExifTool](docs/MEDIA.md#optional-media-tools) for video thumbnails, playback conversion and additional metadata. They run by default. To disable them, add `LUNARIS_MEDIA_TOOLS=0` or `LUNARIS_MEDIA_TOOLS=false` to the `.env` file beside `compose.yaml` and run `docker compose up -d`.

Keep SQLite and the served directories on mounted storage. Uploads stage and sync on the destination filesystem. Fast local storage for `/app/data` helps with frequent chunk acknowledgements. The Dockerfile caches npm downloads and Go compilation across local BuildKit builds. On memory-constrained builders, use `docker compose build --build-arg GOMAXPROCS=1` to compile one package at a time. This build argument has no effect on the running server.

```sh
mkdir -p data storage
chmod 700 data
export LUNARIS_UID="$(id -u)" LUNARIS_GID="$(id -g)"
docker compose up -d --build
docker compose logs lunaris
```

Use the setup token in the logs and open [127.0.0.1:8080](http://127.0.0.1:8080). The default volume path `./storage` resolves to `/app/storage`. For multiple volumes, bind each existing directory under a separate subdirectory of `/app/storage` and choose those subdirectories during setup. The web UI can only select directories visible inside the container. Adding a host mount requires recreating the container. Keep its unprivileged UID/GID consistent across upgrades. The Compose file passes through both [public origin settings](#public-origins).

Local Docker builds exclude `.git`. To include the commit in the account menu, run `docker compose build --build-arg GIT_COMMIT="$(git rev-parse HEAD)" lunaris` followed by `docker compose up -d`.

### Docker Compose with Caddy on Linux

For a local Caddy instance, [compose.unix.yaml](compose.unix.yaml) replaces the published TCP port with a shared socket directory. Use a Compose version that supports [`!reset`](https://docs.docker.com/reference/compose-file/merge/#reset-value). Create the data and storage directories and set the UID and GID as above. Create `/run/lunaris` at boot, owned by the numeric Lunaris UID and Caddy’s group with mode `2750`. The override requires the directory to exist. For a different host directory, set `LUNARIS_SOCKET_DIR`.

```sh
export LUNARIS_TRUSTED_PROXIES=unix
docker compose -f compose.yaml -f compose.unix.yaml up -d --build
```

Use `unix//run/lunaris/lunaris.sock` in the [Caddyfile](#reverse-proxy-with-caddy). If Caddy also runs in a container, mount the same directory there read-only and give Caddy access to its numeric group. Set `LUNARIS_TRUSTED_PROXIES=unix` only when all clients with socket access are trusted proxies. For TCP, the peer inside a container may be a bridge address. Trust a subnet only if every container that can connect from it is a trusted proxy.

### Published container images

The [container workflow](.github/workflows/container.yml) runs the Go and Chromium suites and starts a read-only container as UID 1000. Pull requests only run these checks. After each branch push passes verification, the workflow builds Linux amd64 and arm64 images in parallel on native runners. Once both builds succeed, it publishes a single multi-platform image to `ghcr.io/<owner>/<repository>`. The repository's `GITHUB_TOKEN` needs write access to the GHCR package.

Each image gets the full commit SHA, its first seven characters and the branch name as tags. Only `main` also updates `latest`. Branch names are adapted to Docker's tag format, so `feature/photos` becomes `feature-photos` and a branch named `latest` gets `branch-latest`. Pushing a Git tag does not trigger a build.

To follow `main`, replace `build: .` in Compose with `image: ghcr.io/<owner>/<repository>:latest` using your lowercase repository name. To pin a build, replace `latest` with its full commit SHA. Keep the data and storage mounts and UID/GID settings. Sign in to GHCR first if the package is private. Run `docker compose pull lunaris` and `docker compose up -d lunaris`.

### Health and storage checks

`GET /healthz` returns 200 while the HTTP server is responding. `GET /readyz` returns 200 when SQLite responds and the enabled shared drives and all active private storage locations are available. It returns 503 while storage is being reconfigured or unavailable. An empty installation is ready for setup. Both endpoints have empty bodies. Use readiness to route traffic and liveness for process restarts.

The image runs `/lunaris healthcheck` against the internal readiness endpoint. Run `./lunaris healthcheck` with the server's listener environment for the same check outside Docker. The probe does not open the database or test a file write. Each running server holds an exclusive operating system lock on `lunaris.lock` in its data directory. Leave that file in place. The lock releases when the process exits, including after a crash. Keep SQLite on a local filesystem and use a single server per installation.

Lunaris writes a hidden `.lunaris-volume` marker to each shared or private storage root and stores its identity in SQLite. Keep it with the drive, including a drive that holds Private files after detaching its shared volume. If the marker disappears or changes, restore the original mount and marker, then choose **Reconnect** or restart. A new directory at the same path cannot substitute for a previously connected drive.

Before upgrading an unmarked installation, check that **every drive is mounted**. Lunaris can automatically enroll nonempty legacy directories and cannot distinguish an unrelated nonempty directory on that first boot. Inspect an empty legacy drive before explicitly reconnecting it. The server needs write access to create the marker. For an additional read-only drive, provision a unique marker containing exactly 48 random hexadecimal characters without a trailing newline before connecting it.

### Backup and restore

You can exclude `thumbnails/` under the data directory from backups. It contains private, regenerable previews and may include images from files that have since been removed. Keep it private if you copy it.

1. Pause transfers, stop external writers and shut down Lunaris. Keep the original drives mounted at their configured paths. On a new version, let any interrupted operations finish recovery before stopping.
2. With the same service account, paths and environment, run `./lunaris prepare-backup`. With Compose, run `docker compose stop lunaris` followed by `docker compose run --rm --no-deps lunaris prepare-backup`. Wait for success. The command records verification data in SQLite. It does **not** copy files.
3. While still stopped, back up the complete data directory, configuration and every volume together. Include dotfiles, private homes, retained history, staging files and drive markers. Preserve permissions, hard links and timestamps. After taking the copy, restart the source normally.
4. To restore, stop Lunaris and restore the complete set at the same absolute paths. Start normally. The first boot verifies the prepared content before updating identities for public links, retained files and scheduled expirations. A mismatch stops startup and leaves the manifest available for another attempt. Restore the matching files and retry. Check readiness, download a shared file and test restoring an item from Trash.

Preparation and the next startup read the full contents of the affected files and trees. Unsupported entries such as symlinks in those trees can prevent preparation. Missing or already changed targets are skipped during preparation. This procedure cannot repair links that had already lost their original identities. Keep a complete pre-upgrade backup for rollback.

For virtualized mounts that renumber files between runs, set `LUNARIS_PORTABLE_IDENTITIES=1` **before** the first such restart. This prepares the same manifest during graceful shutdown. Allow enough shutdown time for hashing, check the log for failures and skip the manual preparation step when the manifest is already prepared. Forced termination cannot prepare a manifest. Leave external writers paused until verification completes.

## Accounts and access

To manage the server, select your name or photo at the bottom of the sidebar and choose **Administration**. This opens **Overview**, as does visiting `/admin` directly. Only administrators see this option. On phones, the same links appear above the page and in the sidebar.

Open **Overview** for live transfer rates, connections, process CPU, heap use, disk health and job failures. **Storage** analyzes one accessible drive at a time. Drill into folders to compare file types, duplicate content, trash and versions. Results reflect the latest index. **Jobs** shows private storage moves, file operations, thumbnail generation, indexing and verification. It can stop a file job or request a new scan. Administrators see aggregate private index status without access to other users’ private files.

In **Users**, open an account to set upload and download caps independently. Use an integer from 32 to 1,048,576 KiB/s, or clear the field for unlimited speed. Each direction shares one budget across devices, public links created by the account, and mounts. Changes take effect during running transfers. Personal limits can reduce the transfer rate further.

You can bookmark `/admin/overview`, `/admin/users`, `/admin/groups`, `/admin/volumes`, `/admin/appearance`, `/admin/branding`, `/admin/sign-in` and `/admin/server`. Existing `/admin/settings` bookmarks open **Appearance**. **Back to files** returns to the open folder when you stay in the same tab. Transfers continue while you manage the server. Browser Back and Forward also follow folder navigation and opening a user, group or volume from its list.

When you edit a user, group, volume or server setting, a floating bar shows the number of unsaved changes. **Save** applies the edits in the current form. **Discard** restores its saved values. Personal **Transfer settings** use the same bar. **Appearance**, **Branding**, **Sign-in** and **Server** share a draft. You can move between these pages before saving. Server groups its settings under **General**, **Thumbnails**, **RAW previews** and **Browsing**. Switching tabs keeps your draft. Dots mark edited pages and tabs, and the save bar names the edited pages. Save before leaving this group. Theme mode and published images take effect immediately. **Discard** leaves them in place. If another tab saves server settings first, Lunaris combines independent edits and asks you to resolve conflicting fields before saving again.

**Locations** lists the shared drives you can access, followed by **Private files**. Lunaris opens the first shared drive you can browse and remembers your selection in this browser. When someone shares an item directly with you, **Shared with me** appears below your drives. A shared volume configured as **My files** or **Private files** appears as **Shared storage** in the file browser, with a number if needed. Its saved name under **Administration → Volumes** stays unchanged.

**Private files** appears below the shared drives with a lock icon. Only you can browse the whole drive. You can share individual files or folders from it. Each local or OIDC account receives its own directory on first sign-in. Existing signed-in accounts receive one when they next open Lunaris. Removing an account leaves its files on disk. Recreating the same name gives the new account a separate directory.

Open a shared volume to grant each user or group any combination of List, Read, Write, Move, Delete and Share. New non-admin users need a grant to access shared volumes. Under **Users → Drive-level access**, review direct grants, contributing groups and folder restrictions. Choose a drive there to open **Access** for that user. Expand folder restrictions to see the combined result for each affected path and edit the source rules. Under **Access**, stage permission changes and save them together. Check the result for each user or group. Successful rows stay saved if another row fails. The **Details** tab has its own draft and Save action. Search the lists to find accounts, groups, volumes or grants. Open a local group to review additions and removals together. Provider group membership follows the provider. Grants combine by union. Move requires Write, and Share requires List and Read. The drive-level preview checks those requirements across all grants. Administrators have all rights to enabled shared volumes. Use separate volumes for different trust boundaries. Folder restrictions can narrow granted access. Existing Delete grants receive Move during the upgrade. Disable a volume to retain its grants and identifiers.

Select your name or photo at the bottom of the sidebar and choose **Settings**. This opens **My account** at `/settings/account`, where you can review your sessions, revoke other sessions or change a local password. For OpenID Connect accounts, **My account** shows the sign-in provider and the username it supplies, when available. Use **Browsing** for your own viewing preferences and **Private files** at `/settings/private-files` for the defaults on your drive. **Sharing**, **Transfer settings** and **Keyboard shortcuts** are also available in personal settings. For colour mode, open **Appearance** directly under your name. Use **Back to files** to return to your current folder. You can also sign out directly from the sidebar menu. Signing out, revoking sessions and changing a password each open a confirmation dialog. Sign-out warns you about unsaved changes and transfers running in the tab.

**Administration → Users**, the **Share** dialog, **Shared with me** and **Shared by me** show profile photos from the sign-in provider or the same origin as your own profile photo. Other accounts and photos that fail to load show an initial. **Shared with me** shows who sent you each item, even when someone else owns it.

Administrators can revoke all sessions for a user or disable an account. Review the affected account and the consequences before confirming either action. Removing an account or group and changing administrator access also require confirmation. Authorization is evaluated on requests. Revoking a session does not interrupt bytes already streaming in a response.

### Linking and sharing

Open the **…** menu or right-click a file, folder or selection of files and choose **Share**.

- **Share** finds accounts by username, display name or email. Each person starts with **View**, including downloads. Use **Upload** to add new files and folders, and **Edit** to change existing files or shared markings. On folders, turn off **View** for upload-only access. Existing folder editors keep both **Edit** and **Upload** after upgrading. **Move**, **Delete** and **Share** remain separate. Recipients open **Shared with me** in the file browser. Folder access includes files added later. [Sharing and transferring ownership](docs/SHARING.md#share) explains how to change access and review a transfer.
- **Public link** creates a public page at `/s/{token}`. Signed-in visitors open the link in the file browser. Guests use the public page. The same link permissions apply in both views. You can require a password and choose an expiry of one hour, one day, seven days (default), 30 days or never. Give similar links distinct private labels. Copy the URL before closing the dialog. Lunaris shows it only once. If copying fails, save the address manually or revoke the link. Send the password separately.
- **Direct download** is available after creating a public file link with **Download** enabled. The address ends in the filename so apps can save it without opening a web page. For existing links, open the file on the shared page and choose **Direct link**. [Direct downloads for apps](docs/SHARING.md#direct-downloads-for-apps) explains passwords and the access included in each link.
- The private **Copy link** and **Copy download link** shortcuts are for people who already have drive access. They open the item or start a download, including a ZIP for a folder. These actions leave permissions unchanged. Users without sharing rights can still copy private links from the item menu.

Both direct sharing and public links require List, Read and Share on the selected items. Administrators and owners of **Private files** have these rights. On shared drives, grant **Share** explicitly to selected users or groups under **Administration → Volumes**. Existing grants do not include this new permission.

To remove direct access, reopen **Share** on the item or use **Settings → Sharing → Shared by me**. If you remove someone's Share permission, people who received access through them also lose it. Independent grants and public links continue to work.

Use **Administration → Users → Email for sharing** to set a local account's optional email. OIDC addresses refresh from the provider at sign-in. Addresses must be unique across all accounts, ignoring case. People who can share see matching names and email addresses. Resolve any duplicate addresses from earlier installations before enabling email. Lunaris skips ambiguous addresses for delivery and search by email.

**Administration → Email** controls notifications. Set a sender name, From address and the site address recipients use to sign in. Lunaris suggests the first `LUNARIS_PUBLIC_URL` origin when configured. Add an SMTP server, choose STARTTLS (typically port 587) or implicit TLS (typically 465) and enter the server's credentials if required. Lunaris supports SMTP AUTH PLAIN over TLS. Only an unauthenticated relay on a loopback IP can use unencrypted SMTP. The data directory and backups contain saved SMTP passwords. Keep them private.

Save the configuration and use **Send test** before enabling notifications. Test messages and notifications include HTML and plain-text versions. The HTML uses your application name and accent colours, supports dark mode in compatible mail apps and loads no remote images.

Turn on **Email people when items are shared** and save. Each new direct share or ownership request queues a notification for each recipient with a usable address. A single share opens the item. For several files or an ownership request, the link opens **Shared with me**. Recipients must sign in. Messages contain no shared file contents or public access tokens.

Sharing emails show the sender’s photo when Lunaris can read it directly from the configured OIDC issuer’s origin without credentials or redirects. Lunaris embeds a small thumbnail with the metadata removed. If the photo is unavailable or hosted elsewhere, the message shows the sender’s initial.

Sharing works when email is unavailable. Lunaris tries the servers in order and retries failed batches after roughly 1, 4 and 16 minutes. Check **Delivery queue** to retry failures. Turning notifications off clears outstanding mail.

New public links for folders start with **Browse and preview** and **Download**. Choose **Upload only** to collect submissions without sharing existing files. Turning off browsing alone still allows folder downloads if **Download** is checked. For individual previewable files, the defaults are **Preview** and **Download**. For files without a supported preview, explicitly grant **Download**. Legacy download-only links keep that access. Open **Settings → Sharing** at `/settings/sharing` to review your public links. Choose **Edit permissions** to change guest access without changing the URL.

| Permission | Guest access |
| --- | --- |
| **Browse and preview** or **Preview** | Browse folders and preview supported images, video, audio and text. Guests can save content that reaches their browser even if Download is off. |
| **Download** | Download a specific file by path or a folder as a ZIP. Download alone gives no browsing or preview controls. The ZIP includes the folder’s contents. |
| **Upload new files** | Upload new files into a shared folder. A name conflict keeps both files. This permission alone hides submissions through this link. People with other access to the folder can still see them. |
| **Delete files** or **Delete this file** | Delete individual files, including files that were already there. Guests cannot delete folders. |
| **Review files** | On a folder with **Browse and preview**, guests can see and edit your photo picks and rejections, colour labels and custom tags. This is off by default. |

Signed-in viewers can keep personal flags, colour labels and tags. When a drive shares a category of markings, viewers need **Edit** on an account share to change it. A public link with **Review files** always uses the sender’s review set, even for signed-in visitors.

Uploading and deleting require the corresponding volume permissions on the sharer’s account. Guests who can browse may upload into subfolders. Without browsing, uploads go directly into the shared folder. Guest uploads count against the sharer’s account limit and the volume quota. If a guest upload is interrupted, select the same file and destination in the same browser within 24 hours. The browser keeps a separate resume key for each submission, including small and empty files. If the server finished before the connection dropped, it confirms the original upload without creating a second copy.

Guests can cancel any waiting or active upload. If the connection drops before confirmation, reopen the same link in the same browser within 24 hours. After the link is unlocked, Lunaris retries the cancellation. Guest jobs and receipts expire after 24 hours of inactivity. Expiry removes unfinished data and leaves completed files in place.

The link symbol in Files and **Details** reflects your own active links, including applicable links to enclosing folders. Administrators can review and revoke shared-drive links across creators. Personal drive links remain private to their owners.

**A shared folder includes files added later.** A single-file public link checks the file’s identity, size and modification time. Create a new link after replacing the file. Deleting an item in Lunaris removes its public links.

Under **Settings → Sharing → Public links**, choose **Revoke link** to stop new access. Disabling the creator, disabling a volume or removing a required permission blocks the affected actions while that restriction applies. Restoring access can make an unexpired link work again. Revocation cannot recall an existing copy or stop a response already streaming.

Create links on the HTTPS domain recipients can reach. Check the address before sharing a link created on a private network. Keep public link URLs private and redact `/s/` and `/api/v1/public/` paths from access logs. A public link does not make a server on localhost accessible from the internet.

### Storage limits

Set the **Default storage limit** under **Administration → Server → General**. It starts at **Unlimited**. Open **Groups** or **Users** to override it. Limits apply to individual accounts, including administrators.

1. A user override takes priority, including an explicit **Unlimited**.
2. Otherwise, the smallest configured group limit applies. An unlimited group overrides the default if no group has a finite limit. This includes groups synced from OIDC.
3. With no overrides, the server default applies. Choose the inherited option to remove an override.

**Storage** shows bytes used by **Private files**, including private Trash and previous versions. Shared files count toward your account quota but stay out of this number.

- **Unlimited** shows free space on the **Private files** disk. The meter includes space used by other accounts and applications.
- **With a limit**, the meter shows account usage and pending upload reservations. The remaining space reflects both.

The meter refreshes after changes and every minute while the file browser is visible. It uses the app accent below 80%, turns amber at 80%, orange at 90% and red at 100%.

Account usage includes everything in **Private files** and files you upload or copy to shared drives. A replacement counts toward its new uploader. Moving a file within a drive preserves ownership. For moves between drives, the destination counts toward the moving account. Only the increase in usage needs additional quota. Files kept in Trash or as previous versions still count. A shared volume can have its own additional quota. Choose **Unlimited** or enter a custom amount and unit in the volume editor.

Lowering a limit leaves existing files available for download and deletion. Uploads and copies that exceed the remaining space are rejected. Pending uploads reserve their full size, so a transfer can be refused before the bar is full. Cancel unused transfers to release the reservation.

### Personal storage location and upgrades

In **Administration → Volumes → Private file defaults**, set defaults for browsing, Trash and versions, deduplication, upload organization and upload limits. These apply to private drives in every storage location. Shared volumes keep their own rules even on the same disk. Owners can override these settings under **Settings → Private files**. See [Configure a drive](docs/DRIVES.md#configure-a-drive).

Choose a writable parent directory during setup or in **Administration → Volumes → Default private storage location**. Use an existing shared volume root or a separate directory. For example, with Compose you could use `/app/storage/team` for a shared volume and `/app/storage/private` for private files. Keep these paths separate from the data directory and within the configured storage boundary. A private location cannot be nested under a shared volume.

Lunaris creates `.lunaris-homes/<volume-id>` under that parent. Shared volume operations exclude this directory. Keep each parent mounted and writable while a private drive uses it, even if you detach its shared volume. Back up the hidden directories and drive markers. Existing installations keep their current location on upgrade. If you need to rerun setup with private drives already present, finish setup first and change the default under **Volumes**.

- **Change the default** to move every existing private drive that follows it, including disabled accounts. Review the number of drives and both paths, then choose **Move and save**. Custom locations and files left behind by removed accounts stay in place.
- **Override one account** in **Administration → Users**. Enter its **Private storage location** when creating or editing the user. Even an explicit path equal to the current default stays fixed on future default changes. Choose **Use default** to follow the server again. Accounts without a drive get one on first sign-in.

Before a move, back up the drives, pause external writers, finish or cancel pending uploads and allow enough free space for a full copy. Affected private drives are temporarily unavailable while Lunaris copies and verifies their files, including Trash and versions.

**Move and save** opens **Overview → Jobs**. Once the move appears there, you can close the browser. The server continues working. Return to Jobs to see the stage, bytes copied and number of drives verified. The progress bar counts the copy and both verification reads, so copying all bytes accounts for about a third of the work. Administrators can cancel before the final save. A cancelled or failed move keeps the original locations and discards any account edits submitted with it.

Lunaris preserves drive IDs, file modification times and hard links within each drive. It creates owner-only files and directories under the server account. Custom filesystem permissions and extended attributes do not transfer. Symlinks and special files block the move.

Lunaris commits the new locations together and removes the original folders after success. Restarting the server interrupts an unfinished move. Check **Overview → Jobs**, then review the locations in **Volumes** or **Users** and submit a new move if needed. Startup removes unfinished copies identified by the move journal. A shutdown after commit or a failed cleanup can leave an extra original folder on disk.

On upgrade, mount all shared volumes before starting Lunaris. A one-time check attributes earlier uploads only when the current file matches its recorded inode, size and modification time. Shared files without a verified upload history start unassigned. Once assigned, ownership follows Lunaris file IDs. External moves can break that association and external replacements can inherit it. While a shared mount is unavailable, Lunaris uses the recorded file sizes.

### Storage and runtime settings

Open **Administration → Volumes** to add, edit, disable or detach a directory. Use **Disable** to temporarily disconnect a volume while retaining its metadata. If an enabled volume is unavailable, restore the mount and choose **Reconnect** to reopen the same path.

To change the directory, review the current and proposed paths, acknowledge the reset, choose **Replace volume** and confirm the paths in the dialog. To disconnect it permanently, confirm **Detach volume** beneath its permissions. The underlying files remain on disk. The old grants, file IDs and upload history are removed. A replacement receives a new volume ID and starts with administrator access only. Finish or cancel pending uploads and resolve scheduled expirations before changing the directory. Retry after active file requests finish if the server reports that storage is busy.

Open **Administration → Server → General** to adjust the default storage limit or session lifetime for new sign-ins (1–8760 hours, default 168). Use **Administration → Appearance** for the shared style. The active browser refreshes after a save. Other open tabs check every 15 seconds while visible and when returning to the tab.

**Automatic upload retries** under **Administration → Server → General** applies to signed-in uploads, public upload links and `lunarisctl`. Choose 0–10 retries after the initial attempt. The default is **6**. Set 0 for manual retries only. Each chunk gets its own limit across the entire attempt. Starting and verifying a file share a separate limit, including repairs when verification finds missing data. The browser also retries temporary failures while checking a batch before upload.

**Upload concurrency** under **Administration → Server → General** controls the signed-in browser queue. By default each tab can hash two files, register two ahead, transfer four files in parallel and verify two. Choose **Off** for registration ahead to keep upcoming files local until a slot opens. More concurrency can help on high-latency connections. It also increases client memory use, server disk activity and pending storage reservations.

Expand **Account and server limits** to change the default chunks per file, cap personal transfer settings and set the server-wide verification limit. The server accepts four simultaneous upload finishes by default, shared by signed-in users and guests. Lowering the limit lets active checks finish. The browser applies updated queue limits when it refreshes its settings. Registered files keep their place.

Temporary caps preserve saved file and chunk counts when you edit other preferences. If concurrent administrator edits would put a default above its maximum, choose which pair to keep.

**Inactive upload cleanup (days)** under **Administration → Server → General** controls how long signed-in users can resume unfinished uploads. The default is **7 days** since the last upload activity. Enter a whole number from 1 to 3,650, or 0 to disable cleanup. Shortening this period can make older paused uploads eligible on the next maintenance pass. Existing uploads without activity records get a full grace period when you upgrade. Guest uploads keep their separate 24-hour limit.

Under **Administration → Server → [Thumbnails](docs/MEDIA.md#thumbnail-cache)**, check disk usage and the counts of thumbnails and RAW previews. Change the limit (default 512 MB) and choose **Save** to apply it immediately. Set it to **0** to pause background generation and disk caching while keeping existing files. Choose **Clear cache** and confirm to free that space across all accounts. This leaves original files and unsaved settings untouched.

### Password requirements

In **Administration → Sign-in**, set separate rules for **Local accounts** and **Shared links**. For each, choose a minimum length from 8 to 72 UTF-8 bytes and whether to require uppercase letters, lowercase letters, digits or symbols. Punctuation counts as a symbol. Both policies default to 12 bytes with all four options off. The maximum stays at 72 bytes. Some characters use several bytes, so password fields show the byte count as you type.

The account rules apply when creating or changing local passwords, including administrator resets. Passwords on public links remain optional. New link passwords follow the shared link rules. Existing passwords and links keep working. OpenID Connect and generated app passwords are unaffected.

### Pocket ID and other OpenID Connect providers

1. Register a confidential authorization code client. Add the [exact callback URL](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest) for **each** public origin to that same client, for example `https://files.example.com/api/v1/oidc/callback` and `https://drive.example.net/api/v1/oidc/callback`. The wizard and **Administration → Sign-in** show the callback for the current origin. Include any nonstandard port. Sign-in must finish on the same origin where it started.
2. Configure your provider to supply an array of group names in the ID token or UserInfo. See [Pocket ID’s scopes and claims guide](https://pocket-id.org/docs/guides/scopes-and-claims).
3. Enter the issuer URL, client ID, client secret and group names. The default scopes are `openid profile email groups` and the default group claim is `groups`. Use HTTPS for the issuer. HTTP is accepted only for a loopback provider. A blank secret keeps the existing one for the same issuer and client.
4. Choose **Test sign-in** in setup or Sign-in settings. In a new tab, complete sign-in and check the allowed and administrator group results. This tests the draft without creating a Lunaris user, starting a session or changing memberships. Verify administrator membership before switching to OIDC-only mode. Discovery cannot validate a client secret or prove that the provider releases the right claims. OIDC-only requires at least one administrator group. To re-enable local login, first ensure an enabled local administrator exists. Synced groups appear after sign-in. Grant them volume rights under Volumes.

Lunaris uses discovery, state, nonce, PKCE S256, and a verified ID token. Accounts are keyed by issuer and subject. A matching local username or email never links accounts. The allow list requires any one exact match, including for administrators. An empty allow list admits all valid identities from the issuer. The administrator list independently controls admin access. Missing groups grant no mapped rights. Login replaces provider memberships, retaining manually assigned local groups. Changes at the provider take effect on the next login. Revoke existing sessions for immediate removal. Changes to the provider settings other than its display name invalidate OIDC sessions and pending sign-in flows. Enabling OIDC-only also invalidates local sessions. Discovery runs again on the first provider sign-in after restart. Explicit logout suppresses automatic redirection on that page.

On each OIDC sign-in, Lunaris refreshes your profile from the verified ID token and fills missing details from UserInfo for the same subject. Enable the `profile` and `email` scopes and allow the provider to release `name`, `picture` and `email`. A provider-specific `preferred_name` takes precedence over `name`. Lunaris falls back to given and family names, nickname, username, email or subject. The browser requests the HTTPS picture directly without a referrer. Missing or unavailable photos show an initial. Sign in again after upgrading to populate an existing profile.

## Using the browser

Folders and search results load the next page as you scroll. Each pane in split view loads independently. Public folder links also load this way. **Load more** remains available for manual paging. If a page fails, choose **Try again** to continue from the same place.

**Go to folder** beside the folder name opens a path field with suggestions. Press Ctrl+Shift+L or ⌘⇧L, type part of the path, use arrows to choose a folder and Tab to complete it. Back restores the pages, position and focused item for a folder or search in the current tab. **View and sort** also offers thumbnail size in grid view and columns in list view. View choices stay in this browser per account, drive and folder.

**Split view** opens a second location beside the first, or below it on a phone. Use **Open in second pane** on a folder, or change the second drive and path independently. Right-click a file or use its **…** button in either pane. **F2** renames the selection in that pane. **New** and **Upload** use the focused pane. Check the folder name on **Upload** or the full path in its menu before picking files. Drag between panes or use Copy, Cut and Paste. Review any changes to sharing and resolve filename conflicts before continuing. **Undo** in the bottom notice can reverse a move, rename or retained deletion. See [organizing files](docs/ORGANIZING.md).

**Recent** shows up to 100 opened or saved items across drives and shares. **Collections** groups references to original files and folders. **Favourites** is the built-in collection. These lists are private to your account and work with view-only shares. Use **Add to collection** on selected items, or **Save smart folder** on a search to store a live query. A rolling modification window such as the last seven days moves forward whenever the query opens.


Folders with more than 100 items render a moving window of rows in either pane. Scroll for additional pages. Use **Search files** to find items outside that window, since the browser’s Find command can only see rendered rows. Visible folders check for additions, removals and edits about every 3.5 seconds while idle. In **Search options → All drives**, search by file or folder name across accessible drives and open a result in its folder.

The **Size** column fills in automatically as Lunaris indexes each drive. Folder totals include nested files you can list. Click **Size** to sort folders and files by size, with folders first. Folders with a pending total (—) follow measured folders in either direction.

**Details** also shows file and folder counts. Totals survive restarts. Changes made in Lunaris clear affected totals and queue an update. The background index checks for external edits at startup and about every five minutes. Use **Recalculate size** in Details to check immediately.

Drag through empty space to select a rectangle. Hold Shift, Control or Command to add to the selection. **New folder with selection** moves the selected items into a new folder on that drive. Paste copied files and screenshots with Ctrl+V or ⌘V when the folder has focus. **New → Paste from clipboard** requests image access on supported browsers.

In **Trash and versions**, **Restore all** and **Delete all** apply to eligible copies matching the current drive, filter and search across all pages. Select individual rows to change the actions to **Restore** and **Delete**. Both toolbar actions run as server jobs. Permanent deletion asks for confirmation and cannot be undone. Once the job is queued, you can close the tab and follow progress in **Transfers**. After a server restart, the same job continues with its original selection. Completed copies stay complete and new items in Trash are excluded.

Click a name to open it. Select with checkboxes, Shift-click a range, or use the row menu. Drag between folders to move items and hold Alt to copy. Copy, cut and paste work across drives and tabs signed in to the same account. Search descends from the open folder. New files, folders, uploads and pasted items go into that folder while you search. Use **Download** for the original file. For folders and multiple items, **Download ZIP** bundles the selection into one archive. Choose **More → Download archive → Download as ZIP** to archive a single file too. In list view, the header checkbox selects loaded rows. Use **Select all** in the selection bar to include later pages. Individual operations still have batch limits. Sorting retains selected items, even if they move beyond the current page. The selection bar reports the count outside the loaded rows. Changing the folder, drive or search clears the selection. Choose **Show in folder** in a result’s menu and use Back to return to the search.

Open an archive to browse entries, choose files or folders and extract into a new sibling folder. See [supported formats and safety limits](docs/EXPORT.md#browse-and-extract).

Select up to 500 files of any type and open **Details** to add colour labels and tags. In any folder, **Select all** lets you select every item across all pages or select files by colour or tag. When the view includes photos, you can also select them by flag.

The built-in [RAW preview decoder](docs/MEDIA.md#raw-previews) can develop supported camera files without an embedded JPEG. The server prepares previews in the background and keeps them in the thumbnail cache. Under **Administration → Server → RAW previews**, adjust the maximum file size (128 MiB), timeout (30 seconds) and number of concurrent previews (1 by default). Each simultaneous render can use up to 640 MiB for its decoder heap plus input and output buffers. Run `./lunaris notices` to read bundled software notices.

Select two to four images and choose **Compare photos** for linked zoom and pan. **Histogram** in the viewer shows RGB and brightness. Open an image to pick or reject it. **View and sort** includes **Capture date** and **Hide paired RAWs**. Open the JPEG and choose **View RAW** to access a hidden original. Administrators can enable sharing separately for flags and colours and for custom tags in **Drive rules**. Both start private. See [Photo review](docs/MEDIA.md#review-photos).

Open **Settings → Browsing** to choose your default layout, sort order, paired RAW visibility, hidden files, descriptions and filters across devices. Saved folder views take priority in this browser. Each setting inherits independently. For your own drive, **Settings → Private files** overrides your account defaults. In a private folder shared with you, your account defaults take priority over the owner’s Private files settings. Both fall back to the server’s private file defaults. Shared volumes use your account preferences followed by their own drive settings. All three fall back to **Administration → Server → Browsing**. See [Browsing defaults](docs/DRIVES.md#browsing-defaults) for examples and resets.

On phones, **New** and **Upload** sit below the files. Select items for contextual commands or open **More**. A drive with only Write allows uploads and creation without revealing existing contents. On a drive with only List, a file opens in **Details**.

- With focus in the file list or grid, use the arrow keys to move, Home and End to jump to the first or last loaded item, Space to select a focused name, and Enter to open it. Press / to search, Down Arrow to focus the first file result and Escape to clear the search.
- Choose **New** to create an item in the current folder. Press F2 to rename a selected item. Enter saves the name and Escape cancels. Delete opens a confirmation dialog. Choose **Cancel** or press Escape to keep your selection. Deletion is permanent unless you enable [retention](docs/DRIVES.md) for that drive.
- In the viewer, open **Files** to jump to another file or use the left and right arrows to move between files. Escape or Back returns to the listing. Text previews start with the first 256 KiB. Open the [editor](docs/TEXT.md) for supported files up to 1 MiB.
- Use the information button to open **Details**. On desktop, the panel stays open as you browse and shows the combined size of selected files and folders. On smaller screens, use **Back to files** to leave Details.
- The footer links to **Settings → Keyboard shortcuts** at `/settings/shortcuts`.

If a batch stops, expand its results to see which files completed, which one failed and which remain untouched. For a copy or move, resolve the conflict and choose **Retry remaining** or skip the failed item. Review the refreshed selection before retrying a deletion.

Copies, moves, deletions and archive extractions automatically run on the server. Once Lunaris accepts the job you can close the tab. **Transfers → Active** shows progress, why a job is waiting and which item needs review if a batch stops. **History** lists completed and cancelled jobs. Eligible moves and deletions have an **Undo** button for five minutes after completion. In **Overview → Jobs**, administrators see a summary of each failure without private file names.

Up to three file jobs run at once across accounts. At most two can be large, leaving room for a small copy or an empty folder deletion. Jobs that touch the same path or a parent and child wait for each other. Each account can have up to 16 queued and running jobs combined.

After a server restart, queued jobs keep their place and interrupted jobs resume automatically from a safe checkpoint. Copies, moves and deletions skip completed selections and keep eligible Undo information. Cancelled jobs stay cancelled.

When both drives share a filesystem, Lunaris uses an atomic rename for eligible [cross-drive moves](docs/ORGANIZING.md). Moving across filesystems, preserving the source in Trash, separating hard links and resuming interrupted copies require space for a verified copy on the destination.

For server copies and moves with staged data, **Checking partial copy** means Lunaris is reading back saved data, including files inside folders. It checks 8 MiB blocks against saved SHA-256 checksums and compares any unsaved tail with the source. Intact bytes count as **reused**. Damaged or missing ranges are copied again. A resumed move verifies the complete source and destination before removing the original. Checking large files takes time even when very little remains to write.

Leave the hidden staging files and server database in place. A missing partial file can require a fresh copy. If the source changed or Lunaris cannot establish whether a change reached its final destination, the job stops for review in **Transfers**. Check both locations before retrying a move. Extraction and archive creation restart from the beginning. [Private storage moves](docs/API.md#private-storage-locations) have separate recovery rules. See [server jobs](docs/API.md#server-jobs) for details.

**Download archive → Prepare resumable ZIP** makes a temporary download in the server data directory. Open **Transfers → History** to download it within 24 hours. See [prepared archives](docs/EXPORT.md#prepared-archives) for disk and retention requirements.

Uploads and managed downloads use the browser. Keep the tab open while transferring. Open **Transfers** at the top right of the file browser to see active transfers and upload history at `/transfers`. On narrow screens, look for the up and down arrows beside search. The same button shows progress while transfers are active.

**Active** groups the current queue, failed transfers, incoming files and unfinished uploads. **History** shows completed downloads from this tab and recent uploads. Expand a file name to read the full path and exact size when available. Confirming upload cancellation discards pending chunks. Choose **Keep transfer** to leave the transfer untouched. **Show in folder** uses the completed upload’s actual destination. **Delete file** in upload history asks for confirmation and respects retention.

The queue counts uploads that can resume after closing the tab. Paused files marked **Only in this tab** have no confirmed server record. If two uploads target the same path, resume or discard the earlier registered upload to let the next one start.

Use **Search transfers** to filter both views by file name, path, drive or job reference. The counts show how many rows match in each view. Managed downloads also match the local name you chose when saving. Press / or Ctrl+K (⌘K on Mac) to focus search and Escape to clear it. Search covers this tab’s active transfers and completed downloads, plus resumable uploads and recent upload history (up to 500 upload records per writable volume). Filtering keeps transfers running.

With multiple active transfers, **Pause all** pauses running and queued files, **Resume all** continues paused files and **Retry all** retries failed files that still have a source. **Cancel all** asks before discarding unfinished transfers in this tab. Under **Unfinished uploads**, use **Cancel upload** beside **Resume** for one file. To cancel several, open the section’s actions menu and choose **Cancel waiting uploads**. This separately discards saved chunks for uploads waiting for their original files, which may be in use on another device. When you search, bulk actions show how many matching transfers they affect. Completed files are kept.

If you close the tab or lose the connection during cancellation, reopen Lunaris in the same browser and sign in to the same account. Lunaris retries unconfirmed cancellations across visits, even after a browser restart. A delayed retry skips uploads that have resumed or are busy. Check **Transfers → Unfinished uploads** if a cancellation still needs attention. This recovery depends on browser storage. Clearing site data or using a different browser loses any requests that never reached the server. Opening Lunaris without a pending cancellation leaves resumable uploads alone.

The server records up to 1,000 cancellations at a time and releases their storage reservations immediately. It retries cleanup of busy files during maintenance or after a restart. Files that finished before cancellation are kept.

Lunaris checks for inactive uploads on startup and about once a minute. Resuming, uploading chunks and requesting verification renew the activity timer. The browser also renews a signed-in upload while checking the original file or waiting for a transfer slot. Opening the history has no effect on the timer. Cleanup skips active writes, verification and publication. It releases reserved storage and removes only the partial upload. Completed files follow their own expiry settings.

Choose **Settings → Transfer settings** under your name. Set name conflicts and expiry for your account. Expand **Advanced transfer settings** to change or reset file and chunk concurrency. Accounts without saved transfer settings follow the server defaults. The initial defaults transfer four files at a time with three chunks per file, skip identical files, keep both when different and never expire uploads. You can also choose to replace only newer or different files and opt into completion notifications and sound on this browser. If the browser has different settings from an earlier version, use **Load previous browser settings** to review them before saving. Changes to conflict handling and expiry apply to newly queued uploads.

The browser hashes upcoming files while earlier uploads run, even with **Files in parallel** set to one. Signed-in transfers keep a limited number of hashes in memory. Guest uploads check, send and verify one file at each stage and register at most one file ahead. Checking a new file reserves no server space and adds nothing to uploaded bytes.

While sending chunks, the browser can register upcoming files with the server. **Ready** means registration finished and the file is waiting for a transfer slot. Registration reserves space and counts toward any hourly upload limits. Pausing keeps the reservation for resume. Cancelling frees the space but still counts toward hourly limits. This also applies to guest reservations, which count against the link creator’s limits.

Once the server confirms the last chunk, the browser can start the next file while the server verifies the previous one. Files targeting the same path wait for each other. If verification finds missing or damaged chunks, the browser retries those chunks within the existing transfer and retry limits. An upload completes only after the server confirms publication.

Upload folders with the Upload menu or drop a directory. Dragging a folder preserves empty subdirectories where the browser supplies directory entries. The browser directory picker exposes files and their relative paths only.

Queued and active uploads continue when you change who can access a folder or update its public links. Anyone who can browse the folder can see new files as they finish. Lunaris still checks your permission to upload and stops a replacement if the file has changed since review.

- For temporary upload failures, the browser waits progressively longer between retries, up to eight seconds. Transfers shows the retry number. Permission, storage and conflict errors need attention before retrying. If a chunk reply takes more than 20 seconds, the browser checks its status. It accepts a confirmed chunk and waits for a write in progress. With retries available, it retries if two consecutive checks find the chunk missing with no writer or if three consecutive checks fail. The server renews a one-minute read deadline as chunk data arrives.
- After closing the browser, restarting the device or losing access to a local file, sign in again and choose **Resume** under **Transfers → Unfinished uploads**. Reselect the original file. **Resume** uses the saved chunk size, including when a different API client started the job. For uploads started in the browser, you can also upload the same folder to the original destination. File checking is separate from upload progress. If the file does not match, choose the original again. Server-verified chunks are skipped. Pending jobs survive server restarts. Files still waiting in the browser queue or hashing before the handshake must be reselected.
- Downloads use HTTP ranges. Browsers exposing a writable save picker can pause and resume individual file transfers in the running tab. These managed downloads retry up to six times, including after a minute without a response or further data. A single file resumes from saved bytes only when the server confirms the same file and range. Otherwise use the browser download manager. Pausing a directly streamed ZIP discards its progress. **Restart ZIP** downloads it from the beginning.
- **Delete file** in upload history removes the unchanged file within 24 hours of completion. Lunaris asks for confirmation when you enable **Replace** or set a new or shorter expiry. Replacement discards the previous contents unless the drive retains versions. Deleting the new file does not restore the old one. Expiration is measured from completion and checked about once per minute. Deletion from history and expiry compare inode, size and modification time before removal. Preserve backups, especially if external programs modify files in place.
- Account and shared volume limits use bytes. Zero means unlimited. The server counts logical file sizes, including each hard link, and reserves full space for pending uploads. Replacement conservatively reserves the new file in addition to the old one. Cancel abandoned jobs to release space. The usage display reads current storage. For quota and file-count checks, Lunaris updates totals on uploads and invalidates them after changes such as replacements and deletions. External writes can take up to `LUNARIS_QUOTA_RECHECK` to affect admission. Use `0` for drives with external writers that require immediate enforcement. Pending reservations are always checked in SQLite.
- Under [Drive rules → Uploads](docs/DRIVES.md#upload-deduplication), choose **Automatic** (filesystem clone or full copy), **Hard links** (clone first, then an eligible hard link or full copy) or **Disabled** (full copy). All three can reuse verified bytes locally and charge the full logical size. On ext4, Automatic needs space for a full copy. Use Hard links only where Lunaris manages all writes. External in-place edits change every name for that file. Changing modes leaves existing files untouched.
- With retention enabled, moving a hard-linked file to Trash can require enough space for a separate copy, including for files inside deleted folders. Lunaris prepares those copies before moving the originals.

Account **Bandwidth limits** apply separately to uploads and downloads across concurrent signed-in web transfers. Leave a field empty for unlimited speed. **Transfers → Transfer statistics** shows the last 30 days of request totals, verified uploads and reuse. **Ask before uploading** in name conflicts enables interactive decisions. Existing accounts keep their current policy.

## Access and audit

Open **Details → Access** for effective permissions, grant sources, restrictions and your active public links. **Settings → Sharing** reports opens, downloads, uploads and last activity on each link. Counts refer to requests and completed uploads. They do not identify visitors.

**Administration → Audit log** lets administrators search sign-ins, account and server changes, file operations and link changes. Lunaris saves the account and operation for Private activity and omits the drive, filename and path. Shared drive paths may be visible. Protect the SQLite database and its backups accordingly. Maintenance prunes records older than 90 days and keeps at most 100,000 entries. This local log is for operational review and can be modified by someone with database access.

## Branding

Open **Administration → Branding** to preview the app name, browser tab title, sign-in heading and subtitle. Choose **Save** to publish text changes. Blank fields use the defaults. The application name also supplies the default tab title, sign-in heading, home-screen title and ZIP download name.

The browser tab title can be fixed text or a template. For example, `{folder} · {app}` shows **Design · Lunaris** while browsing Projects/Design. The buttons insert a placeholder at the cursor. Folder names in titles can be visible in browser history and shared screens.

| Placeholder | Example          | At the volume root |
| ----------- | ---------------- | ------------------ |
| `{folder}`  | Design           | Shared storage     |
| `{path}`    | /Projects/Design | /                  |
| `{volume}`  | Shared storage   | Shared storage     |
| `{app}`     | Lunaris          | Lunaris            |

Paths are relative to the selected volume. Outside the file browser, a title containing location placeholders falls back to the app name. Administration adds the current section.

**Show upload progress in the tab title** is on by default. The uploading tab adds a prefix such as `↑ 42% · Design · Lunaris`. The percentage counts bytes confirmed by the server across that tab’s upload queue. Hashing, verification, pauses and failures have separate labels. The prefix disappears when the queue completes or you dismiss the remaining uploads. Turn this off in Branding to hide upload status.

**Show song title and artist in the tab title** is on by default. During playback the tab shows a title such as `Blue Hour — River Trio · Design · Lunaris`. Upload progress stays first when both are active. Pausing or closing the player restores the current page title. The player uses the filename when it has no song title and omits missing artists. [FFprobe](docs/MEDIA.md#optional-media-tools) reads embedded audio tags.

The default Orbit icon appears in the sidebar, on the sign-in page and on the home screen. Under **Icon preview**, select **Light** or **Dark** to preview that theme and choose its image. The preview leaves your account theme unchanged. The favicon follows the application icon unless you upload a separate favicon, which applies to both themes.

In **Administration → Sign-in**, enter a **Provider name** such as `Pocket ID` to display “Sign in with Pocket ID”. Blank names use “OpenID Connect”. The name field is also available during initial OIDC setup. Under **Sign-in button preview**, select **Light** or **Dark**, then choose **Pocket ID** for the bundled provider logo or upload your own. Editing the name or icon keeps active sessions and pending sign-ins intact.

For either icon, one image covers both themes. Switch the preview to add a second version. Reset removes only the selected version. Removing both restores Orbit for the application or the key for the provider. **System** follows the device theme.

Review the preview and choose **Publish image**. Changes are public immediately and survive **Discard**. Replacing or resetting an existing icon or wallpaper requires confirmation. The browser fits PNG, JPEG, SVG, WebP or ICO images up to 8 MiB onto a transparent square and sends a PNG to the server.

## Appearance

Select your name or photo in the sidebar and open **Appearance**. Choose **Light**, **System** or **Dark**. The choice takes effect immediately and follows your account across devices. The signed-out theme is local to each browser.

Only administrators can change colours, fonts, background, wallpaper, blur and opacity under **Administration → Appearance**. Changes apply to everyone without a restart. On upgrade, Lunaris removes saved personal style overrides at startup and keeps each account’s colour mode and transfer settings.

### Workspace colours

New installations use violet (`#7447dc`) as the accent in both themes. Upgrades keep your saved colours.

Choose **Light** or **Dark** beside the workspace preview. This edits that theme without switching your own colour mode. Start with Pine, Clay, Plum or Slate, or use the swatches and six-digit hex fields. **Reset** restores the selected theme’s default colours. **Save** publishes the draft to everyone.

- **Base** fills the workspace, including the file browser, settings and sign-in panel. **Accent** colours primary actions and checkboxes.
- **Folders**, **Sidebar**, **Fields and headers** and **Selection** follow the palette automatically until you set a colour. Use the reset arrow on a field to return to **Auto**.
- Lunaris adjusts very bright dark-theme surfaces and very dark light-theme surfaces for readability. The preview shows the applied colours. Text, links and button labels adjust automatically.

### Wallpaper and fonts

Choose **Default** for the bundled illustration, **Solid colour** for a single hex colour or **Choose image** for a JPEG, PNG or WebP up to 8 MiB. An existing gradient keeps working until replaced. The wallpaper is shared by both themes. It appears behind the sign-in panel. Lower **Workspace opacity** from 100% toward 80% to see it through the workspace. **Blur** applies to illustrations and images and ranges from 0 to 80 pixels.

Switching to Default or Solid colour keeps the uploaded image available. Choose **Image** to use it again. **An uploaded image stays public until removed or replaced**, even when another option is selected. Publishing, replacing or removing an image takes effect immediately after confirmation. Discard only reverts unsaved settings.

Use **Preview** beside the wallpaper and font controls to check either theme before saving. **Font family** controls interface text and file names. **Heading font** controls page titles and the sign-in heading. Both default to Inter. DM Sans, Fraunces and Inter are bundled. Other fonts must be installed on the client.

## Deployment and limits

- Terminate TLS at a [trusted reverse proxy](#reverse-proxy-with-caddy), configure [public origins](#public-origins) and restrict direct access to the listener. HTTPS enables secure session cookies. Preserve the original Origin, Sec-Fetch-Site and Range headers. Forward API calls directly to Lunaris without redirecting them. Do not append extra Authorization or X-Lunaris headers. Allow 32 MiB chunks and long requests, and disable request buffering for streaming. Apply login rate limits at the edge.
- On SIGINT or SIGTERM, Lunaris stops accepting HTTP connections and gives active requests up to eight seconds to finish before exit. Pause long transfers before planned restarts.
- Run one instance with a private local SQLite directory. Keep configuration, credentials, database, logs and backups outside every root. Follow [Backup and restore](#backup-and-restore) before moving data to another filesystem. Protect the backups as carefully as the live data.
- Use disjoint, trusted directories on ordinary filesystems with hard links and atomic rename. Avoid nested mounts, device files, external hard links to private files, or untrusted programs that can change the directory topology. The API rejects symlinks, special files, traversal and reserved `.lunaris*` components. Go's [rooted filesystem operations](https://go.dev/blog/osroot) provide an additional boundary. They do not isolate bind mounts or aliases that already exist on the host.
- Optional drive retention keeps deleted items and replaced versions on the source drive. Include the hidden history directory in backups. Directory deletion removes all contents, including hidden entries. Batch operations execute sequentially and stop on error. Earlier items can already have changed. Filesystem changes and SQLite metadata cannot commit as one transaction. Lunaris journals upload publication, cross-drive renames and confirmed replacements. At startup and during maintenance it reconciles unfinished replacements and removes interrupted copy staging recorded in SQLite. Untracked staging from older versions is left untouched. Recovery does not undo a whole batch.
- IDs persist across restarts and moves through Lunaris. An external rename can get a new ID and an external replacement at the same path can inherit its prior ID. Directory pages use bounded selection memory and rescan the directory. Advanced search results can lag filesystem changes until the next index pass. Live changes may affect paging. ZIP generation streams data and holds entry metadata for the central directory.
- File size limit is 8 TiB with at most 262,144 chunks. Browser, storage and proxy limits also apply. Unfinished uploads persist until completion, cancellation or the configured inactivity limit. History shows up to 500 entries per volume with active jobs first.
- Web previews depend on browser codecs. [Optional media tools](docs/MEDIA.md#optional-media-tools) enable server-side conversion. Active content is served as plain text or as an attachment.

## Development and verification

The React frontend uses Tailwind for layout and [shared CSS](web/src/style.css) for theme colours, surfaces and motion. See [DESIGN.md](DESIGN.md) for the workspace design. Reuse [Lunaris controls](web/src/controls.tsx) for buttons, action links, icon buttons, segmented controls and sliders. Buttons default to non-submitting actions. Set `type="submit"` for a form's submit button. [Shared UI](web/src/ui.tsx) contains file icons and theme selection. [FileViews](web/src/FileViews.tsx) contains the name editor, inspector and viewer. Use [Confirmation](web/src/Confirmation.tsx) for inline destructive actions. [FileToolbar](web/src/FileToolbar.tsx) owns the responsive file controls and breadcrumbs.

```sh
make test
make cli
go test -race -timeout 30m ./...
cd web
npx playwright install chromium
npm test
TRANSFER_MB=512 npm test
```

Build the frontend before plain `go build` or testing the root package. Run `go test ./internal/...` for backend-only work. For live development keep the API listening on 127.0.0.1:8080, leave `LUNARIS_PUBLIC_URL` unset, run `go run .` after the first build, and run `npm run dev -- --host 127.0.0.1` inside `web` in a second terminal. Use the Vite origin in the browser. Its proxy preserves the browser host and port.

The Playwright suite starts a disposable server, completes setup, tests live appearance and directory changes, interrupts an upload by killing it, relaunches Chromium with the saved session, corrupts one request and checks retransmission, file integrity and timestamps. It exercises the browser download manager and uses browser storage to simulate the save picker for managed resume. Set `CHROME` to an existing Chromium executable or `SHOTS` to an existing directory for screenshots.

See [API and transfer design](docs/API.md), [feature verification](docs/VERIFICATION.md) and [third-party notices](THIRD_PARTY.md).

### Reference checks

The client, Caddy 2.11.9 and Lunaris ran in one network-isolated Docker container on a four-vCPU Linux amd64 cloud VM. The client used HTTPS with HTTP/2. Caddy used the [settings above](#reverse-proxy-with-caddy) and connected to Lunaris over loopback TCP or a Unix socket. Both the database and file contents were on the indicated filesystem.

| Storage | TCP upload | Unix upload | TCP download | Unix download |
| --- | ---: | ---: | ---: | ---: |
| tmpfs | 101.4 MiB/s | 95.6 MiB/s | 205.1 MiB/s | 150.4 MiB/s |
| Cloud disk | 59.5 MiB/s | 48.2 MiB/s | 202.3 MiB/s | 187.8 MiB/s |

These are medians from one comparison with a warmup and rotating order. Each 128 MiB upload used random content and three concurrent 2 MiB PUTs. Timing covered the first PUT through final verification, excluding client hashing and manifest creation. There were 21 rounds of uploads and 15 rounds of cached downloads. The client checked SHA-256 after each transfer.

Host contention was high. Follow-up runs recorded roughly one third of CPU time as steal time, when the VM was waiting for physical CPU access. Absolute speeds varied considerably. A receiver that discarded uploads also needed more reads over the Unix socket, so storage alone did not explain the gap. Doubling the Unix upload buffer to 1 MiB did not improve median disk throughput.

Two further disk runs compared [upload-only buffering](Caddyfile.unix) with the single proxy. Each run started fresh processes and rotated the order over 12 measured rounds. The upload-only setting beat the single Unix proxy in 17 of 24 uploads including verification, with a median improvement of 19.1% within matched rounds. It beat TCP in 14 of 24. Downloads used the same settings on both Unix routes but varied widely, with a median paired change of −5.6%. These runs do not establish download parity.

The browser suite also passed an interrupted 512 MiB random-file upload in Chromium. The Go suite checks sparse writes and range reads at a 5 GiB offset. These checks do not exercise the 8 TiB ceiling. The OIDC integration test uses a local signed provider.
