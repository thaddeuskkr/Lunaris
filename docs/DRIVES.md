# Search, drive rules and recovery

## Find files

Search from the current folder or open the search filters to combine name, path, exclusions, extension, type, size, modified date, capture date and media tags. Drop a local file in the matching area to find identical copies on drives you can browse and read. The browser computes a fingerprint locally. Only the fingerprint is sent for that search.

Duplicate results group matching files on one drive. Matching names alone do not count. Check the paths and contents before removing any copy. Outside changes can make results stale, and two names can refer to the same disk allocation. Use the default **Favourites** collection or create a named personal collection in the sidebar. Each holds up to 500 files and folders across drives. Favourites and named collections can also include [shared files and folders](SHARING.md) you can view. Open **Recent** for your last 100 items across drives and shares. **Save smart folder** on a search stores its scope and filters. The next time you open it, Lunaris runs the search again with your current permissions. The page has its own search, list and grid views. Entries follow renames and moves within a drive. Losing access hides them.

**View and sort** includes the option to hide dotfiles. Press Ctrl+Shift+. or Command+Shift+. to toggle them. This display preference leaves access unchanged. Administrators can prohibit access to hidden entries for non-admins in the drive rules.

### Browsing defaults

Open **Administration → Server → Browsing** to choose a sort field and direction, hide paired RAW files or filter files by photo flag, colour, tag text and extension. Initially, files appear in ascending name order with no filters and both halves of a pair visible. For a photography drive, try **Capture date**, **Descending** and **Hide paired RAWs**. Open a JPEG and select **View RAW** to see its original.

To change just one drive, open its [Drive rules](#configure-a-drive) and select **Override server defaults for this drive**. This starts with a copy of the server settings. Clear the checkbox and save to follow future server changes again.

Filters apply together in the current folder and keep subfolders visible. Enter extensions separated by commas, such as `jpg, jpeg, png`. **Tag contains** matches part of a custom or embedded tag. Anyone receiving these defaults can see the filter text. Results use the markings each person can access, so a private pick stays private. Search has its own filters. These choices leave permissions and public links unchanged.

Use **View and sort** to change the order or RAW visibility. To see files excluded by the filters, choose **Clear folder filters** beside the filter summary. Lunaris remembers these choices and the view, visible columns and grid density per account, drive and folder in this browser. **View and sort → Reset folder view** clears them and applies the current drive or server settings.

### How the index works

Lunaris inventories enabled drives at startup, after changes and about every five minutes. A background worker reads regular files to compute fingerprints and extract [media metadata](MEDIA.md). Expect extra disk reads on first use. Keep the SQLite directory private. It contains filenames, paths, fingerprints and metadata from shared and private storage.

Ordinary browsing reads the filesystem. Simple name searches can fall back to a live scan while indexing. Advanced filters use the index and may return incomplete results during a scan. Changes made directly on disk may need a rescan. The server rechecks current access and filesystem entries before returning results.

In the search panel, open **Index** to check progress. A shared-drive administrator or personal drive owner can request a rescan or integrity check. Save the weekly check option to enable recurring reads of file contents. A mismatch for the same inode, size and modification time flags a file for review and excludes its previous fingerprint from reuse. A changed filesystem stamp establishes a new baseline. Verification cannot distinguish every external edit from corruption, repair a damaged copy or replace a backup.

## Configure a drive

Open **Administration → Volumes**, choose a drive, and expand **Drive rules** in its details. For your own private storage, open **Settings → My account**. The bottom bar counts edits. **Discard** restores the saved values. **Save** commits the draft, including any changes to shared volume details. Reopen the drive if someone else changed its rules first.

Choose **Restrict a folder** to narrow access for one user or group. Pick the folder with **Browse folders** or type its path after the drive name. For example, to limit access to `Projects / Album / Originals`, select the Projects drive and enter `Album/Originals`. Check the displayed destination before saving. You may set a rule for a future path. Expand the restrictions on the **Access** tab to compare saved access with pending rules and grants. Each user’s preview lists the resulting permissions and the individual and group rules that apply. Choose **Edit folder rule** to jump to its path in **Details**. Each tab saves its changes separately.

- **Access.** User and group grants combine. Every matching folder restriction then removes rights outside its mask. Rules use drive-relative paths and apply to descendants. Moving a directory does not move the path rule. Administrators bypass shared-drive restrictions. Private storage remains owner-only.
- **Move.** Rename and move require Write and Move. Old Delete grants also receive Move on upgrade. Review those grants if you want to separate the two. Cross-drive moves also require source Read and Delete. See [organizing files](ORGANIZING.md).
- **Upload limits.** Set minimum and maximum bytes per file, total file count, free disk space to keep and per-account hourly counts or bytes. Zero turns off the corresponding limit. Guest uploads charge the link creator. Reservations count toward limits, including the new file during replacement. Cancelling a job frees its storage reservation but does not erase the admission from the hourly window. Limits can require a directory walk. External writers can consume space independently.
- **Date folders.** Browser and guest uploads can go into UTC year/month or year/month/day subfolders below the chosen folder. A resumed upload keeps its original destination. CLI and mount clients use literal paths.
- **Incoming transfers.** Enable this on a shared drive to let other users with List and Read see new signed-in transfers in **Transfers** and start downloading verified chunks before completion. Guest jobs are excluded. Progress and time remaining are estimates. If a stream stalls for two minutes, access changes or the transfer fails, wait for publication and download again. Turning the setting off ends live sharing of existing transfers.
- **Recent uploads.** Administrators can review up to 100 recent shared-drive publications from the past 30 days, including guest activity.

### Upload deduplication

Choose **Drive rules → Uploads → Deduplication** separately for each drive. The setting applies to new duplicate uploads. Changing it leaves existing links in place.

| Mode | How Lunaris stores a verified match |
| --- | --- |
| **Automatic** (default) | Use a copy-on-write filesystem clone when available. Otherwise make a full copy. Both files can be edited independently. |
| **Hard links** | Try a clone first. If cloning is unavailable, use a hard link for eligible files and a full copy for other matches. |
| **Disabled** | Make an independent full copy, even when cloning is available. |

All modes can save upload bandwidth. Lunaris checks your own uploads and accessible indexed files without another owner on the same drive. It verifies the bytes before reuse. Each name counts in full toward quotas.

**Use Hard links only when Lunaris manages all writes.** An external in-place edit changes every linked copy. Linux ext4 supports hard links and lacks filesystem cloning. On a drive that supports cloning, both Automatic and Hard links prefer independent clones.

Hard linking requires a new destination, matching modification times and compatible folder restrictions. Every existing name must belong to a verified upload by the same user on that drive. Unknown links, public file or folder links, and unowned indexed sources disqualify a match. Lunaris checks again at publication. Changes to permissions or sharing after publication do not split existing links.

## Trash and versions

**Deletion is permanent by default.** Enable retention separately for each drive. The period applies to new deletions and file replacements. Automatic upload expiry remains permanent. Changes made outside Lunaris bypass retention. Turning retention off leaves existing entries available until their original expiry.

When you move a hard-linked file or a folder containing one to Trash, Lunaris snapshots linked files before moving the item. Editing a remaining name cannot change the saved contents. Allow enough space for an independent copy if cloning is unavailable. If snapshot creation fails, the original stays in place. This protection applies to new deletions in every mode. Existing Trash entries are unchanged.

Open **Trash and versions** in the sidebar to search a drive’s retained paths and filter deleted items or versions. Use **File history** in a file’s menu to narrow the page to its path. On shared drives, entries are visible to the person who made the change and administrators, subject to current List and Read access. Guest changes are visible to administrators. Only the owner sees their private drive’s history.

Use **Restore all** or **Delete all** to act on eligible copies in the current view, including results beyond **Load more**. The checkbox above the list selects all of them. If you select only some rows, **Restore** and **Delete** act on those rows. Review the count and drive before confirming permanent deletion. New copies created after the review are excluded.

The toolbar queues one server job for up to 100,000 copies. Narrow the search for larger sets. Once the job is queued, you can close the tab. **Transfers → Active** shows item progress and failed jobs. **History** shows completed and cancelled jobs. The individual icons on each row still act immediately on that copy.

If the server restarts, the same job resumes automatically. Lunaris remembers the exact copies you selected, even when you chose **Delete all**. Completed items are skipped and later deletions stay in Trash. If a copy or destination changed and Lunaris cannot verify the result, the item stays unresolved for review. **Retry** processes only outstanding copies. When the original page stays open, failed items remain selected with an explanation. Cancelling stops at an item boundary, leaves completed changes in place and prevents automatic resume.

- **Restore** requires Write. If a restore fails, **Try again** on that row retries the same item. The original parent must exist. A file restored to an occupied path gets a new name. A folder requires its original name to be free. Restore creates fresh file identities, so previous public links stay invalid.
- **Delete permanently** requires Delete and asks for confirmation. Expired entries are cleaned up periodically while storage is available.
- Retained contents occupy space under a reserved hidden directory on the source drive. They still count toward logical quotas. Include the full drive and database in backups. Restore or purge retained entries before detaching the drive.

