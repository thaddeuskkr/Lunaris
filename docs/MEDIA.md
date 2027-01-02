# Media library

Open **Details** for a selected photo, video or track to see the available camera, capture, dimension, codec, duration or track information. Search by media tags or date taken after indexing. Camera dates with no timezone keep the local time recorded by the camera. The index omits GPS coordinates, device serial numbers and free-form comments. Anyone allowed to download the original can still read all its embedded metadata.

## Review photos

In an image preview, hold Ctrl and scroll up to zoom in at the pointer or down to zoom out. Drag with the left mouse button to pan. The − and + buttons zoom around the centre. Click the percentage between them to fit the whole image again.

Select up to 500 files of any type and open **Details** to assign a colour label or edit custom tags. If the selection includes folders, Lunaris skips them and leaves their contents alone. For files other than photos, choose **Colour and tags** in the preview footer. Photos have a review strip with colour labels, **Tags**, **Pick** and **Reject**. Click the active colour or flag again to clear it. Rejecting a photo leaves the file in place.

List and grid views show file markings. Under **Search options → Markings and metadata**, combine **Photo flag**, **Colour label**, **Tags** and **Captured on** with other search filters.

Use **Select all** in either pane to select by flag, colour or tag across all filtered pages. **Unflagged** matches photos only. Hidden paired RAWs stay out of the selection. When both files show, each counts separately. Tags match the complete name regardless of case, including embedded tags. For longer lists, type an exact tag and press Enter.

| Shortcut | Action |
| --- | --- |
| P, X, U | Pick, reject, clear flag on photos |
| 6, 7, 8, 9, 0 | Red, yellow, green, blue, purple |
| 5 | Clear colour |
| Left and right arrows | Previous or next file in the viewer |

In **Custom tags**, enter a name and press Enter or use the plus button. Separate names with commas. Each file can have up to 64 custom tags of 1–80 characters each. Use the × beside a custom tag to remove it. For a selection, the panel shows common tags. Adding a tag preserves each file’s other tags. Lunaris stores markings in SQLite. It leaves the original files and sidecars untouched. Edits follow file IDs through renames and moves within a drive. Copies and cross-drive moves receive new IDs.

**From file** shows read-only tags from embedded keywords. Readers can see these regardless of the drive’s custom tag setting. The native JPEG reader looks for XMP Dublin Core subjects and UTF-8 IPTC keywords in Photoshop resources within the first 512 KiB. The optional ExifTool probe can collect these fields in supported RAW and other camera formats. Each file contributes up to 64 distinct terms of up to 80 characters. During indexing, imported tags and dates can be incomplete.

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

## Compare photos and inspect tones

Select two to four images and choose **Compare photos**. Zoom and pan together with the toolbar, wheel, pointer drag, touch or arrow keys. Use + and − to zoom, 0 to fit, H for histograms and Escape to return to the selection. Pick flags use the same personal or shared rules as the viewer. A paired JPEG and RAW can also be compared from the file viewer.

On a phone in landscape, four photos stay in a 2×2 grid. Turn on **Histograms** to see a compact chart beside each photo. Tap a filename to see its full path.

The histogram plots red, green, blue and brightness counts across 256 levels. Black and white percentages count pixels in the extreme brightness bins. Lunaris ignores fully transparent pixels. For supported originals up to 64 MiB and 48 megapixels, the server uses the decoded image. Other supported formats may use a generated preview, labelled **Preview RGB**. This measures the rendered image and cannot diagnose clipping in RAW sensor data.

## Playback and playlists

- Open an audio file in a folder, search results or **Favourites** to play it while you browse. For several tracks use **More → Play selection**. Choose **Preview** from a track’s menu to inspect it without starting playback. If your browser blocks playback, press **Play audio** in the player.
- Opening a track in a folder queues the readable audio files in that folder’s current order, including later pages. **Previous track** and **Next track** follow the queue even after you leave the folder. Opening from search or Favourites plays only that file.
- **Shuffle** keeps the current track playing and randomizes the others. **Previous track** retraces that order. **Repeat** cycles through repeating the queue, repeating the current track and stopping at the end. For a single track it toggles repeat on and off.
- Embedded artwork appears in file thumbnails, the track preview and the player. With artwork, the player shows a simple seek bar. Otherwise it uses a waveform when available.
- While a track plays, the tab shows the title and artist before the current page name. The player uses the filename when the title is missing and skips an unknown artist. Lunaris reads FLAC tags directly. Other formats use [FFprobe](#optional-media-tools). Administrators can turn off **Show song title and artist in the tab title** under **Administration → Branding**.
- Reloading the tab restores the drive queue, shuffle order, repeat mode and current position **paused**. Shared-link queues stay in memory only. Press **Play audio** to continue. **Close player** clears the saved queue and position for this tab. Lunaris checks access again before restoring a track.
- Use the waveform or seek bar to jump in the original. Hover over the speaker or focus it with the keyboard to reveal volume. Click the speaker to mute or restore sound. On touchscreens with adjustable volume, tap once to reveal the slider and again to toggle mute. The volume slider and seek bar support arrow keys. This browser remembers your volume and mute settings for your account across reloads. If the device controls volume, use its volume buttons.
- **More → Create playlist** saves a UTF-8 `.m3u8` through the regular upload queue. The default name is `Playlist.m3u8`. An existing playlist with the same name is protected from replacement. Open a playlist to play all tracks or start at a particular row.
- Local M3U and M3U8 track lists can contain up to 5,000 relative audio paths in the same drive and occupy up to 2 MiB. Missing, restricted, remote and unsupported entries are skipped. HLS manifests are rejected. Moving or renaming the referenced files can break paths.
- With conversion enabled, AAC, WMA and AIFF files play through a temporary MP3 stream. You can also choose **Play as MP3** from an audio preview or **Convert and play** and **Audio only** from a video preview. Originals stay untouched. Conversion produces MP3 or fragmented H.264/AAC MP4 up to 1080p. Converted audio can resume after a reload by starting a new stream at the saved position. Seeking within a converted stream remains unavailable. Browser decoder support still applies.

### Editing the queue

Open the menu for an audio file or select several tracks and choose **More**. **Play next** inserts the selection after the current track. **Add to queue** puts it at the end. Both keep the selection in order, including when shuffle is on. You can add tracks from other folders or drives without changing the current playback position or play/pause state.

Use the same actions on a folder to queue an album without opening it. You can select several folders or combine them with individual tracks. Lunaris queues the readable audio files directly inside each folder in its saved sort order, skipping subfolders and non-audio files. It loads all pages before changing the queue. Closing the player or starting a different queue cancels pending additions.

With no player open, **Play next** starts the selection and **Add to queue** prepares it paused. You can also queue tracks from shared folders that allow original file access. Shared tracks stay in memory only.

Open **Queue** in the player to see the current track and what plays next. Select a title to start that track. Drag the handle beside a title or use the up and down buttons to move it. Moving the playing track keeps its playback position.

While **Shuffle** is on, the queue shows the shuffled playback order. Moving tracks changes only that order. Turning shuffle off returns to the order you had before shuffling. Tracks you remove stay out of both orders. Each occurrence of a repeated track can be moved or removed separately. Queue edits leave the files and saved playlist unchanged.

Removing the current track advances to the next one and keeps paused playback paused. At the end, **Repeat all** wraps to the start. Otherwise the player selects the previous track and pauses. Removing the only remaining track closes the player.

### Playback shortcuts

With a video preview and the audio player both open, focus the player you want to control. Shortcuts leave typing, menus, dialogs and file selection alone.

| Keys | Action |
| --- | --- |
| K | Play or pause audio or video |
| J / L | Go back or forward 10 seconds when seeking is available |
| M | Mute or unmute |
| − / + | Lower or raise volume by 5 percentage points on supported devices |
| Shift + P / Shift + N | Previous or next track |
| S | Turn shuffle on or off |
| R | Cycle repeat modes |
| Q | Show or hide the queue |

With an audio player button focused, use **← / →** to seek and **↑ / ↓** to change volume. A focused slider keeps its usual arrow keys for finer adjustments. **Space** toggles playback on the seek bar or when the page itself has focus. On a file it still selects the file.

With a queue row focused, press **Enter** to play it or **Delete** to remove it. Press **Space** to pick it up, **↑ / ↓** to move it, then **Space** to drop it or **Escape** to cancel the move.

## Operation and limits

Each file pane prioritizes visible thumbnails and looks a few rows ahead. In list view, Lunaris can use the thumbnail embedded in a JPEG's EXIF data. It applies the photo orientation and re-encodes the thumbnail without metadata. If the thumbnail is missing or unreadable, Lunaris scales the photo itself. Some editors leave the embedded thumbnail unchanged after a crop or edit. Grid view and the image viewer use the main JPEG.

The built-in FLAC reader checks up to 128 metadata blocks. It reads duration, title, artist and album, checks the first 256 KiB of Vorbis comments, and prefers the front cover. Lunaris resizes embedded artwork and serves it as JPEG. Linked artwork is never fetched.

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

Each render starts a short-lived Lunaris process with a 640 MiB decoder heap limit. Allow additional memory for buffers and the server. Keep the executable available and allow child processes. Unsupported formats, corrupt data or insufficient memory can prevent a preview even for files within the size limit.

RAW viewer previews share the [thumbnail cache](#thumbnail-cache) budget and eviction rules. [Preview-only public images](SHARING.md#photo-watermarks) are watermarked separately before they reach a guest.

### Optional media tools

The [Docker image](DEPLOYMENT.md#docker-compose) includes all three tools. For standalone installs, put trusted executables on the service’s search path. Lunaris checks each tool independently at startup. Restart after changes. Use [`LUNARIS_MEDIA_TOOLS`](DEPLOYMENT.md#environment) to disable detection.

To refresh existing metadata after enabling tools, open [Index](DRIVES.md#how-the-index-works) in the search panel and choose **Check integrity now**.

| Tool | Capabilities |
| --- | --- |
| FFprobe | Duration, title, artist, album, attached picture detection, dimensions, codec and creation time when present |
| FFmpeg | Video frames, supported extra image types, embedded artwork in formats such as MP3 and M4A, compressed audio waveforms, on-demand conversion |
| ExifTool | Camera metadata and embedded JPEG previews in supported RAW files, including DNG, NEF, CR2/3, ARW, RAF, RW2, ORF, PEF and SRW |

FFmpeg and FFprobe need the [fd protocol](https://ffmpeg.org/ffmpeg-protocols.html#fd). Conversion also needs the `libmp3lame`, `libx264` and `aac` encoders. ExifTool's preview extraction requires an embedded image. ExifTool operates on files up to 256 MiB, returning previews up to 24 MiB.

Helpers receive the open input file over standard input. FFmpeg uses a single-file format allowlist with only the descriptor protocol enabled for input. Commands use fixed arguments, a reduced environment and timeouts. External codecs run with the server's OS privileges. Use a low-privilege service account, keep the tools updated and limit CPU and memory at the process or container level. The media worker limits concurrency to two previews and two conversions in addition to the index worker. Streams end on disconnect or after four hours. Waveform decoding is capped at 30 seconds of processing and 16 MiB of downsampled output.

### Thumbnail cache

After a drive scan, Lunaris prepares 128-pixel list icons and 320-pixel grid thumbnails for JPEG, PNG, GIF, WebP and RAW files within the native limits. For RAW files without embedded JPEGs it also prepares the viewer image. It gives the most recently listed photos priority and can develop multiple RAW files in parallel up to the configured limit. Browsing can request a missing thumbnail immediately. Video thumbnails and additional conversions run on demand.

Open **Administration → Server → Thumbnails** for usage across all accounts. Each size counts separately, in 4 KiB blocks. Enter a whole number from 0 to 1,048,576 MB (default 512 MB, 1 MB = 1,048,576 bytes) and choose **Save**. Lowering a positive limit evicts the least recently used entries as needed. Zero stops disk caching and background generation but keeps existing files.

Expand **Background generation** to see files checked, failures, pending work and the request hit rate. Use **Generate missing** to check the indexed photos on all drives or prioritize a specific drive and optional folder. New photos must be indexed first. Stopping a scan keeps completed thumbnails.

Choose **Clear cache** and confirm to remove cached list and grid thumbnails and RAW previews for all accounts, even when caching is off. This leaves originals and draft settings untouched. With caching enabled, browsing and future scans can regenerate thumbnails. To keep the cache empty, save a limit of **0** before clearing it.

Lunaris checks access and file identity on each request. Old previews can remain on disk after deletion or revocation. Keep [the cache directory](DEPLOYMENT.md#backup-and-restore) private.

The cache also has a 100,000-entry cap. Background generation stops when the cache is full. On-demand thumbnails can evict the least recently used entries. Writes pause when less than 256 MiB is available. If the directory is unavailable, previews still work on demand. Other large viewer previews, waveforms and metadata use the memory cache only, which holds up to 48 MiB and 4,096 entries across all preview types.

See [media API responses](API.md#media-and-playlists) and [integration tests](VERIFICATION.md#optional-integrations).
