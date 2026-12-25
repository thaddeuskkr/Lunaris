# Lunaris HTTP API v1

All paths below are relative to `/api/v1`. Use the server origin, a cookie jar and UTF-8 JSON. Include `X-Lunaris: 1` on every POST, PUT and DELETE. Chunk, icon and wallpaper PUTs send raw bytes. Browser mutations must come from the configured origin. There is no cross-origin API. Only the dedicated public share endpoints accept a sharing token. A future native client can use the same identifiers, access checks and transfer manifests. Native OIDC handoff and Files provider change tracking are future work.

Successful commands normally return HTTP 200 with JSON `true` or an object. Errors before streaming have an `error` string. Expect 400 for malformed input, 401 for expired sessions or invalid credentials, 403 for denied operations, 404 for missing or private resources, 409 for conflicts, 413 for insufficient quota, 422 for bad chunks and 429 for throttling. Use HTTP status for control flow. Ordinary request bodies are limited to 1 MiB and manifests to 18 MiB.

## First-time setup

When GET /me returns `setup: true`, sign-in is unavailable. The public response includes `callback`, `hasAdmin` and `hasVolumes` for setup. The one-time token is printed only on the server. POST /setup accepts the following body.

```json
{
  "token": "one-time token from server log",
  "username": "admin",
  "password": "your new administrator password",
  "volumes": [{ "name": "Shared storage", "path": "./storage" }]
}
```

At least one volume is required unless the database already contains volumes. Pass an optional `oidc` object using the fields under Runtime settings. For OIDC-only mode set Only to true, supply an administrator group and omit the local credentials. A successful call commits setup once, invalidates the token and returns true. Sign in separately. Further setup attempts return 409. If validation of a specific volume fails, the error carries its zero-based index in the `X-Lunaris-Failed-Index` response header. Setup remains uncommitted.

## Authentication

| Method and path                             | Request and result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /me                                     | Public bootstrap. Returns `user` with ID, Name, Username, Email, Picture, Admin, OIDC, plus `setup`, `revision`, `oidc`, `providerName`, `only`, `redirect`, `appearance`. Empty ID means signed out. Authenticated responses include `preferences`, the ZIP download filename `archiveName` and effective `storageLimit` in bytes. Each entry in `volumes` has ID, Name, Rights, Personal and Quota. The personal volume has full rights for its owner and shows the account limit as Quota. Shared volumes report their independent quotas. |
| POST /login                                 | Send `{"name":"admin","password":"…"}`. Retain the HttpOnly lunaris cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET /oidc                                   | Browser redirect to the configured issuer. Keep the short-lived flow cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET /oidc/callback                          | Code and state are supplied by the provider. Consumes state and redirects to the local link destination or /.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST /logout                                | Revokes this session and expires the cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET /sessions                               | List own session id, agent, expires (Unix seconds), current (0/1). IDs cannot be used as cookies.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| DELETE /sessions/{id}                       | Revoke an owned session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST /password                              | Local accounts send current and password. Other sessions are revoked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET /icon, GET /favicon, GET /provider-icon | Configured public PNG images. Missing images return 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET /wallpaper                              | Configured public image, if enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

For OIDC accounts, `user.Name` is the display name. The fallback order is `preferred_name`, `name`, combined `given_name` and `family_name`, `nickname`, `preferred_username`, `email`, then subject. `Username`, `Email` and `Picture` contain the preferred username, email and profile image URL when available, or empty strings. The profile refreshes on sign-in. Only UserInfo for the verified subject can supply missing claims. Use HTTPS for pictures. HTTP is accepted only on the same loopback origin as a development issuer. Local accounts use their login name for `Name`.

## Personal settings

Signed-in GET /me responses include `preferences` with `theme` and `transfers`. Apply the top-level `appearance` to every account. Only administrators can edit it through the server settings. Each PUT replaces one preference for the authenticated account and returns `true`. There is no user ID or server settings revision in the request.

| Method and path             | JSON body                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PUT /preferences/theme      | A JSON string, `"system"` (default), `"light"` or `"dark"`.                                                                                                                                                                                                              |
| PUT /preferences/transfers  | An object such as the default `{"parallel":2,"chunks":3,"policy":"rename","ttl":0}`. Accepts 1–6 parallel files, 1, 2, 3, 4, 6 or 8 chunks per file, policy `rename`, `replace` or `fail`, and TTL in seconds of 0, 3600, 86400, 604800 or 2592000.                      |

The former PUT /preferences/appearance endpoint returns 404 for signed-in clients. Startup removes saved personal styles. A server wallpaper takes precedence over the server background. Transfer clients include policy and ttl in new upload requests. Existing permissions still apply.

## Files

Paths are slash-separated, relative to the volume root. Use the empty string for the root. No dot segments, empty components, backslashes, control newlines or reserved `.lunaris*` names. Use opaque IDs exactly as returned. Paths can change when entries move.

| Method and path         | Behaviour                                                                                                                                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /files              | Required query `volume`. Optional `path`, recursive substring `q`, `sort=name\|modified\|size\|type`, `desc=1`, `dirs=1`, `cursor`. Returns items, total, cursor and folderID. Pass a nonempty cursor with the same query for the next 200 rows. |
| GET or HEAD /files/{id} | Read one file by ID. Supports Range, ETag and If-Range. Add `?preview` for allowlisted inline media or escaped-by-client plain text.                                                                                                   |
| GET /usage              | Authenticated account storage in bytes, e.g. `{"used":1024,"reserved":512,"limit":4096,"total":4096}`. When limit is zero, total is the capacity of the filesystem holding personal storage. Returns 409 if personal storage is unavailable.          |
| GET /size               | Query volume and path. Returns the logical byte count as a JSON number.                                                                                                                                                                |
| POST /files             | Send volume, op and paths. See operations below.                                                                                                                                                                                       |
| POST /archive           | Send volume and paths. Streams a ZIP with volume-relative entry names.                                                                                                                                                                 |
| POST /archives          | Same input. Returns id for a browser download, valid for two minutes.                                                                                                                                                                  |
| GET /archives/{id}      | Streams a ZIP after owner and permission checks.                                                                                                                                                                                       |

Each listed item has ID, Name, Path, Dir, Size (bytes) and Modified (Unix milliseconds). Ignore Size for directories. With `dirs=1`, a directory includes `HasSubfolders: true` if a visible direct subfolder was found. The field is otherwise omitted. Listing and size require List. Content requires Read. Archives require List and Read.

```json
{
  "volume": "…",
  "op": "move",
  "paths": ["work/paper.txt", "drafts"],
  "to": "archive"
}
```

Use `mkdir` or `create` with the new paths (Write). Use `rename` with one path and a basename in `name`, or `move` with a destination directory in `to` (Write and Delete). Use `copy` with `to` (Read and Write). Use `delete` to remove files or entire directories (Delete). Destination collisions fail. Operations accept 1–5000 paths. When processing a multi-path operation stops on an item, the error response includes `X-Lunaris-Failed-Index`, the zero-based index in `paths`. Earlier items completed and later items were skipped. The failing item may have changed partially. Re-list before retrying. A missing header gives no per-item status.

## Bookmarks and download links

For a non-root listing, `folderID` identifies the current directory. It is empty for a volume root or a directories-only listing. Browser routes are relative to the site origin. Use `/drive/{volumeID}` for a root, `/item/{id}` for an item and `/download/{id}` for a direct download. Local sign-in preserves these routes. GET /oidc accepts a URL-encoded `return` path restricted to these three local routes.

| Authenticated request | Behaviour |
| --- | --- |
| GET /items/{id} | Returns `{volume, item}` with the current path and listing metadata. Requires List, plus Read for a file. |
| GET or HEAD /downloads/{id} | Returns a file attachment with Range support (Read) or a folder ZIP rooted at its basename (List and Read). |

## Public links

The creator needs List, Read and Share. Existing grants retain their original bits. The owner of a personal drive has all five permissions. Every guest operation checks the creator’s current account and permissions, expiry and target identity. A link has its own `permissions` mask, separate from volume grants. Combine **Read = 1** (browse and preview), **Get = 2** (file and ZIP downloads), **Write = 4** (upload new files into folders) and **Delete = 8** (individual files only). Zero and unknown bits are rejected. Write and Delete also require those volume grants at creation, update and use. A file link cannot have Write. An existing link without a mask migrates to Get only.

| Authenticated request | Behaviour |
| --- | --- |
| POST /shares | Send `{"id":"<file or folder ID>","permissions":3,"ttl":604800,"password":""}`. Omitted permissions retain the original Get-only API default. Optional ttl in seconds from 0 to 31536000. Zero or omitted means no expiry. A nonempty password must be 12–72 UTF-8 bytes. Returns `{id,url,expires,permissions}`. Keep the returned URL secret. Only its token digest is stored. |
| GET /shares | Lists the current account’s unexpired links with management id, fid, created and expires (Unix seconds, 0 for no expiry), protected and folder (0 or 1), permissions, and the location and available grant mask when the volume can still be listed. |
| PUT /shares/{id} | Send `{"permissions":4}` to replace the mask on an owned link. Keeps its token, expiry and password. |
| DELETE /shares/{id} | Revoke one owned link and its unlock sessions using the management ID. |

The URL returned on creation opens the public page at `/s/{token}`. These API requests need no account session. Keep tokens out of logs. Use the same origin and mutation headers as for other requests.

| Public request | Behaviour |
| --- | --- |
| GET /public/{token} | Returns `{"locked":true}` when a password is needed. Otherwise returns name, folder (boolean), size in bytes for files, expires and the effective permissions mask. |
| POST /public/{token} | Send `{"password":"…"}`. Success sets a one-hour HttpOnly cookie limited to this link’s API path. Wrong passwords return 403. Rate limits apply. |
| GET /public/{token}/files?path=… | Read. Folder links only. Returns `{items,total,cursor}` for a directory or `{item}` for a file. Uses the same bounded pages, sort, desc and cursor as GET /files. Paths are relative to the share, IDs are empty. |
| GET or HEAD /public/{token}/preview?path=… | Read. Inline media with Range support or the first 256 KiB of a supported text file. Unsupported types return 415. |
| GET or HEAD /public/{token}/download?path=… | Get. Returns a file or the current folder contents as a ZIP. A known path works without Read. |
| PUT /public/{token}/file?name=…&path=… | Write. Send a raw file body with Content-Length and a single filename. The optional directory path requires Read. A conflict keeps both copies. Returns true without revealing existing names. |
| DELETE /public/{token}/file?path=… | Delete. Removes one file. Rejects directories. |

Use an empty path for the shared item itself. File links reject all nonempty paths. Locked operations return 403. Missing, expired or revoked links return 404. Guest upload reservations count toward the creator’s account and volume quota. A guest upload is a single request (up to 8 TiB, two-hour read deadline). Authorization and quota are checked again before publication. Retry interrupted uploads from the start.

## Account storage

The first successful local or OIDC sign-in provisions a private volume named **Private files**. GET /me also provisions it for pre-upgrade sessions. Its ID is stable across renames and sign-ins. Only its owner can use it. Personal volumes are excluded from /admin volume and grant management.

Use `Personal` to group volumes and `ID` to identify them. In GET /me, `Name` is a display label. Shared volumes configured as **My files** or **Private files** appear as **Shared storage** with a numeric suffix if needed to avoid another visible name. GET /admin retains the configured name.

The server counts logical bytes in personal storage plus shared files the user uploaded or copied. Moves retain ownership and replacement transfers it to the uploader. GET /usage reports these bytes in `used`. The separate `reserved` field sums the full sizes of active and publishing uploads for the account across volumes. For a limited account, `total` equals `limit`. Upload admission, resume, publication and file copies check the account limit across volumes and the destination shared volume quota independently. Pending uploads reserve their entire size, including replacements, until publication or cancellation. A limit reduction can also block further chunks. Expect HTTP 413 when space is insufficient. Deleting files and cancelling uploads remain available subject to normal permissions.

## Upload protocol

Lunaris implements its own protocol. Copyparty's [design notes](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/docs/devnotes.md#up2k), [up2k implementation](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/copyparty/up2k.py) and [browser queue](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/copyparty/web/up2k.js) informed the manifest exchange, missing-chunk response and parallel scheduling. There is no wire compatibility. Lunaris uses SHA-256, random upload IDs, per-owner recovery and SQLite acknowledgements.

1. Hash sequential slices of the local file with SHA-256. The web client uses a chunk size of `clamp(ceil(size / (4096 × 1048576)), 2, 32)` MiB. The server accepts 1–32 MiB. The last chunk may be short. A zero-length file has an empty array.
2. POST /uploads to start or find an active upload. Use the original volume, path, size, chunk size and ordered lowercase hex hashes across retries. For explicit recovery add `?resume={id}` to reject a different file. An existing job retains its initial policy, timestamp and expiry.
3. PUT /uploads/{id}/{index} with exactly the corresponding bytes for each zero-based missing index. Send disjoint chunks in parallel. Successful responses are idempotent. Retry bad chunks, retry transient network failures with backoff, and recheck status after uncertainty.
4. POST /uploads/{id}/finish. A successful HTTP response may still report missing chunks. Repeat step 3 until state is done. Use the returned target as the published path. List the parent to obtain its persistent file ID.

Example manifest for the single byte `a` follows.

```json
{
  "volume": "…",
  "path": "work/a.txt",
  "size": 1,
  "mtime": 1700000000123,
  "chunk": 2097152,
  "hashes": [
    "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"
  ],
  "policy": "rename",
  "ttl": 0
}
```

Policies are `rename` (keep both), `fail` or `replace`. Modification times are Unix milliseconds. TTL is a duration in seconds after completion (0–315360000, zero disables expiry). Replace and positive TTL require Delete in addition to Write.

| Method and path             | Result                                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /uploads                | Own active and recent uploads on writable volumes. Includes id, vid, path, target, size, mtime, state, created, finished, ttl and received. Created and finished use seconds. |
| GET /uploads/{id}           | Same status shape as start and finish, with id, missing, state and target.                                                                                                    |
| GET /uploads/{id}/content   | Owner with Read and Write can range-read the acknowledged contiguous prefix while active. A missing first chunk yields 409.                                                   |
| DELETE /uploads/{id}?cancel | Discard an active job. Reject already published jobs.                                                                                                                         |
| DELETE /uploads/{id}        | Cancel an active upload or undo a recent unchanged publication with Delete permission.                                                                                        |

The server verifies each chunk while writing to a private reserved name, syncs bytes before recording the index and scans the full manifest at completion. It resets bad indices. The publication intent includes the target and file stamp. On restart the service reconciles a completed filesystem operation or returns the job to active. The data path streams fixed-size buffers. Metadata is bounded by the manifest limits. Reuse only checks previous completed uploads for this owner and volume, verifies the source again, then copies locally or links when permitted. A content hash alone never authorizes a read.

## Administration

GET /admin returns users, local and synchronized groups, memberships, shared volumes with their directory paths and availability and grants. User and group rows include `storageLimit` and users also include `effectiveLimit` and `username` (the OIDC preferred username when available). GET /admin?pictures=1 also includes an optional `picture` URL on user rows when the photo is hosted at the OIDC issuer’s origin or the signed-in administrator’s own profile photo origin. Omit the referrer when requesting images and fall back to initials if unavailable. Neither response includes the profile email field.

POST /admin/{kind} returns id. Omit id for creation. For updates submit the complete editable fields. Boolean flags default to false.

| Kind   | Fields                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| user   | id, name, password (required on creation), admin, disabled, groups (local group IDs), storageLimit. Provider names, mapped administrator status and provider groups are synchronized on login. |
| group  | id, name, storageLimit. The issuer manages synchronized group names and memberships. Administrators can set their limits.                                                                      |
| volume | id, name, root (directory path), quota (bytes), disabled. To change the path include confirm=true. To detach send id, remove=true and confirm=true.                                            |
| grant  | id (volume ID), principal (user or group ID), rights. List = 1, Read = 2, Write = 4, Delete = 8, Share = 16. Combine by addition. Zero clears a grant.                                                     |
| revoke | id (user ID). Invalidates all their sessions.                                                                                                                                                  |

Set `storageLimit` to a whole number of bytes from 0 through 9007199254740991. Zero explicitly means unlimited, JSON null removes the override and omission preserves the existing setting. User overrides take precedence over group overrides. Of multiple configured groups, the smallest finite limit wins, or unlimited if all overrides are zero. With no overrides the server uses DefaultStorageLimit.

For removal submit id and `remove: true` to user or local group. Removing an OIDC user does not prevent subsequent provisioning. Disable it to block sign-in.

Replacing or detaching a directory clears old file IDs, grants and history. The server never moves or deletes the directory contents. Change requests can return 409 for pending jobs, scheduled expirations or active storage requests. Use the newly returned volume ID after replacement.

## Runtime settings

GET /admin/settings returns `settings`, `callback`, `storageBase`, `personalBase` (the parent directory of `.lunaris-homes`, empty before provisioning) and `hasSecret`. PUT /admin/settings accepts the complete `settings` object, including its current Revision. Both endpoints require administrator access. Preserve the server-generated Appearance.Wallpaper, Appearance.Icon, Appearance.ProviderIcon and Appearance.Favicon values. Successful writes return the updated view. A stale revision returns 409. Reload before editing again.

```json
{
  "Revision": 1,
  "SessionHours": 168,
  "DefaultStorageLimit": 0,
  "Deduplicate": false,
  "Appearance": {
    "AppName": "",
    "TabTitle": "",
    "ShowUploadProgress": true,
    "LoginTitle": "",
    "LoginSubtitle": "",
    "Icon": "",
    "Favicon": "",
    "ProviderIcon": "",
    "Base": "#eef2ff",
    "Accent": "#5955db",
    "Font": "DM Sans",
    "HeadingFont": "Fraunces",
    "Wallpaper": "",
    "Background": "",
    "Blur": 26,
    "Opacity": 82
  },
  "OIDC": {
    "Name": "Pocket ID",
    "Issuer": "https://id.example.com",
    "Client": "lunaris",
    "Secret": "write-only client secret",
    "Only": false,
    "Redirect": false,
    "Claim": "groups",
    "Scopes": ["openid", "profile", "email", "groups"],
    "Admin": ["files-admins"],
    "Allowed": ["files", "files-admins"]
  }
}
```

Omit Secret to retain it for an unchanged issuer and client. To disable OIDC submit an empty OIDC object. Changing only OIDC.Name leaves sessions and pending flows intact. Other provider changes require successful discovery and invalidate affected sessions. SessionHours affects newly issued sessions.

Appearance.Font sets the interface font (default DM Sans). Appearance.HeadingFont sets page titles and the sign-in heading (default Fraunces). Both accept CSS font families up to 128 bytes. Omitting HeadingFont on update preserves the current value.

Public display fields are trimmed, single-line strings. AppName and OIDC.Name allow 48 characters each, TabTitle and LoginTitle allow 80 and LoginSubtitle allows 160. Empty strings restore defaults. Clients should use OpenID Connect for an empty providerName and fall back to the application icon for an empty favicon.

TabTitle supports `{app}`, `{volume}`, `{folder}` and `{path}`. Substitute once, using the volume name for the root folder and a leading slash for the path within the volume. Without a volume, use the app name for templates with location tokens. Appearance.ShowUploadProgress defaults to true and controls the temporary upload status prefix in the uploading browser tab. ProviderIcon is the optional public image URL for the OIDC button.

PUT /admin/icon?revision=N, PUT /admin/provider-icon?revision=N and PUT /admin/favicon?revision=N accept raw PNG files up to 2 MiB and 512 × 512 pixels. The web client converts images before upload. DELETE on any of these paths removes the corresponding image. Both methods require administrator access and return an updated settings view. Use the revisioned asset URLs in `appearance` from GET /me.

PUT /admin/wallpaper?revision=N uploads a raw JPEG, PNG or WebP image up to 8 MiB. DELETE on the same path removes it. Both return the updated administrator settings view. GET /wallpaper is public. Only the generated image URL appears in /me.
