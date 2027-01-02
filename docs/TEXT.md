# Text, Markdown and folder descriptions

Open a UTF-8 text file in the signed-in browser to read it, toggle line wrapping or reload the latest copy. The initial preview reads at most 256 KiB. For larger files, choose **Load full text** or **Show first 1 MiB**. Source highlighting runs in a separate browser worker for common programming languages, configuration files and Markdown. Very large, slow or complex documents fall back to plain text.

For files without a recognized extension, Lunaris checks the preview for valid UTF-8 and binary control characters. If it looks like text, the viewer opens a read-only preview. When the filename does not identify a language, the worker checks the beginning of the file for a match. Unrecognized content stays plain text. Public guest links keep their existing list of supported text types.

## Editing

Choose **Edit** for an unlocked file up to 1 MiB. On a drive you need List, Read, Write and Delete. On a direct share you need Edit. Use **Save** or Command/Ctrl+S. For a Markdown draft, **Preview** and **Source** switch views without saving. **Cancel** and Escape discard edits after confirmation. To start a new document, use **New → New file** with a supported extension such as `.txt` or `.md`, then open it and choose **Edit**.

Lunaris keeps the original UTF-8 byte order mark and uses the first line ending in the file, defaulting to LF. Mixed endings are normalized. The editor rejects binary data and truncated files. Edits live only in the current browser tab until saved.

Lunaris checks the version and contents before saving. A conflict leaves the draft open. Copy the draft before cancelling, then reload the file to merge changes. Avoid editing the same file through another application at the same time.

Saves follow the drive’s upload limits, [quota](ADMINISTRATION.md#storage-limits) and [retention](DRIVES.md#trash-and-versions). Each save replaces the file atomically. Other hard links keep the old contents. The replacement does not inherit the original filesystem permissions or extended attributes.

## Markdown and folder descriptions

Markdown renders as a limited set of text elements, lists, tables, code and links. Raw HTML displays as text. Images show their alternative text and do not load embedded or remote assets. Only absolute HTTP and HTTPS links without credentials are clickable. They open a new tab without sending the page address as a referrer. Guests see plain text on public links.

Lunaris shows up to 64 KiB from the first readable, nonempty description with a valid text preview. It checks these names in order.

```text
README.md
readme.md
Readme.md
README.markdown
README.txt
readme.txt
Readme.txt
README
description.md
description.txt
```

Tap the filename to collapse or expand a description. If the preview cuts off text, choose **Read full README** or **Read full description** to open the file. When **Split view** stacks the panes on a phone, the description starts collapsed. You can reopen it while browsing both panes. Closing the split restores your previous choice for that folder.

**View and sort → Hide folder descriptions** disables fetching them on this browser for your account, including in folders under **Shared with me**. Use **Show folder descriptions** in the same menu to re-enable them. Set the starting choice across devices in **Settings → Browsing**.

See the [text API](API.md#text-files) for revision checks and response fields.
