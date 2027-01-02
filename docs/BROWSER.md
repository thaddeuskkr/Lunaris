# File browser and transfers

Choose a drive under **Locations**. **Private files** belongs to your account. **Shared with me** lists [items shared directly](SHARING.md#share). A drive with only Write access lets you create files and upload without seeing existing contents.

## Sidebar and account settings

- Choose your name or photo for **Settings**, **Appearance** and **Sign out**. Under **My account**, review active sessions, manage app passwords or change a local password.
- Use the button beside the app name to collapse the sidebar. On desktop, drag the sidebar’s right edge or the left edge of **Details** to resize it. Double-click to reset. With the divider focused, use the arrow keys, Home, End or Enter.
- Choose **Back to files** to return from settings or administration. Transfers continue while you switch pages.

### App passwords

Use an app password for [lunarisctl](CLI.md), [WebDAV or SFTP](PROTOCOLS.md). Open **Settings → My account → App passwords** and select **Create app password**.

1. Name the device and choose one drive or **All current and future drives**.
2. Choose **Read only** for browsing and downloading, or **File management** for changes allowed by your account. Neither option grants sharing or account management.
3. Choose an expiry (90 days by default) and select **Generate password**. Save the password now. It appears only once.

Revoke a device’s password on the same page when you no longer need it.

## Browsing folders

Choose **Go to folder** or press Ctrl+Shift+L (⌘⇧L on Mac). Type part of a path, use the arrows to choose a suggestion and press Tab to complete it. Back restores your position in a folder or search.

**Split view** opens a second location alongside the first, or below it on a phone. Use **Open in second pane** on a folder. **New** and **Upload** act on the focused pane. Check its folder before choosing files.

- Scroll to load further pages. Use **Search files** to find items beyond the visible rows. Search starts in the open folder. Creating, pasting or uploading during a search still targets that folder. Choose **Show in folder** on a result and use Back to return.
- Use **View and sort** for the layout, columns and grid size. **Reset folder view** restores your [browsing defaults](DRIVES.md#browsing-defaults).
- The **Size** column shows indexed totals for contents you can list. **Details** includes file and folder counts. Use **Recalculate size** to check external changes immediately.

## Collections and smart folders

**Recent** holds up to 100 opened or saved items. **Favourites** and each named collection hold up to 500 files and folders across drives and shares. Use **Add to collection** to save references. Removing a reference leaves the original in place. Entries follow moves within a drive and disappear if you lose access.

Choose **Save smart folder** on a [search](DRIVES.md#find-files) to rerun it with current permissions whenever you open it. A rolling date filter such as the last seven days moves with the date. Collections and smart folders are private to your account.

## Selecting and opening files

Click a name to open it. Use checkboxes, Shift-click a range or drag through empty space. The header checkbox and Ctrl+A (⌘A) select loaded items. Choose **Select all** in the selection bar to include other pages or select by [markings](MEDIA.md#review-photos). Individual actions still have batch limits.

Sorting preserves the selection, including items outside the loaded pages. Changing the folder, drive or search clears it.

- Drag between folders to move items or hold Alt to copy. **New folder with selection** groups selected items on the current drive. See [copying across drives and tabs](ORGANIZING.md).
- Paste files or screenshots with Ctrl+V (⌘V) while the folder has focus. **New → Paste from clipboard** requests image access on supported browsers.
- Use **Details** for the selection’s combined size, tags and [access](SHARING.md#review-access-and-activity). On phones, open **More** for additional actions.
- Open a PDF to read and select text one page at a time. Use the arrows beside the page number or type a number and press Enter. With the page focused, Page Up and Page Down turn pages. Use − and + to zoom and **Fit** to see the whole page. Passwords for encrypted documents stay in this tab. Lunaris loads PDF.js from your own server.
- Open **Files** in the viewer to jump to another item. See [text editing](TEXT.md), [media playback](MEDIA.md#playback-and-playlists) and [archive extraction](EXPORT.md#browse-and-extract).

## Keyboard shortcuts and details

| Action | Shortcut |
| --- | --- |
| Navigate and open | Arrow keys, Home or End, then Enter |
| Toggle selection | Space |
| Search files or transfers | / or Ctrl+K (⌘K) |
| Rename the selection | F2 |
| Review deletion | Delete (⌘⌫ on Mac) |
| Play or pause [media](MEDIA.md#playback-shortcuts) | K |
| Cancel or leave a preview | Escape |

See **Settings → Keyboard shortcuts** for the full list. Deletion is permanent unless the drive keeps [Trash and versions](DRIVES.md#trash-and-versions).

## Background jobs

You can close the tab once the server accepts a copy, move, deletion, extraction, prepared archive or bulk history action. Track it in [Transfers](#transfers). See [Undo and partial changes](ORGANIZING.md#copy-and-move-across-drives) before retrying a batch.

Jobs using overlapping paths may wait for each other. The server can run three file jobs at once, including at most two large jobs. Each account can have 16 queued and running jobs combined.

After a restart, jobs with safe checkpoints resume under the same ID. **Checking partial copy** means the server is verifying staged data for reuse. Leave the staging files and database in place. Extraction and archive creation restart from the beginning.

Cancellation keeps completed items. [Private storage moves](ADMINISTRATION.md#personal-storage-location-and-upgrades) have separate restart rules.

## Transfers

**Keep the tab open for uploads and managed downloads.** In **Transfers**, search by name, path, drive or job reference. Bulk actions affect matches only. **Transfer statistics** shows the last 30 days of activity.

| View | What you can do |
| --- | --- |
| Active | Pause, resume, retry or cancel transfers in this tab. Check background jobs and [incoming files](DRIVES.md#configure-a-drive). |
| Active → Unfinished uploads | Reselect original files or cancel saved uploads. An upload may still be running on another device. |
| History | Find completed downloads from this tab, recent uploads and finished jobs. **Show in folder** opens the actual upload destination. |

### Upload settings and progress

Under **Settings → Transfer settings**, choose how to handle name conflicts and expiry for new uploads. By default Lunaris skips identical files, keeps both when different and never expires uploads. Choose **Ask before uploading** to review conflicts. Replacements and automatic expiry require Delete.

**Bandwidth limits** apply across concurrent signed-in web transfers. Leave either field blank for unlimited speed. Use **Advanced transfer settings** to choose the number of parallel files and chunks per file within [server limits](ADMINISTRATION.md#storage-and-runtime-settings). Notification and sound preferences apply to this browser.

- Drop a folder to preserve empty subfolders when the browser supplies them. A folder picker supplies only files and their relative paths.
- Checking a file computes hashes locally. **Ready** means the server registered the upload and reserved space. The tab title counts bytes the server confirmed.
- The browser can start sending the next file while the server verifies the previous one. Uploads to the same path wait for each other. A file completes when the server publishes it.
- Changing a folder’s shares leaves queued uploads in place. People who can browse the folder may see new files as they finish. The server rechecks permissions before publication.

### Retries and resume

**Uploads.** After an interruption, choose **Resume** under **Transfers → Active → Unfinished uploads** and reselect the original file. You can also reselect an uploaded folder at its original destination. Lunaris rechecks the source and skips verified chunks. Items marked **Only in this tab** have no confirmed server record.

Lunaris retries temporary failures with increasing delays. Check permission, conflict or storage errors before retrying manually. Pausing keeps the storage reservation. Opening history does not reset the [inactivity timer](ADMINISTRATION.md#storage-and-runtime-settings).

**Downloads.** With a writable save picker, pause and resume individual files in the open tab. The browser retries up to six times and reuses bytes only after the server confirms the file and range. Otherwise use the browser’s download manager. Streamed archives restart from zero. Choose a [prepared ZIP](EXPORT.md#prepared-archives) for resumable archive downloads.

### Cancellation and expiry

**Cancel all** affects active transfers in this tab. Use **Cancel waiting uploads** separately to discard saved chunks under **Unfinished uploads**. Completed files remain. If a cancellation loses its connection, reopen Lunaris in the same browser and account. Pending requests depend on browser storage. A delayed retry skips busy or resumed uploads.

**Delete file** in History removes an unchanged upload within 24 hours of completion and respects retention. Deleting a replacement does not restore the old file. Automatic expiry starts at completion and permanently deletes unchanged files, even on drives with retention. See [storage limits](ADMINISTRATION.md#storage-limits) and [deduplication](DRIVES.md#upload-deduplication).
