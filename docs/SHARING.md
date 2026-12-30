# Sharing files

## Links for people with an account

Choose **Copy private link** or **Show private QR code** from a file or folder’s action menu. On a phone, open **Private links** for these actions. To send someone to a drive, open **Settings → Sharing → Drive links**, choose the drive, then choose **Show link and QR code**. The recipient signs in and needs their own access to the item or drive. These actions grant no permissions.

Lunaris draws QR codes in the browser. No link is sent to a QR service. A scanned code opens the same address as the text link, so the receiving device needs to reach that server.

## One public link for several files

Select files on one drive, including from a search. Right-click a selected file and choose **Share publicly**, or open **More → Share publicly**. Expand the selected count to review the paths. You can share 2–5000 files together. To share a live folder, select that folder on its own.

- **Browse and preview** shows the selected names and previews supported files. Guests can save what their browser previews.
- **Download** allows individual files and a ZIP containing the selection. With only Download enabled the guest page offers the ZIP. A guest who knows an exact shared name can also request that file.
- Selected files appear in a single level. The original folder paths and unselected siblings stay private. If two names would clash, Lunaris adds a number such as `photo (2).jpg`. Open **View guest filenames** after creating the link or in Settings → Sharing to match guest names to your paths.
- Upload and deletion controls are unavailable on a selection. A shared folder can allow new uploads, and its visible contents can change.

## Review a shared folder

Select a folder, choose **Share publicly** and enable **Browse and preview** and **Review files**. To update an existing link, open **Settings → Sharing → Public links → Edit permissions**. Review is off by default and works independently of Download, Upload and Delete. Removing Browse and preview also removes Review.

**Everyone with this link can see and change existing markings** on files in this folder and its accessible subfolders. Guests use your personal markings or the drive’s shared set, according to the [drive rules](MEDIA.md#who-sees-markings). Changes are saved to Lunaris and remain after the link expires or you revoke it. The original files stay unchanged.

Open a photo to **Pick** or **Reject** it. Choose a colour or open **Tags** to add and remove custom tags on any file. Click an active flag or colour to clear it. Use P, X and U to pick, reject or clear a flag. Use 6 through 0 for colours and 5 to clear a colour.

On wider screens the file list opens beside the shared preview. Choose **Files** to hide or show it. On phones, tap the list icon to switch files. The left and right arrow keys step through files in the current folder. The file list also works on browse-only links and shared selections.

## Photo watermarks

With **Browse and preview** enabled and **Download** off, supported photos are re-encoded as JPEGs with a maximum long edge of 1,920 pixels. The server removes metadata and draws a watermark into the image. If the source cannot be decoded the preview is unavailable. The guest can save or screenshot this copy. Enabling **Download** gives guests the original, including any embedded metadata. Non-image previews retain their existing behavior.

Set **Settings → Sharing → Default photo watermark** to a credit such as a studio name. Choose the camera, lens, exposure settings and date taken to include, plus placement and opacity. Missing fields are skipped. An empty result displays “Preview”. Only selected details appear. Review the disclosed fields before publishing.

The link editor can override the default for one link or remember it for future links you create to the same folder. Existing links keep their own settings when account or folder defaults change. Edit a link to change the mark on that link.

## Sharing access

A public link works without a Lunaris account. Choose an expiry and optional password, then create the link. Copy the address or scan the code while the dialog is open. Anyone who receives the code has the link. Send a password separately. The server keeps a digest of the link secret and cannot display the address again.

A selection follows files renamed or moved within the drive, retaining their original shared names. Deleting a selected file through Lunaris revokes the entire selection. A replaced file fails its identity check and cannot be substituted through the old link. Downloading the ZIP checks every file. If the creator loses the required drive or folder permissions, access through the selection stops.

## Changing access

Open **Settings → Sharing → Public links** and choose **Edit permissions**. You can change the allowed actions, private label and expiry. **Keep current** preserves the existing deadline. A new duration starts when you save. **Never** removes expiry. The URL and password stay the same. Expired links cannot be revived.

**Revoke link** closes the link and its password sessions. Other links to the same files remain independent. Previously downloaded copies remain with their recipients.

Administrators can open **Administration → Volumes → Public links on shared drives** to review the creator, selected paths, configured permissions, dates and password status and revoke a link. The review includes links whose creators temporarily lack access. Private drives and private labels are excluded. Administrators cannot retrieve the URL or password.

See [Public links in the HTTP API](API.md#public-links) for the request and response formats.

## Review access and activity

**Details → Access** shows your effective permissions and the drive grants and folder rules that contribute. Administrators can review configured grants across shared drives. Public links you created are listed separately, including access inherited from a parent. A warning about public exposure may also reflect another account’s link or a link that could regain access after a permission change.

Each unexpired link in **Settings → Sharing** shows opens, download requests, completed uploads and the last activity time. Unlock prompts and HEAD requests are excluded. A resumed or ranged download may count more than once. No IP addresses or visitor identifiers are stored with these counters. Counters are removed with the link.
