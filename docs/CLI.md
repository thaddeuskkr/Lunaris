# Lunaris command-line client

`lunarisctl` browses drives, finds matching files, transfers data and syncs a local directory to Lunaris. It talks to the same HTTP API as the browser. The client runs independently of the Lunaris server on macOS and Linux.

## Connect

Build with Go 1.27 or newer from the repository root. Use `make cli` to build `./lunarisctl`, or install it on your Go binary path.

```sh
go install ./cmd/lunarisctl
```

The examples assume `lunarisctl` is on your `PATH`.

Create an [app password](BROWSER.md#app-passwords). Save it alone in a private regular file you own outside your transfer sources. Use mode `0600` or `0400`. Set the server origin and credential file, then list available drives.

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

`put` uploads the named files and folders, retaining the top-level folder name, empty subdirectories and file modification times. It includes ordinary dotfiles. It refuses symbolic links, special files, the configured token file and reserved `.lunaris*` names. Both `put` and `sync` handle one file at a time. Set `--chunks` from 1 to 8, with a default of 3.

Choose a conflict policy with `--policy`.

| Policy | Effect at an existing filename |
| --- | --- |
| `skip` (default) | Skip an identical file when readable and listable. Keep both otherwise. |
| `rename` | Keep both using a new name. |
| `fail` | Stop on conflict. |
| `newer` | Replace only if the local file is newer and different. |
| `different` | Replace if the content differs. |
| `replace` | Overwrite the destination file. |

`replace`, `newer` and `different` require Delete. The last two also require List and Read to compare files.

### Resume an interrupted transfer

- **Upload.** Run the same command with the original source, destination, login and policy. The client rehashes the file and sends missing chunks. Cancel a conflicting pending upload in [Transfers](BROWSER.md#cancellation-and-expiry) before changing its settings. Repeating `put --policy rename` after completion creates another copy.
- **Download.** Run `get` again with the same file ID and destination. Keep the private `.lunaris-get-*` directory beside it. The client verifies the saved prefix and resumes from its checkpoint. A changed source restarts the download. The destination directory must exist and support hard links. The client never overwrites an existing file.

`put` and `sync --apply` read [Automatic upload retries](ADMINISTRATION.md#storage-and-runtime-settings) at the first upload of each command.

## Sync a local directory to a remote folder

```sh
lunarisctl sync "$drive" ./trip Photos/Summer
lunarisctl sync --apply "$drive" ./trip Photos/Summer
```

Sync maps the **contents** of `./trip` into `Photos/Summer`. Omit the remote folder to target the drive root. By default, `sync` previews changes. `--dry-run` explicitly requests this preview. Only `--apply` changes remote files. No sync mode changes the local tree.

- New files and empty folders are added. Identical files are left alone. For same-size files, an index miss can require downloading the remote bytes to compare content.
- Changed files at the same path stop the plan unless `--replace` is set. This opts into overwriting different remote files, including newer ones. A file/folder type conflict always stops the plan.
- Remote-only entries stay in place unless you also choose `--prune`. Preview both options together before applying them.

```sh
lunarisctl sync --dry-run --replace --prune "$drive" ./trip Photos/Summer
lunarisctl sync --apply --replace --prune "$drive" ./trip Photos/Summer
```

**Pruning deletes remote-only entries.** Use a dedicated destination and keep backups. The client refuses to prune at the drive root or from an empty source. Pruning starts only after uploads finish and the client rechecks the local tree for changes and readability. It removes children first using [conditional deletion](API.md#conditional-deletion). Hidden children or newly added files prevent removal of their parent directory. Replacements and deletions follow the drive’s retention policy. CLI transfers use the literal destination path even on drives with automatic date folders.

Sync needs List and Read. Changes also require the corresponding Write or Delete grants. Each run takes a fresh inventory. Keep both trees stable during a run. Changes are not transactional across files. On failure, earlier operations may have completed. Review the results, then retry. A successful command exits with status 0. Errors and unresolved conflicts use status 1.
