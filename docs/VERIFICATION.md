# Feature verification

Run `make test` for the production build, vet, server and CLI tests. Run `make browser` for the main Chromium workflow and the feature checks below. Each browser run uses temporary drives and a loopback server. Once built, run an individual check from `web` with, for example, `node history.test.mjs`. Set `CHROME` to an installed Chromium executable if needed.

On pushes and pull requests, the **Container** workflow runs the full Go checks alongside a non-root container health check. Three parallel jobs split the focused Chromium suite and use the same executable from that container. All checks must pass before a push can publish images.

Run `npm run test:ci` from `web` after `make build` to check startup, browsing, file operations, permissions, password policies, drive settings, transfers and sharing locally. To repeat one CI job, use its shard number, for example `NODE_OPTIONS=--test-shard=2/3 npm run test:ci`.

For the full browser suite, run `npm test` from `web` or choose **Actions → Container → Run workflow** on GitHub. Manual runs split all feature files across three jobs and run `e2e.mjs` in a separate job. Each feature job runs up to two files at a time, as does the local suite. Manual runs skip image publication.

For concurrency checks use `go test -race -timeout 30m ./...`. Only the `internal/server` test binary uses the minimum bcrypt cost. CLI and browser tests exercise the regular cost of 12. Server tests skip repeated codec probes by default. The media integration tests still select their own tool settings. Set `LUNARIS_MEDIA_TOOLS=1` to enable discovery across the suite.

## Feature coverage

Go test names below omit the `Test` prefix. Browser names refer to `web/*.test.mjs` or the main `web/e2e.mjs` workflow.

| Feature | Verification |
| --- | --- |
| Authentication and request handling | RoutePolicy, RequestIdentity, CredentialFreshness, AppPasswords, OIDCFlow, OIDCTestAuthorization, WebDAV, PrivateLinkPassword, startup. Check administrator and app password access, browser and native requests, duplicate credentials, password resets during sign-in, session revocation and retry after an API redirect. |
| Private storage | PrivateSetup, PrivateLocations, PrivateMove, PrivateMoveIsolation, PrivateStorageJob, PrivateJobRecovery, DefaultMovesOnlyInheritedHomes, InterruptedPrivateCopy, private-storage. Check setup, inherited and custom paths, request disconnect, progress, cancellation, access during a move, multi-account rollback, mount identity, restart, hard links, upload undo, public links and Trash. |
| Administration navigation | administration, settings, private-storage, overview, e2e. Check the four server pages, old bookmarks, browser history, shared drafts, validation focus, permission checks and the mobile navigation. |
| Personal library and navigation | PersonalLibrary, workspace, split. Restore multiple pages and the focused row, switch drives, adjust a folder view, revisit recent files, update a saved search and transfer files between panes. |
| File conflicts, access warnings and undo | MutationReview, UndoFileChanges, UploadReview, operations, upload-review. Exercise mixed decisions, changed destinations, revocation, retained deletes and single-use reversal. |
| Direct sharing indicators | DirectShareStatus, DirectShareIdentity, ShareStatus, SharePictures, direct-shares, viewer. Check names and effective permissions in Details, updates without a count change, public and direct icons together in list and grid views, and revocation in both panes. |
| Archive browsing and extraction | ArchiveSelection, ArchiveValidation, ExtractionGuards, archive. Select nested entries, validate names and expansion limits, and check failure cleanup. |
| Sharing, audit and transfer statistics | AuditPrivacyAndAccess, Bandwidth, audit. Check private target redaction in storage, administrator access, activity, account settings and traffic counters. |
| Comparing images | Histogram, compare. Check channels, zoom, panning, selection and a narrow viewport. |
| Server shutdown | ShutdownDrainsRequest. Hold a request open during shutdown and verify the complete response. |
| Background transfers and restart | TaskScheduling, TaskLargeMove, RestartTaskCheckpoint, RestartGraceful, RestartHistoryBoundaries, RestartHistoryAmbiguous, server-jobs, history-jobs, bulk-restore. Close the submitting tab and kill the test server partway through Restore all and Delete all. Verify the original job ID, completed items, queue order, cancellations, single-use Undo and changed destinations after restart. |
| Partial server copies | ByteResumeRepair, ByteResumeSafety, ByteResumeFolder, ByteResumeShutdown, ByteResumeHighOffset, copy-resume. Interrupt a cross-drive move and damage one synced block. Check final contents, verified byte reuse, large offsets, nested files, quota cleanup, changed identities and cancellation. |
| Initial page load | startup. Hold the profile, bookmarked item and public link requests. Verify the first theme, delayed status, wallpaper, reduced motion and keyboard retry after a failure. |
| Motion and focus | motion, dialog-exit. Verify that workspace updates and identical-file skips leave the closing dialog's backdrop fading uninterrupted. Reverse moving panels, reopen a menu during dismissal, check focus and verify that tapping the sheet backdrop leaves the sidebar closed. Enable reduced motion during a drawer animation and open the preview file list with the sidebar collapsed. Check a delayed photo, zoom reset and recovery from a broken image. Repeat with `cd web && LUNARIS_TEST_WEBKIT=1 node --test --test-concurrency=1 motion.test.mjs dialog-exit.test.mjs`. |
| Background inventory and content index | BackgroundIndex, IndexVisibility, search. Check pagination, external changes, reserved names, private storage and restricted paths. |
| Name, path, date, size, extension, exclusion and metadata filters | BackgroundIndex, Media, search. Compare folder and drive scope and return to the search after showing a result. |
| Mobile navigation and filenames | file-actions, filenames. Check combinations of revisions and status words, long IDs, failed upload names, small-screen sharing, counts, path expansion, version labels and clipboard actions at 320 and 390 pixels. |
| Local file matching and duplicate finder | search, e2e, FolderRestrictions. Match a local file across drives, group duplicates and review selected paths before deleting. |
| Manual and weekly integrity checks | BackgroundIndex, search. Change bytes while preserving the stamp, check suspect results and save or discard the weekly option. |
| Scrolling through large folders | scrolling, workspace, selection, e2e. Check independent panes, guest links, retries, keyboard paging, selection and scroll position across pages. |
| Image thumbnails and EXIF | Media, CameraIcons, PreviewSlotLifetime, media, scrolling. Verify file metadata, access, preview slots, embedded JPEG fallback, visible rows and that folders request no thumbnails. |
| Persistent thumbnails | BackgroundThumbnails, ThumbnailBudget, ThumbnailCacheFallback, ThumbnailConcurrent. Check background generation, restart hits, source changes, eviction, damaged entries and concurrent requests. |
| Thumbnail cache administration | ThumbnailSettings, ThumbnailClearDuringRender, thumbnail-cache. Check admin access, usage, live resizing, disabling across restart, clearing during a render, draft preservation and regeneration. Repeat with `cd web && LUNARIS_TEST_WEBKIT=1 node thumbnail-cache.test.mjs`. |
| Photo navigation and grid labels | viewer. Step through a 202-image folder with a delayed response. Check long names, shared tiles, thumbnail size and portrait and landscape controls. Run `cd web && LUNARIS_TEST_WEBKIT=1 node viewer.test.mjs` for Playwright WebKit. |
| File markings, photo review, pairs and capture order | FileMarkings, file-markings, photo-selection, PhotoPairsAndTags, PhotoScopes, PhotoAccessAndUpgrade, PhotoKeywordBounds, PhotoCapturePaging, photos. Check both sharing modes, guest isolation, metadata refresh, hidden RAW download, keyboard shortcuts, batch edits and mobile layouts. |
| File browsing defaults | BrowsingDefaults, BrowsingDefaultsPaging, browsing. Check server and drive settings, personal overrides and reset, access to markings, folder filtering before paging, independent search and narrow layouts. |
| RAW and video previews, audio covers, transcoding | MediaOptionalTools and the optional media run below. Actual codec and camera support depends on installed tools. |
| Waveforms, persistent playback, M3U8 playlists | MediaPlaylist, media. Verify navigating while playing, seeking and skipping inaccessible tracks. |
| Syntax highlighting, Markdown preview, editing, conflict handling, README and descriptions | Text, TextLimitsAndRights, text. Check edits, manual reloads, preview limits and safe rendering. |
| Batch rename, numbering, regex, metadata, saved presets | BatchRename, IndexedBatchRename, organize. Review collisions and reject stale previews. |
| Cross-drive copy and move, cross-tab clipboard | CrossDriveOrganizing, OrganizingPermissions, DriveMoveAtQuota, DriveMoveCharges, DriveMoveReservations, DriveMoveDuringCleanup, DriveMoveResume, DriveMoveReplace, DriveMoveLinkedAtQuota, DriveMoveRecovery, PartialCopyResult, organize, file-actions, e2e. Check inode preservation, quota, concurrent moves, undo and recovery. Repeat across separate filesystems and verify contents before and after undo. |
| Hidden entries, separate Move right and subfolder restrictions | FolderRestrictions, Authorization, history, access, e2e. Test direct requests, folder selection, inline validation, member access, combined user and group grants, moving entire subtrees, searches and archives. |
| Favourites, Trash, version history and restore | DriveHistory, HistoryRecoveryAndFavourites, history, versions, sidebar, recovery. Check retries after paging and restore errors, default permanent deletion, access changes, restart recovery, occupied paths, repeated versions, keyboard focus and sidebar spacing. Preview a favourite on a different drive and verify the next upload still reaches the original folder. |
| Multiple files per share, QR codes, expiry changes and administrator review | ShareSelection, ShareAdministrationAndExpiry, sharing. Check revocation and private-drive isolation. |
| ZIP, TAR, TAR.GZ and TAR.XZ | ArchiveFormats, export. Inspect entries and permissions. |
| Identical-file skips, newer and different policies, repeated chunks | UploadPoliciesAndRepeatedChunks, transfer, resume. Resume a 1 MiB chunk manifest through the browser. Verify bytes, request counts and the upload notification layout on desktop and mobile. |
| Automatic upload retries | UploadRetryPolicy in server and CLI, UploadRepairBound, ResumableShare, upload-retries and planning. Check admin save, upgrade, concurrent edits, zero retries, lost replies, repeated verification, guest receipts and pause during backoff. |
| Download recovery | DownloadResume and download. Interrupt after a saved prefix. Exercise 416, incorrect offsets, changed validators, oversized bodies, encoded ranges and local disk errors. |
| Delayed chunk requests and replies | IndependentChunkWrites, Authorization, upload-stall. Hold one upload open while another writes. Check recovery after a lost reply, a missing chunk and unanswered status checks. Pause and resume with all HTTP/1 upload slots occupied. Repeat with `cd web && LUNARIS_TEST_WEBKIT=1 node upload-stall.test.mjs`. |
| Existing-file reuse and upgrade from linked uploads | DriveDeduplication, HardLinkEligibility, ExternalIndexReuse, RecoveryAndIntegrity, LinkedUploadUpgrade, settings. Run on a clone-capable drive and ext4. Check all modes, same-owner restrictions, permissions, timestamp changes, retries, quota and restart. |
| Trash isolation | TrashSnapshots, TrashSnapshotRecovery, TrashSnapshotFailure, DriveHistory. Retain linked files and nested folders, edit the remaining names externally and restore. Check interrupted deletes before and after the vault rename and failure while preparing a snapshot. |
| Resumable guest uploads | ResumableShare, GuestUploadRecovery, transfer. Interrupt, resume, corrupt a chunk, revoke access and cancel while the creation response is pending. Check that cancellation releases the reservation. |
| Concurrent access changes | GrantDuringBackgroundWrite, access. Apply a grant while another transaction holds the writer and reject a stale permissions edit. |
| Limits, free space and date folders | DriveAdmission, AccountQuotaAcrossVolumes, settings. Check rejected admissions and resumed destinations. |
| Managed download recovery | download, e2e. Test invalid range responses, changes to the file, a failed local write and manual retry. |
| Live downloads, incoming progress, remaining time and recent activity | Incoming, activity. Test two accounts, interrupted access and complete byte equality. |
| Desktop and sound alerts, Save and Discard | AccountPreferences, settings, search. Check device-local preferences, denied permissions, mixed drafts, failed saves, keyboard focus and validation messages on small screens. Actual delivery depends on browser and OS policy. |
| Event hooks | FileEvents, FileHookGuardrails. Check delivery restrictions and privacy. |
| App passwords, WebDAV and SFTP | AppPasswords, MountOptIn, WebDAV, SFTP, MountedWrites, MountGrantsAndRetention, transfer. Check disabled defaults, expiry, revocation, staging and restrictions. |
| CLI upload, resume, search, download, one-way sync and optional pruning | All tests in `cmd/lunarisctl` and Prune. Include damaged chunks, changed local data and incomplete listings. |

## Optional integrations

On macOS, run `LUNARIS_TEST_WEBDAV=1 go test -count=1 ./internal/server -run '^TestWebDAVMacOS$'`. The test uses `expect` and `mount_webdav` to mount an isolated loopback server at its root, restart Lunaris with a file open, check competing WebDAV and API writes and deletion, edit and replace the file, rename it, read it back, delete it and unmount.

After building Lunaris, run `(cd web && node webdav-locks.test.mjs)` to check root and single-drive addresses, preservation across abrupt shutdown, lock changes in list and grid views, upload conflicts, live preview expiry and preserving a draft when a lock arrives during editing.

With a local OpenSSH client, run `LUNARIS_TEST_OPENSSH=1 go test -count=1 ./internal/server -run '^TestMountOpenSSH$'`. This creates an isolated SFTP listener. See [protocol limits](PROTOCOLS.md) for client compatibility.

With trusted FFmpeg, FFprobe and ExifTool installed, run `go test -v ./internal/server -run '^TestMediaOptionalTools$'` and `(cd web && MEDIA_TOOLS_TEST=1 node media.test.mjs)`. See [media processing](MEDIA.md) for formats and limits.

The CLI uses HTTP directly. It needs neither WebDAV nor SFTP. Prometheus, SMB, FTP/FTPS, TFTP, FUSE, discovery and WOPI are outside the selected scope.
