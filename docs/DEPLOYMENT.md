# Deploying Lunaris

Start with the [quick start](../README.md#quick-start). Use this guide to choose storage, configure a reverse proxy and maintain an installation.

## First start

The [server log](#server-logs) contains a new token on each unconfigured start. It expires when setup succeeds. Keep the log private.

1. Choose local accounts, [OpenID Connect](ADMINISTRATION.md#pocket-id-and-other-openid-connect-providers) or both. A new local administrator password must be 12–72 UTF-8 bytes.
2. Add up to 64 shared directories. Relative paths start at the server working directory. Without a storage boundary, Lunaris can create the default `./storage`. Other directories must exist.
3. Choose a writable [private storage location](ADMINISTRATION.md#personal-storage-location-and-upgrades) or leave it blank to use the first shared drive.

Keep the service account’s permissions narrow. Administrators can connect directories accessible to that account. Restrict access with `LUNARIS_STORAGE_BASE` or container mounts. Keep the database, logs, credentials and backups outside all served directories. SQLite holds password hashes and any saved OIDC and SMTP secrets.

## Environment

Lunaris stores runtime settings in SQLite. The process reads these deployment variables on startup. Boolean settings accept `true` or `1` to enable and `false` or `0` to disable. The words are case-insensitive.

| Variable | Default | Purpose |
| --- | --- | --- |
| `LUNARIS_LISTEN` | `127.0.0.1:8080` | HTTP listener. Use `host:port` or `unix:/absolute/path.sock`. See [Caddy](#reverse-proxy-with-caddy). |
| `LUNARIS_LOG_LEVEL` | `info` | Minimum [server log](#server-logs) level. Choose `debug`, `info`, `warn` or `error`. |
| `LUNARIS_PUBLIC_URL` | Request origin | Optional fixed origin or comma-separated list of [public origins](#public-origins). Leave unset for automatic domain selection. |
| `LUNARIS_TRUSTED_PROXIES` | Unset | Comma-separated IPv4 or IPv6 addresses, CIDRs and inclusive ranges for TCP, or `unix` for the configured socket. See [Trusted proxies](#trusted-proxies). |
| `LUNARIS_DATA_DIR` | `./data` | Private directory containing lunaris.db and its SQLite sidecars. |
| `LUNARIS_STORAGE_BASE` | Unset | Optional existing parent directory restricting the paths administrators can connect. Paths are checked after resolving symlinks. |
| `LUNARIS_QUOTA_RECHECK` | `30s` | Maximum age of usage totals for new reservations and upload completion. Use `0` to rescan every time. The upper limit is `5m`. |
| `LUNARIS_PORTABLE_IDENTITIES` | Off | Set to `true` or `1` for storage that changes device or inode numbers between clean restarts. Read [Backup and restore](#backup-and-restore) first. |
| `LUNARIS_WEBDAV` | Off | Set to `true` or `1` to serve [WebDAV](PROTOCOLS.md#webdav) at the site root (`/`). [File locks](PROTOCOLS.md#file-locks) survive restarts and apply to the web app, API and SFTP. |
| `LUNARIS_DAV_PROXY` | Unset | One additional trusted proxy IP for forwarded HTTPS with WebDAV. |
| `LUNARIS_SFTP_LISTEN` | Unset | Explicit SFTP listener address and port. Preserve the private host key in the data directory. |
| `LUNARIS_MEDIA_TOOLS` | On when installed | Leave unset or use `1` or `true` to detect [FFmpeg, FFprobe and ExifTool](MEDIA.md#optional-media-tools). Set to `0` or `false` to disable them. An explicitly empty value also disables them. |
| `LUNARIS_EVENT_HOOK` | Unset | Absolute path to a trusted [shared-drive event handler](HOOKS.md). |

### Server logs

The server logs to standard error. Follow Compose logs with `docker compose logs -f lunaris`. The setup token appears at every level.

- `info` includes startup, sign-ins, file listings, changes, transfers and jobs.
- `debug` adds individual requests, including polling, health checks and upload chunks. Use `LUNARIS_LOG_LEVEL=debug ./lunaris` while troubleshooting.
- `warn` includes rejected requests, failed sign-ins, retries and errors.
- `error` includes server failures, failed jobs and maintenance errors.

Request logs use route templates and short identifiers. Use the [audit log](ADMINISTRATION.md#access-and-audit) for account names and shared drive details.

## Public origins

Leave `LUNARIS_PUBLIC_URL` unset to use the domain and port you opened. Lunaris uses that origin for OIDC callbacks, public links, cookie security and browser request checks. Each domain has its own browser session. To switch an existing deployment to automatic selection, remove the old value and restart Lunaris.

- **Behind an HTTPS proxy**, set [trusted proxies](#trusted-proxies) and route only your own hostnames to Lunaris. Preserve the original `Host` including any port and overwrite `X-Forwarded-Proto` with the client scheme. Lunaris accepts a single `https` value from a trusted proxy and ignores `Forwarded` and `X-Forwarded-Host`.
- **Direct HTTP** accepts `localhost`, IP addresses and the configured listener hostname. Use HTTPS for remote access.
- **Explicit configuration** works when you cannot trust forwarding headers. A single `LUNARIS_PUBLIC_URL=https://files.example.com` keeps the fixed origin even if the proxy rewrites Host. For several sites, set `LUNARIS_PUBLIC_URL=https://files.example.com,https://drive.example.net:8443` and preserve Host. Lunaris uses the matching entry and rejects unknown hosts. Give each host and port one scheme. Serve each site at its root.

## Trusted proxies

Set `LUNARIS_TRUSTED_PROXIES` to the addresses of the proxies that connect directly to Lunaris. For TCP, you can mix single addresses, CIDR networks and inclusive ranges in one list.

```sh
export LUNARIS_TRUSTED_PROXIES="127.0.0.1,10.20.0.0/28,10.30.0.10-10.30.0.15,2001:db8:10::/64"
```

Use the narrowest ranges reserved for your proxies. Every address in the list can report HTTPS and the client IP. Each proxy must overwrite client-supplied forwarding headers. A range needs two full addresses of the same family, lowest first. Empty entries, invalid addresses and `/0` networks prevent startup. For a Unix socket, use `unix` alone and restrict socket access to trusted processes.

For password rate limits, Lunaris uses the client IP only when a trusted peer sends exactly one valid `X-Forwarded-For` address. Otherwise it applies the limit to the connecting peer. `LUNARIS_DAV_PROXY` separately grants WebDAV transport trust to one IP.

## Reverse proxy with Caddy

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

### Proxy limits

- Allow 32 MiB upload chunks, long requests and streaming bodies. [WebDAV](PROTOCOLS.md#webdav) sends a whole file per PUT. Leave request and response buffering off.
- Preserve `Origin`, `Sec-Fetch-Site`, `Range` and `If-Range`. Forward API requests without redirects or duplicate `Authorization` or `X-Lunaris` headers. Apply login rate limits at the edge.
- The optional [Unix socket Caddyfile](../Caddyfile.unix) uses a separate write buffer for PUT requests under `/api/v1/uploads/*` and `/api/v1/public/*`. Replace the site name and check both socket paths.

## Docker Compose

The [Compose file](../compose.yaml) builds the server and publishes port 8080 on host loopback. Follow the [Compose quick start](../README.md#docker-compose). Keep the unprivileged `LUNARIS_UID` and `LUNARIS_GID` consistent across restarts and upgrades. The defaults are both 1000.

- Mount persistent data at `/app/data`. The server stages uploads on the destination filesystem.
- Mount each shared directory below `/app/storage` and enter its container path during setup. Recreate the container after changing mounts.
- Set `LUNARIS_MEDIA_TOOLS=0` in `.env` to disable the [bundled media tools](MEDIA.md#optional-media-tools).
- Compose passes through only the variables in its `environment` block. For SFTP, add `LUNARIS_SFTP_LISTEN` and a port mapping. Add any other required variables explicitly. Run `docker compose up -d` after changes.

For a low-memory build use `docker compose build --build-arg GOMAXPROCS=1`. To show the build revision in the UI, add `--build-arg GIT_COMMIT="$(git rev-parse HEAD)"`. Local Docker builds exclude `.git`.

### Docker Compose with Caddy on Linux

For a local Caddy instance, [compose.unix.yaml](../compose.unix.yaml) replaces the published TCP port with a shared socket directory. Use a Compose version that supports [`!reset`](https://docs.docker.com/reference/compose-file/merge/#reset-value). Create the data and storage directories and set the UID and GID as above. Create `/run/lunaris` at boot, owned by the numeric Lunaris UID and Caddy’s group with mode `2750`. The override requires the directory to exist. For a different host directory, set `LUNARIS_SOCKET_DIR`.

```sh
export LUNARIS_TRUSTED_PROXIES=unix
docker compose -f compose.yaml -f compose.unix.yaml up -d --build
```

Use `unix//run/lunaris/lunaris.sock` in the [Caddyfile](#reverse-proxy-with-caddy). If Caddy also runs in a container, mount the same directory there read-only and give Caddy access to its numeric group. Set `LUNARIS_TRUSTED_PROXIES=unix` only when all clients with socket access are trusted proxies. For TCP, the peer inside a container may be a bridge address. Trust a subnet only if every container that can connect from it is a trusted proxy.

### Published container images

After a branch push passes verification, the [container workflow](../.github/workflows/container.yml) publishes a Linux amd64/arm64 image. Replace `build: .` with `image: ghcr.io/<owner>/<repository>:latest` using the lowercase repository path. Only `main` updates `latest`. Pin a build with its full commit SHA. Branch and seven-character SHA tags are also available.

Keep the mounts and UID/GID settings. Sign in to GHCR if the package is private. Run `docker compose pull lunaris` followed by `docker compose up -d lunaris`.

## Health and storage checks

Run one server per local SQLite data directory. Leave `lunaris.lock` in place. The operating system releases its lock when the process exits.

Use [`/healthz` for liveness and `/readyz` for readiness](API.md#health-probes). Readiness can return 503 during storage moves or reconfiguration. The image runs `/lunaris healthcheck`. Outside Docker, run `./lunaris healthcheck` with the same listener settings. This checks readiness without testing a file write.

Lunaris writes a hidden `.lunaris-volume` marker to each shared or private storage root and stores its identity in SQLite. Keep it with the drive, including a drive that holds Private files after detaching its shared volume. If the marker disappears or changes, restore the original mount and marker, then choose **Reconnect** or restart. A new directory at the same path cannot substitute for a previously connected drive.

Before upgrading an unmarked installation, check that **every drive is mounted**. Lunaris can automatically enroll nonempty legacy directories and cannot distinguish an unrelated nonempty directory on that first boot. Inspect an empty legacy drive before explicitly reconnecting it. The server needs write access to create the marker. For an additional read-only drive, provision a unique marker containing exactly 48 random hexadecimal characters without a trailing newline before connecting it.

## Backup and restore

You can exclude `thumbnails/` under the data directory from backups. It contains private, regenerable previews and may include images from files that have since been removed. Keep it private if you copy it.

1. Pause transfers and stop external writers. Let any interrupted operations finish recovery, then shut down Lunaris. Keep the original drives mounted at their configured paths.
2. With the same service account, paths and environment, run `./lunaris prepare-backup`. With Compose, run `docker compose stop lunaris` followed by `docker compose run --rm --no-deps lunaris prepare-backup`. Wait for success. The command records verification data in SQLite. It does **not** copy files.
3. While still stopped, back up the complete data directory, configuration and every volume together. Include dotfiles, private homes, retained history, staging files and drive markers. Preserve permissions, hard links and timestamps. After taking the copy, restart the source normally.
4. To restore, stop Lunaris and restore the complete set at the same absolute paths. Start normally. The first boot verifies the prepared content before updating identities for direct shares, public links, retained files and scheduled expirations. A mismatch stops startup and leaves the manifest available for another attempt. Restore the matching files and retry. Check readiness, download a shared file and test restoring an item from Trash.

Preparation and the next startup read the full contents of the affected files and trees. Unsupported entries such as symlinks in those trees can prevent preparation. Missing or already changed targets are skipped during preparation. This procedure cannot repair links that had already lost their original identities. Keep a complete pre-upgrade backup for rollback.

For virtualized mounts that renumber files between runs, set `LUNARIS_PORTABLE_IDENTITIES=1` **before** the first such restart. This prepares the same manifest during graceful shutdown. Allow enough shutdown time for hashing, check the log for failures and skip the manual preparation step when the manifest is already prepared. Forced termination cannot prepare a manifest. Leave external writers paused until verification completes.

## Upgrading an existing installation

[Back up the installation](#backup-and-restore) and mount every drive at its configured path. Keep the original SQLite directory. An empty one starts a separate installation.

Lunaris reads runtime settings from SQLite. If an older database lacks these settings, complete setup once with the new token. Existing accounts, volumes, grants, IDs and uploads remain. Setup clears sessions. Keep the enabled local administrator’s password and re-enter provider, appearance and session settings. The server ignores the old YAML file.

## Deployment and limits

- Serve disjoint directories on filesystems with hard links and atomic rename. Avoid nested mounts, external hard links to private data and other writers that can change the directory structure. Rooted filesystem operations cannot isolate existing bind mounts or aliases.
- Directory deletion removes the entire subtree, including hidden entries. A failed batch can leave earlier changes in place. See [background jobs](BROWSER.md#background-jobs) and [retention](DRIVES.md#trash-and-versions).
- Moves within a drive preserve IDs through Lunaris. An external rename can get a new ID. A replacement at the same path can inherit the old ID. External edits can also affect paging and [indexed searches](DRIVES.md#how-the-index-works).
- The [upload protocol](API.md#upload-protocol) allows up to 8 TiB per file and 262,144 chunks. Storage, client and proxy limits can be lower.
- Pause long transfers before planned restarts. On SIGINT or SIGTERM the server allows up to eight seconds for HTTP requests to finish. Allow additional time for portable identity verification data when enabled.
