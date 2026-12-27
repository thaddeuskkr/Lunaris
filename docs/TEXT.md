# Text, Markdown and folder descriptions

Open a UTF-8 text file in the signed-in browser to read it, toggle line wrapping or reload the latest copy. The initial preview reads at most 256 KiB. For larger files, choose **Load full text** or **Show first 1 MiB**. Source highlighting runs in a separate browser worker for common programming languages, configuration files and Markdown. Very large, slow or complex documents fall back to plain text.

## Editing

Choose **Edit** for files up to 1 MiB. Use **Save** or Command/Ctrl+S. For a Markdown draft, **Preview** and **Source** switch views without saving. **Cancel** and Escape discard edits after confirmation. To start a new document, use **New → New file** with a supported extension such as `.txt` or `.md`, then open it and choose **Edit**.

Lunaris keeps the original UTF-8 byte order mark and uses the first line ending in the file, defaulting to LF. Mixed endings are normalized. The editor rejects binary data and truncated files. Edits live only in the current browser tab until saved.

Each save compares the original version and contents before publishing through a verified, atomic upload replacement. A conflict leaves the draft available to copy. Copy your work, cancel the edit and reload the text to review the latest file before merging. The server serializes Lunaris publications. If another application also writes directly to storage, avoid editing the same file in both applications at once.

Replacement uses the same drive limits, quota checks, retention rules and journal as an upload. A new regular file replaces the previous filesystem entry. Other hard links keep their prior contents. The original permissions and extended filesystem attributes are not copied onto the replacement.

## Markdown and folder descriptions

Markdown renders as a limited set of text elements, lists, tables, code and links. Raw HTML displays as text. Images show their alternative text and do not load embedded or remote assets. Only absolute HTTP and HTTPS links without credentials are clickable. They open a new tab without sending the page address as a referrer. Public-link previews retain their original plain-text behavior.

Folders show the first readable description matching these names, in order, with up to 64 KiB displayed.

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

**View and sort → Hide folder descriptions** disables fetching them on this browser for your account. Use **Show folder descriptions** in the same menu to re-enable them.

## Logs

Select **Follow end** in a non-Markdown text file for a live view of the last 64 KiB. Lunaris refreshes it every two seconds while the tab is visible, including after a file shrinks or is replaced at the same path. This is a rolling view. Fast writes between polls can scroll past the window. **Stop following** returns to the regular preview. A deleted path or revoked permission stops updates.

## HTTP API

All paths below are relative to `/api/v1`. Reads require **List** and **Read** on the drive and each requested path. Saves require a signed-in session, **Write** and **Delete** as well. Use the standard mutation header.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/files/{id}/text` | Returns `text`, `revision`, `size` in bytes, `truncated`, `editable` and a `warning` string. Show a nonempty warning before saving to explain which links may change. Up to 1 MiB by default. Add `?preview=1` for a 256 KiB prefix or `?tail=1` for a 64 KiB suffix. Pass the previous tail revision as `after` to receive `{"unchanged":true}` if unchanged. |
| PUT | `/files/{id}/text` | Send raw UTF-8 bytes with `If-Match: "<revision>"` from a full, editable read. Returns the new `revision`, `size` and `modified` in Unix milliseconds. A missing condition returns 428. A stale revision returns 412. |
| GET | `/description?volume=…&path=…` | Returns `name`, `item` (the file with its ID and rights), `text` and `truncated`, or an empty JSON object if no readable description exists. Use an empty path for the drive root. |

A read cut at the byte limit omits an incomplete UTF-8 character at that boundary. Unsupported file types, invalid UTF-8 or embedded NUL bytes return 415. Oversized writes return 413.

Run `go test ./internal/server -run '^TestText'` to check API behavior and concurrent edits. With a freshly rebuilt binary, `cd web && node text.test.mjs` checks the browser workflow on isolated temporary storage.
