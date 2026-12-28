# Connect via WebDAV or SFTP

Both protocols are off by default. Enable either independently and restart Lunaris. For resumable, chunk-verified transfers and sync over the existing HTTPS API, see [lunarisctl](CLI.md).

## Sign in

1. Go to **Settings → My account → App passwords**. Create a separate password for each client. Select the smallest drive scope, access level and expiry you need.
2. Open **Connect to this server** for the enabled protocols, drive IDs and SSH fingerprint. Each drive is a top-level folder named by its stable ID. Use `/<drive-id>/Photos` for a folder named Photos.
3. Enter the literal username `lunaris` and the generated app password in your client's credential prompt. Use the client's secure credential store. Keep passwords out of URLs, command arguments, logs and shared configuration.

Both protocols recheck app passwords, account status and permissions. Revocation stops new requests, subsequent SFTP reads and pending publication. Browser sessions and account passwords cannot sign in to these protocols. They provide no administrative or public sharing commands.

## WebDAV

Set `LUNARIS_WEBDAV=1`. Use the same origin as the website with `/dav/` appended, for example `https://files.example.com/dav/`. A client may also mount a specific drive at `/dav/<drive-id>/`.

HTTP Basic authentication sends a reusable secret. Use an HTTPS public origin and terminate TLS at your [reverse proxy](../README.md#reverse-proxy-with-caddy). Keep the backend listener private. Preserve the Host, Authorization and Destination headers, forward WebDAV methods and replace any incoming `X-Forwarded-Proto` value with the actual client scheme. Allow streaming request bodies of the desired size.

With [automatic or configured origins](../README.md#public-origins), WebDAV still requires evidence of HTTPS before issuing a Basic challenge. Lunaris accepts a single `X-Forwarded-Proto: https` from loopback, the configured Unix socket, any direct peer matching [`LUNARIS_TRUSTED_PROXIES`](../README.md#trusted-proxies) or the single IP set in `LUNARIS_DAV_PROXY`. The latter grants WebDAV transport trust only. Limit socket access to the proxy and Lunaris. Plain HTTP requires a loopback public origin, loopback Host and loopback TCP peer.

Try this from a terminal. curl prompts for the app password.

```sh
curl --user lunaris --request PROPFIND --header "Depth: 1" https://files.example.com/dav/
```

Available methods are OPTIONS, PROPFIND (Depth 0 or 1), GET, HEAD, PUT, MKCOL, COPY, MOVE and DELETE. File GET supports byte ranges. Prefer conditional PUT with `If-None-Match: *` to create or `If-Match` with the current ETag to replace. PUT needs a complete body. COPY and MOVE require a new name on the same drive. DELETE of a folder includes its contents. Locking, arbitrary property edits and partial PUT are unsupported. Clients requiring DAV locks may mount read-only.

## SFTP

Set `LUNARIS_SFTP_LISTEN=127.0.0.1:2022` for local access. To accept remote clients, bind a specific reachable interface and allow the chosen TCP port through the firewall. In a container, bind inside the container and publish that port only on the desired host interface. SFTP uses its own encrypted SSH connection, separate from the HTTP proxy.

```sh
sftp -P 2022 lunaris@127.0.0.1
```

Compare the SSH Ed25519 fingerprint with **Connect to this server** before accepting it. Keep the private `sftp-ed25519.seed` in the data directory backed up with owner-only permissions. A missing key creates a new identity on startup. Stop and verify unexpected fingerprint changes.

The server provides one SFTP subsystem per connection. It supports listing, reading, creating folders, uploading, appending, renaming, deleting files and removing empty folders. It offers no SSH shell, forwarding, links, ownership or permission changes. Disable options to preserve remote permissions and timestamps. Upload sequentially. Pipelined packets can arrive out of order within an 8 MiB window. Random overwrites, sparse writes and renaming over another item are rejected.

## Transfer behavior and limits

- The mount requires List in addition to the relevant file operation permissions. Reading requires Read, creation requires Write, replacement requires Write and Delete, and moving requires Write and Move. Reopening a file for append also requires Read. Drive rules, quotas, hidden items and restricted folders apply. Mounted writes keep the requested path.
- Files remain private while being written. Lunaris reserves space, checks the received SHA-256 against the staged file, rechecks rights and verifies that the destination has not changed before publication. A disconnect before a clean close discards incomplete work. An interrupted connection after publication can lose the acknowledgment. Check the destination before retrying.
- A mounted listing is limited to 100,000 entries per folder. The server accepts up to 32 SSH connections, 24 simultaneous mounted uploads and six simultaneous directory listings. For larger listings or interrupted transfer recovery use [lunarisctl](CLI.md).
