# Organizing files

## Copy and move across drives

Select files or folders and choose **Copy** or **Cut**. Open the destination folder and choose **Paste here**. The clipboard shows the source and, across drives or in search, the destination. You can paste in another Lunaris tab signed in to the same account on the same origin. Escape clears the current selection or search before cancelling a pending paste. Use **Cancel paste** to clear the clipboard in all connected tabs.

Lunaris keeps copied names and paths in memory and shares them across tabs using BroadcastChannel when available. File contents stay off the system clipboard. Closing all Lunaris tabs clears the selection.

A cross-drive copy requires Read on the source, List for folders, and Write on the destination. Moving across drives additionally requires Write, Move and Delete on the source. Destination storage limits still apply. A folder containing an unsupported entry such as a symlink cannot be moved across drives. On a collision, **Keep both** appends a number, **Skip** leaves that item alone and **Replace** is available for regular files with Delete permission at the destination. **Apply to all conflicts** leaves incompatible items on Keep both. Folders are never merged or replaced. Review public links and access changes first. A reviewed plan can become stale, in which case refresh and try again.

After review, check the [background job](BROWSER.md#background-jobs) in **Transfers → Active**.

On the same filesystem, a move can use an atomic rename after checking destination rules for every file. Across filesystems, Lunaris copies the item and verifies both copies before removing the original. It also stages a copy when the source keeps Trash, the item contains hard links or a partial copy can resume. Allow space for the full staged copy and time for both verification reads.

Your account only needs quota for the increase in usage. For example, moving your own 10 GB file to a shared drive at a full account quota works if the source has Trash disabled and the destination allows another 10 GB. With Trash enabled, the original still counts until it expires or you permanently delete it.

For five minutes after an eligible move, rename or retained deletion, choose **Undo** in the notice or **Recent actions** beside search. Recent actions survive reloads in this tab. Server jobs also offer Undo in **Transfers → History**, even if the tab was closed.

Undo checks current permissions and file identity and never overwrites another file. Reversing a cross-drive move starts another job. For replacements, check [Trash and versions](DRIVES.md#trash-and-versions). Permanent deletions cannot be undone.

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

See the [batch rename API](API.md#batch-rename) for programmatic previews and confirmation.
