# Administration

Open your account menu and choose **Administration**, or visit `/admin`. In **Overview**, use **Live** to check service health and transfer rates, **Storage** to analyze an indexed drive, and **Jobs** to monitor background work. Administrators can see aggregate private indexing status without access to other accounts’ files.

## Accounts and access

- **Users** manages accounts, local passwords, sessions and bandwidth. Revoking sessions, disabling an account or resetting a local password also revokes all its app passwords. A response already streaming can finish. Disable an OIDC account to prevent sign-in. Removing it allows the provider to provision it again.
- **Groups** manages local membership. Provider memberships refresh on sign-in.
- **Private files** gives each account its own directory on first sign-in. Only the owner can browse the whole drive. Removing the account leaves its files on disk. Recreating the name creates a separate drive.
- **Volumes → Access** grants List, Read, Write, Move, Delete and Share to users and groups. Administrators have all rights on enabled shared volumes. Other accounts need a grant. Move requires Write. Share requires List and Read.

Use **Users → Drive-level access** to review direct grants, group grants and [folder restrictions](DRIVES.md#configure-a-drive). Select a drive to edit access. **Save access** and **Save details** apply separate drafts. If one grant fails, successful grants stay saved.

Under **Users → Bandwidth**, set separate upload and download caps of 32–1,048,576 KiB/s or leave either blank for unlimited. Each cap applies across devices, including mounts and public links created by the account. Personal [transfer settings](BROWSER.md#upload-settings-and-progress) can reduce the rate further.

## Password requirements

In **Administration → Sign-in**, set separate rules for **Local accounts** and **Shared links**. For each, choose a minimum length from 8 to 72 UTF-8 bytes and whether to require uppercase letters, lowercase letters, digits or symbols. Punctuation counts as a symbol. Both policies default to 12 bytes with all four options off. The maximum stays at 72 bytes. Some characters use several bytes, so password fields show the byte count as you type.

The account rules apply when creating or changing local passwords, including administrator resets. Passwords on public links remain optional. New link passwords follow the shared link rules. Existing passwords and links keep working. OpenID Connect and generated app passwords are unaffected.

## Pocket ID and other OpenID Connect providers

1. Register a confidential authorization code client. Add the exact callback shown in setup or **Administration → Sign-in** for each [public origin](DEPLOYMENT.md#public-origins), including any port. For example, `https://files.example.com/api/v1/oidc/callback`. Complete sign-in on the same origin where it started.
2. Enter the HTTPS issuer, client ID and secret. HTTP works only for a loopback issuer. A blank secret keeps the saved one for the same issuer and client.
3. Request `openid profile email groups` and configure the provider to release an array of group names in the ID token or UserInfo. The default claim is `groups`. See [Pocket ID’s scopes and claims](https://pocket-id.org/docs/guides/scopes-and-claims).
4. Configure allowed and administrator groups. An empty allow list admits all valid identities from this issuer. Otherwise everyone, including administrators, needs an exact group match. The administrator list separately grants admin access.
5. Choose **Test sign-in** and check the result before saving. Testing leaves accounts, memberships and sessions unchanged. OIDC-only mode requires an administrator group. To restore local sign-in, first enable a local administrator.

Lunaris identifies accounts by issuer and subject. Matching usernames or email addresses never link accounts. Sign-in refreshes the [profile](API.md#authentication) and provider memberships while preserving local groups. Grant synchronized groups access under **Volumes** after they appear.

Changing the provider name or icon preserves sessions. Other provider changes cancel pending sign-ins and revoke OIDC users’ sessions and app passwords. Enabling OIDC-only mode also revokes local sessions and app passwords.

## Sharing notifications

Set a local account’s **Email for sharing** under **Users**. OIDC addresses refresh at sign-in. Addresses must be unique ignoring case. People who can share see matching names and email addresses. Resolve duplicates before enabling mail.

1. Open **Administration → Email**. Enter the sender name, From address and the site address recipients use to sign in.
2. Add an SMTP server. Choose STARTTLS or TLS for authenticated delivery. Only an unauthenticated relay on a loopback IP can use unencrypted SMTP. Protect the data directory and backups containing saved passwords.
3. Save, then choose **Send test**. Enable **Email people when items are shared** and save again.

New [direct shares and ownership requests](SHARING.md#share) queue notifications for recipients with usable addresses. Recipients must sign in. Messages contain no file contents or public access tokens.

Sharing still works if delivery fails. Lunaris tries each server in order and retries after about 1, 4 and 16 minutes. Use **Delivery queue → Retry failed emails** to retry manually. Disabling notifications clears queued mail.

## Storage limits

Set the **Default storage limit** under **Administration → Server → General**. It starts at **Unlimited**. Open **Groups** or **Users** to override it. Limits apply to individual accounts, including administrators.

1. A user override takes priority, including an explicit **Unlimited**.
2. Otherwise, the smallest configured group limit applies. An unlimited group overrides the default if no group has a finite limit. This includes groups synced from OIDC.
3. With no overrides, the server default applies. Choose the inherited option to remove an override.

Usage includes private files, shared uploads and copies, [Trash and versions](DRIVES.md#trash-and-versions). Each hard link counts separately. A replacement counts toward the new uploader. Moving within a drive keeps ownership. See [cross-drive accounting](ORGANIZING.md#copy-and-move-across-drives).

A shared volume can also have its own quota. Pending uploads reserve their full size, including during replacement. Cancel unused transfers to release space. Lowering a limit leaves existing files available for download and deletion.

The sidebar shows private usage separately. With an account limit, the meter includes account usage and pending reservations. With unlimited storage, it shows free space on the **Private files** disk, including the effect of other accounts and applications.

## Personal storage location and upgrades

Set [private drive rules](DRIVES.md#configure-a-drive) separately from the storage location. Defaults apply across all private storage locations.

Choose a writable parent directory during setup or in **Administration → Volumes → Default private storage location**. Use an existing shared volume root or a separate directory. For example, with Compose you could use `/app/storage/team` for a shared volume and `/app/storage/private` for private files. Keep these paths separate from the data directory and within the configured storage boundary. A private location cannot be nested under a shared volume.

Lunaris creates `.lunaris-homes/<volume-id>` under that parent. Shared volume operations exclude this directory. Keep each parent mounted and writable while a private drive uses it, even if you detach its shared volume. Back up the hidden directories and drive markers. Existing installations keep their current location on upgrade. If you need to rerun setup with private drives already present, finish setup first and change the default under **Volumes**.

- **Change the default** to move every existing private drive that follows it, including disabled accounts. Review the number of drives and both paths, then choose **Move and save**. Custom locations and files left behind by removed accounts stay in place.
- **Override one account** in **Administration → Users**. Enter its **Private storage location** when creating or editing the user. Even an explicit path equal to the current default stays fixed on future default changes. Choose **Use default** to follow the server again. Accounts without a drive get one on first sign-in.

Before a move, [back up the drives](DEPLOYMENT.md#backup-and-restore), pause external writers, finish or cancel pending uploads and allow space for a full copy. Affected private drives are temporarily unavailable while Lunaris copies and verifies their files, including Trash and versions.

Track the move in **Overview → Jobs**. Once listed, it continues if you close the browser. Progress includes the copy and two verification reads. You can cancel before the final save. Cancellation or failure keeps the original locations and discards any account edits submitted with the move.

Lunaris preserves drive IDs, file modification times and hard links within each drive. It creates owner-only files and directories under the server account. Custom filesystem permissions and extended attributes do not transfer. Symlinks and special files block the move.

Lunaris commits the new locations together and removes the original folders after success. Restarting the server interrupts an unfinished move. Check **Overview → Jobs**, then review the locations in **Volumes** or **Users** and submit a new move if needed. Startup removes unfinished copies identified by the move journal. A shutdown after commit or a failed cleanup can leave an extra original folder on disk.

During an [upgrade](DEPLOYMENT.md#upgrading-an-existing-installation), a one-time check attributes earlier uploads only when the current file matches its recorded inode, size and modification time. Shared files without a verified upload history start unassigned. Once assigned, ownership follows Lunaris file IDs. External moves can break that association and external replacements can inherit it. While a shared mount is unavailable, Lunaris uses the recorded file sizes.

## Storage and runtime settings

Open **Administration → Volumes** to add, edit, disable or detach a directory. Use **Disable** to temporarily disconnect a volume while retaining its metadata. If an enabled volume is unavailable, restore the mount and choose **Reconnect** to reopen the same path.

To change the directory, review the current and proposed paths, acknowledge the reset, choose **Replace volume** and confirm the paths in the dialog. To disconnect it permanently, confirm **Detach volume** beneath its permissions. The underlying files remain on disk. The old grants, file IDs and upload history are removed. A replacement receives a new volume ID and starts with administrator access only. Finish or cancel pending uploads and resolve scheduled expirations before changing the directory. Retry after active file requests finish if the server reports that storage is busy.

Use **Administration → Server → General** for session lifetime (1–8,760 hours, default 168), the [default storage limit](#storage-limits) and upload settings. The WebDAV section controls [Finder metadata](PROTOCOLS.md#finder-metadata).

| Setting | Effect |
| --- | --- |
| Automatic upload retries | 0–10 retries after the first attempt, default 6. Each chunk has its own budget. Starting, finishing and repairing a file share a separate budget. |
| Upload concurrency | Each signed-in tab can initially hash two files, register two ahead, transfer four at once with three chunks each and verify two. Registration reserves space and counts toward hourly limits. |
| Account and server limits | Cap personal overrides and simultaneous server verifications. The default server limit is four across all users and guests. Lower caps preserve saved preferences. |
| Inactive upload cleanup (days) | Remove unfinished signed-in uploads after 7 days by default. Choose 1–3,650 days or 0 to disable cleanup. Shortening the window can affect paused jobs on the next sweep. Guest uploads have a separate [24-hour limit](SHARING.md#guest-uploads). |

The other Server tabs control [browsing defaults](DRIVES.md#browsing-defaults), [thumbnails](MEDIA.md#thumbnail-cache) and [RAW previews](MEDIA.md#raw-previews). See [runtime settings](API.md#runtime-settings) for accepted ranges.

## Access and audit

Use **Administration → Audit log** to search sign-ins, account and server changes, file operations and link changes. Private activity records the account and action without drive names, filenames or paths. Shared paths can be visible. Maintenance keeps up to 100,000 entries for at most 90 days. Anyone with database access can alter this log.

For individual permissions and link activity, see [Review access and activity](SHARING.md#review-access-and-activity).

## Branding

Under **Administration → Branding**, set the app name, browser title and sign-in text. Blank fields use defaults. The app name also supplies the default home-screen title and archive filename. Save text changes to publish them.

Use a fixed title or a template such as `{folder} · {app}`. The placeholders `{folder}`, `{path}`, `{volume}` and `{app}` represent the current folder, drive-relative path, drive name and app name. At the drive root, `{folder}` uses the drive name and `{path}` becomes `/`.

Upload progress and the current song appear in the title by default. Turn off either option to hide it. Consider what browser history and shared screens can reveal before including folder names or paths.

Choose light and dark icons separately or use one image for both. The favicon follows the app icon unless you provide a separate one. Choose the provider name and icon under **Sign-in**. The browser accepts PNG, JPEG, SVG, WebP or ICO up to 8 MiB for icons.

## Appearance

Choose **Appearance** in the account menu to switch between Light, System and Dark. This choice follows the signed-in account. The signed-out choice stays in the browser.

**Administration → Appearance** changes the site for everyone. Preview either theme before saving.

- **Colours** follow the selected base and accent until you set individual values. Reset a field to restore automatic colours.
- **Wallpaper** accepts JPEG, PNG or WebP up to 8 MiB. Adjust workspace opacity from 80% to 100% and blur from 0 to 80 pixels.
- **Fonts** control interface text and headings independently. Inter, DM Sans and Fraunces are bundled. Other fonts must be installed on the client.

**Publishing or removing an image takes effect immediately.** Discard only reverts unsaved settings. An uploaded wallpaper remains public even when you switch to a solid colour or the default illustration. Remove or replace it to stop serving it.
