# Lunaris

Lunaris is a self-hosted file manager for existing directories. A single Go executable serves the embedded React interface and [versioned HTTP API](docs/API.md). SQLite stores identities, access rules, persistent IDs, and upload records. The files stay in their original directory trees.

![Lunaris list view](docs/desktop.png)

[Shared drives and private files](docs/empty.png) · [Dark list](docs/dark-list.png) · [Dark grid](docs/dark.png) · [Collapsed sidebar](docs/collapsed.png) · [Batch actions](docs/selection.png) · [Mobile layout](docs/mobile.png) · [Administration](docs/settings.png) · [Mobile settings](docs/settings-mobile.png)

On desktop, hover anywhere along the right edge of the sidebar or the left edge of **Details** to reveal the resize guide. Drag anywhere along that edge to resize the panel, or double-click to restore its default width. The browser remembers each width separately. With the guide focused, use the left and right arrow keys to resize, Home or End for the minimum or maximum width, and Enter to reset. Press Escape to cancel a drag.

Use the button beside the app name to collapse the sidebar to icons. The browser remembers whether the sidebar is collapsed. Opening a folder expands its path in the sidebar. Use **Back to files** below the app name to return from another page. On smaller screens, the return button sits beside the sidebar toggle in the header.

## First start

With a prebuilt executable, run `./lunaris` in the directory where you want to keep your data. To build from source on macOS or Linux, use Go 1.26+ and Node.js 24+.

```sh
make build
./lunaris
```

Open [127.0.0.1:8080](http://127.0.0.1:8080) and enter the **one-time setup token** printed at startup. Keep the log private. The token changes each time an unconfigured instance starts. It stops working when setup succeeds.

1. Choose local accounts, OpenID Connect (OIDC), or both. Local authentication requires an administrator username and a password of 12–72 bytes.
2. Add one or more shared volumes. The first defaults to **Shared storage**. Enter paths on the server. The default `./storage` is created if needed when running without a storage boundary. Other directories must exist. Paths resolve from the server working directory. The first volume must be writable for personal storage.
3. Review the selection or enter your identity provider details, then finish setup and sign in.

[Local sign-in](docs/login.png) · [OpenID Connect](docs/login-oidc.png) · [Mobile sign-in](docs/login-mobile.png) · [Desktop setup](docs/setup.png) · [Mobile setup](docs/setup-mobile.png) · [Appearance settings](docs/settings.png) · [Branding](docs/branding.png) · [Branded sign-in](docs/branded-login.png)

## Environment

Lunaris stores runtime settings in SQLite. The process reads these deployment variables on startup.

| Variable               | Default                               | Purpose                                                                                                                                                                                        |
| ---------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LUNARIS_LISTEN`       | `127.0.0.1:8080`                      | HTTP listener, including port.                                                                                                                                                                 |
| `LUNARIS_PUBLIC_URL`   | HTTP origin derived from the listener | Exact browser origin for request checks, cookies and OIDC callbacks. Wildcard listeners default to 127.0.0.1 with the listening port. Set this explicitly for a proxy, HTTPS or remote access. |
| `LUNARIS_DATA_DIR`     | `./data`                              | Private directory containing lunaris.db and its SQLite sidecars.                                                                                                                               |
| `LUNARIS_STORAGE_BASE` | Unset                                 | Optional existing parent directory restricting the paths administrators can connect. Paths are checked after resolving symlinks.                                                               |

For example, behind a local TLS reverse proxy, run the following.

```sh
LUNARIS_PUBLIC_URL=https://files.example.com \
LUNARIS_DATA_DIR=/var/lib/lunaris \
LUNARIS_STORAGE_BASE=/srv/files ./lunaris
```

**Treat administrators as trusted operators.** Without a storage boundary, they can connect accessible directories outside the data directory. Limit the service account’s filesystem permissions. Use a dedicated storage boundary or container mounts when other people administer the service. The database contains the OIDC client secret and password hashes. Restrict access to it and its backups.

### Upgrading from the YAML prototype

Back up your data first. Set the data directory to your existing SQLite directory and keep the same volume paths. The server no longer reads YAML, `LUNARIS_ADMIN_PASSWORD` or `LUNARIS_OIDC_SECRET`. An existing database without stored runtime settings goes through the token-protected wizard once. Existing accounts, groups, volumes, grants, IDs and uploads are preserved. Sessions are cleared. Re-enter provider settings and reapply appearance, session lifetime and hard-link preferences. If the database already has an enabled local administrator, the wizard keeps its password. Selecting a new empty data directory creates a separate installation.

## Docker Compose

The supplied [Compose deployment](compose.yaml) publishes port 8080 on host loopback and restricts roots to `/app/storage`. It builds the executable inside the image.

```sh
mkdir -p data storage
chmod 700 data
export LUNARIS_UID="$(id -u)" LUNARIS_GID="$(id -g)"
docker compose up -d --build
docker compose logs lunaris
```

Use the setup token in the logs and open [127.0.0.1:8080](http://127.0.0.1:8080). The default volume path `./storage` resolves to `/app/storage`. For multiple volumes, bind each existing directory under a separate subdirectory of `/app/storage` and choose those subdirectories during setup. The web UI can only select directories visible inside the container. Adding a host mount requires recreating the container. Keep its unprivileged UID/GID consistent across upgrades. Set `LUNARIS_PUBLIC_URL` in the Compose environment for a different external origin.

## Accounts and access

To manage the server, select your name or photo at the bottom of the sidebar and choose **Administration**. Only administrators see this option. Signed-in administrators can bookmark `/admin/users`, `/admin/groups`, `/admin/volumes` and `/admin/settings`. **Back to files** returns to the open folder when you stay in the same tab. Transfers continue while you manage the server. Browser Back and Forward also follow folder navigation and opening a user, group or volume from its list.

When you edit a user, group, volume or server setting, a floating bar shows the number of unsaved changes. **Save** applies the edits in the current form. **Discard** restores its saved values. Personal **Transfer settings** use the same bar. All four tabs in **Administration → Settings** share one form. Dots mark edited tabs and the save bar names them. Save before leaving the form. Theme mode and published images take effect immediately. **Discard** leaves them in place. If another tab saves server settings first, Lunaris combines independent edits and asks you to resolve conflicting fields before saving again.

**Locations** lists the shared drives you can access, followed by **Private files**. Lunaris opens the first shared drive you can browse and remembers your selection in this browser. If you have no shared access, only **Private files** appears. A shared volume configured as **My files** or **Private files** appears as **Shared storage** in the file browser, with a number if needed. Its saved name under **Administration → Volumes** stays unchanged.

**Private files** appears below the shared drives with a lock icon. Only you can browse it through Lunaris. Each local or OIDC account receives its own directory on first sign-in. Existing signed-in accounts receive one when they next open Lunaris. Removing an account leaves its files on disk. Recreating the same name gives the new account a separate directory.

Open a shared volume to grant each user or group any combination of List, Read, Write, Delete and Share. New non-admin users need a grant to access shared volumes. Review the effective rights and contributing groups under each user. Under **Access**, stage permission changes and save them together. Check the result for each user or group. Successful rows stay saved if another row fails. The **Details** tab has its own draft and Save action. Search the lists to find accounts, groups, volumes or grants. Open a local group to review additions and removals together. Provider group membership follows the provider. Grants combine by union. Administrators have all rights to enabled shared volumes. Use separate volumes for different trust boundaries. Everyone with Read on a volume can read its files. Disable a volume to retain its grants and identifiers.

Select your name or photo at the bottom of the sidebar and choose **Settings**. This opens **My account** at `/settings/account`, where you can review your sessions, revoke other sessions or change a local password. For OpenID Connect accounts, **My account** shows the sign-in provider and the username it supplies, when available. **Sharing**, **Transfer settings** and **Keyboard shortcuts** are also available in personal settings. For colour mode, open **Appearance** directly under your name. Use **Back to files** to return to your current folder. You can also sign out directly from the sidebar menu. Signing out, revoking sessions and changing a password each open a confirmation dialog. Sign-out warns you about unsaved changes and transfers running in the tab.

**Administration → Users** shows profile photos from the sign-in provider or the same origin as your own profile photo. Other accounts and photos that fail to load show an initial.

Administrators can revoke all sessions for a user or disable an account. Review the affected account and the consequences before confirming either action. Removing an account or group and changing administrator access also require confirmation. Authorization is evaluated on requests. Revoking a session does not interrupt bytes already streaming in a response.

### Linking and sharing

Open a file or folder’s **…** menu or right-click it.

- **Copy link** opens a folder or previews a file in Lunaris. You can also bookmark the address bar. Drive links use `/drive/{id}` and files and folders use `/item/{id}`. Item links follow moves and renames made in Lunaris.
- **Copy download link** uses `/download/{id}` to download a file or a folder as a ZIP. Both kinds of links require sign-in and existing access. Sending either link leaves permissions unchanged.
- **Share** creates a public page at `/s/{token}`. Anyone with the link can use the permissions you select without a Lunaris account. You can require a password and choose an expiry of one hour, one day, seven days (default), 30 days or never. Give similar links distinct private labels. Copy the URL before closing the dialog. Lunaris shows it only once. If copying fails, save the address manually or revoke the link. Send the password separately.

Public sharing requires List, Read and Share on the volume. Administrators and owners of **Private files** have these rights. On shared drives, grant **Share** explicitly to selected users or groups under **Administration → Volumes**. Existing grants do not include this new permission.

New links for folders start with **Browse and preview** and **Download**. For individual previewable files, the defaults are **Preview** and **Download**. For files without a supported preview, explicitly grant **Download**. Legacy download-only links keep that access. Open **Settings → Sharing** at `/settings/sharing` to review your public links. Choose **Edit permissions** to change guest access without changing the URL.

| Permission | Guest access |
| --- | --- |
| **Browse and preview** or **Preview** | Browse folders and preview supported images, video, audio and text. Guests can save content that reaches their browser even if Download is off. |
| **Download** | Download a specific file by path or a folder as a ZIP. Download alone gives no browsing or preview controls. The ZIP includes the folder’s contents. |
| **Upload new files** | Upload new files into a shared folder. A name conflict keeps both files. This permission alone hides submissions through this link. People with other access to the folder can still see them. |
| **Delete files** or **Delete this file** | Permanently delete individual files, including files that were already there. Guests cannot delete folders. |

Uploading and deleting require the corresponding volume permissions on the sharer’s account. Guests who can browse may upload into subfolders. Without browsing, uploads go directly into the shared folder. Guest uploads count against the sharer’s account limit and the volume quota. Each file uploads in one request. Guests can review each result and retry failed files in the original destination. A lost confirmation may mean the server already saved the file. Configure the reverse proxy to accept the largest guest file you want to receive.

The link symbol in Files and **Details** reflects your own active links, including applicable links to enclosing folders. Other creators’ links remain private to them.

**A shared folder includes files added later.** A single-file public link checks the file’s identity, size and modification time. Create a new link after replacing the file. Deleting an item in Lunaris removes its public links.

Under **Settings → Sharing → Public links**, choose **Revoke link** to stop new access. Disabling the creator, disabling a volume or removing a required permission blocks the affected actions while that restriction applies. Restoring access can make an unexpired link work again. Revocation cannot recall an existing copy or stop a response already streaming.

Set `LUNARIS_PUBLIC_URL` to the HTTPS origin recipients can reach. Keep public link URLs private and redact `/s/` and `/api/v1/public/` paths from access logs. A public link does not make a server on localhost accessible from the internet.

### Storage limits

Set the **Default storage limit** under **Administration → Settings → Server**. It starts at **Unlimited**. Open **Groups** or **Users** to override it. Limits apply to individual accounts, including administrators.

1. A user override takes priority, including an explicit **Unlimited**.
2. Otherwise, the smallest configured group limit applies. An unlimited group overrides the default if no group has a finite limit. This includes groups synced from OIDC.
3. With no overrides, the server default applies. Choose the inherited option to remove an override.

**Storage** in the sidebar shows used bytes and full upload reservations separately. The meter includes both. The bar and collapsed ring use the app accent below 80%, turn amber at 80%, orange at 90% and red at or above 100%. If your account is unlimited, the meter uses the capacity of the filesystem holding **Private files**. Pending uploads reserve their full size and appear separately from used space. The meter refreshes after changes and every minute while the file browser is visible. Usage includes everything in **Private files** and files you upload or copy to shared drives. A replacement counts toward its new uploader. Moving a file within Lunaris preserves ownership. A shared volume can have its own additional quota. Choose **Unlimited** or enter a custom amount and unit in the volume editor.

Lowering a limit leaves existing files available for download and deletion. Uploads and copies that exceed the remaining space are rejected. Pending uploads reserve their full size, so a transfer can be refused before the bar is full. Cancel unused transfers to release the reservation.

### Personal storage location and upgrades

Lunaris creates `.lunaris-homes/<volume-id>` under the first enabled volume in creation order and records the parent directory in SQLite. Keep it mounted and writable, even if the shared volume is later disabled, replaced or detached. The path is shown under **Settings → Server**. Include this hidden directory when backing up or relocating storage. Shared volume operations exclude it.

On upgrade, mount all shared volumes before starting Lunaris. A one-time check attributes earlier uploads only when the current file matches its recorded inode, size and modification time. Shared files without a verified upload history start unassigned. Once assigned, ownership follows Lunaris file IDs. External moves can break that association and external replacements can inherit it. While a shared mount is unavailable, Lunaris uses the recorded file sizes.

### Storage and runtime settings

Open **Administration → Volumes** to add, edit, disable or detach a directory. Use **Disable** to temporarily disconnect a volume while retaining its metadata. If an enabled volume is unavailable, restore the mount and choose **Reconnect** to reopen the same path.

To change the directory, review the current and proposed paths, acknowledge the reset, choose **Replace volume** and confirm the paths in the dialog. To disconnect it permanently, confirm **Detach volume** beneath its permissions. The underlying files remain on disk. The old grants, file IDs and upload history are removed. A replacement receives a new volume ID and starts with administrator access only. Finish or cancel pending uploads and resolve scheduled expirations before changing the directory. Retry after active file requests finish if the server reports that storage is busy.

Open **Administration → Settings → Server** to adjust session lifetime for new sign-ins (1–8760 hours, default 168) or hard-link deduplication for future uploads. Use **Administration → Settings → Appearance** for the shared style. The active browser refreshes after a save. Other open tabs check every 15 seconds while visible and when returning to the tab.

### Pocket ID and other OpenID Connect providers

1. Set `LUNARIS_PUBLIC_URL` to the external origin before starting Lunaris. Register a confidential authorization code client using the callback shown in the wizard or **Administration → Settings → Sign-in**.
2. Configure your provider to supply an array of group names in the ID token or UserInfo. See [Pocket ID’s scopes and claims guide](https://pocket-id.org/docs/guides/scopes-and-claims).
3. Enter the issuer URL, client ID, client secret and group names. The default scopes are `openid profile email groups` and the default group claim is `groups`. Use HTTPS for the issuer. HTTP is accepted only for a loopback provider. A blank secret keeps the existing one for the same issuer and client.
4. Choose **Test sign-in** in setup or Sign-in settings. In a new tab, complete sign-in and check the allowed and administrator group results. This tests the draft without creating a Lunaris user, starting a session or changing memberships. Verify administrator membership before switching to OIDC-only mode. Discovery cannot validate a client secret or prove that the provider releases the right claims. OIDC-only requires at least one administrator group. To re-enable local login, first ensure an enabled local administrator exists. Synced groups appear after sign-in. Grant them volume rights under Volumes.

Lunaris uses discovery, state, nonce, PKCE S256, and a verified ID token. Accounts are keyed by issuer and subject. A matching local username or email never links accounts. The allow list requires any one exact match, including for administrators. An empty allow list admits all valid identities from the issuer. The administrator list independently controls admin access. Missing groups grant no mapped rights. Login replaces provider memberships, retaining manually assigned local groups. Changes at the provider take effect on the next login. Revoke existing sessions for immediate removal. Changes to the provider settings other than its display name invalidate OIDC sessions and pending sign-in flows. Enabling OIDC-only also invalidates local sessions. Discovery runs again on the first provider sign-in after restart. Explicit logout suppresses automatic redirection on that page.

On each OIDC sign-in, Lunaris refreshes your profile from the verified ID token and fills missing details from UserInfo for the same subject. Enable the `profile` and `email` scopes and allow the provider to release `name`, `picture` and `email`. A provider-specific `preferred_name` takes precedence over `name`. Lunaris falls back to given and family names, nickname, username, email or subject. The browser requests the HTTPS picture directly without a referrer. Missing or unavailable photos show an initial. Sign in again after upgrading to populate an existing profile.

## Using the browser

Click a name to open it. Select with checkboxes, Shift-click a range, or use the row menu. Drag between folders to move items and hold Alt to copy. Copy, cut and paste operate within the current volume. Search descends from the open folder. New files, folders, uploads and pasted items go into that folder while you search. Use **Download** for the original file. For folders and multiple items, **Download ZIP** bundles the selection into one archive. Choose **More → Download as ZIP** to archive a single file too. In list view, the header checkbox selects loaded rows. Sorting retains selected items, even if they move beyond the current page. The selection bar reports the count outside the loaded rows. Changing the folder, drive or search clears the selection. Choose **Show in folder** in a result’s menu and use Back to return to the search.

On phones, **New** and **Upload** sit below the files. Select items for contextual commands or open **More**. A drive with only Write allows uploads and creation without revealing existing contents. On a drive with only List, a file opens in **Details**.

- With focus in the file list or grid, use the arrow keys to move, Home and End to jump to the first or last loaded item, Space to select a focused name, and Enter to open it. Press / to search and Escape to clear the search.
- Choose **New** to create an item in the current folder. Press F2 to rename a selected item. Enter saves the name and Escape cancels. Delete opens a confirmation dialog. Choose **Cancel** or press Escape to keep your selection. Deletion is permanent.
- In the viewer, use the left and right arrows to move between files. Escape or Back returns to the listing. Text previews show the first 256 KB.
- Use the information button to open **Details**. On desktop, the panel stays open as you browse and shows the combined size of selected files and folders. On smaller screens, use **Back to files** to leave Details.
- The footer links to **Settings → Keyboard shortcuts** at `/settings/shortcuts`.

If a batch stops, expand its results to see which files completed, which one failed and which remain untouched. For a copy or move, resolve the conflict and choose **Retry remaining** or skip the failed item. Review the refreshed selection before retrying a deletion.

Uploads and managed downloads run in the background. Open **Transfers** at the top right of the file browser to see active transfers and upload history at `/transfers`. On narrow screens, look for the up and down arrows beside search. The same button shows progress while transfers are active. Keep the tab open while transferring. Confirming upload cancellation discards pending chunks. Choose **Keep transfer** to leave the transfer untouched. **Show in folder** uses the completed upload’s actual destination. **Delete uploaded file** separately confirms permanent deletion.

Use **Search transfers** to filter by file name, path or drive. Managed downloads also match the local name you chose when saving. Press / or Ctrl+K (⌘K on Mac) to focus search and Escape to clear it. Search covers this tab’s active transfers and completed downloads, plus resumable uploads and recent upload history (up to 500 upload records per writable volume). Filtering keeps transfers running.

With multiple active transfers, **Pause all** pauses running and queued files, **Resume all** continues paused files and **Retry all** retries failed files that still have a source. **Cancel all** asks before discarding unfinished transfers in this tab. Under **Unfinished uploads**, open the actions menu and choose **Cancel waiting uploads**. This separately discards saved chunks for uploads waiting for their original files, which may be in use on another device. When you search, bulk actions show how many matching transfers they affect. Completed files are kept.

Choose **Settings → Transfer settings** under your name or **Transfer settings** in the queue. Set name conflicts and expiry for your account. Expand **Advanced transfer settings** to change or reset file and chunk concurrency. New accounts transfer two files at a time with three chunks per file, keep both files on conflict and never expire uploads. If the browser has different settings from an earlier version, use **Load previous browser settings** to review them before saving. Changes to conflict handling and expiry apply to newly queued uploads.

Upload folders with the Upload menu or drop a directory. Dragging a folder preserves empty subdirectories where the browser supplies directory entries. The browser directory picker exposes files and their relative paths only.

- Interrupted uploads retry automatically. After closing the browser, restarting the device or losing access to a local file, sign in again and choose **Resume** under **Transfers → Unfinished uploads**. Reselect the original file, or upload the same folder to the original destination. File checking is separate from upload progress. If the file does not match, choose the original again. Server-verified chunks are skipped. Pending jobs survive server restarts. Files still waiting in the browser queue or hashing before the handshake must be reselected.
- Downloads use HTTP ranges. Browsers exposing a writable save picker can pause and resume individual file transfers in the running tab. Otherwise use the browser download manager. Pausing a ZIP discards its progress. **Restart ZIP** downloads it from the beginning. Find **Download partial file** in the actions menu for an unfinished upload. A partial download contains only the verified contiguous prefix and may be shorter than the finished file.
- **Delete uploaded file** removes the unchanged file within 24 hours of completion. Lunaris asks for confirmation when you enable **Replace** or set a new or shorter expiry. **Replace** permanently replaces the old contents. Deleting the new file cannot recover them. Expiration is measured from completion and checked about once per minute. Deletion from history and expiry compare inode, size and modification time before removal. Preserve backups, especially if external programs modify files in place.
- Account and shared volume limits use bytes. Zero means unlimited. The server counts logical file sizes, including each hard link, and reserves full space for pending uploads. Replacement conservatively reserves the new file in addition to the old one. Cancel abandoned jobs to release space. Usage checks scan personal storage and check attributed shared files. Shared volume quotas also scan the volume.
- Duplicate reuse requires the same user, same readable and writable volume, matching content manifest and a verified source. By default the server makes an independent copy. With storage deduplication enabled identical timestamps also permit hard links. External in-place writes then change all linked names. Leave this off for externally edited directories.

## Branding

Open **Administration → Settings → Branding** to preview the app name, browser tab title, sign-in heading and subtitle. Choose **Save** to publish text changes. Blank fields use the defaults. The application name also supplies the default tab title, sign-in heading, home-screen title and ZIP download name.

The browser tab title can be fixed text or a template. For example, `{folder} · {app}` shows **Design · Lunaris** while browsing Projects/Design. The buttons insert a placeholder at the cursor. Folder names in titles can be visible in browser history and shared screens.

| Placeholder | Example          | At the volume root |
| ----------- | ---------------- | ------------------ |
| `{folder}`  | Design           | Shared storage     |
| `{path}`    | /Projects/Design | /                  |
| `{volume}`  | Shared storage   | Shared storage     |
| `{app}`     | Lunaris          | Lunaris            |

Paths are relative to the selected volume. Outside the file browser, a title containing location placeholders falls back to the app name. Administration adds the current section.

**Show upload progress in the tab title** is on by default. The uploading tab adds a prefix such as `↑ 42% · Design · Lunaris`. The percentage counts bytes confirmed by the server across that tab’s upload queue. Hashing, verification, pauses and failures have separate labels. The prefix disappears when the queue completes or you dismiss the remaining uploads. Turn this off in Branding to keep the regular title throughout.

Upload an application icon for the sidebar, sign-in page and home screen. The browser favicon follows that icon unless you upload a separate one. The reset buttons restore these defaults. Review the preview and choose **Publish image** to apply a new image. Replacing or resetting an existing icon or wallpaper requires confirmation. Icon changes are immediate and public. The browser fits images up to 8 MiB onto a transparent square and sends a PNG to the server. Supported inputs include PNG, JPEG, SVG, WebP and ICO.

In **Administration → Settings → Sign-in**, enter a **Provider name** such as `Pocket ID` to display “Sign in with Pocket ID”. Blank names use “OpenID Connect”. The name field is also available during initial OIDC setup. For the **Provider icon**, select **Pocket ID** to use the bundled logo, or upload your own image. Reset restores the key icon. The icon is public and changes immediately. Editing either the name or icon keeps active sessions and pending sign-ins intact.

## Appearance

Select your name or photo in the sidebar and open **Appearance**. Choose **Light**, **System** or **Dark**. The choice takes effect immediately and follows your account across devices. The signed-out theme is local to each browser.

Only administrators can change colours, fonts, background, wallpaper, blur and opacity under **Administration → Settings → Appearance**. Changes apply to everyone without a restart. On upgrade, Lunaris removes saved personal style overrides at startup and keeps each account’s colour mode and transfer settings.

### Workspace colours

Choose **Light** or **Dark** beside the workspace preview. This edits that theme without switching your own colour mode. Start with Pine, Clay, Plum or Slate, or use the swatches and six-digit hex fields. **Reset** restores the selected theme’s default colours. **Save** publishes the draft to everyone.

- **Base** fills the workspace, including the file browser, settings and sign-in panel. **Accent** colours primary actions and checkboxes.
- **Folders**, **Sidebar**, **Fields and headers** and **Selection** follow the palette automatically until you set a colour. Use the reset arrow on a field to return to **Auto**.
- Lunaris adjusts very bright dark-theme surfaces and very dark light-theme surfaces for readability. The preview shows the applied colours. Text, links and button labels adjust automatically.

### Wallpaper and fonts

Choose **Default** for the bundled illustration, **Solid colour** for a single hex colour or **Choose image** for a JPEG, PNG or WebP up to 8 MiB. An existing gradient keeps working until replaced. The wallpaper is shared by both themes. It appears behind the sign-in panel. Lower **Workspace opacity** from 100% toward 80% to see it through the workspace. **Blur** applies to illustrations and images and ranges from 0 to 80 pixels.

Switching to Default or Solid colour keeps the uploaded image available. Choose **Image** to use it again. **An uploaded image stays public until removed or replaced**, even when another option is selected. Publishing, replacing or removing an image takes effect immediately after confirmation. Discard only reverts unsaved settings.

Use **Preview** beside the wallpaper and font controls to check either theme before saving. **Font family** controls interface text and file names. **Heading font** controls page titles and the sign-in heading. Both default to Inter. DM Sans, Fraunces and Inter are bundled. Other fonts must be installed on the client.

## Deployment and limits

- Terminate TLS at a trusted reverse proxy, set the public HTTPS origin in `LUNARIS_PUBLIC_URL` and restrict direct access to the listener. HTTPS enables secure session cookies. Preserve the request Origin and Range headers, allow 32 MiB chunks and long requests, and disable proxy buffering for streaming. Apply login rate limits at the edge. The built-in limiter sees the immediate peer IP.
- Run one instance with a private local SQLite directory. Keep configuration, credentials, database, logs and backups outside every root. Back up the configuration, data directory and volumes together while stopped. Include hidden staging files to preserve pending uploads. Protect the backups as carefully as the live data.
- Use disjoint, trusted directories on ordinary filesystems with hard links and atomic rename. Avoid nested mounts, device files, external hard links to private files, or untrusted programs that can change the directory topology. The API rejects symlinks, special files, traversal and reserved `.lunaris*` components. Go's [rooted filesystem operations](https://go.dev/blog/osroot) provide an additional boundary. They do not isolate bind mounts or aliases that already exist on the host.
- The application does not offer a trash bin. Directory deletion removes all contents, including hidden entries. Batch operations execute sequentially and stop on error. Earlier items can already have changed. Filesystem changes and SQLite metadata cannot commit as one transaction. Upload publication has a recovery journal. Ordinary file operations do not have a crash rollback journal.
- IDs persist across restarts and moves through Lunaris. An external rename can get a new ID and an external replacement at the same path can inherit its prior ID. Directory pages use bounded selection memory but rescan the current directory or search tree. Live changes may affect paging. ZIP generation streams data and holds entry metadata for the central directory.
- File size limit is 8 TiB with at most 262,144 chunks. Browser, storage and proxy limits also apply. Active upload state persists until completion or cancellation. History shows up to 500 entries per volume with active jobs first.
- Web previews depend on browser codecs. Text previews read at most 256 KiB. Active content is served as plain text or as an attachment.

## Development and verification

The React frontend uses Tailwind for layout and [shared CSS](web/src/style.css) for theme colours, surfaces and motion. See [DESIGN.md](DESIGN.md) for the workspace design. Reuse [Lunaris controls](web/src/controls.tsx) for buttons, action links, icon buttons, segmented controls and sliders. Buttons default to non-submitting actions. Set `type="submit"` for a form's submit button. [Shared UI](web/src/ui.tsx) contains file icons and theme selection. [FileViews](web/src/FileViews.tsx) contains the name editor, inspector and viewer. Use [Confirmation](web/src/Confirmation.tsx) for inline destructive actions. [FileToolbar](web/src/FileToolbar.tsx) owns the responsive file controls and breadcrumbs.

```sh
make test
go test -race ./...
cd web
npx playwright install chromium
npm test
TRANSFER_MB=512 npm test
```

Build the frontend before plain `go build` or testing the root package. Run `go test ./internal/...` for backend-only work. For live development keep the API listening on 127.0.0.1:8080, run `LUNARIS_PUBLIC_URL=http://127.0.0.1:5173 go run .` after the first build, and run `npm run dev -- --host 127.0.0.1` inside `web` in a second terminal. Use the Vite origin in the browser. Restore the production URL before deployment.

The Playwright suite starts a disposable server, completes setup, tests live appearance and directory changes, interrupts an upload by killing it, relaunches Chromium with the saved session, corrupts one request and checks retransmission, file integrity and timestamps. It exercises the browser download manager and uses browser storage to simulate the save picker for managed resume. Set `CHROME` to an existing Chromium executable or `SHOTS` to an existing directory for screenshots.

See [API and transfer design](docs/API.md) and [third-party notices](THIRD_PARTY.md).

### Reference checks

A local macOS arm64 run returned the first 200 sorted entries from 20,000 empty files in 61 ms. On the same loopback server a separate API client sent 512 copies of a random 2 MiB block over four workers to create a full 1 GiB file. PUTs and final verification took 3.0 seconds. SHA-256 matched after reading the published file from disk. Server RSS sampled every 50 ms rose from 18.4 MiB before transfer to a sampled peak of 23.4 MiB. This measures one run, excludes client memory and does not predict network throughput.

The browser suite also passed an interrupted 512 MiB random-file upload in Chromium. The Go suite checks sparse writes and range reads at a 5 GiB offset. These checks do not exercise the 8 TiB ceiling. The OIDC integration test uses a local signed provider. The Dockerfile was built and smoke-tested with the Apple container runtime. Compose was validated separately.
