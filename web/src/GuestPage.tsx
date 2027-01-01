import { FoldingBar } from './Reveal';
import { DialogLayer } from './DialogLayer';
import { CopyField, LinkDialog, LinkFilename } from './LinkDialog';
import { arrive, fadeIn } from './motion';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
    ArrowLeft,
    ChevronRight,
    Download,
    File,
    Folder,
    Hourglass,
    Link2,
    Trash2,
    Upload,
} from 'lucide-react';
import {
    api,
    localTime,
    ApiError,
    base,
    bytes,
    markings,
    parentPath,
    message,
    params,
    request as send,
    download,
    type Profile,
    type SharedDefaults,
    type Item,
    type Page,
} from './api';
import { Brand } from './Branding';
import { useConfirmation } from './Confirmation';
import { ActionLink, Button, Icon, LoadError, MoreFiles } from './controls';
import { fileDate, FileLabel, nameHints } from './FileViews';
import { FileIcon } from './ui';
import { LockDeadline, useLockDeadline } from './WebDAVLock';
import { GuestPreview, useGuestReview, type GuestReview } from './GuestPreview';
import { MarkIcons, markSummary } from './Photos';
import { prepareGuest, recoverGuestCancellations, submitGuest } from './guestUpload';
import { TransferSlots, waitForTransfer } from './transferSlots';

export const guest = { read: 1, get: 2, write: 4, delete: 8, review: 16 };
export type GuestInfo = {
    browsing?: SharedDefaults;
    hiddenLocked?: boolean;
    webdavLocked?: boolean;
    webdavLockExpires?: number;
    locked?: false;
    rights?: number;
    permissions: number;
    downloadUrl?: string;
    folder: boolean;
    selection?: boolean;
    name: string;
    size?: number;
    expires: number;
};
type Props = { profile: Profile; apiPath: string; info: GuestInfo };

function currentPath() {
    return new URLSearchParams(location.hash.slice(1)).get('path') || '';
}
function href(path: string) {
    return '#' + new URLSearchParams({ path });
}

type Submission = {
    name: string;
    path: string;
    status: 'Waiting' | 'Ready' | 'Uploading' | 'File uploaded' | 'Failed' | 'Cancelled';
    progress?: string;
    controller?: AbortController;
    error?: string;
    retry?: File;
};

// The file list remounts on navigation. Submissions and their original
// destinations stay here, and only the matching directory is refreshed.
export function useSubmissions(apiPath: string, { uploadRetries, uploadConcurrency }: Profile) {
    const [results, set] = useState<Submission[]>([]);
    const [uploading, sending] = useState(false);
    const [recoveryError, setRecoveryError] = useState(false);
    useEffect(() => {
        recoverGuestCancellations(apiPath).catch(() => setRecoveryError(true));
    }, [apiPath]);
    const [changed, refresh] = useState<{ path: string }>();
    useEffect(() => {
        if (!uploading) return;
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [uploading]);
    async function upload(path: string, files: File[], retry?: Submission) {
        if (uploading || !files.length) return;
        sending(true);
        const batch = files.map((file) => ({
            path,
            name: file.name,
            status: 'Waiting' as const,
            controller: new AbortController(),
        }));
        set((old) => (retry ? old.map((row) => (row === retry ? batch[0] : row)) : [...old, ...batch]));
        let completed = false;
        // One guest file can send, one can verify and one can register.
        // Keep at most one more prepared file in the local queue.
        const active = new Set<Promise<void>>();
        let wake: (() => void) | undefined;
        const limits = { parallel: 1, verifying: 1, ahead: Math.min(1, uploadConcurrency.RegisterAhead) };
        const slots = new TransferSlots(
            () => limits,
            () => {
                wake?.();
                wake = undefined;
            },
        );
        for (const [index, file] of files.entries()) {
            const row = batch[index];
            const { controller } = row;
            const { signal } = controller;
            if (signal.aborted) continue;
            const update = (changes: Partial<Submission>) =>
                set((old) =>
                    old.map((entry) => (entry.controller === controller ? { ...entry, ...changes } : entry)),
                );
            const progress = (text: string, status?: Submission['status']) =>
                update(status ? { status, progress: text } : { progress: text });
            const done = () => {
                update({ status: 'File uploaded', controller: undefined, progress: undefined });
                completed = true;
            };
            const failed = (e: unknown) => {
                const cancelled = signal.aborted && e === signal.reason;
                const error = cancelled
                    ? undefined
                    : signal.aborted
                      ? 'Could not confirm cancellation. Reload to try again.'
                      : e instanceof ApiError
                        ? message(e)
                        : 'Connection interrupted. Retry to resume with the same file.';
                update({
                    status: cancelled ? 'Cancelled' : 'Failed',
                    controller: undefined,
                    progress: undefined,
                    error,
                    retry: signal.aborted && !cancelled ? undefined : file,
                });
            };
            try {
                const prepared = await prepareGuest(apiPath, path, file, signal, progress);
                signal.throwIfAborted();
                while (!slots.admit(signal, prepared.query)) {
                    await waitForTransfer(signal, (start) => (wake = start));
                    signal.throwIfAborted();
                }
                update({ status: 'Uploading' });
                const submission = submitGuest(
                    prepared,
                    slots,
                    signal,
                    progress,
                    uploadRetries,
                    Math.min(2, uploadConcurrency.MaxChunks),
                )
                    .then(done, failed)
                    .finally(() => {
                        active.delete(submission);
                        slots.release(signal);
                    });
                active.add(submission);
            } catch (e) {
                failed(e);
            }
        }
        await Promise.all(active);
        sending(false);
        if (completed) refresh({ path });
    }
    function cancel(row: Submission) {
        row.controller?.abort();
        // Waiting files have no server request to confirm, and may not reach
        // the preparation loop for a long time.
        if (row.status === 'Waiting')
            set((old) =>
                old.map((entry) =>
                    entry.controller === row.controller && entry.status === 'Waiting'
                        ? { ...entry, status: 'Cancelled', progress: undefined, controller: undefined }
                        : entry,
                ),
            );
    }
    return { results, uploading, upload, cancel, changed, recoveryError, dismiss: () => set([]) };
}
type Submissions = ReturnType<typeof useSubmissions>;

export function UploadResults({ submissions, root }: { submissions: Submissions; root: string }) {
    const { results, uploading, upload, dismiss } = submissions;
    if (!results.length) return null;
    return (
        <section aria-label="Your uploads" className="guest-results">
            <div className="between">
                <h2 aria-live="polite">
                    {results.filter((row) => row.status === 'File uploaded').length} of {results.length}{' '}
                    uploaded
                </h2>
                {!uploading && (
                    <Button tone="quiet" compact onClick={dismiss}>
                        Dismiss results
                    </Button>
                )}
            </div>
            <ul aria-live="polite">
                {results.map((row, i) => (
                    <li key={i}>
                        <div>
                            <b>{row.name}</b>
                            <small>
                                To {root}
                                {row.path && ' / ' + row.path}
                            </small>
                        </div>
                        <div>
                            {row.status}
                            {row.progress && <small>{row.progress}</small>}
                            {row.error && <small>{row.error}</small>}
                        </div>
                        {row.controller && (
                            <Button
                                tone="quiet"
                                compact
                                onClick={() => submissions.cancel(row)}
                                aria-label={'Cancel upload of ' + row.name}
                            >
                                Cancel
                            </Button>
                        )}
                        {row.retry && (
                            <Button
                                compact
                                tone="secondary"
                                disabled={uploading}
                                aria-label={'Retry ' + row.name + ' in ' + (row.path || root)}
                                onClick={() => upload(row.path, [row.retry!], row)}
                            >
                                Retry
                            </Button>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function GuestPage(props: Props) {
    const submissions = useSubmissions(props.apiPath, props.profile);
    const review = useGuestReview(props.apiPath);
    const [path, set] = useState(currentPath);
    useEffect(() => {
        const sync = () => set(currentPath());
        window.addEventListener('hashchange', sync);
        return () => window.removeEventListener('hashchange', sync);
    }, []);
    const relative = props.info.folder && props.info.permissions & guest.read ? path : '';
    return <GuestView {...props} path={relative} key={relative} review={review} submissions={submissions} />;
}

function focusError(element: HTMLElement | null) {
    element?.focus();
}

function GuestView({
    profile,
    apiPath,
    info,
    path,
    submissions,
    review,
}: Props & { path: string; submissions: Submissions; review: GuestReview }) {
    const read = !!(info.permissions & guest.read),
        get = !!(info.permissions & guest.get),
        write = !!(info.permissions & guest.write),
        remove = !!(info.permissions & guest.delete);
    // Keep the preview and list in place between adjacent files. Still
    // revalidate the selected path and its review rights on every visit.
    const [result, set] = useState<Pick<Page, 'items' | 'total' | 'cursor'> | { item: Item } | undefined>(
        () => {
            const cached = review.folder?.items.find((item) => !item.Dir && item.Path === path);
            return cached && { item: cached };
        },
    );
    const [loading, busy] = useState(false);
    const [error, fail] = useState('');
    const { uploading, upload, changed } = submissions;
    const [downloadError, downloadFailed] = useState('');
    const [link, setLink] = useState<{ name: string; href: string }>();
    const [checking, setChecking] = useState(false);
    const linkCheck = useRef<AbortController>(null);
    useEffect(() => () => linkCheck.current?.abort(), []);
    const [status, notice] = useState('');
    const [deleted, finish] = useState(false);
    const [known, enter] = useState('');
    const { ask, dialog } = useConfirmation();
    const input = useRef<HTMLInputElement>(null);
    const request = useRef<AbortController>(null);
    const file: Item | undefined = info.folder
        ? result && 'item' in result
            ? result.item
            : undefined
        : {
              ID: '',
              Name: info.name,
              Path: '',
              Dir: false,
              Size: info.size || 0,
              Modified: 0,
              WebDAVLocked: info.webdavLocked,
              WebDAVLockExpires: info.webdavLockExpires,
          };
    const lockExpires = useLockDeadline(file, read && remove && !!file?.WebDAVLocked, apiPath);
    const listing = result && 'items' in result ? result : undefined;
    const hints = useMemo(() => nameHints(listing?.items.map((f) => f.Name) ?? []), [listing]);
    function namedDownload(target: string) {
        return apiPath + '/download/' + target.split('/').map(encodeURIComponent).join('/');
    }
    async function canDownload(url: string, signal?: AbortSignal) {
        downloadFailed('');
        try {
            await send(url, undefined, 'HEAD', signal);
            return true;
        } catch (e) {
            if (signal?.aborted) return false;
            downloadFailed(
                e instanceof ApiError && e.status < 500
                    ? 'Download unavailable. Check the path or ask the sender for a new link.'
                    : 'Couldn’t check the download. Check your connection and try again.',
            );
            return false;
        }
    }
    function downloadProps(target: string, isFile = false) {
        const url = isFile
            ? namedDownload(target || info.name)
            : apiPath + '/download' + (target ? params({ path: target }) : '');
        return {
            href: base + url,
            async onClick(event: MouseEvent<HTMLAnchorElement>) {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                if (await canDownload(url)) download(base + url);
            },
        };
    }
    async function showDownloadLink(event: MouseEvent<HTMLButtonElement>) {
        if (linkCheck.current) return;
        const trigger = event.currentTarget;
        const target = file ? file.Path || file.Name : known;
        // Reject dot segments before the browser can normalize a typed path.
        if (target.split('/').some((part) => !part || part === '.' || part === '..')) {
            downloadFailed('Enter a file path relative to this folder.');
            return;
        }
        const url = namedDownload(target);
        const check = new AbortController();
        linkCheck.current = check;
        const pending = window.setTimeout(() => setChecking(true), 160);
        const available = await canDownload(url, check.signal);
        window.clearTimeout(pending);
        if (check.signal.aborted) return;
        linkCheck.current = null;
        setChecking(false);
        if (available) {
            trigger.focus({ preventScroll: true });
            setLink({ name: file?.Name ?? known, href: info.downloadUrl ?? location.origin + base + url });
        }
    }
    const parts = path ? path.split('/') : [];
    const name = parts.at(-1) || info.name;
    const expires = info.expires > 0 && <small>Expires {localTime.format(info.expires * 1000)}</small>;

    async function load(cursor = '') {
        if (cursor && request.current) return;
        request.current?.abort();
        const current = new AbortController();
        request.current = current;
        busy(true);
        fail('');
        try {
            const page = await api<Page | { item: Item }>(
                apiPath + '/files' + params({ path, cursor }),
                undefined,
                'GET',
                current.signal,
            );
            if (current.signal.aborted) return;
            if (cursor && 'items' in page && page.cursor === cursor) throw Error('Folder changed');
            if ('items' in page) {
                const result =
                    cursor && listing ? { ...page, items: [...listing.items, ...page.items] } : page;
                review.remember({ ...result, path });
                set(result);
            } else {
                const directory = parentPath(path);
                review.remember((previous) => {
                    if (previous?.path !== directory) return;
                    const stale = previous.items.some(
                        (it) => it.Path === path && !!markings(it) !== !!markings(page.item),
                    );
                    if (stale) return;
                    return {
                        ...previous,
                        items: previous.items.map((it) => (it.Path === path ? page.item : it)),
                    };
                });
                set(page);
            }
        } catch (e) {
            if (!current.signal.aborted) {
                fail(
                    e instanceof ApiError && e.status < 500
                        ? 'This item is unavailable. Check the path or ask the sender for a new link.'
                        : 'Couldn’t open this folder. Check your connection and try again.',
                );
                if (!cursor) {
                    set(undefined);
                    review.remember(undefined);
                }
            }
        } finally {
            if (!current.signal.aborted) {
                request.current = null;
                busy(false);
            }
        }
    }
    useEffect(() => {
        if (info.folder && read) load();
        return () => request.current?.abort();
    }, [read]);

    const previous = useRef(changed);
    useEffect(() => {
        if (changed?.path === path && changed !== previous.current && read) load();
        previous.current = changed;
    }, [changed]);
    function confirmDelete(target: string) {
        ask({
            title: 'Delete file?',
            action: 'Delete file',
            children: (
                <>
                    Delete <b>{target || info.name}</b> from the owner’s storage? You cannot undo this.
                </>
            ),
            confirm: async () => {
                await api(apiPath + '/file' + params({ path: target }), undefined, 'DELETE');
                if (!info.folder) finish(true);
                else if (file) location.hash = href(parts.slice(0, -1).join('/'));
                else {
                    notice('File deleted');
                    enter('');
                    if (read) load();
                }
            },
        });
    }

    const uploadButton = write && !file && (
        <>
            <input
                type="file"
                multiple
                hidden
                ref={input}
                onChange={(e) => {
                    upload(path, Array.from(e.target.files || []));
                    e.target.value = '';
                }}
            />
            <Button disabled={uploading} onClick={() => input.current?.click()}>
                <Upload />
                {uploading ? 'Uploading…' : 'Upload files'}
            </Button>
        </>
    );
    const viewing = !!file && read;
    const downloadButton = get && (
        <ActionLink
            {...downloadProps(path, !!file)}
            tone={viewing || (write && !file) ? 'secondary' : 'primary'}
            aria-label={file ? 'Download' : 'Download ZIP'}
            title={file ? 'Download' : 'Download ZIP'}
        >
            <Download />
            <span>{file ? 'Download' : 'Download ZIP'}</span>
        </ActionLink>
    );
    const linkButton = get && (
        <Button
            tone="secondary"
            aria-label="Direct download link"
            aria-haspopup="dialog"
            aria-busy={checking}
            aria-disabled={checking}
            title="Direct download link"
            onClick={showDownloadLink}
        >
            {checking ? <Hourglass /> : <Link2 />}
            <span>{checking ? 'Checking…' : 'Direct link'}</span>
        </Button>
    );
    const fileActions = file && (
        <>
            {downloadButton}
            {linkButton}
            {remove && !lockExpires && (
                <Button
                    tone="danger"
                    onClick={() => confirmDelete(path)}
                    aria-label="Delete file"
                    title="Delete file"
                >
                    <Trash2 />
                    <span>Delete file</span>
                </Button>
            )}
        </>
    );
    const brand = <Brand appearance={profile.appearance} />;
    if (deleted)
        return (
            <main className="login">
                <div ref={arrive} className="glass login-card stack">
                    {brand}
                    <p role="status">File deleted. This link is no longer available.</p>
                </div>
            </main>
        );

    const ready = !!file || !!listing || !read;
    const onlyDelete = info.permissions === guest.delete;
    const pathAction =
        remove && get
            ? 'Download or delete a file by path'
            : remove
              ? 'Delete a file by path'
              : 'Download a specific file';
    return (
        <main className="guest-page">
            <div className="guest-masthead">
                {brand} {expires}
            </div>
            <section
                className={
                    'guest-directory' + (!read ? ' guest-direct' : '') + (viewing ? ' guest-viewing' : '')
                }
            >
                {path && (
                    <nav aria-label="Folder path" className="guest-parent">
                        {[info.name, ...parts.slice(0, -1)].map((label, i) => (
                            <a key={i} href={href(parts.slice(0, i).join('/'))}>
                                {label}
                                <ChevronRight />
                            </a>
                        ))}
                    </nav>
                )}
                <div className="guest-heading">
                    {path ? (
                        <ActionLink
                            tone="quiet"
                            className="icon-btn"
                            aria-label="Up a folder"
                            href={href(parts.slice(0, -1).join('/'))}
                        >
                            <ArrowLeft />
                        </ActionLink>
                    ) : info.folder ? (
                        <Folder />
                    ) : (
                        <File />
                    )}
                    <h1>{name}</h1>
                    {viewing && (
                        <div className="guest-file-actions">
                            {fileActions}
                            {info.folder && review.list.button}
                        </div>
                    )}
                </div>
                {!!lockExpires && <LockDeadline expires={lockExpires} />}
                {!read && (
                    <p className="muted">
                        {!info.folder
                            ? bytes(info.size || 0)
                            : info.selection
                              ? 'Download selection as ZIP.'
                              : info.permissions === guest.write
                                ? 'Upload only. Others with folder access may see your uploads.'
                                : onlyDelete
                                  ? 'Delete only. Enter the exact file path.'
                                  : 'Browsing is off. Enter a relative file path.'}
                    </p>
                )}
                {ready && !viewing && (
                    <>
                        <div className="guest-actions">
                            {uploadButton}
                            {file ? fileActions : <>{downloadButton}</>}
                        </div>
                        {write && !file && (
                            <small>
                                Keep this page open. Resume within 24 hours by reselecting the file in this
                                browser.
                            </small>
                        )}
                        {get && !file && <small>Interrupted ZIP downloads restart from the beginning.</small>}
                    </>
                )}
                {submissions.recoveryError && (
                    <p role="alert">Could not confirm cancellation. Reload to try again.</p>
                )}
                {!read && info.folder && (get || remove) && (
                    <details className="guest-path" open={onlyDelete}>
                        <summary>{pathAction}</summary>
                        <label className="block my-3">
                            File path
                            <input
                                value={known}
                                onChange={(e) => {
                                    linkCheck.current?.abort();
                                    linkCheck.current = null;
                                    setChecking(false);
                                    enter(e.target.value);
                                    downloadFailed('');
                                }}
                                placeholder={info.selection ? 'filename.ext' : 'Folder/filename.ext'}
                            />
                        </label>
                        <div className="flex gap-2 flex-wrap">
                            {get && known && (
                                <ActionLink tone="secondary" {...downloadProps(known)}>
                                    Download file
                                </ActionLink>
                            )}
                            {known && linkButton}
                            {remove && (
                                <Button tone="danger" disabled={!known} onClick={() => confirmDelete(known)}>
                                    Delete file
                                </Button>
                            )}
                        </div>
                    </details>
                )}
                <UploadResults submissions={submissions} root={info.name} />
                <DialogLayer>
                    {link && (
                        <LinkDialog close={() => setLink(undefined)}>
                            <div className="confirmation-title">
                                <Link2 />
                                <h2 id="link-title">Direct download link</h2>
                            </div>
                            <LinkFilename name={link.name} />
                            <p className="muted mb-4">
                                {info.folder
                                    ? 'Same access to all shared files as the original link.'
                                    : 'Same permissions and expiry.'}
                            </p>
                            <CopyField href={link.href} close={() => setLink(undefined)} download />
                        </LinkDialog>
                    )}
                </DialogLayer>
                <FoldingBar>
                    {status && (
                        <p role="status" className="muted my-3">
                            {status}
                        </p>
                    )}
                </FoldingBar>
                {downloadError && (
                    <p className="guest-download-error" role="alert" tabIndex={-1} ref={focusError}>
                        {downloadError}
                    </p>
                )}
                {loading && !listing && !file && (
                    <p role="status" className="guest-opening">
                        Opening…
                    </p>
                )}
                <FoldingBar>{review.error && <p role="alert">{review.error}</p>}</FoldingBar>
                {file && read && (
                    <GuestPreview
                        apiPath={apiPath}
                        file={file}
                        review={review}
                        browse={info.folder}
                        download={get}
                        navigate={(next) => {
                            location.hash = href(next);
                        }}
                    />
                )}
                {listing && (
                    <div ref={fadeIn} className="guest-files" aria-label="Shared files" role="region">
                        {listing.items.map((item) => (
                            <div className="line" key={item.Path}>
                                <a
                                    className="guest-name"
                                    href={href(item.Path)}
                                    aria-label={item.Name}
                                    aria-description={markSummary(markings(item)) || undefined}
                                    title={item.Name}
                                >
                                    <FileIcon item={item} />
                                    <FileLabel item={item} hint={hints.get(item.Name)} />
                                    {markings(item) && <MarkIcons marks={markings(item)!} />}
                                </a>
                                <small className="guest-modified">{fileDate(item)}</small>
                                <small className="guest-size">{item.Dir ? 'Folder' : bytes(item.Size)}</small>
                                {get && (
                                    <ActionLink
                                        tone="quiet"
                                        className="icon-btn"
                                        aria-label={'Download ' + item.Name}
                                        title={item.Dir ? 'Download ZIP' : 'Download'}
                                        {...downloadProps(item.Path, !item.Dir)}
                                    >
                                        <Download />
                                    </ActionLink>
                                )}
                                {remove &&
                                    (item.Dir || item.WebDAVLocked ? (
                                        <span className="btn icon-btn" aria-hidden="true" />
                                    ) : (
                                        <Icon
                                            icon={Trash2}
                                            label={'Delete ' + item.Name}
                                            onClick={() => confirmDelete(item.Path)}
                                        />
                                    ))}
                            </div>
                        ))}
                        {!listing.total && <p className="muted mt-5">This folder is empty</p>}
                        {listing.cursor && !error && (
                            <MoreFiles
                                className="my-4"
                                cursor={listing.cursor}
                                loading={loading}
                                load={load}
                            />
                        )}
                    </div>
                )}
                {error && <LoadError retry={() => load(listing?.cursor)}>{error}</LoadError>}
                {listing && (
                    <div className="guest-total">
                        {listing.total === 1 ? '1 item' : listing.total + ' items'}
                    </div>
                )}
            </section>
            {dialog}
        </main>
    );
}
