# Sharing files

## Share

Open **Share** from the item's **…** menu or by right-clicking the selection. You can share a file, a folder or several files from one drive.

1. Search by username, display name or email. Enter at least two characters for a partial match. Check the address under the name before selecting an account. An administrator can set a local address in **Administration → Users**. OIDC accounts use the address from the identity provider.
2. Select a result with the mouse or the arrow keys and Enter. Repeat to add more people. For someone without an account, choose **Public link** in the same dialog.
3. Open **View** beside each person to choose what they can do. Select **Share** to grant access. With email notifications enabled, recipients with addresses get one message for the selection.
4. Recipients sign in and open **Shared with me**. Each selected file appears separately. Folders open in the file browser. A single file opens in its usual preview. Choose **Back to files** to see the one-item listing. Use **…** for actions on the item.

| Permission | What it allows |
| --- | --- |
| View | Browse, preview and download. Required for all permissions except Upload. |
| Upload | Add new files and create folders inside a shared folder. A matching filename keeps both copies. |
| Edit | Edit existing text and Markdown, replace an existing file or change shared markings. |
| Move | Rename the item or move it to an accessible destination on the same drive. |
| Delete | Delete the original for everyone, including the owner. |
| Share | Give other accounts a subset of your access. These people cannot pass the grant on again. |

For a drop-off folder, turn off **View**. Lunaris keeps **Upload** on and clears the other permissions. The recipient can add items at the top level and see progress for their own submissions. Folder contents, final filenames and download controls stay hidden. To let someone add files and browse without changing existing files, select **View** and **Upload**. Existing folder editors keep both **Upload** and **Edit** on upgrade.

With **View**, you can use **View and sort** in a shared folder, including capture date, paired RAWs, hidden files and folder descriptions. Your [browsing defaults](DRIVES.md#browsing-defaults) apply independently of the sender’s personal view. Inherited drive filters appear as **Drive defaults** to keep the filter text private. Choose **Clear folder filters** to see other accessible files. Each shared folder remembers its own view in your browser. Your changes only affect your view.

Choose **Select all → All items** to select across every page of the current folder or search. You can also select by photo flag, colour or tag. The list header checkbox and Ctrl+A (⌘A on Mac) toggle only loaded items. Select two to four photos to compare them. Downloads, favourites, collections and marking edits keep their existing permissions and batch limits.

With **View**, files and folders you open appear in **Recent**. You can save the shared item itself or items inside a shared folder.

- Select the star in **Shared with me** or choose **Add to favourites** in the item’s menu.
- Choose **Add to collection** in the item’s menu or preview. Pick an existing collection or enter a name to create one. For several items, use the collection button in the selection bar.

Recent, Favourites and collections are private to your account. Removing an entry or clearing Recent leaves the original and your other lists alone. If you lose access, the item disappears from your lists. Upload-only folders stay out of these lists.

Use **Details** to check your access, label files or change tags. Viewers can save personal markings to their own account. [Drive rules](MEDIA.md#who-sees-markings) control sharing for flags and colour labels separately from tags. A shared category is read-only unless you have **Edit**. Use **Edit** in a supported document preview to save changes to the original, or **… → Replace file** to upload different contents under the existing name.

Shared folders include current and future contents. A share gives no access to parent folders or adjacent files. Permissions are limited by the sender's current drive access and folder rules. A file replaced outside the shared editor needs a fresh grant.

Reopen **Share** for a single item to change a person's permissions and choose **Save permissions**. Removing Share revokes grants that depend on that person. Other reductions also apply to those grants. An owner who saves new permissions directly for a delegated recipient gives that person independent access. To stop sharing, use **Remove** here or under **Settings → Sharing → Shared by me**. Other ways of accessing the same item, including a shared parent folder, can remain available.

### Transfer ownership

Share a single file or folder with **View** first. Switching to upload-only access withdraws a pending offer. Expand the person's permissions and choose **Transfer ownership**, then **Request transfer**. The item stays in place until that person accepts. The owner can cancel, and the recipient can decline from **Shared with me**. Either action leaves existing access in place.

Accepting moves the item and its contents into the recipient's **Private files**. Lunaris checks storage limits, keeps both items on a name collision and verifies the copy before removing the source. The old location loses its shares and links. The source drive's trash retention still applies. On shared drives, transfer is available for individual files owned by the sender or unowned files managed by an administrator with the required drive permissions.

## Links for people who already have drive access

Open **Share** and use **Copy link**, **Copy download link** or the QR button. Users without Share permission can use the private link actions in the item menu. Drive addresses use `/drive/{id}`, item addresses use `/item/{id}` and direct downloads use `/download/{id}`. Item addresses follow moves and renames within a drive. To send someone to a drive, open **Settings → Sharing → Drive links**, choose the drive, then choose **Show link and QR code**. The recipient signs in and needs their own access to the item or drive. These actions grant no permissions.

Lunaris draws QR codes in the browser. No link is sent to a QR service. A scanned code opens the same address as the text link, so the receiving device needs to reach that server.

## Direct downloads for apps

1. Choose **Share → Public link** on a file. Enable **Download** and create the link.
2. Choose **Direct download**. The address and QR code now point to the file. Choose **Copy download link** and paste it into the app.

For an existing public link, open the file on the shared page and choose **Direct link** (the chain icon on phones). If browsing is off, use **Download a specific file** and enter its path relative to the shared folder or its exact guest filename for a selection.

The app receives the file directly. The filename appears in both the address and the download response. After renaming a file, copy its current address from the shared page. A selection keeps its original guest filenames.

**The direct address carries every permission on the original link.** A file address from a shared folder or selection also gives access to the other shared files. Create a separate public link for one file if the app should only have that file. Expiry, revocation and password requirements apply to new requests. For a protected link, the app must [unlock it and send the cookie](API.md#public-links) itself. Unlocking it in a separate browser won’t unlock it in the app.

## One public link for several files

Select files on one drive, including from a search. Right-click a selected file and choose **Share → Public link**, or open **More → Share → Public link**. Expand the selected count to review the paths. You can share 2–5000 files together. To share a live folder, select that folder on its own.

- **Browse and preview** shows the selected names and previews supported files. Guests can save what their browser previews.
- **Download** allows individual files and a ZIP containing the selection. With only Download enabled, guests can download the ZIP or enter an exact shared filename.
- Selected files appear in a single level. The original folder paths and unselected siblings stay private. If two names would clash, Lunaris adds a number such as `photo (2).jpg`. Open **View guest filenames** after creating the link or in Settings → Sharing to match guest names to your paths.
- Upload and deletion controls are unavailable on a selection. A shared folder can allow new uploads, and its visible contents can change.

## Open a public link

When signed in, you use the Lunaris file browser. When signed out, you use the guest page. Both honour the link password, expiry, watermark and allowed actions. A link with **Browse and preview** lets signed-in visitors use their own personal markings. Drive-wide markings stay read-only. **Review files** switches everyone using the link to the sender’s review set. Recent, Favourites and collections stay private even in Review. A saved link still requires its password and stops working if the link expires or is revoked.

## Review a shared folder

Select a folder, choose **Share → Public link** and enable **Browse and preview** and **Review files**. To update an existing link, open **Settings → Sharing → Public links → Edit permissions**. Review is off by default and works independently of Download, Upload and Delete. Removing Browse and preview also removes Review.

**Everyone with this link can see and change existing markings** on files in this folder and its accessible subfolders. Guests use your personal markings or the drive’s shared set, according to the [drive rules](MEDIA.md#who-sees-markings). Changes are saved to Lunaris and remain after the link expires or you revoke it. The original files stay unchanged.

Open a photo to **Pick** or **Reject** it. Choose a colour or open **Tags** to add and remove custom tags on any file. Click an active flag or colour to clear it. Use P, X and U to pick, reject or clear a flag. Use 6 through 0 for colours and 5 to clear a colour.

On the guest page, the file list opens beside the shared preview on wider screens. Choose **Files** to hide or show it. On phones, tap the list icon to switch files. The left and right arrow keys step through files in the current folder. The file list also works on browse-only links and shared selections.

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

See [Direct account sharing](API.md#direct-account-sharing) and [Public links](API.md#public-links) for the HTTP request and response formats.

## Review access and activity

The people icon marks files and folders shared directly with other accounts. Hover over it for the recipient count. Open **Details → Access → Shared directly** to see each person and their current permissions, including anyone who received access through a recipient with **Share**. Sharing a folder marks the folder itself. Its contents get the icon only when shared individually. The chain icon shows your active public links. Both icons can appear together.

**Details → Access** shows your effective permissions and the drive grants and folder rules that contribute. Administrators can review configured grants across shared drives. Public links you created are listed separately, including access inherited from a parent. A warning about public exposure may also reflect another account’s link or a link that could regain access after a permission change.

Each unexpired link in **Settings → Sharing** shows opens, download requests, completed uploads and the last activity time. Unlock prompts and HEAD requests are excluded. A resumed or ranged download may count more than once. No IP addresses or visitor identifiers are stored with these counters. Counters are removed with the link.
