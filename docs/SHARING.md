# Sharing files

## Share

Use a [private link](#links-for-people-who-already-have-drive-access) for someone with drive access, a direct share for another account, or a [public link](#public-link-permissions) for guests. To give new access from a drive, you need List, Read and Share.

1. Select a file, a folder or several files on one drive. Right-click or open **… → Share**.
2. Search by username, display name or email. Enter at least two characters for a partial match. Check the address before selecting a person.
3. Open **View** beside each recipient to choose permissions, then select **Share**. You can choose up to 50 accounts and 5,000 item–recipient combinations per request.
4. Recipients sign in and open **Shared with me**. Each selected file appears separately. If [email notifications](ADMINISTRATION.md#sharing-notifications) are enabled, each recipient with an address gets one message for the selection.

| Permission | What it allows |
| --- | --- |
| View | Browse, preview and download. Required for all permissions except Upload. |
| Upload | Add new files and create folders inside a shared folder. A matching filename keeps both copies. |
| Edit | Edit existing text and Markdown, replace an existing file or change shared markings. |
| Move | Rename the item or move it to an accessible destination on the same drive. |
| Delete | Delete the original for everyone, including the owner. |
| Share | Give other accounts a subset of your access. These people cannot pass the grant on again. |

For a drop-off folder, turn off **View**. The recipient can add items at the top level and see upload progress. Folder contents, final filenames and downloads stay hidden. To allow browsing and new files without editing existing ones, select **View** and **Upload**.

A shared folder includes future contents within the sender’s current permissions and folder rules. The recipient gets no access to parents or siblings. A file replaced outside the shared editor can require a fresh grant.

Recipients with **View** can use their own [browsing defaults](DRIVES.md#browsing-defaults), [collections](BROWSER.md#collections-and-smart-folders) and [personal markings](MEDIA.md#who-sees-markings). They need **Edit** to change shared markings or replace files.

To change individual permissions, reopen **Share** and choose **Save permissions**. To stop sharing, choose **Remove access** or open **Settings → Sharing → Shared by me**. Removing Share revokes dependent grants. Other reductions also apply to those grants. An owner who saves permissions directly for a delegated recipient gives that person independent access. Access through another grant or a shared parent can remain.

### Transfer ownership

Share a single file or folder with **View** first. Switching to upload-only access withdraws a pending offer. Expand the person's permissions and choose **Transfer ownership**, then **Request transfer**. The item stays in place until that person accepts. The owner can cancel, and the recipient can decline from **Shared with me**. Either action leaves existing access in place.

Accepting moves the item and its contents into the recipient's **Private files**. Lunaris checks storage limits, keeps both items on a name collision and follows the [cross-drive move rules](ORGANIZING.md#copy-and-move-across-drives). The old location loses its shares and links. The source drive's trash retention still applies. On shared drives, transfer is available for individual files owned by the sender or unowned files managed by an administrator with the required drive permissions.

## Links for people who already have drive access

Private links grant no permissions. Recipients sign in and need their own access. Item links follow moves and renames within a drive.

- For an item, open **Share** and choose **Copy link**, **Copy download link** or the QR button. Without Share permission, use the private link actions in the item menu.
- For a drive, select it in **Settings → Sharing → Drive links** and choose **Show link and QR code**.

See [bookmarks and download links](API.md#bookmarks-and-download-links) for URL formats.

Lunaris draws QR codes in the browser. No link is sent to a QR service. A scanned code opens the same address as the text link, so the receiving device needs to reach that server.

## Direct downloads for apps

1. Choose **Share → Public link** on a file. Enable **Download** and create the link.
2. Choose **Direct download**. The address and QR code now point to the file. Choose **Copy download link** and paste it into the app.

For an existing public link, open the file on the shared page and choose **Direct link** (the chain icon on phones). If browsing is off, use **Download a specific file** and enter its path relative to the shared folder or its exact guest filename for a selection.

The filename appears in the address and download response. After a rename, copy the current address from the shared page. [Selections](#one-public-link-for-several-files) keep their original guest filenames.

**The direct address carries every permission on the original link.** A file address from a shared folder or selection also gives access to the other shared files. Create a separate public link for one file if the app should only have that file. Expiry, revocation and password requirements apply to new requests. For a protected link, the app must [unlock it and send the cookie](API.md#public-links) itself. Unlocking it in a separate browser won’t unlock it in the app.

## Public link permissions

Choose **Share → Public link**. Select an expiry of one hour, one day, seven days (the default), 30 days or never. You can add a password and a private label. Copy the URL or scan the QR code before closing the dialog. The server stores a digest and cannot show the original URL again. Send the password separately.

The browser selects preview and download for folders and previewable files. For unsupported single files, select Download explicitly. Use **Upload only** to collect files privately. Turning off browsing alone still allows ZIP downloads if **Download** stays checked.

| Permission | Guest access |
| --- | --- |
| **Browse and preview** or **Preview** | Browse folders and preview supported images, video, audio and text. [PDF previews](BROWSER.md#selecting-and-opening-files) also require **Download** because the viewer reads the original file. Guests can save content that reaches their browser even if Download is off. |
| **Download** | Download a specific file by path or a folder as a ZIP. Download alone gives no browsing or preview controls. The ZIP includes the folder’s contents. |
| **Upload new files** | Upload new files into a shared folder. A name conflict keeps both files. This permission alone hides submissions through this link. People with other access to the folder can still see them. |
| **Delete files** or **Delete this file** | Delete individual files, including files that were already there. Guests cannot delete folders. |
| **Review files** | On a folder with **Browse and preview**, guests can see and edit your photo picks and rejections, colour labels and custom tags. This is off by default. |

**A shared folder includes files added later.** A single-file public link checks the file’s identity, size and modification time. Create a new link after replacing the file. Deleting an item in Lunaris removes its public links.

Create links on the HTTPS domain recipients can reach. Check the address before sharing a link created on a private network. Keep public link URLs private and redact `/s/` and `/api/v1/public/` paths from access logs. A public link does not make a server on localhost accessible from the internet.

### Guest uploads

Uploading and deleting require the corresponding drive permissions on the sharer’s account. Guests who can browse may upload into subfolders. Other uploads go to the shared folder. Guest uploads count toward the creator’s quota and the drive’s limits.

To resume, reopen the same link in the same browser within 24 hours and select the original file and destination. The browser keeps a separate key per submission. If publication finished before the connection dropped, the server confirms the original upload. Reopening and unlocking the link also retries unconfirmed cancellations. After 24 hours of inactivity, unfinished data and receipts expire. Completed files remain.

## One public link for several files

Select 2–5,000 files on one drive and choose **Share → Public link**. A selection supports browsing, previews and downloads only. Guests see a flat list without the original folder paths. Use **View guest filenames** to check the numbered names assigned to duplicates.

The link follows renames and moves within the drive and keeps the original guest names. Deleting a selected file through Lunaris revokes the entire selection. Replacing a file invalidates its identity check. A ZIP download checks every file.

## Open a public link

Signed-in visitors use the file browser. Guests use the public page. Both enforce the link’s permissions, password, expiry and watermark.

With **Browse and preview**, signed-in visitors can use personal markings. Drive-wide markings are read-only. [Review files](#review-a-shared-folder) switches everyone to the sender’s review set. Recent, Favourites and collections stay private. Saving a link never bypasses its password, expiry or revocation.

## Review a shared folder

Select a folder, choose **Share → Public link** and enable **Browse and preview** and **Review files**. To update an existing link, open **Settings → Sharing → Public links → Edit permissions**. Review is off by default and works independently of Download, Upload and Delete. Removing Browse and preview also removes Review.

**Everyone with this link can see and change existing markings** on files in this folder and its accessible subfolders. Guests use your personal markings or the drive’s shared set, according to the [drive rules](MEDIA.md#who-sees-markings). Changes are saved to Lunaris and remain after the link expires or you revoke it. The original files stay unchanged.

Use the [photo review shortcuts](MEDIA.md#review-photos) or the controls on a file to edit markings. Choose **Files** in the guest preview to switch files.

## Photo watermarks

With **Browse and preview** enabled and **Download** off, supported photos are re-encoded as JPEGs with a maximum long edge of 1,920 pixels. The server removes metadata and draws a watermark into the image. If the source cannot be decoded the preview is unavailable. The guest can save or screenshot this copy. Enabling **Download** gives guests the original, including any embedded metadata.

Set **Settings → Sharing → Default photo watermark** to a credit such as a studio name. Choose the camera, lens, exposure settings and date taken to include, plus placement and opacity. Missing fields are skipped. An empty result displays “Preview”. Only selected details appear. Review the disclosed fields before publishing.

The link editor can override the default for one link or remember it for future links you create to the same folder. Existing links keep their own settings when account or folder defaults change. Edit a link to change the mark on that link.

## Changing access

Open **Settings → Sharing → Public links** and choose **Edit permissions**. You can change the allowed actions, private label and expiry. **Keep current** preserves the existing deadline. A new duration starts when you save. **Never** removes expiry. The URL and password stay the same. Expired links cannot be revived.

**Revoke link** closes the link and its password sessions. Other links to the same files remain independent. Revoking a link cannot recall a copy or stop a download already in progress. Disabling the creator, disabling a drive or removing a required permission blocks the affected actions while that restriction applies. Restoring access can make an unexpired link work again.

Administrators can open **Administration → Volumes → Public links on shared drives** to review the creator, selected paths, configured permissions, dates and password status and revoke a link. The review includes links whose creators temporarily lack access. Private drives and private labels are excluded. Administrators cannot retrieve the URL or password.

See [Direct account sharing](API.md#direct-account-sharing) and [Public links](API.md#public-links) for the HTTP request and response formats.

## Review access and activity

The people icon marks an item shared directly with accounts. The chain icon indicates public links. Both can appear together. Open **Details → Access** for effective rights, grants, restrictions, recipients and links inherited from a parent folder.

**Settings → Sharing** shows opens, download requests, completed uploads and last activity for each unexpired link. Unlock prompts and HEAD requests do not count. Range requests can count more than once. Counts do not identify visitors and disappear with the link.
