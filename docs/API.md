# Lunaris HTTP API v1

API paths are relative to `/api/v1` except for the two health probes. Use the server origin, a cookie jar and UTF-8 JSON. Include `X-Lunaris: 1` on every POST, PUT and DELETE. Chunk, icon and wallpaper PUTs send raw bytes. There is no cross-origin API. The web client rejects API redirects. Send one mutation marker and at most one nonempty Authorization header. On mutations, a supplied Origin must exactly match the [public origin](../README.md#public-origins) resolved for that request, even when both domains point to the same server. For mutations, Sec-Fetch-Site may be omitted or set to `same-origin` or `none`. Duplicate authentication cookies with the same name do not establish an identity. Only the dedicated public share endpoints accept a sharing token. The [CLI](CLI.md) uses these identifiers, access checks and transfer manifests. Native OIDC handoff and Files provider change tracking are future work.

OIDC callbacks and new public share URLs use the resolved origin. Sessions and sign-in cookies are host-only and carry `Secure` on HTTPS. A login or sign-in test must return to the same scheme, host and port that started it. Register each exact callback with the provider.

Successful commands normally return HTTP 200 with JSON `true` or an object. JSON errors before streaming have an `error` string. Browser download errors and OIDC test results can return HTML as described below. Expect 400 for malformed input, 401 for expired sessions or invalid credentials, 403 for denied operations, 404 for missing or private resources, 409 for conflicts, 413 for insufficient quota, 422 for bad chunks, 429 for throttling and 507 for insufficient disk space or a filesystem quota. A read-only filesystem returns 403. Use HTTP status for control flow. Ordinary request bodies are limited to 1 MiB and manifests to 18 MiB.

## Health probes

These unauthenticated GET endpoints use absolute paths at the server root. Both return an empty body.

| Path | Response |
| --- | --- |
| `/healthz` | 200 when the HTTP process is responsive. |
| `/readyz` | 200 when SQLite is readable and enabled shared drives and all active private storage locations pass their mount checks. 503 if the check fails or storage is being reconfigured. A fresh installation can serve setup. |

## First-time setup

When GET /me returns `setup: true`, sign-in is unavailable. The public response includes `callback`, `hasAdmin`, `hasVolumes` and `hasHomes` for setup. The one-time token is printed only on the server. POST /setup accepts the following body.

```json
{
  "token": "one-time token from server log",
  "username": "admin",
  "password": "your new administrator password",
  "volumes": [{ "name": "Shared storage", "path": "./storage" }],
  "personalBase": "./storage"
}
```

The initial local administrator password must contain 12–72 UTF-8 bytes. At least one volume is required unless the database already contains volumes. Pass an optional `oidc` object using the fields under Runtime settings. For OIDC-only mode set Only to true, supply an administrator group and omit the local credentials. A successful call commits setup once, invalidates the token and returns true. Sign in separately. Further setup attempts return 409. If validation of a specific volume fails, the error carries its zero-based index in the `X-Lunaris-Failed-Index` response header. Setup remains uncommitted.

Optional `personalBase` selects the parent of `.lunaris-homes`. Omission or an empty string preserves the existing location on upgrade and uses the first volume on fresh setup. A private location error returns `X-Lunaris-Failed-Index: -1`. When `hasHomes` is true, omit this field or leave it empty and change the location after setup.

## Authentication

| Method and path                             | Request and result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /me                                     | Public bootstrap. Returns `user` with ID, Name, Username, Email, Picture, Admin, OIDC, plus `setup`, `revision`, `oidc`, `providerName`, `only`, `redirect`, `appearance`, `uploadRetries` and `uploadConcurrency`. Empty ID means signed out. Authenticated responses include `hasSharedItems`, `preferences`, the ZIP download filename `archiveName` and effective `storageLimit` in bytes. Each entry in `volumes` has ID, Name, Rights, Personal and Quota. The personal volume has full rights for its owner and shows the account limit as Quota. Shared volumes report their independent quotas. |
| POST /login                                 | Send `{"name":"admin","password":"…"}`. Retain the HttpOnly lunaris cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET /oidc                                   | Browser redirect to the configured issuer. Keep the short-lived flow cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET /oidc/callback                          | Code and state are supplied by the provider. Consumes state and redirects to the local link destination or /.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST /logout                                | Revokes this session and expires the cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET /sessions                               | List own session id, agent, expires (Unix seconds), current (0/1). IDs cannot be used as cookies.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| DELETE /sessions/{id}                       | Revoke an owned session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST /password                              | Local accounts send current and password. Lunaris rechecks the session and current password at commit, then revokes other sessions and all app passwords.                                                                                                                                                                                                                                                                                                                                                                                     |
| GET /icon, GET /favicon, GET /provider-icon | Configured public PNG images. Missing images return 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET /dark-icon, GET /dark-provider-icon     | Public dark theme PNG images. Missing images return 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET /wallpaper                              | Configured public image, if enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Public `GET /me` responses include `buildCommit` when the server knows its Git commit. This field contains the full commit SHA in lowercase hexadecimal, or an abbreviated ID if a custom build supplied only that. It is independent of the settings `revision`.

For OIDC accounts, `user.Name` is the display name. The fallback order is `preferred_name`, `name`, combined `given_name` and `family_name`, `nickname`, `preferred_username`, `email`, then subject. `Username`, `Email` and `Picture` contain the preferred username, email and profile image URL when available, or empty strings. The profile refreshes on sign-in. Only UserInfo for the verified subject can supply missing claims. Use HTTPS for pictures. HTTP is accepted only on the same loopback origin as a development issuer. Local accounts use their login name for `Name` and the optional administrator-assigned address for `Email`.

### App passwords

Use a signed-in browser session to manage your own credentials. `GET /devices` returns id, label, created, expires, lastused (Unix seconds), volume and readonly. `POST /devices` accepts `{label,volume,readonly,ttl}`. The label is 1–80 characters. Use a drive ID or an empty string for all drives. TTL is 0 for no expiry or up to 31,536,000 seconds. Save the password from `{id,password,expires}` immediately. It is shown once. `DELETE /devices/{id}` revokes it.

Send `Authorization: Bearer <app password>` over HTTPS with the usual mutation header. Credentials grant at most the account's current file rights without Share. Read-only credentials are restricted to List and Read. The server checks app passwords against an explicit list of method and route pairs. It includes GET /me, /index, /size, /usage, file listing and mutations, read-only file details and previews, upload operations, archives and conditional pruning. HEAD uses the corresponding GET permission. Administrative, account, sharing and credential operations require an interactive session. See [WebDAV and SFTP](PROTOCOLS.md) for mount authentication.

With WebDAV enabled, the signed-in `GET /me` response includes `protocols.webdav` set to `/`. Each listable drive in `volumes` includes its URL-escaped `WebDAVPath`, for example `/Private%20files/`. Resolve either path against the site origin. Use the supplied path because a drive name may need disambiguation. The stable `/<drive-id>/` address also works across renames.

With SFTP enabled, `GET /me` includes `protocols.sftp` and `protocols.fingerprint`. Each listable drive includes `SFTPPath`, the literal path with spaces and Unicode preserved, for example `/Private files/`. SFTP accepts both the named path and `/<drive-id>/`.

### Test a draft OIDC configuration

Use the `OIDC` object under Runtime settings. The two entry points use the normal mutation headers.

| Request | Authorization and body |
| --- | --- |
| POST /setup/oidc-test | Before installation, send `{token, OIDC}` with the valid setup token. Retain the `setup_test` cookie. Testing leaves the setup token valid. |
| POST /admin/oidc-test | An administrator sends `{Revision, OIDC}` with the current settings revision. An unchanged issuer and client can reuse the saved secret. |

Both return `{url}`. Open the URL in a new tab in the same browser and complete provider sign-in using the registered callback at `/api/v1/oidc/callback`. The server keeps each test in memory for up to ten minutes. The state is bound to the initiating browser and origin and can be used once. A stale revision can return 409. At most 32 tests can be pending at once. Further starts return 429.

The callback shows an HTML result with matching allowed and administrator groups and the projected outcome for that identity (disabled, denied, standard or administrator). The test leaves accounts, memberships, sessions, normal login flows and settings unchanged.

## Personal settings

Signed-in GET /me responses include `preferences` with `theme`, `transfers`, `watermark` and `browsing`. Apply the top-level `appearance` to every account. Only administrators can edit it through the server settings. Each PUT replaces one preference for the authenticated account and returns `true`. There is no user ID or server settings revision in the request.

| Method and path             | JSON body                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PUT /preferences/theme      | A JSON string, `"system"` (default), `"light"` or `"dark"`.                                                                                                                                                                                                              |
| PUT /preferences/browsing   | An object with optional [account defaults](#browsing-defaults). Omitted fields inherit. Send `{}` to reset. |
| PUT /preferences/transfers  | An object such as the default `{"parallel":4,"chunks":3,"policy":"skip","ttl":0,"uploadLimit":0,"downloadLimit":0}`. Accepts 1–6 parallel files, 1, 2, 3, 4, 6 or 8 chunks per file within the server maximums, policy `ask`, `skip`, `rename`, `newer`, `different`, `replace` or `fail`, and TTL in seconds of 0, 3600, 86400, 604800 or 2592000.                      |
| PATCH /preferences/transfers | Send only edited fields, e.g. `{"policy":"rename"}`. Omitted fields keep their stored values or inherited defaults. Explicit file and chunk counts must satisfy current caps. Returns `true`. |

The former PUT /preferences/appearance endpoint returns 404 for signed-in clients. Startup removes saved personal styles. Use the server wallpaper when set and WallpaperHidden is false. Otherwise use Background or the bundled illustration. Transfer clients include policy and ttl in new upload requests. Resolve the interactive preference `ask` into a concrete policy before starting the upload. Existing permissions still apply.

Bandwidth settings are integer KiB/s from 32 to 1,048,576 per direction. Zero or omitted means unlimited. Saving changes affects running HTTP file, archive and upload chunk streams across the account. This personal budget excludes public guests, previews, media streams and mounted protocols. Separate administrator caps also cover those transfers. `GET /me` reports these caps as `bandwidth: {upload,download}` in KiB/s. The lower nonzero limit applies to personal transfers.

`GET /transfers/stats` returns account totals for today and the preceding 29 UTC dates. Fields are `sent` (upload request bytes consumed, including retries), `received` (download response bytes written), `verified` (logical bytes published after verification), `reused` (published bytes minus accepted chunk bytes per job, floored at zero), `sendMS` and `receiveMS` (summed request durations). Concurrent streams contribute separately. Successful chunk PUTs record usage with the chunk acknowledgement. Their duration ends just before that transaction commits. Failed attempts still count bytes consumed. An identical file skipped before creation does not count as a verified upload.

## Files

Paths are slash-separated, relative to the volume root. Use the empty string for the root. No dot segments, empty components, backslashes, control newlines or reserved `.lunaris*` names. Use opaque IDs exactly as returned. Paths can change when entries move.

An active [WebDAV file lock](PROTOCOLS.md#file-locks) blocks replacement, editing, renaming, moving and deleting the file, including moves and deletions of ancestor folders. Conflicting requests return `423 Locked` even for the same account. Only WebDAV accepts a lock token. Reads and copies to unused names remain available. Jobs check locks again at execution. If a replacement upload is locked at finish, its staged data remains available for retry after unlock, subject to normal upload cleanup. Automatic expiry waits for a later sweep.

`GET /files` marks locked files with `WebDAVLocked: true` and `WebDAVLockExpires` (Unix milliseconds). Send each visible file's `WebDAVLocked` value (default `false`) in `POST /files/changes` to detect lock changes without a content change. Text responses use `webdavLocked` and `webdavLockExpires` and disable editing. Conflict reviews use `webdavLocked: true` and `replace: false`. Refresh these hints when a request returns 423.

`GET /files/{id}/lock` requires List and Read on a regular file. It returns `{"expires": 0}` when unlocked or the current absolute expiry in Unix milliseconds. A signed-in viewer with permission to change a shared file can query `/browser/lock?path=...` under its direct share or public link. Guests with both preview and delete access can use `GET /public/{token}/lock?path=...` with a share-relative path. The deadline can change on refresh without any file change. It survives server restarts. The web API never returns a lock token or owner.

| Method and path         | Behaviour                                                                                                                                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /files              | Required query `volume`. Optional `path`, recursive substring `q`, `sort=name\|modified\|captured\|size\|type`, `desc=1`, `dirs=1`, `cursor`. Returns items, total, cursor and folderID. Pass a nonempty cursor with the same query for the next 200 rows. |
| GET /description | Query `volume` and `path`. Returns the first readable [folder description](TEXT.md#markdown-and-folder-descriptions) with its `item` metadata, `name`, `text` and `truncated`, or `{}`. Requires List and Read. |
| GET or HEAD /files/{id} | Read one file by ID. Supports Range, ETag and If-Range. Add `?preview` for allowlisted inline media or escaped-by-client plain text.                                                                                                   |
| GET /files/{id}/stream | [Media conversion](MEDIA.md#http-api) produces progressive MP4 or MP3. Set `audio=1` for audio only. MP3 output accepts a starting offset in milliseconds (`startMs`). Converted streams do not support Range. |
| GET /usage              | Account bytes, e.g. `{"used":1024,"privateUsed":768,"reserved":512,"limit":4096,"total":4096}`. `privateUsed` counts only **Private files**, including private Trash and previous versions. `used` and `reserved` remain account-wide. For capped accounts, `total` equals `limit`. Otherwise `total` and `available` measure the **Private files** disk. Returns 409 if personal storage is unavailable. |
| GET /size               | Query volume and path. Returns the logical byte count as a JSON number.                                                                                                                                                                |
| POST /files             | Send volume, op and paths. See operations below.                                                                                                                                                                                       |
| POST /archive           | Send volume and paths. Streams a ZIP by default. Optional format accepts zip, tar, tar.gz or tar.xz.                                                                                                                                                                 |
| POST /archives          | Same input. Returns id for a browser download, valid for two minutes.                                                                                                                                                                  |
| GET /archives/{id}      | Streams the selected archive after owner and permission checks.                                                                                                                                                                                       |

Each listed item has ID, Name, Path, Dir, Size (bytes), Modified (Unix milliseconds) and effective Rights. The page includes folder `rights`. Items can include `Favourite` and a `Duplicate` group. Use `hidden=0` to hide dotfiles. A drive can enforce this independently. For directories, `Size` is filesystem metadata. Use the optional `FolderSize` for the logical byte count of accessible contents. A missing value means the total is unknown. Zero is a measured total. With `dirs=1`, a directory includes `HasSubfolders: true` if a visible direct subfolder was found. The field is otherwise omitted. Listing and size require List. Content requires Read. Archives require List and Read.

```json
{
  "volume": "…",
  "op": "move",
  "paths": ["work/paper.txt", "drafts"],
  "to": "archive"
}
```

Use `mkdir` or `create` with the new paths (Write). Use `rename` with one path and a basename in `name`, or `move` with a destination directory in `to` (Write and Move). Use `copy` with `to` (Read and Write). Use `delete` to remove files or entire directories (Delete). Destination collisions fail without explicit conflict decisions. Operations accept 1–5000 paths. When processing a multi-path operation stops on an item, the error response includes `X-Lunaris-Failed-Index`, the zero-based index in `paths`. Earlier items completed and later items were skipped. The failing item may have changed partially. Re-list before retrying. A missing header gives no per-item status.

For cross-drive copy and move add `toVolume`. See [cross-drive permissions and preview/apply batch rename](ORGANIZING.md), [version-checked DELETE via POST /prune](CLI.md), [media and playlists](MEDIA.md), [text reads, editing and folder descriptions](TEXT.md) and [archive downloads](EXPORT.md).

Folder covers have been removed. The former `PUT /files/{id}/cover` endpoint is unavailable. Folder thumbnail requests with `optional=1` return 204. File thumbnails are unchanged.

### Watching a folder and measuring its contents

Pass `watch=1` to a normal `GET /files` listing for an opaque directory `revision`. Send `POST /files/changes` with `volume`, `path`, `revision` and an optional `visible` array of up to 128 direct children with `Path`, `Modified`, `Size` and `Dir` from the listing. Include `FolderSize` for each displayed total. Set `watchSizes: true` to detect newly available totals as well as changes and invalidations. Omit `FolderSize` when the total is unknown. Requires List. A true `changed` in the response means reload the folder. Directory changes and in-place edits to the supplied entries are checked. This endpoint does not enumerate the drive.

`GET /size` checks List and returns the logical size of accessible contents. Add `details=1` for a folder to receive `{bytes,files,folders,measured}` with the measurement time in Unix seconds. Measurements persist in SQLite without a time limit. Add `refresh=1` to recalculate immediately. Quota enforcement uses separate measurements.

The background index calculates recursive totals for every folder during its regular drive scan. Listings, search, saved items and `GET /size` use those totals with the caller’s current List permissions, including user and group restrictions and enforced hidden-file rules. The optional `hidden=0` listing filter does not change totals. If the index cannot account for a new restriction, the listing omits `FolderSize` until a compatible measurement is available.

For signed-in listings and searches, `sort=size` keeps folders before files. Folders sort by the caller’s visible `FolderSize`, with unknown totals after measured folders in either direction. Empty folders sort as zero bytes. Files sort by `Size`. Name and path break ties. Cursors use the same ordering. Directory-only requests (`dirs=1`) omit totals.

Writes through Lunaris invalidate the affected folders and their ancestors. The inventory checks for deeper external edits at startup and about every five minutes. A listing never walks a folder to fill in a missing size. `GET /size` can measure it immediately for the current account. Change detection still uses the filesystem `Size`.

### Planning changes and undo

For a same-drive move, set `newFolder:true` and use the new folder’s full relative path as `to` in both requests. Its parent must exist. The destination must be unused, and the selection cannot contain colliding names or both an ancestor and descendant. Current Move and Write rights are checked before creation. A later failure can still leave earlier items moved.

- `POST /files/plan` takes the same operation as `POST /files`. The response contains `warnings`, `proof` and `conflicts` in input order. A conflict has a zero-based `index`, `incoming` and `existing` objects with `dir`, `size` and `modified` in Unix milliseconds, a `pending` flag for conflicts inside the selection and a `replace` capability. Warnings include possible sharing changes. They do not grant access.
- Send the same operation to `POST /files` with the returned `proof` and one `decisions` entry per conflict. Values are `keep` (choose a new name), `skip`, or `replace` where permitted. The server rechecks the plan under the mutation lock. Refresh and review again on 409. A reviewed operation returns `{completed,skipped,target}` with counts and a single destination path when applicable.
- A successful move, rename, batch rename or retained delete may include `X-Lunaris-Undo`. Send `POST /undo/{id}` with that value within five minutes. Returns `{count}`. Interactive clients can use `POST /undo/{id}?background=1` to queue a cross-drive reversal. It returns `{job,count}` with the job ID for cross-drive moves and `{count}` for immediate reversals. Accepting the queued job consumes the token. Retry the job itself if it fails. Reversal is account-bound, single-use and checks current permissions and identities. Replacements and permanent deletes do not issue an undo token. Refresh listings after partial errors.
- `GET /files` supports the case-insensitive basename `prefix` filter with `dirs=1` for folder completion. A normal folder response includes `folderID` where available.

### Inspect and extract archives

`GET /files/{id}/entries` requires List and Read. Returns `{version,writable,shared,entries}`. Each entry has its full relative `path`, `dir` flag and expanded `size`. An empty archive can return null entries. Group by path prefix to present implicit directories.

`POST /files/{id}/extract` accepts `{"version":"…","name":"Restored","entries":[0,4],"shared":false}`. Use zero-based indices from the manifest. Include each desired descendant explicitly. The server creates necessary parents. Confirm exposure through direct shares or public folder links with `shared:true` after review. The destination must be a new sibling folder with List and Write access. Returns `{path,files,bytes}`. See [archive limits](EXPORT.md#browse-and-extract).

### Server jobs

Use an interactive account session. The web client queues copies, moves, deletions, extractions and prepared archives. Simple file creation and rename stay synchronous. Existing clients can still call the synchronous file and extraction endpoints.

- `POST /jobs` accepts `{"operation":{"op":"archive","volume":"…","paths":["album"],"format":"zip"}}`. For copy, move and delete, send the operation reviewed by `POST /files/plan` inside `operation`, including `proof` and the ordered conflict `decisions`. Same-drive moves support `newFolder`. For extraction send `{"file":"<id>","extract":{"version":"…","name":"Selection","entries":[0],"shared":false}}`. The version and entry numbers come from the archive inspection route. The response is `{id}` once queued. New submissions and retries return 429 at 16 queued or running jobs per account.
- `POST /history/jobs` queues retained copies on the same scheduler. Jobs have kind `restore` or `purge` and running phase `restoring` or `purging`. Use `done / total` for progress in copies. Only the owner sees `historyVolume` and the drive label. Up to 32 regular files can use a small-job slot. Folders and larger batches use bulk slots.
- `GET /jobs` returns up to 100 recent rows. Each has `id,kind,label,state,created,updated,done,total,bytes,error`. Timestamps are Unix seconds. A queued job progresses to running then done, failed or cancelled. Counts refer to selected paths for mutations, one output for an archive or extraction. The `done` count includes confirmed skips. The owner can also receive `skipped`, a single output `target` and an unexpired `undo` token for eligible changes. For a failed multi-item copy, move or delete, `stoppedAt` is the first selected path without confirmed completion. Otherwise it is null. Check for partial changes before retrying.
- Queued jobs report `waiting` as `path` for a conflicting location or `capacity` for a slot. Running jobs report `phase` (`preparing`, `snapshot`, `checking`, `copying`, `verifying`, `extracting`, `archiving` or `finalizing`). Use `processed / work` when `work` is positive and show indeterminate progress otherwise. Only `state="done"` confirms success. The average `rate` is processed bytes per second. An atomic rename adds zero copied bytes. A staged move counts one copy and two verification reads, so `work` is three times the staged size. A mixed batch can reduce its work estimate as items are renamed. The `verified` field covers both reads. During single-file verification, `verifying` identifies the current read as `original` or `copy`. The `bytes` counter reflects logical bytes copied, extracted or written to the prepared archive during this attempt. For a resumed copy or move, `checking` verifies staged data. The optional `reused` count is the subset of `bytes` verified in place. Do not add it to `processed`.
- With `GET /jobs?admin=1`, administrators see cross-account status and owner names. Failed file jobs include a safe `failure` summary and recovery advice. File job labels, `target`, `undo`, `stoppedAt` and raw errors are omitted. Only the administrator view includes [private storage moves](#private-storage-locations).
- `POST /jobs/{id}` accepts `{"action":"cancel"}`, `retry` or `dismiss`. Administrators may also cancel another user's job. Retry resumes after completed items and rechecks source identity, conflicts and sharing. Cancelling stops at a safe boundary. It cannot undo published changes. Accepted cancellations survive a restart. Ordinary finished jobs expire after seven days.
- `GET /jobs/{id}/archive` supports HEAD, Range, If-Range and ETag on a completed prepared archive for its owner. Each request revalidates listed content and current access to every entry. Files expire after 24 hours. See [prepared archive storage](EXPORT.md#prepared-archives).

Lunaris runs up to three file jobs server-wide, including at most two bulk jobs. Small operations have at most 32 selected items and an estimated copy cost of at most 16 MiB. The estimate includes replacements and linked files. Deleting one folder can also qualify when a check of its first entry confirms it is empty. Other directory jobs, extraction, prepared archives and cross-drive reversals use bulk slots. The browser upload queue and administrator storage migrations have separate limits.

Jobs reserve their source and destination paths. Overlapping paths on a drive, including ancestor and descendant pairs, run in submission order. An unrelated job may start ahead of a waiting one. A synchronous writer can receive 409 for a path in use. Copies and extraction reserve logical bytes and file counts before staging. A staged move reserves net quota growth while the filesystem needs room for the staged bytes. Workers check current access, sharing and conflicts before publication. If the selection or destination changed, review it again.

After restart, interrupted jobs with a safe checkpoint return to `queued` under the same ID and keep their place ahead of later conflicting jobs. Copy, move and delete checkpoint each selected path, including confirmed skips and eligible Undo steps. Extraction and prepared archives start again from zero bytes. A crash during publication can leave an uncertain result, for example a destination copy with its source still present. That job reports `failed` for review, as do interrupted file mutations from older versions without checkpoints. Previously failed or cancelled jobs require explicit retry. Private storage moves have separate recovery rules.

Server copies and staged cross-drive moves retain their hidden staging data and quota reservation through shutdown. Recovery rechecks the job, selected path, source identity and change time, destination, permissions, limits and staging identity. For files of at least 8 MiB, Lunaris saves SHA-256 digests of 8 MiB blocks in SQLite after syncing each 64 MiB group or final partial group. It reads and verifies the saved blocks on the destination. It compares unrecorded data directly with the source, including incomplete blocks and smaller files. Missing or damaged ranges are rewritten from the source. The full move verification still runs before publication and source deletion. Cancelling or failing the job releases the reservation and discards its eligible staging data.

### Browsing defaults

Signed-in `GET /me` responses include `browsing` with the instance defaults from `settings.Browsing` in [runtime settings](#runtime-settings). A volume’s optional `Browsing` object contains the current resolved drive defaults before account preferences. On the viewer’s own private volume, optional `OwnerBrowsing` contains only the explicit Private files overrides. For each setting, start with the volume’s `Browsing` or the instance defaults, apply `preferences.browsing`, then apply `OwnerBrowsing` where present. Apply saved folder choices last. Direct share metadata omits `OwnerBrowsing`.

In [drive rules](#drive-rules-and-recovery) and `/admin/private-rules`, `Browsing` stores only the individual overrides. For example, `"Browsing":{"Sort":"modified"}` changes the sort field while following future changes to direction, paired RAW visibility, filters and layout. Omit a field to inherit it. Use `false`, zero columns or an empty filter string for explicit overrides. Send `Browsing:null` to reset all browsing overrides in that rules object. PUT still replaces the full rules draft with its revision. Older complete browsing objects keep all their explicit values.

| Field | Accepted values |
| --- | --- |
| `Sort` | `name`, `modified`, `captured`, `size` or `type` |
| `Desc`, `HideRaw` | Booleans, initially false |
| `Flag` | Empty, `pick`, `reject` or `unflagged` |
| `Colour` | Empty, `red`, `yellow`, `green`, `blue` or `purple` |
| `Tag` | Empty or a case-insensitive substring of a custom or embedded tag, up to 80 characters |
| `Extensions` | Empty or up to 50 comma-separated file extensions, case-insensitive with an optional leading dot |

The viewer’s `preferences.browsing` accepts the same independent settings. For example, `PUT /preferences/browsing` with `{"HideRaw":true,"ShowHidden":false,"Extensions":"jpg,nef"}` inherits the drive's sort, flag, colour and tag settings. The legacy `Filters` object still replaces all four filters together. `Filters:{}` clears all filters. A request mixing `Filters` with top-level filter fields returns 400.

Account and drive overrides also accept these optional display fields.

| Field | Accepted values |
| --- | --- |
| `ShowHidden`, `ShowDescriptions`, `Grid` | Booleans. Description fetching and layout are client choices. |
| `Columns` | Integer 0–7, sum of date (1), size (2) and type (4) |
| `Density` | Integer 75–200, thumbnail size in percent |

Use `defaults=1` on `GET /files` or `GET /direct-shares/{id}/browser/list` for folders to opt in. Explicit request choices take priority. For the owner, Private files overrides precede account preferences. For recipients, their own account preferences precede the owner’s Private files overrides. Both fall back to the administrator’s private defaults, then instance defaults. The owner’s account preferences never apply to the recipient. On shared volumes the viewer’s account preferences precede volume overrides, then instance defaults.

Explicit `sort` replaces the default order and uses ascending order unless `desc=1`. Use `desc=0` or `hideRaw=0` to turn off the corresponding default. Use `hidden=0|1` to override `ShowHidden` within drive restrictions. Folder filters apply together before counting and paging, retain subfolders and only match files in the current folder. Marking filters use the caller’s visible markings and require Read to take effect. Colour and tag filters match all file types. Flag filters, including `unflagged`, match only photos. Searches use their own filters. Keep the same options across pages.

Ordinary requests without `defaults=1`, directory-only listings and public links retain their existing behaviour. A client can clear the folder filters by omitting `defaults` and sending its current `sort`, `desc`, `hidden` and `hideRaw` explicitly.

### Photo review

`GET /files/{id}/thumbnail?small=1` requires List and Read. It returns a JPEG up to 128 pixels on the long side for images and can use a camera's embedded thumbnail. Other media keep the default thumbnail size. For RAW files, `large=1` can return a cached [sensor-derived JPEG](MEDIA.md#raw-previews) when the file has no embedded image. See [thumbnail options](MEDIA.md#http-api) for the default and large variants.

`GET /files/{id}/histogram` requires List and Read. The response has 256-bin `Luma`, `Red`, `Green` and `Blue` arrays, the number of contributing `Pixels`, and `Preview` indicating a rendered preview. Fully transparent pixels are excluded. A missing decoder or unsuitable image can return 415. Request each member of a comparison independently.

`GET /files` accepts `sort=captured` and `hideRaw=1`. Sorting uses indexed capture timestamps, then filename and path. Folders stay first and missing dates sort last in either direction. A readable partner can supply a missing timestamp. Pairing requires exactly one accessible RAW and one JPEG with the same case-folded stem in the same folder. Hiding removes only the RAW half before totals and cursors. Keep these options constant when paging.

Signed-in listings, favourites and `GET /items/{id}` return markings for readable files. Images use `Photo` and other files use `Marks`. Folders have neither. Both objects contain `Colour`, optional custom `Tags`, visibility booleans `SharedFlags` and `SharedTags`, and permissions `CanColour` and `CanTag`. The `SharedFlags` setting covers colour labels for all files and flags for photos.

Only images support `Flag` and optional `Embedded` keywords. On other files `Flag` is empty and `CanFlag` is false. Optional `Photo.Pair` is a file item with its own ID, path, size and rights. It has no nested photo information. Use the normal content or thumbnail route with either ID. `Captured` is an optional timestamp on the item. The [media guide](MEDIA.md#review-photos) lists extensions, pairing and import limits.

For a signed-in user with List and Read, add `photoSelect=options` to a `GET /files` listing to get counts across all pages. The response contains `flags`, `colours` and `tags` maps from marking to file count, plus `moreTags`. The `flags` map is empty when no readable photos match the listing. All file types contribute to `colours` and `tags`. Missing keys have zero matches. Tags include custom and embedded tags and count once per file. The response suggests up to 200 distinct tag names. If `moreTags` is true, clients can still select any other tag by name.

To select all items, follow the original listing cursors without `photoSelect`. To select matching files, use `photoSelect=flag` with `value=pick|reject|unflagged`, `photoSelect=colour` with a label colour, or `photoSelect=tag` with a complete, case-insensitive tag name in `value`. These requests return ordinary file pages. Follow `cursor` with the same options until empty. Keep the original listing parameters for both counts and matches. Selection respects the caller's marking visibility, folder filters, search scope and hidden files, including hidden paired RAWs. It does not turn a folder listing into a recursive search. Directory-only requests cannot use `photoSelect`.

Use a signed-in session and `PUT /photos` to change one or more fields. Send 1–500 distinct file IDs on one volume and echo the applicable sharing booleans from `Photo` or `Marks`. Colour and tag edits can include any mix of file types. Including `flag` requires every ID to be an image, even when clearing a flag. A sample request follows.

```json
{
  "volume": "drive-id",
  "ids": ["photo-id"],
  "sharedFlags": false,
  "sharedTags": true,
  "flag": "pick",
  "colour": "green",
  "addTags": ["Portfolio", "Night sky"],
  "removeTags": ["Draft"]
}
```

- `flag` accepts `pick`, `reject` or an empty string. `colour` accepts `red`, `yellow`, `green`, `blue`, `purple` or an empty string. Empty strings clear fields. Omitted fields stay unchanged.
- Supply up to 64 tag changes per request. Removals run before additions. Custom tags are trimmed, case-insensitive, single-line and 1–80 characters each. Store up to 64 per file. Embedded terms are read-only.
- List and Read are required. Shared changes additionally require Write, including on the paired file. A sharing mode mismatch returns 409. Omitted sharing booleans default to false. The operation is atomic and returns an object keyed by affected file ID, including paired IDs. Each value contains the updated marking fields without `Pair`.
- Markings are independent of file operations. Sharing a single file does not publish its partner or any Lunaris markings.

### Search and integrity

`GET /files` also accepts the following filters in the selected folder tree. Search results are paged. Retain the same filters and sort order while using a cursor. Advanced filters use the latest inventory, which can lag filesystem changes.

| Query | Meaning |
| --- | --- |
| `q`, `within`, `exclude` | Name contains, path contains and path excludes respectively. |
| `kind`, `ext` | `file` or `folder` and up to 50 comma-separated extensions. |
| `min`, `max`, `from`, `until` | Inclusive byte limits. Modified timestamps in Unix milliseconds, inclusive start and exclusive end. |
| `flag`, `colour`, `tag` | `pick`, `reject` or `unflagged`, one label colour, and a case-insensitive substring of a custom or embedded tag. Requires List and Read. |
| `tags`, `taken` | Up to 32 space-separated metadata terms, all required, and capture date YYYY-MM-DD. |
| `match`, `duplicates=1`, `integrity=1` | Exact fingerprint, duplicate sets on this drive and suspected integrity changes. |

Metadata and fingerprint filters require List and Read. For `match`, use the browser chunk layout below. Hash the ASCII decimal size, colon, decimal chunk size in bytes, colon and concatenated lowercase hex chunk hashes with SHA-256. Send its 64-digit hex result.

`GET /index?volume=…` requires List. It returns `{scanning,processing,scanned,failed,total,files,hashed,suspect,verify,manage}`. A shared-drive administrator or private drive owner can `POST /index` with `{volume}` for a rescan, optional `check:true` to verify contents and optional `verify` boolean to set weekly verification. Work is asynchronous.

### Drive rules and recovery

- `GET /rules?volume=…` and `PUT /rules?volume=…` are for the administrator of shared storage or the owner of a private drive. PUT the complete current object with `Revision`. The returned object has the new revision. HTTP 409 indicates a stale draft. The fields are `Retention` (0–3650 days), `HideHidden`, `Live`, `SharePhotoFlags`, `SharePhotoTags`, `Organize` (empty, `month` or `day`), `MinSize`, `MaxSize`, `Free`, `MaxFiles`, `HourFiles`, `HourBytes` and `Folders` (up to 128 objects with `Principal`, `Path` and `Rights`). Sizes are bytes. Zero disables a limit. Private drives disallow Live, HideHidden, both marking visibility switches and folder restrictions. The two switches default to false and independently select shared photo flags and file colours or shared custom tags. Changing a switch never copies personal data into the shared set.
- `Deduplication` controls disk reuse for duplicate uploads on both shared and private drives. `automatic` tries a filesystem clone, then a full copy. `hardlink` tries a clone, then a hard link if eligible, then a full copy. `disabled` always copies locally when reusing an upload. Omitted or empty values select `automatic`, including on upgrades. Other values return 400. The response always uses an explicit mode. See [eligibility and external writes](DRIVES.md#upload-deduplication).
- `GET /admin/private-rules` and `PUT /admin/private-rules` read and replace the server’s private drive defaults. Administrator session required. Send the complete private drive rules object with its own `Revision`. A stale revision returns 409. Shared-only settings and `Inherit` are rejected. The settings apply across default and custom private locations and persist independently of both shared volumes and the storage location.
- Private `GET /rules?volume=…` responses include `Defaults` with the administrator’s private rules. Echo it with PUT for a revision check. The server uses its own values for inheritance. The `Inherit` object has boolean fields `Retention`, `Deduplication`, `Organize` and `Limits`. True follows future private defaults. `Limits` covers all six numeric upload limits. Responses show the effective values for these settings. Drives without saved rules inherit all four groups. Omitted flags are false to preserve older saved configurations and explicit zero values.
- The `Browsing` field in drive rules holds an optional [browsing override](#browsing-defaults). Both shared and private drives support it.
- `GET /me` volumes include Retention, HasHistory, RulesRevision, HiddenLocked, Live and the optional Browsing override. For non-admins every matching user or group folder mask intersects the union of grants, including on descendants. See [drive rules](DRIVES.md).
- `POST /rules/preview` lets administrators preview a hypothetical combined drive grant and applicable rules without saving or accessing storage. Send `{rights,hideHidden,folders}` with up to 128 folder rules for one user or group. Each distinct path returns `{path,rights,sources}` in an array, with the intersected mask and zero-based indices of contributing rules. Move and Share still require their prerequisites. This calculation does not authorize access.
- `GET /rules/target?volume=…&path=…` lets administrators check a drive-relative path without creating anything. The result is `{kind}` with `folder`, `file` or `missing`. A rule may target a future folder.
- `GET /history?volume=…` accepts optional exact `path`, path substring `q`, `kind=trash` or `kind=version`, and a `before` cursor. It returns `{items,before}`. Continue while before is non-null, even on a filtered empty page. Items include id, path, kind, size, dir, created and expires (Unix seconds), name, guest, restore and purge. Visibility requires current List and Read plus ownership of the change or administrator access to that drive.
- `POST /history/{id}` with `{"op":"restore"}` also requires Write and returns the actual restored `path`. An occupied file name keeps both copies. Use `{"op":"purge"}` with Delete for permanent removal.
- `GET /favourites` returns drive entries as `{volume,item}` filtered by current List access. Account sessions also receive visible [shared entries](#signed-in-share-browser) as `{item,share:{apiPath,location,locked,download}}`. Shared IDs start with `shared:` and identify one saved entry in one of the viewer’s lists. Paths are relative to the share. For password-protected links only the saved name and item type are shown until you open and unlock the link. A `/public/saved-…` path is private to the account and requires the original link to remain active.
- `PUT /favourites` accepts `{ids,remove}` with 1–500 drive file or folder IDs and a boolean. Removal also accepts shared favourite IDs. Add shared entries through the share browser. Each account may keep up to 500 favourites in total.

Both `POST /history/restore` and `POST /history/purge` take `{"ids":["…","…"]}` with 1–500 unique retained IDs. Send parents before children for restores. For permanent deletion, send only the IDs the user reviewed. The response is an ordered array with `{id,path}` for a restore, `{id,purged:true}` for a purge or `{id,status,error}` for a failure. Each item uses the same permissions and checks as `POST /history/{id}`. Successful changes remain in place if another item fails.

For [server jobs](#server-jobs), use a signed-in browser session and the following endpoints. Selection and submission accept up to 100,000 copies for one drive, with an 8 MiB request limit.

- `POST /history/selection` accepts `{"volume":"…","all":true}` with the same optional `path`, `kind` and `q` filters as the listing, or `{"volume":"…","ids":["…"]}` for explicit IDs. It returns eligible ID arrays `restore` and `purge`, the number of previous versions in `purge` as `versions`, and up to four matching purge records in `sample`. The sample contains `id,path,kind,size,created`. This request changes nothing.
- `POST /history/jobs` accepts `{"volume":"…","op":"restore","all":true}` with optional filters or `{"volume":"…","op":"restore","ids":["…"]}` for explicit IDs. For `op:"purge"`, confirm permanent deletion with the user and send the exact `purge` IDs from the review. The server rejects filter-based purges. It saves the job and its item list together before returning `{id,total}`. Closing the tab after acceptance does not stop it.
- The worker restores parents first and rechecks account, drive and folder access for each copy. Individual conflicts leave failed copies available for retry while other items continue. A failed or cancelled job retains only outstanding work for Retry. `GET /jobs/{id}/history` returns the owner's outstanding entries as `[{id,error}]` with an empty error for unattempted items. Completed jobs return `[]`. Dismissal and expiry remove this list.
- Restore and purge record the retained ID and job before changing the filesystem. Restore also records the exact destination. Removing an ID from the outstanding list and advancing `done` commit with the metadata change. On restart the worker can finish an interrupted rename or removal after verifying the recorded state. It never repeats the original search or picks another destination for an interrupted rename. Ambiguous changes and earlier failures stay outstanding for review.

### Recent items and collections

- `GET /recent` lists the 100 most recent distinct entries across drives and shares, newest first. This and manual collection listings use the same drive and share response shapes as `GET /favourites`. The [signed-in share browser](#signed-in-share-browser) records shared paths under the current grant.
- `POST /recent` accepts either `{"id":"…"}` for one open or `{"ids":["…","…"]}` for 1–100 opens in chronological order (oldest first). Every item requires List. The batch is atomic and the last occurrence of a repeated ID determines its position.
- `DELETE /recent/{id}` forgets one drive or shared entry and `DELETE /recent` clears the account history. Neither action deletes files.
- `GET /collections` lists personal collections and accessible smart folders. Favourites remains available through the existing favourites routes. `POST /collections` accepts `name` (1–80 characters), optional `ids` for a new manual collection or `volume`, `path` and `search` for a smart folder. Include an existing `id` to rename or update a saved search. Returns `{id}`. Names are unique per account. Up to 100 custom collections and smart folders are supported.
- A smart folder stores `{"query":"brief","filters":{"ext":"pdf","days":"7"}}` and follows its scope folder ID. Re-run the listing when opened. Filter strings support `kind,within,exclude,ext,min,max,unit,from,until,days,tag,flag,colour,tags,taken,duplicates,integrity`. Convert date strings and sizes to the listing API units. A rolling window of 1, 7, 30 or 90 days replaces fixed dates with a fresh lower timestamp at search time.
- `GET /collections/{id}/items` lists accessible drive and shared entries in a manual collection. `PUT` on the same route accepts `{ids,remove}` for up to 500 drive IDs. Removal also accepts shared entry IDs from this collection. Each collection holds up to 500 entries in total. `DELETE /collections/{id}` removes the collection and its references. Original files stay on disk.

## Bookmarks and download links

For a non-root listing, `folderID` identifies the current directory. It is empty for a volume root or a directories-only listing. Browser routes are relative to the site origin. Use `/drive/{volumeID}` for a root, `/item/{id}` for an item and `/download/{id}` for a direct download. Local sign-in preserves these routes. GET /oidc accepts a URL-encoded `return` path restricted to these routes, `/shared` and `/shared/{id}`.

| Authenticated request | Behaviour |
| --- | --- |
| GET /items/{id} | Returns `{volume, item}` with the current path and listing metadata. Requires List, plus Read for a file. |
| GET or HEAD /downloads/{id} | Returns a file attachment with Range support (Read) or a folder ZIP rooted at its basename (List and Read). |

For `GET /downloads/{id}` and both public download routes, a request accepting `text/html` receives an HTML page with a return link on errors before streaming. The HTTP error status is preserved. API clients can request `application/json` for error details. Successful requests still return file or ZIP content. A HEAD request checks access without generating a folder ZIP.

## Direct account sharing

Use an account session. App passwords cannot search accounts or use direct shares. The browser inbox is `/shared`. Each item opens at `/shared/{id}`. The share ID identifies a grant and grants no access on its own.

Append `pictures=1` to the query string of `POST /share-users` or `GET /direct-shares` to request an optional `picture` URL on each search result or grant's `person`. The host must match the configured OIDC issuer's origin or the signed-in viewer's own profile photo origin. Load pictures without a referrer and show the person's initial when a picture is missing or fails to load.

Each grant has a `rights` mask. View (1) includes downloading. Add Edit (2), Move (4), Delete (8), Share (16) and folder-only Upload (32) independently. Upload alone is the only valid mask without View. The one-time upgrade adds Upload to existing folder Edit grants, including delegated grants. These bits are separate from volume and public link permissions. The sender needs List, Read and Share on each target. Upload additionally requires Write, Edit requires Write and Delete, Move requires Write and Move, and Delete requires Delete. Folder rules and current permissions apply on every operation.

- `POST /share-users` takes `{"item":"file-or-folder-id","query":"alex"}`. Search matches usernames, display names and emails, including substrings from two characters. Returns up to 12 other active accounts as `{id,name,username,email}`.
- `POST /direct-shares` takes `{"ids":["file-id"],"recipients":["user-id"],"rights":{"user-id":3}}`. Missing masks default to View. Select one folder or up to 5,000 files on one drive and up to 50 other active accounts. The product of both counts must be at most 5,000. Returns `{added,queued}` counting recipients with new grants and queued email batches. Repeating a grant keeps its ID and permissions and sends no duplicate mail.
- `GET /direct-shares` lists available incoming grants as `{id,created,person,name,folder,rights,delegated,pending,favourite}`, newest first. `created` is in Unix seconds. `person` is the sender with `{name,username,email}`. `pending` denotes an ownership offer. `favourite` reflects the recipient’s star on the shared root. The `GET /me` flag `hasSharedItems` includes temporarily unavailable grants.
- `GET /direct-shares?sent=1` lists outgoing grants. Filter by `&item={fileID}`. Here `person` describes the recipient, `recipient` is their ID and `location` includes the drive and path. Available items include `available` (grantable mask) and `canTransfer`. Unavailable grants remain revocable.
- `PUT /direct-shares/{id}` takes `{"rights":3}` from the original sender. Restrictions propagate to dependent grants. Updating a delegated grant makes it independent. `DELETE /direct-shares/{id}` revokes the grant and dependent grants.
- A recipient with Share can substitute `via` (received grant ID) for `item` in search or `ids` on creation. Only a subset of that grant, excluding Share, is allowed. Use `GET /direct-shares?sent=1&via={id}` to list and `DELETE` to revoke access given this way.
- `GET /direct-shares/{id}` requires the recipient and returns `{name,folder,permissions,rights,expires}` plus `size` for files. `permissions` maps View to public Read and Get, and Upload to public Write. Expiry is zero. Append `/files`, `/preview` or `/download` with the same relative paths and paging as public reads. Folder downloads are ZIP archives. With View, folders include `hiddenLocked` and, for a drive override, `browsing:{Sort,Desc,HideRaw,filtered}`. Optional `ShowHidden`, `ShowDescriptions`, `Grid`, `Columns` and `Density` entries accompany the browsing object when configured. The boolean `filtered` indicates active drive filters still inherited by this recipient without exposing their text. Non-admin recipients remain subject to the drive's dotfile restriction even when the sender is an administrator.
- `GET /direct-shares/{id}/browser/list?path=…` requires View. Returns `{items,total,cursor,folder,favourite,rights,review}` with share-relative paths. Folder listings accept `q`, `cursor`, `sort` (including `captured`), `desc`, `hidden`, `hideRaw` and [browsing defaults](#browsing-defaults). Only readable siblings inside a folder grant can pair. Single-file grants never inherit folder filters or expose adjacent files.
- `GET /direct-shares/{id}/browser/description?path=…` requires View on a direct folder grant. Returns the first readable [description](TEXT.md#markdown-and-folder-descriptions) as `{name,item,text,truncated}` or `{}`. The item uses a share-relative path and direct rights, with no drive file ID. Omit the path for the shared root.
- `POST /direct-shares/{id}/action` takes `{op,path,to,destination}`. Paths are relative to the shared item. Use `""` for the root. Operations are `mkdir` (requires Upload, new name in `to`), `delete` and `move` (destination path including name in `to`). At the root, movement is limited to a rename unless `destination` specifies a writable folder grant from the same sender and drive.
- `GET /direct-shares/{id}/text?path=…` requires Edit and returns `revision` and, when supported, `text`. Send a raw `PUT /direct-shares/{id}/content?path=…` with Content-Length and the quoted revision in `If-Match` to replace that file. A stale version returns 412. For document saves, append `&document=1` (1 MiB limit) to receive `{size,modified,revision}`. Shared edits preserve the sender's current grants and cancel pending transfers of that file.
- Adding a file requires Upload. Use `PUT /direct-shares/{id}/content?path=…&name=…` without a revision or use [resumable uploads](#resumable-guest-uploads) under `/direct-shares/{id}/uploads` with the recipient session and a new resume secret per submission. Both keep existing files on a name conflict. Without View, uploads and folder creation require an empty parent path and return no resolved name.
- `POST /direct-shares/{id}/transfer` takes `{"action":"request"}` or `cancel` from the owner and `accept` or `decline` from the recipient. Offers require View and are withdrawn when it is removed. One offer is allowed per item. Accept rechecks permissions, identity and quota, moves the item to the recipient's private root and returns `{name}` with the resolved filename. A name collision adds a suffix. Other successful actions return `true`.

Folder contents are live. Same-drive moves preserve grants. Cross-drive moves and deletion remove grants. External replacement invalidates file grants.

### Signed-in share browser

Use an account session and the prefix `/direct-shares/{id}/browser` (View) or `/public/{token}/browser` (Read). The public link still requires its unlock cookie when protected. Use share-relative paths, an empty path for the shared item itself and only the displayed aliases for a flat selection. The response omits original drive paths and IDs.

- For folders and flat selections, `GET /list` accepts the same `photoSelect=options|flag|colour|tag` and `value` parameters as `GET /files`. Keep the current folder, filters and search parameters when requesting counts or paging through matches. Counts and matches use the markings visible through the share. Preview-only links exclude embedded keywords even for exact matches. To select all items, follow the listing cursors without `photoSelect`.
- `GET /list?path=…&q=…&sort=…&desc=…&cursor=…` returns `{items,total,cursor,folder,rights,review,favourite}`. The current folder’s `favourite` and each item’s `Favourite` refer to the signed-in viewer. A file returns a one-item listing. Folder searches match names within the shared subtree. Both `rights` and item `Rights` use the effective direct or public mask for this source. Use `Photo` or `Marks` to check editability per category.
- `PUT /favourites` accepts `{paths,remove}` with 1–500 relative paths. Set `remove` to true to remove stars. These favourites always belong to the viewer, even during Review. The response is `{closed}`. If true, the favourite that supplied the current saved public URL was removed.
- `POST /recent` takes `{paths}` for 1–100 opened items, oldest first. Reopening an item under the same grant moves it to the top. Returns `true`. A flat selection has no root folder to record.
- `POST /collections` adds 1–500 `paths` to the viewer’s manual collection. Send `{id,paths}` for an existing collection or `{name,paths}` to create one with those items in a single transaction. Returns `{id}`. Repeated paths do not duplicate entries.
- `GET /locate?id=…` resolves a shared entry ID from Favourites, Recent or a manual collection under its original grant to `{path,folder}` using current access. Use the entry’s `share.apiPath` as the share prefix and unlock protected links first.
- `GET /size?path=…` returns folder totals as `{files,folders,bytes}`. The `text`, `entries`, `playlist`, `thumbnail`, `metadata`, `histogram`, `waveform` and `stream` GET routes also take `path` and require download access. Playlist tracks are limited to files in the same share. Archive entries are read-only. Preview-only links use the existing public preview endpoint.
- `GET /archive?path=…&path=…` streams a ZIP of 1–500 selected items from a shared folder or flat selection. Requires download permission. `HEAD` validates access without downloading.
- `PUT /markings` takes 1–500 distinct file `paths`, the listing’s `review` boolean and a marking patch as for `PUT /photos`, including the applicable `sharedFlags` and `sharedTags` values. Returns markings by relative path. A changed review or visibility setting returns 409. Personal changes are scoped to the recipient. Drive-wide changes require direct Edit, except when a public Review link uses the creator’s review permissions. A single file or flat selection never includes unshared JPEG/RAW partners.

## Public links

### Protected image previews

When a guest can preview but cannot download, the image preview endpoint returns only a resized JPEG with metadata stripped and a text watermark. Ranges apply to those generated bytes. A decoding failure never falls back to source bytes. Other file types retain their existing behavior.

- `GET /preferences/watermark` returns `{watermark,folder}`. With `?folder=<folder ID>`, List, Read and Share are required. The boolean indicates whether this user has a folder override. `GET /me` includes the account default in `preferences.watermark`.
- `PUT /preferences/watermark` saves a complete object such as `{"credit":"My studio","position":"bottom-right","opacity":85,"camera":true,"lens":true,"date":false,"exposure":false}`. Credit allows up to 80 characters. Opacity ranges from 35 to 100. Positions are `top-left`, `top-right`, `center`, `bottom-left` and `bottom-right`. An empty result falls back to “Preview”.
- Create and edit requests accept `watermark`. On a single folder link, send `folderWatermark` with `save` or `reset` alongside the watermark to save a future default or remove the folder override. New links snapshot their settings. Omit the object on edit to retain the link's existing settings. Only the owner receives the mark from `GET /shares`.

### Link permissions

See [Sharing files](SHARING.md) for multi-file links, expiry, local QR codes and the administrator review.

The creator needs List, Read and Share. Existing grants retain their original bits. The owner of a personal drive has all five permissions. Every guest operation checks the creator’s current account and permissions, expiry and target identity. A link has its own `permissions` mask, separate from volume grants. Combine **Read = 1** (browse and preview), **Get = 2** (file and ZIP downloads), **Write = 4** (upload new files into folders), **Delete = 8** (individual files only) and **Review = 16** (view and edit file markings). Zero and unknown bits are rejected. Write and Delete also require those volume grants at creation, update and use. A file link cannot have Write. An existing link without a mask migrates to Get only.

Review requires Read and a live folder. Both creation and updates reject it for single files, selections and masks without Read. Use 17 for review with previews or 19 to include downloads. Existing links retain their current masks. Review uses the creator’s active personal or drive-wide markings. Drive-wide edits still require the creator’s Write permission on each affected file.

For a single file with an unsupported preview type, both creation and updates reject Read without Get (400). To grant downloads, select Get explicitly. Folder links may still grant Read without Get. Previewing an unsupported child returns 415.

A private `label` can contain up to 80 Unicode characters after trimming. Use one line with no NUL characters. Only the owner receives it. Use the full non-secret management `id` to edit or revoke a link. Labels need not be unique and neither labels nor management IDs unlock a link.

| Authenticated request | Behaviour |
| --- | --- |
| POST /shares | Send `{"id":"<file or folder ID>","permissions":3,"ttl":604800,"password":"","label":"Review"}`. For 2–5000 distinct files on one drive use `"ids":["<id1>","<id2>"]` in place of `id`. Selections support Read and Get only. Omitted permissions retain the original Get-only API default. Optional ttl in seconds from 0 to 31536000. Zero or omitted means no expiry. A nonempty password must satisfy `PasswordPolicies.SharedLinks`. The label is optional. Returns `{id,label,url,expires,permissions}`. A single file with Get also returns [`downloadUrl`](#direct-downloads-for-apps). Selections return `aliases`, the guests’ filenames in request order. Keep both URLs secret. Only the token digest is stored. |
| GET /shares | Lists the current account’s unexpired links with management id, fid, created and expires (Unix seconds, 0 for no expiry), protected and folder (0 or 1), `label`, configured `permissions` and `effective` permissions. When the volume can still be listed, also returns `location` and the `available` mask. A selection includes `items` (current paths) and `aliases` (guest filenames in the same order) when all members can be listed. |
| PUT /shares/{id} | Send `{"permissions":4,"label":"Submissions"}` to replace the mask on an owned link. Omit `label` to retain it or send an empty string to clear it. Optional `ttl` sets a new lifetime of 1–31536000 seconds from the edit. Zero removes expiry. Omit `ttl` to retain the current expiry. The token and password stay unchanged. |
| DELETE /shares/{id} | Revoke one owned link and its unlock sessions using the management ID. |
| GET /admin/shares | Administrator only. List unexpired shared-drive links across creators, including configured permissions and `owner`. Excludes personal drives, private labels, URLs and passwords. |
| DELETE /admin/shares/{id} | Administrator only. Revoke a shared-drive link by management ID. Returns 404 for personal-drive links. |

`GET /access?volume=…&path=…` requires List on the target. It returns effective `rights`, `private`, `admin`, `grants` (name, numeric team flag, rights), `restrictions` (name, folder, rights), and a conservative `publicFolder` hint. Members see only contributing accounts and groups for their own access. Administrators can review configured grants on shared drives. See `POST /shares/status` for effective owner links.

The `recipients` array lists active [direct account shares](#direct-account-sharing) from the caller on this exact item, including delegated grants. Each entry has the grant `id`, recipient `name`, `username` and effective direct-share `rights` after applying current drive, folder and delegation limits. Append `&pictures=1` for optional profile pictures under the same origin rules as `GET /direct-shares`. Email addresses and other senders’ grants are excluded.

`GET /shares` and `GET /admin/shares` also report `views`, `downloads`, `uploads` and `lastActivity` (Unix seconds or zero). Counts reflect successful unlocked metadata opens, successful GET download requests including ranges, and completed guest uploads. They are request counts, not unique visitors. Revocation or expiry cleanup drops the counters.

In GET /shares, `available` reflects the owner’s current grants, target identity and preview support. Missing or replaced targets have no available actions. The `effective` mask is the bitwise intersection of configured and available permissions, or zero if the location is inaccessible. The owner can still revoke a listed link.

POST /shares/status requires List on the volume. Send `{"volume":"<volume ID>","paths":["work","work/draft.txt"]}` with 1–201 volume-relative paths. The response maps each matching path to `{direct,inherited,permissions,ancestor?,recipients?}`. It covers only the caller’s shares and omits paths with no active matches.

- `direct` and `inherited` count active public links on the item and its ancestor folders. `ancestor` names the nearest contributing folder. Blind uploads apply only to the linked folder. `permissions` combines public link permissions. Each link still enforces its own mask and target restrictions.
- `recipients` counts active accounts with a grant on the exact item, including delegated grants and upload-only access. It excludes access through a parent folder or drive and is omitted when zero. An item shared only with accounts has zeroes for all three public link fields.

The URL returned on creation opens the public page at `/s/{token}`. These API requests need no account session. Keep tokens out of logs. Use the same origin and mutation headers as for other requests.

| Public request | Behaviour |
| --- | --- |
| GET /public/{token} | Returns `{"locked":true}` when a password is needed. Otherwise returns name, folder (boolean), size in bytes for files, expires and the effective permissions mask. A single file with Get includes `downloadUrl`. |
| POST /public/{token} | Send `{"password":"…"}`. Success sets a one-hour HttpOnly cookie limited to this link’s API path. Wrong passwords return 403. Rate limits apply. |
| GET /public/{token}/files?path=… | Read. Folder links only. Returns `{items,total,cursor}` for a directory or `{item}` for a file. Live folders accept the same paging and sorting parameters as GET /files. Guest listings omit `FolderSize` and use filesystem `Size` for size sorting. A selection (`folder:true,selection:true`) uses flat aliases, selection order, and an opaque cursor with up to 200 items per page. Paths are relative to the share, IDs are empty. With Review, files include `Photo` or `Marks` with the same flags, colour, custom tags, visibility and edit permissions as signed-in listings. Guest listings omit embedded keywords, capture dates and paired-file details. |
| PUT /public/{token}/markings?path=… | Read and Review. Send a single file’s marking changes as for `PUT /photos`, including the relevant `sharedFlags` and `sharedTags` values. Omit `volume` and `ids`. Returns updated markings keyed by share-relative file path, including the other accessible half of a JPEG/RAW pair when applicable. A visibility mismatch returns 409. |
| GET or HEAD /public/{token}/preview?path=… | Read. Inline media with Range support or the first 256 KiB of a supported text file. Unsupported types return 415. |
| GET or HEAD /public/{token}/download?path=… | Get. Returns a file or the current folder contents as a ZIP. A known path works without Read. |
| GET or HEAD /public/{token}/download/{file...} | Get. Direct file attachment with the guest filename in the URL and `Content-Disposition`. Supports Range, ETag and If-Range. A known name works without Read. |
| PUT /public/{token}/file?name=…&path=… | Write. Send a raw file body with Content-Length and a single filename. The optional directory path requires Read. A conflict keeps both copies. Returns true without revealing existing names. |
| DELETE /public/{token}/file?path=… | Delete. Removes one file. Rejects directories. |

For routes with a `path` query parameter, use an empty value for the shared item itself. Single-file links reject nonempty `path` values. Locked operations return 403. Missing, expired or revoked links return 404. Guest upload reservations count toward the creator’s account and volume quota. Single-request PUT supports up to 8 TiB with a two-hour read deadline. Authorization and quota are checked again before publication. Retrying a single-request PUT after losing the reply can create a second copy. Use resumable uploads for safe retries at any file size.

### Direct downloads for apps

For a single file with Get, both `POST /shares` and unlocked `GET /public/{token}` include an absolute `downloadUrl`. Send GET to that URL to receive the bytes without a redirect. Protected shares require the same unlock cookie as other public operations. The URL contains the original token and carries all of its permissions.

Use the exact current filename for a single file, a share-relative path for a folder, or the guest alias for a selection. Percent-encode each UTF-8 path component separately, as in `/api/v1/public/{token}/download/Photos/Day%201.jpg`. A stale single-file name returns 404. The named route rejects directories and a simultaneous `?path=` parameter. Use the original `/download` endpoint for ZIPs or to follow a single-file rename without knowing the new name.

### Resumable guest uploads

Use the same token, unlock cookie if required, `?path=…&name=…`, mutation header and `X-Lunaris-Resume` on each request. Generate an independent random 24-byte secret encoded as 48 hex characters per submission. Keep it private. Store it across retries.

1. `POST /public/{token}/uploads` with only `{size,chunk,hashes}` using the browser chunk size below. Repeat to resume. The secret is bound to the link, destination and manifest.
2. Send raw bytes to `PUT /public/{token}/uploads/{id}/{index}` for missing indices.
3. `POST /public/{token}/uploads/{id}/finish` and retry missing indices until state is done. The final name stays private. Repeating the start or finish after publication returns `state: done` while the receipt is valid.

For a delayed PUT, `GET /public/{token}/uploads/{id}/{index}` accepts the same permission, query and resume secret. It returns `{id,state,confirmed,writing,version}` with version 0. It never returns a destination, renews a job or accepts a link token alone. A valid publication receipt confirms completion.

To cancel, send `DELETE /public/{token}/uploads` with the same query and secret, even if the start response never arrived. A response of `{"state":"cancelled"}` confirms the cancellation. Starting again with this secret returns 409. Use a fresh secret for a new submission. If publication finished first, the response is `{"state":"done"}` and the file is kept. The original `DELETE /public/{token}/uploads/{id}` also checks the ID, returns `true` for a cancelled upload and returns 409 for a completed one.

Each link permits up to 100 unfinished transfers. It can also remember up to 100 cancellations that arrived before the start request. Exceeding either limit returns 429 for new entries of that kind. Inactive jobs, cancellation records and completion receipts expire after 24 hours.

## Account storage

The first successful local or OIDC sign-in provisions a private volume named **Private files**. GET /me also provisions it for pre-upgrade sessions. Its ID is stable across renames and sign-ins. Only its owner can use it. Personal volumes are excluded from /admin volume and grant management.

Use `Personal` to group volumes and `ID` to identify them. In GET /me, `Name` is a display label. Shared volumes configured as **My files** or **Private files** appear as **Shared storage** with a numeric suffix if needed to avoid another visible name. GET /admin retains the configured name.

The server counts logical bytes in personal storage plus shared files the user uploaded or copied. Moves within a drive retain ownership. Across drives the destination counts toward the moving account. Upload replacements count toward the uploader. GET /usage reports these bytes in `used`. The separate `reserved` field includes active and publishing uploads and pending server reservations across volumes. Moves reserve only the increase in account usage. Only files charged to the moving account that will be removed without retention offset that increase. The destination drive separately checks its own byte and file limits, accounting for replaced files and retained versions. For a limited account, `total` equals `limit`. Upload admission, resume, publication and file copies check the account limit across volumes and the destination shared volume quota independently. Pending uploads reserve their entire size, including replacements, until publication or cancellation. A limit reduction can also block further chunks. Expect HTTP 413 when space is insufficient. Deleting files and cancelling uploads remain available subject to normal permissions.

GET /usage reads current storage. Admission uses usage totals kept up to date by server mutations. External changes can lag by the configured `LUNARIS_QUOTA_RECHECK` interval (default 30 seconds, zero for a fresh scan on each check). Reservations are always read from SQLite.

## Upload protocol

For interactive uploads call `POST /uploads/plan` with `{volume,policy,files:[{path,size,mtime}]}` in batches of 1–200. Responses contain `warnings`, `conflicts`, `reviews` and `keep`. For `ask`, resolve each conflict before queuing. Omit skipped inputs, use `rename` to keep both and `replace` only when offered. Include the matching per-input `review` from the `keep` array for rename, otherwise from `reviews`. An empty value means no review is available. Write-only locations never return conflict metadata.

Sharing warnings reflect access at planning time. Changes to public links or direct shares leave queued and active uploads valid. The server still checks current permissions. A review binds the volume, resolved path, drive rules revision and, for replacement policies, the identity or absence of the existing file. A stale review fails with 409 at admission or publication. Cancel the stale job before re-queuing.

Lunaris implements its own protocol. Copyparty's [design notes](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/docs/devnotes.md#up2k), [up2k implementation](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/copyparty/up2k.py) and [browser queue](https://github.com/9001/copyparty/blob/c61965396b3f61c284fc90c49bd22672e2b91a00/copyparty/web/up2k.js) informed the manifest exchange, missing-chunk response and parallel scheduling. There is no wire compatibility. Lunaris uses SHA-256, random upload IDs, per-owner recovery and SQLite acknowledgements.

1. Hash sequential slices of the local file with SHA-256. For new uploads the web client uses a chunk size of `clamp(ceil(size / (4096 × 1048576)), 2, 32)` MiB. The server accepts 1–32 MiB. The last chunk may be short. A zero-length file has an empty array.
2. POST /uploads to start or find an active upload. Use the original volume, path, size, chunk size and ordered lowercase hex hashes across retries. For explicit recovery add `?resume={id}` to reject a different file. A 409 with `Saved upload no longer available` means the record cannot be resumed. A 409 with `Choose the same file to resume this upload` indicates a manifest mismatch. An existing job retains its initial policy, destination, timestamp and expiry. Add `?strict=1` to reject a policy, expiry or destination mismatch. If the response already has state done, use its target immediately.
3. PUT /uploads/{id}/{index} with exactly the corresponding bytes for each zero-based missing index. Send disjoint chunks in parallel. Successful responses are idempotent. Retry bad chunks, retry transient network failures with backoff, and recheck status after uncertainty.
4. POST /uploads/{id}/finish. A successful HTTP response may still report missing chunks. Repeat step 3 until state is done. Use the returned target as the published path. List the parent to obtain its persistent file ID.

Use the public `GET /me` field `uploadRetries` for the number of retries after the initial attempt. Each chunk has its own limit across all verification passes. Registration, finish and file repair share a separate limit. Reuse the original start key or resume ID, and resend only missing offsets. Stop on cancellation, access denial, invalid input, conflict, quota or insufficient space. Retry interrupted requests, temporary server errors and corrupt chunk responses (422) with backoff. The limit controls Lunaris clients. The API continues to accept explicit resumes.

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

Policies are `skip` (skip verified identical files, otherwise keep both), `rename` (keep both), `fail`, `replace`, `newer` and `different`. The last two require List, Read and Delete and skip identical data. Newer also skips an equal or later destination timestamp. A skip returns `state:"done"`, `skipped:true`, `identical`, an empty id and the existing target without changing ownership or expiry. Modification times are Unix milliseconds. TTL is a duration in seconds after completion (0–315360000, zero disables expiry). All replacement policies and positive TTL require Delete in addition to Write. For equal hashes and equal lengths within a manifest, send one copy and finish to fill repeated positions. Follow any returned missing indices.

| Method and path             | Result                                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /uploads                | Own active and recent uploads on writable volumes. Includes id, vid, path, target, destination, size, chunk, mtime, state, created, finished, ttl, version and received. Use the saved chunk size in bytes when rehashing a reselected source. Created and finished use seconds. |
| GET /uploads/{id}           | Same status shape as start and finish, with id, missing, state, target and the active upload version.                                                                                                    |
| GET /uploads/{id}?chunk={index} | Check one delayed PUT by zero-based index. Returns `{id,state,confirmed,writing,version}`. Only `confirmed` counts toward progress. `writing` indicates a request is handling this chunk, including disk sync. The check requires ownership and Write and does not renew the upload. |
| POST /uploads/{id}/touch    | Renew an active upload during local source checks or while waiting to send chunks. Requires an interactive session, ownership and Write. Returns `{version}`. |
| POST /uploads/cancel        | Cancel selected unfinished uploads with an interactive session. See below for request IDs and retry behaviour.                                                                |
| DELETE /uploads/{id}?cancel | Discard an active job. Reject already published jobs.                                                                                                                         |
| DELETE /uploads/{id}        | Cancel an active upload or undo a recent unchanged publication with Delete permission.                                                                                        |

The server verifies each chunk while writing to a private reserved name, syncs bytes before recording the index and scans the full manifest at completion. It resets bad indices. The publication intent includes the target and file stamp. On restart the service checks whether publication succeeded. Unpublished resumable jobs return to active. Unpublished text edits and mounted writes are discarded because the original save conditions no longer apply. The data path streams fixed-size buffers. Metadata is bounded by the manifest limits. Reuse checks the owner’s uploads and accessible indexed files without another owner in this volume. The server verifies the source before applying the drive’s deduplication rule. All modes can acknowledge reused chunks without network transfer. Hard links require a matching owner, access rules and modification time. The server rechecks eligibility at publication and never writes through a linked part. A content hash alone never authorizes a read.

### Inactive uploads

`UploadInactivityDays` in [runtime settings](#runtime-settings) controls cleanup of signed-in resumable uploads. The server checks at startup and during periodic maintenance. Registration, resume, chunk activity, verification and explicit renewal refresh the timer. The web client renews a saved upload before hashing the original file and every five minutes while hashing or waiting for a transfer slot. Listing uploads, polling status and reading incoming files do not keep a paused upload alive.

The server rechecks the current setting, job state and last activity under lock. A busy upload is skipped. Expiration releases the reservation before removing the staging file. Cleanup retries on failure. This setting has no effect on guest uploads, mounted writes or the separate `ttl` for published files.

### Cancelling uploads

Send `POST /uploads/cancel` with `{"ids":["…"],"starts":["…"]}`. Either array may be omitted. Supply 1–1,000 entries in total. Use upload IDs whenever available. For a start whose response may be lost, send a fresh random 48-character hex value in `X-Lunaris-Start` on `POST /uploads`, reuse it on retries of that request and include it in `starts` to cancel. Keys are scoped to the account and normally expire after 24 hours. The latest start binding remains available while its upload awaits further activity, so the browser can cancel after a longer absence. Publication renews an existing key for 24 hours. Replaying a bound key or `?resume={id}` for the same manifest resolves the original job, even if another upload of the same file has begun. For a completed job the server checks the published file stamp and returns its target. A conflicting manifest, missing file or changed stamp returns 409. If cancellation arrives first, a late start using that key returns 409. Use a new key to start again.

When replaying an unconfirmed cancellation on a later visit, include `versions` in the same request, for example `{"ids":["abc"],"versions":{"abc":4}}`. Send the versions known **at confirmation time**. Use the `version` returned by start, status, history, touch or an incomplete finish. A successful signed-in chunk PUT returns its version in `X-Lunaris-Upload-Version`. Keep the highest version for parallel responses. For a registration with no response, include its key in `starts` and supply `"versions":{}` if there are no known IDs. The server skips busy jobs, mismatched versions and superseded registrations and reports them in `failed`. Omitting `versions` requests immediate cancellation, which can interrupt other clients.

The server checks ownership and Write access to the original path, destination and any publication target. A 200 response contains `{"failed":{}}` on success. For partial failures, `failed` maps the affected IDs and start keys to error messages. Missing, already completed and other users’ uploads are ignored. Retrying the same selection is safe. An incomplete or invalid request cannot cancel a subset. The server commits eligible cancellations together before removing staging files. This releases their reservations even if cleanup must wait for a busy writer or a restart. Cancellation never undoes publication.

### Incoming transfers and activity

On shared drives with Live enabled, `GET /incoming` lists other users’ recent active signed-in uploads visible with List and Read. Rows contain id, vid, path, size, created, touched, received and ready. `GET /incoming/{id}` streams verified chunks in order with repeated authorization checks. A cancelled or stalled transfer can interrupt the response. Use the final published file for resumable Range downloads.

Administrators can call `GET /activity?volume=…` for the most recent 100 shared-drive uploads within 30 days. Rows include id, target, size, finished, guest and name. Private storage is excluded.

## Administration

- `GET /admin/overview` returns process uptime (`sample`) and cumulative process `cpu` in milliseconds, Go heap `memory` in bytes, HTTP `connections` and concurrent `requests`, cumulative file bytes `sent` and `received`, and active `streams` by account. Derive rates using sample deltas. Also includes `healthy`, `disks`, shared-drive `indexes`, aggregate `private` scan counts and `thumbnails`. Several locations can refer to one disk. Do not sum capacities.
- `GET /admin/storage?volume=<id>&path=<optional folder>` requires List and Read on that volume. Returns `totals`, the 20 largest child `folders`, up to 20 extension groups in `types`, `duplicates`, `retained` and `index` status. Sizes are logical bytes from the latest index. Duplicate bytes count all but one copy for each verified matching content key, including hard links. Pending hashes and suspect entries are excluded from duplicate matching.
- `GET /admin` user rows include `uploadLimit` and `downloadLimit`. Set them with `POST /admin/user` to integer KiB/s values from 32 to 1,048,576, or zero to remove a cap. Omission retains that direction's current cap. Each account shares one transfer budget per direction. Guest traffic counts against the link creator.


`GET /admin/audit` is administrator-only. Optional `q` filters by account, operation or target. Use the returned `before` value to request older events. Responses have up to 100 `items` with `id`, Unix seconds `at`, `account`, `action` and `target`. Private drive operations store an empty target. Periodic maintenance keeps up to 90 days and 100,000 events.

GET /admin returns `users`, local and synchronized `groups`, memberships in `members`, shared `volumes` with their directory paths and availability, `grants` and `defaultStorageLimit` in bytes. Shared volume rows with saved rules include `folderRules` (the folder restrictions from the drive rules) and `hideHidden`. User and group rows include `storageLimit` and users also include `effectiveLimit` and `username` (the OIDC preferred username when available). GET /admin?pictures=1 also includes an optional `picture` URL on user rows when the photo is hosted at the OIDC issuer’s origin or the signed-in administrator’s own profile photo origin. Omit the referrer when requesting images and fall back to initials if unavailable. Neither response includes OIDC email addresses. Local account rows include `email` when configured.

`POST /admin/user` accepts an optional `email` for local accounts. Send a plain ASCII address up to 254 bytes, an empty string to clear it or omit the field to preserve it. OIDC addresses refresh from the provider. Explicitly unverified addresses are ignored. A case-insensitive address collision across accounts returns 409. Email never links identities. Legacy duplicates are excluded from delivery.

### Email

All endpoints require an administrator session. `GET /admin/email` returns `{settings,pending,failed}`. `PUT /admin/email` accepts the complete settings object with the current `Revision` and returns the refreshed view. Stale writes return 409.

```json
{
  "Revision": 0,
  "Enabled": false,
  "Sender": "Lunaris",
  "From": "files@example.com",
  "Site": "https://files.example.com",
  "Servers": [
    {"ID":"","Host":"smtp.example.com","Port":587,"Security":"starttls","Username":""}
  ]
}
```

The array holds up to ten servers in failover order. Use an empty ID for a new server, preserve returned IDs on edits and omit a row to remove it. `Security` accepts `starttls`, `tls` or `local` (unauthenticated loopback IP only). For authentication send `Username` and `Password`. Responses expose only `HasPassword`. An omitted or blank password retains a saved credential only for an unchanged connection and username. Clear both fields to remove authentication. Enabling requires a sender address, an HTTP(S) site origin and a server. Disabling discards pending and failed mail.

`POST /admin/email/test` takes `{id,to,revision}` and sends through one saved server even when notifications are disabled. `POST /admin/email/retry` with `{}` requeues failed batches. Both return `true` on success. Delivery is asynchronous for grants and offers. A queued message is not a delivery receipt.

### Private storage locations

`GET /admin` includes `storageBase` (the deployment boundary) and `personalBase` (the default parent). Each user row has `personalBase` (assigned or preselected parent, empty for an unprovisioned account without an override), `hasHome` and `personalOverride` (both 0 or 1). The private volume ID and contents remain owner-only.

- `POST /admin/private-storage` accepts `{root,expectedPersonalBase,expectedHomes,confirm}`. Send the current default as `expectedPersonalBase` and count users with `hasHome=1` and `personalOverride=0` for `expectedHomes`. A change moves all those private drives together. Set `confirm:true` after reviewing any nonzero count. If no drives need to move, the server returns 200 with `{personalBase,moved:0}` and the canonical path.
- `POST /admin/user` accepts optional `personalBase`. Omission preserves the choice. A nonempty path sets an explicit override even if it equals the default. The empty string removes the override. When editing an existing account's location include `expectedPersonalBase` from its user row. To reset a provisioned account also include `expectedDefault` from the top-level `personalBase`. Changing a provisioned drive's directory requires `confirm:true`. The account edit and location change commit together.

Choose a writable directory within the storage boundary, separate from the data directory. A shared drive root can also be a private parent. Distinct storage roots must be disjoint. Each private drive retains its ID under `.lunaris-homes/<volume-id>`. Allow space for a full copy and stop external writers. A stale path or count, missing confirmation, pending transfer or another move in progress returns 409.

When files need moving, both endpoints return **202 Accepted** with `{job}` for a default change or `{id,job}` for an account edit. The server starts one move at a time. It takes the affected drives offline and rechecks administrator rights before committing. Closing the client does not cancel the job. Other edits that require no move still return 200 immediately.

Poll `GET /jobs?admin=1` for the matching `id` with `kind="private-storage"`. The row includes the initiating `owner`, an account or default `label` and a safe `error` on failure. The server omits filesystem paths and pending edits. The phases are `scanning`, `copying`, `verifying`, `finalizing` and `cleanup`. The copy and verification repeat for each drive. The `done` and `total` counts refer to verified and selected drives. After scanning, `size` is the total logical bytes, `bytes` counts copied bytes and `verified` counts bytes read across both verification passes. For nonempty drives, estimate progress with `(bytes + verified) / (3 * size)`. Wait for `state="done"` before treating a move as complete.

Administrators can `cancel` before finalization or `dismiss` a finished move through `POST /jobs/{id}`. A destination collision, unavailable source or verification failure fails the job and keeps the original locations. Moves interrupted before commit are never replayed automatically. After an interruption or lost response, check the job and re-read `GET /admin`. Submit any new move through the original administrator endpoint after review. Generic job retry is disabled for private moves.

### Account, group, volume and grant changes

POST /admin/{kind} returns id. Omit id for creation. For updates submit the complete editable fields. Boolean flags default to false.

| Kind   | Fields                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| user   | id, name, password (required on creation), admin, disabled, groups (local group IDs), storageLimit, optional private storage fields above. Provider names, mapped administrator status and provider groups are synchronized on login. |
| group  | id, name, storageLimit, optional addMembers and removeMembers (user ID arrays). The issuer manages synchronized group names and memberships. Administrators can set their limits.                                                                      |
| volume | id, name, root (directory path), quota (bytes), disabled. An optional complete `rules` object including Revision on a details edit commits in the same transaction. To change the path include confirm=true. To detach send id, remove=true and confirm=true.                                            |
| grant  | id (volume ID), principal (user or group ID), rights, optional expectedRights. List = 1, Read = 2, Write = 4, Delete = 8, Share = 16, Move = 32. Combine by addition. Zero clears a grant.                                                     |
| revoke | id (user ID). Invalidates all their sessions.                                                                                                                                                  |

For a local group, `addMembers` and `removeMembers` change only the named memberships. The server commits changes to the group and its members together. Omission leaves membership unchanged. Duplicate IDs within or across these arrays return 400. Membership changes to a synchronized group return 403.

A grant request replaces one direct mask and returns `{id,principal,rights}` after commit. To detect concurrent edits, pass the previous direct mask as `expectedRights` (zero if absent). A different stored mask returns 409 unless the requested value is already saved. Refresh the affected row before retrying. Separate requests commit independently. Calculate user access by taking the bitwise union of direct and group grants. Administrators have all rights on available, enabled shared volumes. Disabled accounts cannot use those rights.

Set `storageLimit` to a whole number of bytes from 0 through 9007199254740991. Zero explicitly means unlimited, JSON null removes the override and omission preserves the existing setting. User overrides take precedence over group overrides. Of multiple configured groups, the smallest finite limit wins, or unlimited if all overrides are zero. With no overrides the server uses DefaultStorageLimit.

For removal submit id and `remove: true` to user or local group. Removing an OIDC user does not prevent subsequent provisioning. Disable it to block sign-in.

Replacing or detaching a shared volume clears old file IDs, grants and history. The server never moves or deletes the directory contents. Change requests can return 409 for pending jobs, scheduled expirations or active storage requests. Use the newly returned volume ID after replacement.

## Runtime settings

GET /admin/settings returns `settings`, `callback`, `storageBase`, `personalBase` (the default parent directory of `.lunaris-homes`) and `hasSecret`. PUT /admin/settings accepts the complete `settings` object, including its current Revision. Both endpoints require administrator access. Preserve the server-generated Appearance.Wallpaper, Appearance.Icon, Appearance.DarkIcon, Appearance.ProviderIcon, Appearance.DarkProviderIcon and Appearance.Favicon values. Successful writes return the updated view. A stale revision returns 409. Fetch the latest view, compare it with the original and the edited values, and resolve conflicting edits before resubmitting the full snapshot with its latest revision.

`PasswordPolicies.Accounts` applies to new local passwords in POST /admin/user and POST /password. `PasswordPolicies.SharedLinks` applies independently to optional passwords in POST /shares. GET /me returns both under `passwordPolicies` during setup and for signed-in users. Existing credentials, including passwords for earlier public links, remain valid. OpenID Connect and generated app passwords are unaffected.

For each policy, `MinBytes` is an integer from 8 to 72. Length is measured in UTF-8 bytes and the maximum is always 72. Each enabled flag requires at least one Unicode character in its category. `Uppercase` matches Lu, `Lowercase` matches Ll, `Digit` matches Nd and `Symbol` matches punctuation (P) or symbols (S). The defaults below also apply on upgrade. Omitting either policy on update preserves its saved rules.

`UploadRetries` is an integer from 0 through 10 and defaults to 6, including on upgrade. Zero disables automatic upload retries. Omitting the field on update preserves its saved value. The web client reads the setting when it starts a file. The CLI reads it once per upload command. Download and cancellation retry limits are independent.

`UploadConcurrency` supplies the public `GET /me` field `uploadConcurrency`. The values below apply on upgrade. Omitting the object or individual fields on update preserves saved values. All fields are integers.

- Per signed-in tab, `Hashing` allows 1–4 concurrent file checks, `RegisterAhead` allows 0–6 extra registrations including pending replies and `Verifying` allows 1–4 concurrent finishes. Setting `RegisterAhead` to 0 also disables guest registration ahead.
- `Parallel` and `Chunks` are account defaults. `MaxParallel` and `MaxChunks` cap saved transfer preferences. The server returns the effective preferences without rewriting stored choices when caps change. File counts must be 1–6 and chunk counts must be 1, 2, 3, 4, 6 or 8. Defaults cannot exceed their maximums.
- `ServerVerifications` limits concurrent resumable upload finish requests to 1–32 across all clients, including public links. Waiting requests can be cancelled. The other settings control web scheduling and preference validation. Guest batches use one slot per stage, up to one extra registration and up to two chunks per file within `MaxChunks`.

Set `UploadInactivityDays` to a whole number from 1 to 3,650 days, or 0 to disable inactive upload cleanup. The default is 7. Omitting the field on update preserves the saved value. Uploads without activity records receive a full inactivity window at upgrade. Reducing the setting applies to existing unfinished uploads on the next maintenance pass.

After an upgrade, fetch a fresh settings snapshot before saving. PUT rejects unknown fields with 400, including settings removed since the previous version.

```json
{
  "Revision": 1,
  "SessionHours": 168,
  "PasswordPolicies": {
    "Accounts": { "MinBytes": 12, "Uppercase": false, "Lowercase": false, "Digit": false, "Symbol": false },
    "SharedLinks": { "MinBytes": 12, "Uppercase": false, "Lowercase": false, "Digit": false, "Symbol": false }
  },
  "DefaultStorageLimit": 0,
  "UploadInactivityDays": 7,
  "UploadRetries": 6,
  "UploadConcurrency": {
    "Hashing": 2,
    "RegisterAhead": 2,
    "Parallel": 4,
    "Verifying": 2,
    "Chunks": 3,
    "MaxParallel": 6,
    "MaxChunks": 8,
    "ServerVerifications": 4
  },
  "ThumbnailCacheMB": 512,
  "RAWPreviews": {
    "MaxFileMiB": 128,
    "TimeoutSeconds": 30,
    "Concurrency": 1
  },
  "Browsing": {
    "Sort": "name",
    "Desc": false,
    "HideRaw": false,
    "Flag": "",
    "Colour": "",
    "Tag": "",
    "Extensions": ""
  },
  "Appearance": {
    "AppName": "",
    "TabTitle": "",
    "ShowUploadProgress": true,
    "ShowNowPlaying": true,
    "LoginTitle": "",
    "LoginSubtitle": "",
    "Icon": "",
    "DarkIcon": "",
    "Favicon": "",
    "ProviderIcon": "",
    "DarkProviderIcon": "",
    "Base": "#ffffff",
    "Accent": "#7447dc",
    "Sidebar": "",
    "Surface": "",
    "Selection": "",
    "Folder": "",
    "DarkBase": "#191c25",
    "DarkAccent": "#7447dc",
    "DarkSidebar": "",
    "DarkSurface": "",
    "DarkSelection": "",
    "DarkFolder": "",
    "Font": "Inter",
    "HeadingFont": "Inter",
    "Wallpaper": "",
    "WallpaperHidden": false,
    "Background": "",
    "Blur": 22,
    "Opacity": 100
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

Appearance.Base and Accent are the Light workspace and action colours. DarkBase and DarkAccent apply to Dark mode. Each is a six-digit hex colour with a leading #. Sidebar, Surface (fields and table headings), Selection and Folder, and their Dark-prefixed equivalents, accept the same format or an empty string for automatic colours. Omitting the new palette fields preserves their saved values. Clients can adjust rendered colours for contrast without modifying the saved values.

Appearance.Background is the solid wallpaper colour (#RRGGBB) or an empty string for the bundled illustration. Existing CSS gradients are supported for compatibility. Set WallpaperHidden to true to use Background while retaining an uploaded Wallpaper. This requires an existing image and does not make it private. Omitting WallpaperHidden preserves its value. Opacity is 80–100 percent and Blur is 0–80 pixels.

Appearance.Font sets the interface font. Appearance.HeadingFont sets page titles and the sign-in heading. Both default to Inter and accept CSS font families up to 128 bytes. Omitting HeadingFont on update preserves the current value.

Public display fields are trimmed, single-line strings. AppName and OIDC.Name allow 48 characters each, TabTitle and LoginTitle allow 80 and LoginSubtitle allows 160. Empty strings restore defaults. Clients should use OpenID Connect for an empty providerName and fall back to the application icon for an empty favicon.

TabTitle supports `{app}`, `{volume}`, `{folder}` and `{path}`. Substitute once, using the volume name for the root folder and a leading slash for the path within the volume. Without a volume, use the app name for templates with location tokens. Appearance.ShowUploadProgress defaults to true and controls the temporary upload status prefix in the uploading browser tab. `Appearance.ShowNowPlaying` defaults to true and controls whether the active audio title and artist appear between any upload status and the page title. Omitting it on update preserves the current setting. The playing track stays local to the tab. ProviderIcon is the optional public image URL for the OIDC button.

Use `Icon` and `ProviderIcon` in light mode and `DarkIcon` and `DarkProviderIcon` in dark mode. Resolve each pair independently. If one URL is empty, use the other for both themes. If both are empty, use the default application or provider icon. A nonempty `Favicon` overrides the application icon in both themes.

`PUT /admin/{kind}?revision=N` accepts raw PNG files up to 2 MiB and 512 × 512 pixels for `icon`, `dark-icon`, `provider-icon`, `dark-provider-icon` and `favicon`. The web client converts images before upload. DELETE on the same path with the current revision removes only that image. Both methods require administrator access and return an updated settings view. Use the revisioned asset URLs in `appearance` from GET /me.

PUT /admin/wallpaper?revision=N uploads a raw JPEG, PNG or WebP image up to 8 MiB. DELETE on the same path removes it. Both clear WallpaperHidden and return the updated administrator settings view. GET /wallpaper is public even while hidden. Only the generated image URL appears in /me.

### RAW preview limits

`RAWPreviews` controls sensor development when a camera file has no usable embedded JPEG. `MaxFileMiB` accepts 1–256 (default 128), `TimeoutSeconds` accepts 1–600 per render (default 30) and `Concurrency` accepts 1–8 across the server (default 1). All three values must be integers. Invalid values return 400. Omitting the object or individual fields on update preserves their saved values.

Background scans, viewer requests and public links share the limit. Changes apply to queued and new work when it starts. Active renders and existing cache entries are unaffected. Raising the file size limit or timeout with disk caching enabled schedules a scan for missing previews.

### Thumbnail cache

Set `ThumbnailCacheMB` in the full settings snapshot to an integer from 0 to 1,048,576. Each unit is 1,048,576 bytes. The default is 512 and omission on update preserves the saved value. A positive limit takes effect immediately and evicts entries if needed. Zero disables disk caching and background generation while retaining existing entries.

All cache endpoints require administrator access. Usage covers all accounts.

- `POST /admin/thumbnail-cache` accepts `{}` for a missing-thumbnail scan, `{"volume":"…","path":"folder"}` for a priority scan of an indexed subtree or `{"stop":true}` to interrupt generation. A drive ID alone targets that drive. Scheduling requires disk caching and free cache space. Returns the current status.
- Status also includes `hits`, `misses`, `queued` and a `job` with `state,checked,total,failed,started,finished,manual`. Counters are process-local. No source paths are disclosed.

- `GET /admin/thumbnail-cache` returns `{"available":true,"limit":536870912,"used":8192,"entries":2,"rawPreviews":0,"paused":false}`. The limit and usage are bytes. Usage rounds each file up to a 4 KiB block. `entries` includes list and grid thumbnails and full viewer RAW previews. `rawPreviews` counts the viewer images in that total. A temporary write failure or low disk space sets `paused`. If the cache directory is unavailable, only `available:false` and the configured `limit` are returned.
- `DELETE /admin/thumbnail-cache` clears generated list and grid thumbnails and RAW previews from disk and memory, discards pending thumbnail work and returns the updated usage. It leaves originals and the settings revision unchanged. With caching enabled, later requests and scans can repopulate it. An unavailable directory returns 503. A removal failure returns 500 and some entries may already have been removed.
