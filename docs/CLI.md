# Lunaris command-line client

`lunarisctl` browses drives, finds matching files, transfers data and syncs a local directory to Lunaris. It talks to the same HTTP API as the browser. The client runs independently of the Lunaris server on macOS and Linux.

## Connect

Build with Go 1.27 or newer from the repository root. The CLI has no runtime dependencies beyond the operating system.

```sh
go install ./cmd/lunarisctl
```

Put your Go installation's binary directory on `PATH`. To use a specific destination instead, build with `go build -o /path/to/lunarisctl ./cmd/lunarisctl`.

1. Open **Settings → My account → App passwords**. Choose **Create app password**, select a drive, access level and expiry, then generate the password. Read only is sufficient for browsing and downloading. File management also allows changes your account can perform on the selected drive.
2. Save the password alone in a private regular file you own, outside your transfer sources. Use mode `0600` or `0400`. This password is displayed once. You can revoke it in My account.
3. Set the origin and credential file, then list available drives.

```sh
export LUNARIS_URL=https://files.example.com
export LUNARIS_TOKEN_FILE="$HOME/.config/lunaris/token"
lunarisctl drives
```

For automation, a secret manager can set `LUNARIS_TOKEN` instead. Supply exactly one credential source. Keep secrets out of command arguments, shell history and logs. The client rejects redirects and URLs containing credentials, paths, queries or fragments. Use HTTPS except for loopback development, for example `http://127.0.0.1:8080`.

## Browse and search

Use the first column of `drives` as the drive ID. The permission letters include `l` for List, `r` for Read, `w` for Write, `d` for Delete and `m` for Move. App passwords cannot create public links. Remote folders use forward slashes, relative to the drive root. Omit the folder for the root. Put command options before positional arguments. Use `--` to end option processing.

```sh
drive=YOUR_DRIVE_ID
lunarisctl ls "$drive"
lunarisctl ls "$drive" "Photos/Summer"
lunarisctl search --in Photos --ext jpg,jpeg --from 2026-01-01 "$drive" sunset
lunarisctl search --tags "portrait Nikon" --taken 2026-05-14 "$drive"
lunarisctl search --duplicates "$drive"
lunarisctl match --in Photos "$drive" ./local.jpg
```

The first column of a file listing is the file ID. Remaining columns show type, size in bytes and quoted path. Folder sizes in listings describe the directory entry. Duplicate results include a content fingerprint for grouping. The client retrieves each page automatically.

- `search` accepts a name substring, filters, or both. `--within` and `--exclude` match paths. `--kind` accepts `file` or `folder`. `--min` and `--max` are byte counts. `--from` is inclusive and `--until` exclusive. Both accept a UTC date or Unix milliseconds. `--integrity` shows entries flagged by the server.
- `match` sends a fingerprint computed locally, without uploading the file. The command accepts several local files.
- Results can be incomplete while the index refreshes. A warning on standard error indicates pending work or a failed scan. A file changed by another program may take time to appear.

## Transfer files

```sh
lunarisctl put --to Photos --chunks 4 "$drive" ./trip ./cover.jpg
lunarisctl get FILE_ID ./download.jpg
```

`put` uploads the named files and folders, retaining the top-level folder name, empty subdirectories and file modification times. It includes ordinary dotfiles. It refuses symbolic links, special files, the configured token file and reserved `.lunaris*` names. The client handles one file at a time with one to eight concurrent chunks per file, default three.

Choose a conflict policy with `--policy`.

| Policy | Effect at an existing filename |
| --- | --- |
| `skip` (default) | Skip an identical file when readable and listable. Keep both otherwise. |
| `rename` | Keep both using a new name. |
| `fail` | Stop on conflict. |
| `newer` | Replace only if the local file is newer and different. |
| `different` | Replace if the content differs. |
| `replace` | Overwrite the destination file. |

`put` and `sync --apply` read **Automatic upload retries** once per command at the first upload. The server default is six retries. Older servers without the setting use four. The limit applies to each chunk across verification passes. Starting, finishing and repairing each file share a separate retry count. Zero disables automatic upload retries.

Replacement policies require Delete permission. Run the same command after interruption. For uploads, keep the same source, destination, login and policy. The client hashes the file again using the browser's chunk boundaries. It requests the missing chunks, sends repeated content once where possible and retries transient failures or verification errors. A pending upload with different conflict or expiry settings must be resumed with its original settings or cancelled in **Transfers**. Only files with a completed server response are reported as successful. Repeating `put --policy rename` on a completed file creates another copy.

`get` requires a file ID and a new local filename inside an existing directory. A private `.lunaris-get-*` directory holds interrupted work beside the destination. Keep it in place to resume. The client rechecks the saved prefix against its local SHA-256 checkpoint and requests the remaining bytes with Range and If-Range. A changed server file restarts the transfer. An inconsistent partial response stops the download. An abrupt process termination can lose uncheckpointed progress. Publication uses a hard link to avoid overwriting an existing file. The final SHA-256 is computed locally.

## Sync a local directory to a remote folder

```sh
lunarisctl sync "$drive" ./trip Photos/Summer
lunarisctl sync --apply "$drive" ./trip Photos/Summer
```

Sync maps the **contents** of `./trip` into `Photos/Summer`. By default, `sync` previews changes. `--dry-run` explicitly requests this preview. Only `--apply` changes remote files. No sync mode changes the local tree.

- New files and empty folders are added. Identical files are left alone. For same-size files, an index miss can require downloading the remote bytes to compare content.
- Changed files at the same path stop the plan unless `--replace` is set. This opts into overwriting different remote files, including newer ones. A file/folder type conflict always stops the plan.
- Remote-only entries stay in place unless you also choose `--prune`. Preview both options together before applying them.

```sh
lunarisctl sync --dry-run --replace --prune "$drive" ./trip Photos/Summer
lunarisctl sync --apply --replace --prune "$drive" ./trip Photos/Summer
```

**Pruning deletes remote-only entries.** Use a dedicated destination and keep backups. The client refuses to prune at the drive root or from an empty source. Pruning starts only after uploads finish and the client rechecks the local tree for changes and readability. It removes children first and asks the server to remove each unchanged entry individually. Hidden children or newly added files prevent removal of their parent directory. Replacements and deletions follow the drive’s retention policy. CLI transfers use the literal destination path even on drives with automatic date folders.

Sync needs List and Read. Changes also require the corresponding Write or Delete grants. Each run takes a fresh inventory. Keep both trees stable during a run. Changes are not transactional across files. On failure, earlier operations may have completed. Review the results, then retry. A successful command exits with status 0. Errors and unresolved conflicts use status 1.

## Conditional deletion API

The client uses [HTTP API v1](API.md) with an Authorization Bearer app password and the `X-Lunaris: 1` header. Upload initiation adds `?strict=1` to reject a pending job with a different policy, expiry or destination.

Request `GET /api/v1/files?volume=…&path=…&versions=1` with List and Read to include an opaque `Version` on each item. To remove one entry, send `POST /api/v1/prune` with JSON fields `volume`, `id`, `path` and `version` from that listing. List, Read and Delete are required. The server checks the current path, durable ID and filesystem identity. For files, size and modification time are also part of the version. For directories, the folder must be empty. Success returns JSON `true`. A changed item or nonempty folder returns 409. Versions describe filesystem identity and metadata, not a byte-level snapshot. External edits that preserve identity, size and modification time may be undetectable.
