# Organizing files

## Copy and move across drives

Select files or folders and choose **Copy** or **Cut**. Open the destination folder and choose **Paste here**. The clipboard shows the source and, across drives or in search, the destination. You can paste in another Lunaris tab signed in to the same account on the same origin. Escape clears the current selection or search before cancelling a pending paste. Use **Cancel paste** to clear the clipboard in all connected tabs.

The clipboard stays in memory. Tabs exchange names and paths through the browser’s BroadcastChannel API. It never writes file contents to the OS clipboard. When all Lunaris tabs close, the selection is gone. In browsers without BroadcastChannel, copying still works within one tab.

A cross-drive copy requires Read on the source, List for folders, and Write on the destination. Moving across drives additionally requires Write, Move and Delete on the source. Destination storage limits still apply. A folder containing an unsupported entry such as a symlink cannot be moved across drives. On a collision, **Keep both** appends a number, **Skip** leaves that item alone and **Replace** is available for regular files with Delete permission at the destination. **Apply to all conflicts** leaves incompatible items on Keep both. Folders are never merged or replaced. Review public links and access changes first. A reviewed plan can become stale, in which case refresh and try again.

After review, Lunaris queues copies, moves, new folders with a selection and deletions on the server. You can keep working or close the tab after submission. **Transfers → Active** shows queued and running work. Cancelling a job leaves already published items in place.

Lunaris can move a file or folder between two drives on the same filesystem with one atomic rename. This uses no extra file data. Lunaris first checks every file in a folder against the destination rules.

Across filesystems, Lunaris copies the item to the destination and verifies both copies before removing the original. It also uses this method when the source keeps Trash, the item contains hard-linked files or a partial copy is ready to resume. Allow enough free disk space for the staged copy. Progress includes both verification reads.

Your account only needs quota for the increase in usage. For example, moving your own 10 GB file to a shared drive at a full account quota works if the source has Trash disabled and the destination allows another 10 GB. With Trash enabled, the original still counts until it expires or you permanently delete it.

A successful move, rename or retained deletion can offer **Undo** in the bottom notice. The server checks the original account, rights, path and identity again. If the notice disappears, open **Recent actions** beside the search bar. The list stays in this browser tab across reloads. For server jobs, **Transfers → History** also offers Undo, even if the tab was closed when the job finished. Undo expires after five minutes and never overwrites another file. Undoing a move across drives starts another server job under the same rules. Replacements and permanent deletions cannot be undone this way. Check **Trash and versions** if retention is enabled.

Cross-drive moves give the destination new file IDs, even after an atomic rename. Links to the source do not follow the move. If a verified copy finishes but the source cannot be removed, check both locations before retrying. In a batch, completed changes are kept if a later item fails.

## Batch rename

Select several items and choose **Batch rename** from their menu, or press **F2**. Choose a preset or edit **Name pattern**. The preview shows each old and new path before you confirm. Select **Save preset** to keep a named pattern, replacement and numbering options for your account in this browser. Select a saved preset and choose **Remove preset** to forget it.

| Field | Substitution |
| --- | --- |
| `{name}` | Existing name without the last extension, after replacement |
| `{ext}` | Extension including its dot, empty for folders and extensionless names |
| `{n}` | Sequence in selection order, starting at **Start at**, padded to **Minimum digits** |
| `{date}` | Modification date in UTC |
| `{folder}` | Parent folder name |
| `{taken}`, `{camera}` | Capture date and camera from indexed photo metadata |
| `{width}`, `{height}` | Indexed image dimensions |
| `{artist}`, `{album}`, `{title}` | Indexed media tags |

**Find** and **Replace with** change the name before the pattern is applied. Enable **Regular expression** for Go regular expressions and capture references such as `$1`. For example, finding `^IMG_([0-9]+)$`, replacing with `Photo-$1`, and using `{name}{ext}` turns `IMG_42.jpg` into `Photo-42.jpg`.

Keep `{ext}` in the pattern to preserve file extensions. Missing fields, invalid names, occupied destinations and duplicate results block the batch. Rename a folder and its descendants separately. Renames preserve existing file IDs. Indexed fields require Read and current metadata.

## HTTP API

Authenticated requests use the normal [v1 mutation header](API.md). For a cross-drive operation, send `POST /files` with a source `volume`, destination `toVolume`, destination folder `to`, source-relative `paths` and `op` set to `copy` or `move`. Omitting `toVolume` keeps the current drive.

Use `POST /rename` to preview 1–5000 items with List, Write and Move. An example request follows.

```json
{
  "volume": "volume-id",
  "paths": ["Album/a.jpg", "Album/b.jpg"],
  "template": "Photo {n}{ext}",
  "start": 1,
  "digits": 3,
  "find": "",
  "replace": "",
  "regex": false
}
```

The response includes `rows` with `before`, `after` and optional `error`, the counts `changes` and `issues`, `accessWarning` when a rename changes access rules, and a `proof` of the current preview. Send the same request with `apply` set to the proof to confirm. The server recomputes the plan and rejects stale previews or conflicts before renaming. A filesystem failure during execution can leave earlier changes in place. `X-Lunaris-Failed-Index` identifies the zero-based item where execution stopped.
