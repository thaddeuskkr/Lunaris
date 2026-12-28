# Download and extract archives

## Download an archive

Select one or more items and open the actions menu. Choose **Download archive** for ZIP, TAR, TAR.GZ or TAR.XZ. Use the right arrow to open the formats menu and the left arrow to return. The selection bar still defaults to ZIP for folders and multiple items.

| Format | File extension | When to choose it |
| --- | --- | --- |
| ZIP | `.zip` | Broad compatibility, including public folder downloads |
| TAR | `.tar` | A single uncompressed stream with low CPU use |
| TAR.GZ | `.tar.gz` | Gzip compression and broad Unix tool support |
| TAR.XZ | `.tar.xz` | XZ compression when smaller transfers are worth the extra CPU time |

The standard archive actions stream directly from storage. They preserve drive-relative paths and empty folders. Selecting a folder alongside one of its children includes the child once. List and Read are required. The server filters restricted descendants and skips reserved entries, links and special files. Public links continue to use ZIP.

Lunaris accepts up to 5,000 selected paths per request. A single archive can contain up to 100,000 entries and 32 MiB of entry names. The server runs at most two TAR.GZ or TAR.XZ compression jobs at once. If a job is busy, retry later. A network failure, a file changing while it is read, or a limit reached after streaming starts can interrupt a download. Retry the archive from the beginning. Keep the selection stable while downloading.

## Prepared archives

Choose **Download archive → Prepare resumable ZIP** for a download that can survive a dropped connection. Open **Transfers → Server jobs** to download the result. Browser download managers and HTTP clients can resume using the original URL and ETag for 24 hours after completion, including after a server restart. Removing the prepared archive deletes its temporary copy. It does not change the originals.

The worker needs free space for the complete archive and a file manifest in `prepared/` under `LUNARIS_DATA_DIR`. Keep the data directory private. These temporary copies consume server disk space outside account quotas. The worker checks free space every 8 MiB and stops below a 512 MiB reserve. Expired and interrupted files are cleaned up by the queue worker. Each request rechecks the owner, current permissions and all archived entries. After a file changes or a folder becomes inaccessible, prepare a fresh archive.

### HTTP API

Send the same JSON to either archive route. The optional `format` is `zip` by default and also accepts `tar`, `tar.gz` and `tar.xz`.

```json
{
    "volume": "DRIVE_ID",
    "paths": ["Photos/Summer", "Photos/notes.txt"],
    "format": "tar.gz"
}
```

- `POST /api/v1/archive` streams the archive immediately.
- `POST /api/v1/archives` returns a temporary ID. Use `GET /api/v1/archives/{id}` within two minutes as the same signed-in user. Access is checked again before downloading.

Use the [v1 API](API.md) authentication and mutation headers. The download filename uses the configured app name and selected extension.

## Browse and extract

Open a ZIP, TAR, TAR.GZ, TGZ, TAR.XZ or TXZ file. Browse folders or search within a folder. Select a folder to include its descendants or choose individual files. **Extract** writes the selection with its directory structure into a new folder beside the archive. Existing destinations are protected against overwriting. You need List and Read to browse and List and Write for the destination.

The server checks names and sizes before writing, reserves storage, stages the selection and rechecks access before publication. Links, special files, encrypted ZIP entries, conflicting paths and reserved names are rejected. Archive ownership, permissions and executable bits are discarded. Files inside an archive may still be untrusted.

Limits include 10,000 entries including implicit directories, 2 MiB of names, 48 path components, 8 GiB of source data and 8 GiB expanded. Expansion is also capped at 200 times the source size plus 64 MiB. ZIP directory reads are bounded at 8 MiB and XZ dictionaries at 32 MiB. Each request has a two-minute processing budget and shares two processing slots with compressed TAR downloads. Larger exports may need to be downloaded and opened locally.
