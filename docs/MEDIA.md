# Media library

Open **Details** for a selected photo, video or track to see the available camera, capture, dimension, codec, duration or track information. Search by media tags or date taken after indexing. Camera dates with no timezone keep the local time recorded by the camera. The index omits GPS coordinates, device serial numbers and free-form comments. Anyone allowed to download the original can still read all its embedded metadata.

## Review photos

In an image preview, hold Ctrl and scroll up to zoom in at the pointer or down to zoom out. Drag with the left mouse button to pan. The − and + buttons zoom around the centre. Click the percentage between them to fit the whole image again.

Select up to 500 files of any type and open **Details** to assign a colour label or edit custom tags. If the selection includes folders, Lunaris skips them and leaves their contents alone. For files other than photos, choose **Colour and tags** in the preview footer. Photos have a review strip with colour labels, **Tags**, **Pick** and **Reject**. Click the active colour or flag again to clear it. Rejecting a photo leaves the file in place.

List and grid views show file markings. Under **Search options → Markings and metadata**, combine **Photo flag**, **Colour label**, **Tags** and **Captured on** with other search filters.

Open **Select all** in either pane. Choose **All items** to select every file and folder in the current view, including pages you haven't loaded. Choose a colour or tag to select only matching files. **Photo flag** appears when the view contains readable photos. **Unflagged** selects only photos without a flag. Your current filters still apply. Hidden paired RAWs stay out of the selection. When both files are visible, each counts separately.

Tags match the complete name regardless of case and include tags from the file. For longer lists, type to narrow the suggestions or enter an exact tag name and press Enter. Close the panel to cancel a selection in progress and keep the previous selection.

| Shortcut | Action |
| --- | --- |
| P, X, U | Pick, reject, clear flag on photos |
| 6, 7, 8, 9, 0 | Red, yellow, green, blue, purple |
| 5 | Clear colour |
| Left and right arrows | Previous or next file in the viewer |

In **Custom tags**, enter a name and press Enter or use the plus button. Separate several names with commas. Use the × beside a custom tag to remove it. For a selection, the panel shows common tags. Adding a tag preserves each file’s other tags. Lunaris stores markings in SQLite. It leaves the original files and sidecars untouched. Edits follow file IDs through renames and moves within a drive. Copies and cross-drive moves receive new IDs.

**From file** shows read-only tags from embedded keywords. Readers can see these regardless of the drive’s custom tag setting. The native JPEG reader looks for XMP Dublin Core subjects and UTF-8 IPTC keywords in Photoshop resources within the first 512 KiB. The optional ExifTool probe can collect these fields in supported RAW and other camera formats. Each file contributes up to 64 distinct terms of up to 80 characters. Existing indexed photos get a background metadata refresh on upgrade. During indexing, imported tags and dates can be incomplete.

**View and sort → Capture date** uses the indexed capture timestamp and sorts folders first. Items without a date follow dated files in both directions. Select the sort again to reverse it.

### RAW and JPEG pairs

Lunaris matches one JPEG (.jpg or .jpeg) with one RAW in the same folder by filename without the final extension, ignoring case. For example, `Harbour.JPG` pairs with `harbour.nef`. Supported RAW extensions are DNG, NEF, CR2, CR3, ARW, RAF, RW2, ORF, PEF, SRW, RAW, NRW, RWL, 3FR, IIQ, X3F, ERF, DCR and KDC. Both files must be readable. Ambiguous matches and unpaired RAWs remain separate.

- **View and sort → Hide paired RAWs** remembers the choice for this folder, drive or direct share and account in this browser. Use **Show paired RAWs** to see both files or **Reset folder view** to follow your [browsing defaults](DRIVES.md#browsing-defaults). The display setting leaves access, folder archives, public shares and storage usage unchanged.
- In the JPEG viewer, use **View RAW** to switch to the original, then **Download** to save the displayed file. You can also download the paired file from **Details** or the file menu. A RAW can be downloaded even if no preview is available.
- Flag, colour and custom tag edits apply to both files. If they were marked before pairing, the JPEG’s nonempty flag and colour take precedence. Tags from both appear together. A missing capture timestamp falls back to the partner’s date for sorting.
- File operations act only on the files selected. To rename, move, delete or share both, show and select both. Breaking a pair keeps saved markings on each file.

### Who sees markings

In **Administration → Volumes**, open a shared drive and expand **Drive rules**. **Share flags and colour labels** and **Share custom tags** are independent and off by default. Each person can edit their personal markings with List and Read. In shared mode, readers see the drive’s shared set and writers with List and Read can edit it. Editing a shared pair requires Write on both files. Switching between modes preserves the other set separately. Returning to a previous mode restores that set. Private files always use personal markings.

Guests see Lunaris markings only on folder links with [Review files](SHARING.md#review-a-shared-folder). They see and edit the link creator’s current set under the same drive rules. Anyone who receives an original can still inspect its embedded metadata.

## Playback and playlists

- Open an audio file in a folder, search results or **Favourites** to play it while you browse. For several tracks use **More → Play selection**. Choose **Preview** from a track’s menu to inspect it without starting playback. If your browser blocks playback, press **Play audio** in the player.
- While a track plays, the tab shows the title and artist before the current page name. The player uses the filename when the title is missing and skips an unknown artist. [FFprobe](#optional-media-tools) supplies these tags. Administrators can turn off **Show song title and artist in the tab title** under **Administration → Branding**.
- Reloading the tab restores the queue and current position **paused**. Press **Play audio** to continue. **Close player** clears the saved queue and position for this tab. Lunaris checks access again before restoring a track.
- Use the waveform or seek bar to jump in the original. Use the speaker button to mute or restore sound. The volume slider and seek bar support arrow keys. This browser remembers your volume and mute settings for your account across reloads. If the device controls volume, use its volume buttons.
- **More → Create playlist** saves a UTF-8 `.m3u8` through the regular upload queue. The default name is `Playlist.m3u8`. An existing playlist with the same name is protected from replacement. Open a playlist to play all tracks or start at a particular row.
- Local M3U and M3U8 track lists can contain up to 5,000 relative audio paths in the same drive and occupy up to 2 MiB. Missing, restricted, remote and unsupported entries are skipped. HLS manifests are rejected. Moving or renaming the referenced files can break paths.
- With conversion enabled, AAC, WMA and AIFF files play through a temporary MP3 stream. You can also choose **Play as MP3** from an audio preview or **Convert and play** and **Audio only** from a video preview. Originals stay untouched. Conversion produces MP3 or fragmented H.264/AAC MP4 up to 1080p. Converted audio can resume after a reload by starting a new stream at the saved position. Seeking within a converted stream remains unavailable. Browser decoder support still applies.

## Operation and limits

Each file pane prioritizes visible thumbnails and looks a few rows ahead. In list view, Lunaris can use the thumbnail embedded in a JPEG's EXIF data. It applies the photo orientation and re-encodes the thumbnail without metadata. If the thumbnail is missing or unreadable, Lunaris scales the photo itself. Some editors leave the embedded thumbnail unchanged after a crop or edit. Grid view and the image viewer use the main JPEG.

The standard binary handles JPEG, WebP, GIF and PNG thumbnails, JPEG/TIFF EXIF fields and PCM 16-bit WAV waveforms without additional software. EXIF and image headers use a 512 KiB prefix. Native image thumbnails support inputs up to 64 MiB, 48 million pixels and 32,768 pixels per side. Signed-in downloads use the original file.

### RAW previews

Lunaris first checks for embedded JPEGs, with a bounded search of camera directories and up to 8 MiB of the file prefix. Individual embedded images are limited to 32 MiB and 48 million pixels. When the camera omits a usable JPEG, the built-in [LibRaw decoder](https://github.com/ssssota/go-libraw/tree/45b41748695c) develops the sensor data. It uses half-size colour processing, camera white balance and the file's orientation. The result is a metadata-free JPEG up to 1,920 pixels on the long edge. Colours can differ from the camera's own processing. The original stays intact.

Under **Administration → Server → RAW previews**, set the limits for developing sensor data. The file size limit does not restrict embedded JPEGs.

| Setting | Default | Allowed range |
| --- | --- | --- |
| Max file size | 128 MiB | 1–256 MiB |
| Timeout per render | 30 seconds | 1–600 seconds |
| Concurrent previews | 1 | 1–8 |

Choose **Save** to apply changes to new and queued work. Running jobs finish with their original limits and cached previews remain available. Background scans, signed-in viewers and public links share the concurrency limit. Viewer requests take priority over queued background work. With disk caching enabled, increasing the size limit or timeout schedules a scan for missing previews.

Each concurrent render starts a short-lived copy of Lunaris with a 640 MiB decoder heap limit. High-resolution photos can exceed this limit even when they fit the configured file size. Allow additional memory for each worker's input and output buffers and for the server. The worker receives an open file and needs no external tools, temporary image directory or network access. Keep the running executable available and allow the service to start a child process. Unsupported camera models, unsupported compression, corrupt data and resource limits can leave a file without a preview.

The thumbnail worker prepares all three sizes during indexing. Opening a cold file also requests a render. Large previews share the same storage budget, eviction and clear controls as the list and grid sizes. [Preview-only public images](SHARING.md#photo-watermarks) are watermarked separately before they reach a guest.

### Optional media tools

At startup, Lunaris checks for each tool independently and uses the ones available on the server's executable path. Missing tools leave the built-in features available.

Leave `LUNARIS_MEDIA_TOOLS` unset or set it to `1` or `true` to enable detection. Set it to `0` or `false` to disable external tools. An explicitly empty value also disables them. To restore the default, remove the variable entirely.

- The **Lunaris Docker image** includes all three tools and the required encoders. With the [supplied Compose file](../compose.yaml), change the variable in `.env` beside `compose.yaml` and run `docker compose up -d` to recreate the service.
- For a **standalone installation**, install patched, trusted versions of the tools you want on the server's executable path. Restart Lunaris after changing the tools or the environment.

To refresh existing metadata after enabling the tools, request an index check for the drive with `POST /api/v1/index` and `{"volume":"<id>","check":true}`.

| Tool | Capabilities |
| --- | --- |
| FFprobe | Duration, title, artist, album, dimensions, codec and creation time when present |
| FFmpeg | Video frames, supported extra image types, compressed audio waveforms, on-demand conversion |
| ExifTool | Camera metadata and embedded JPEG previews in supported RAW files, including DNG, NEF, CR2/3, ARW, RAF, RW2, ORF, PEF and SRW |

FFmpeg and FFprobe need the [fd protocol](https://ffmpeg.org/ffmpeg-protocols.html#fd). Conversion also needs the `libmp3lame`, `libx264` and `aac` encoders. [FFmpeg options](https://ffmpeg.org/ffmpeg-all.html) and [ExifTool usage](https://exiftool.org/exiftool_pod.html) describe the upstream tools. ExifTool's preview extraction requires an embedded image. ExifTool operates on files up to 256 MiB, returning previews up to 24 MiB.

Helpers receive the open input file over standard input. FFmpeg uses a single-file format allowlist with only the descriptor protocol enabled for input. Commands use fixed arguments, a reduced environment and timeouts. External codecs run with the server's OS privileges. Use a low-privilege service account, keep the tools updated and limit CPU and memory at the process or container level. The media worker limits concurrency to two previews and two conversions in addition to the index worker. Streams end on disconnect or after four hours. Waveform decoding is capped at 30 seconds of processing and 16 MiB of downsampled output.

### Thumbnail cache

After a drive scan, Lunaris prepares 128-pixel list icons and 320-pixel grid thumbnails for JPEG, PNG, GIF, WebP and RAW files within the native limits. For RAW files without embedded JPEGs it also prepares the viewer image. It gives the most recently listed photos priority and can develop multiple RAW files in parallel up to the configured limit. Browsing can request a missing thumbnail immediately. Video thumbnails and additional conversions run on demand.

Open **Administration → Server → Thumbnails** to see disk usage and thumbnail and RAW preview counts across all accounts. Each size counts separately. Usage refreshes every three seconds and counts each file in 4 KiB blocks. The limit defaults to 512 MB. Enter a whole number from 0 to 1,048,576 MB (1 MB = 1,048,576 bytes) and choose **Save**. The server stores the limit in SQLite and applies it immediately. Lowering a positive limit evicts the least recently used entries as needed. Setting it to **0** stops disk caching and background generation while retaining existing files.

Expand **Background generation** to see files checked, failures, pending work and the request hit rate. Use **Generate missing** to check the indexed photos on all drives or prioritize a specific drive and optional folder. New photos must be indexed first. Stopping a scan keeps completed thumbnails.

Choose **Clear cache** and confirm to remove cached list and grid thumbnails and RAW previews for all accounts, even when caching is off. This leaves originals and draft settings untouched. With caching enabled, browsing and future scans can regenerate thumbnails. To keep the cache empty, save a limit of **0** before clearing it.

Lunaris stores thumbnails in `thumbnails/` inside `LUNARIS_DATA_DIR`. Each request checks current access and file identity before using cached data. Edits and replacements get new cache keys. Older thumbnails can remain until eviction or clearing, including after deletion or revocation. Keep the directory private.

The cache also has a 100,000-entry cap. Background generation stops when the cache is full. On-demand thumbnails can evict the least recently used entries. Writes pause when less than 256 MiB is available. If the directory is unavailable, previews still work on demand. Other large viewer previews, waveforms and metadata use the memory cache only, which holds up to 48 MiB and 4,096 entries across all preview types.

## HTTP API

Paths below are relative to `/api/v1/files/{id}`. Sessions require **List** and **Read**, including any applicable folder restrictions. Mutations use the standard authenticated API headers.

| Method | Path | Response |
| --- | --- | --- |
| GET | `/metadata` | File fields when available include `width`, `height`, `captured`, `keywords`, `camera`, `lens`, `focalLength`, `aperture`, `shutter`, `iso`, `duration` in seconds, `codec`, `title`, `artist`, `album`, `waveform` and `transcode`. |
| GET | `/thumbnail` | JPEG up to 320 pixels on the long side. Set `small=1` for a 128-pixel maximum on images. `large=1` takes precedence and requests a preview up to 1,920 pixels. Set `optional=1` for 204 when a thumbnail cannot be generated. |
| GET | `/waveform` | `{"peaks":[...]}` with 160 normalized amplitudes in the range 0–1. |
| GET | `/stream` | Progressive MP4 for video, MP3 for audio or `audio=1`. For MP3 output, optional `startMs` sets the input position in milliseconds (0–4294967295). An invalid offset or an offset on MP4 output returns 400. A busy converter returns 429. |
| GET | `/playlist` | `{"tracks":[...],"skipped":0}` with authorized file items in playlist order. |

Unsupported previews and disabled conversions return 415. Folders return 415 for metadata and thumbnails, or 204 for optional thumbnails.

## Verification

Run `go test ./internal/server -run '^Test(Media|Photo|CameraIcons|BackgroundThumbnails|Thumbnail|FileMarkings|DevelopedRaw|NativeRaw|ProtectedGuest)'`. After building, use `cd web && node --test file-markings.test.mjs photo-selection.test.mjs photos.test.mjs` to check file markings, selection and photo review. The optional helper test runs when suitable tools are present. After building Lunaris, run `cd web && node media.test.mjs` for isolated browser checks. Set `MEDIA_TOOLS_TEST=1` for the conversion checks, `CHROME` for an alternate Chromium executable or `SHOTS` for screenshots.

## Compare photos and inspect tones

Select two to four images and choose **Compare photos**. Zoom and pan together with the toolbar, wheel, pointer drag, touch or arrow keys. Use + and − to zoom, 0 to fit, H for histograms and Escape to return to the selection. Pick flags use the same personal or shared rules as the viewer. A paired JPEG and RAW can also be compared from the file viewer.

On a phone in landscape, four photos stay in a 2×2 grid. Turn on **Histograms** to see a compact chart beside each photo. Tap a filename to see its full path.

The histogram plots red, green, blue and brightness counts across 256 levels with square-root height scaling. Black and white percentages count pixels in the extreme brightness bins. Lunaris ignores fully transparent pixels. For supported originals up to 64 MiB and 48 megapixels, the server uses the decoded image. Other supported formats may use a generated preview, labelled **Preview RGB**. This measures the rendered image and cannot diagnose clipping in RAW sensor data.
