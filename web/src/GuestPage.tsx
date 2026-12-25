import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, ChevronRight, Download, File, Folder, Trash2, Upload } from 'lucide-react';
import {
    api,
    ApiError,
    base,
    bytes,
    message,
    params,
    request as send,
    download,
    type Profile,
    type Item,
    type Page,
} from './api';
import { Brand } from './Branding';
import { useConfirmation } from './Confirmation';
import { ActionLink, Button, Icon, LoadError } from './controls';
import { FileLabel, Preview } from './FileViews';
import { FileIcon } from './ui';

export const guest = { read: 1, get: 2, write: 4, delete: 8 };
export type GuestInfo = {
    locked?: false;
    permissions: number;
    folder: boolean;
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
    status: 'Waiting' | 'Uploading' | 'File uploaded' | 'Failed';
    error?: string;
    retry?: File;
};

// The file list remounts on navigation. Submissions and their original
// destinations stay here, and only the matching directory is refreshed.
function useSubmissions(apiPath: string) {
    const [results, set] = useState<Submission[]>([]);
    const [uploading, sending] = useState(false);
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
        const batch: Submission[] = files.map((file) => ({ path, name: file.name, status: 'Waiting' }));
        set((old) => (retry ? old.map((row) => (row === retry ? batch[0] : row)) : [...old, ...batch]));
        let completed = false;
        for (const [index, file] of files.entries()) {
            const row = batch[index];
            const current: Submission = { ...row, status: 'Uploading' };
            set((old) => old.map((entry) => (entry === row ? current : entry)));
            try {
                await api(apiPath + '/file' + params({ path, name: file.name }), file, 'PUT');
                set((old) =>
                    old.map((entry) => (entry === current ? { ...row, status: 'File uploaded' } : entry)),
                );
                completed = true;
            } catch (e) {
                const error =
                    e instanceof ApiError
                        ? message(e)
                        : 'No confirmation received. Retrying may create a second copy.';
                set((old) =>
                    old.map((entry) =>
                        entry === current ? { ...row, status: 'Failed', error, retry: file } : entry,
                    ),
                );
            }
        }
        sending(false);
        if (completed) refresh({ path });
    }
    return { results, uploading, upload, changed, dismiss: () => set([]) };
}
type Submissions = ReturnType<typeof useSubmissions>;

function UploadResults({ submissions, root }: { submissions: Submissions; root: string }) {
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
                            {row.error && <small>{row.error}</small>}
                        </div>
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
    const submissions = useSubmissions(props.apiPath);
    const [path, set] = useState(currentPath);
    useEffect(() => {
        const sync = () => set(currentPath());
        window.addEventListener('hashchange', sync);
        return () => window.removeEventListener('hashchange', sync);
    }, []);
    const relative = props.info.folder && props.info.permissions & guest.read ? path : '';
    return <GuestView {...props} path={relative} key={relative} submissions={submissions} />;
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
}: Props & { path: string; submissions: Submissions }) {
    const read = !!(info.permissions & guest.read),
        get = !!(info.permissions & guest.get),
        write = !!(info.permissions & guest.write),
        remove = !!(info.permissions & guest.delete);
    const [result, set] = useState<Pick<Page, 'items' | 'total' | 'cursor'> | { item: Item }>();
    const [loading, busy] = useState(false);
    const [error, fail] = useState('');
    const { uploading, upload, changed } = submissions;
    const [downloadError, downloadFailed] = useState('');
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
        : { ID: '', Name: info.name, Path: '', Dir: false, Size: info.size || 0, Modified: 0 };
    const listing = result && 'items' in result ? result : undefined;
    function downloadProps(target: string) {
        const url = apiPath + '/download' + (target ? params({ path: target }) : '');
        return {
            href: base + url,
            async onClick(event: MouseEvent<HTMLAnchorElement>) {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                downloadFailed('');
                try {
                    await send(url, undefined, 'HEAD');
                    download(base + url);
                } catch (e) {
                    downloadFailed(
                        e instanceof ApiError && e.status < 500
                            ? 'Download unavailable. Check the path or ask the sender for a new link.'
                            : 'Couldn’t start download. Check your connection and try again.',
                    );
                }
            },
        };
    }
    const parts = path ? path.split('/') : [];
    const name = parts.at(-1) || info.name;
    const expires = info.expires > 0 && (
        <small>Expires {new Date(info.expires * 1000).toLocaleString()}</small>
    );

    async function load(cursor = '') {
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
            if (cursor && listing && 'items' in page)
                set({ ...page, items: [...listing.items, ...page.items] });
            else set(page);
        } catch (e) {
            if (!current.signal.aborted) {
                fail(
                    e instanceof ApiError && e.status < 500
                        ? 'This item is unavailable. Check the path or ask the sender for a new link.'
                        : 'Couldn’t open this folder. Check your connection and try again.',
                );
                if (!cursor) set(undefined);
            }
        } finally {
            if (!current.signal.aborted) busy(false);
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
                    Permanently delete <b>{target || info.name}</b> from the owner’s storage? This cannot be
                    undone.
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
    const downloadButton = get && (
        <ActionLink {...downloadProps(path)} tone={write && !file ? 'secondary' : 'primary'}>
            <Download />
            {file ? 'Download' : 'Download ZIP'}
        </ActionLink>
    );
    const brand = <Brand appearance={profile.appearance} />;
    if (deleted)
        return (
            <main className="login">
                <div className="glass login-card stack">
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
                {brand}
                {expires}
            </div>
            <section className={'guest-directory' + (!read ? ' guest-direct' : '')}>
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
                </div>
                {!read && (
                    <p className="muted">
                        {!info.folder
                            ? bytes(info.size || 0)
                            : info.permissions === guest.write
                              ? 'Upload only. You can’t see files through this link. Other people with access to the folder may see your uploads.'
                              : onlyDelete
                                ? 'This link only lets you delete a file by its exact path. You can’t browse this folder.'
                                : 'This link doesn’t allow browsing. Use a path relative to this folder for a specific file.'}
                    </p>
                )}
                {ready && (
                    <>
                        <div className="guest-actions">
                            {uploadButton}
                            {downloadButton}
                            {file && remove && (
                                <Button tone="danger" onClick={() => confirmDelete(path)}>
                                    <Trash2 />
                                    Delete file
                                </Button>
                            )}
                        </div>
                        {write && !file && (
                            <small>
                                Keep this page open. Each file uploads in one request. Interrupted files
                                restart from the beginning.
                            </small>
                        )}
                        {get && !file && <small>Interrupted ZIP downloads restart from the beginning.</small>}
                    </>
                )}
                {!read && info.folder && (get || remove) && (
                    <details className="guest-path" open={onlyDelete}>
                        <summary>{pathAction}</summary>
                        <label className="block my-3">
                            File path
                            <input
                                value={known}
                                onChange={(e) => {
                                    enter(e.target.value);
                                    downloadFailed('');
                                }}
                                placeholder="Folder/filename.ext"
                            />
                        </label>
                        <div className="flex gap-2 flex-wrap">
                            {get && known && (
                                <ActionLink tone="secondary" {...downloadProps(known)}>
                                    Download file
                                </ActionLink>
                            )}
                            {remove && (
                                <Button tone="danger" disabled={!known} onClick={() => confirmDelete(known)}>
                                    Delete file
                                </Button>
                            )}
                        </div>
                    </details>
                )}
                <UploadResults submissions={submissions} root={info.name} />
                {status && (
                    <p role="status" className="muted my-3">
                        {status}
                    </p>
                )}
                {downloadError && (
                    <p className="guest-download-error" role="alert" tabIndex={-1} ref={focusError}>
                        {downloadError}
                    </p>
                )}
                {loading && !listing && <p role="status">Opening…</p>}
                {file && read && (
                    <Preview
                        file={file}
                        zoom={1}
                        source={apiPath + '/preview' + params({ path })}
                        fallback={
                            get ? (
                                <p>Choose Download above to open this file with another app.</p>
                            ) : (
                                <p>Ask the sender to allow downloads for this file.</p>
                            )
                        }
                    />
                )}
                {listing && (
                    <div className="guest-files" aria-label="Shared files" role="region">
                        {listing.items.map((item) => (
                            <div className="line" key={item.Path}>
                                <a
                                    className="guest-name"
                                    href={href(item.Path)}
                                    aria-label={item.Name}
                                    title={item.Name}
                                >
                                    <FileIcon item={item} />
                                    <FileLabel item={item} />
                                </a>
                                <small className="guest-modified">
                                    {new Date(item.Modified).toLocaleDateString()}
                                </small>
                                <small className="guest-size">{item.Dir ? 'Folder' : bytes(item.Size)}</small>
                                {get && (
                                    <ActionLink
                                        tone="quiet"
                                        className="icon-btn"
                                        aria-label={'Download ' + item.Name}
                                        title={item.Dir ? 'Download ZIP' : 'Download'}
                                        {...downloadProps(item.Path)}
                                    >
                                        <Download />
                                    </ActionLink>
                                )}
                                {remove &&
                                    (item.Dir ? (
                                        <span className="icon-btn" />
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
                            <Button
                                className="my-4"
                                tone="secondary"
                                disabled={loading}
                                onClick={() => load(listing.cursor)}
                            >
                                {loading ? 'Loading…' : 'Show more'}
                            </Button>
                        )}
                    </div>
                )}
                {error && <LoadError retry={() => load(listing?.cursor)}>{error}</LoadError>}
                {read && ready && (
                    <div className="guest-total">
                        {file
                            ? bytes(file.Size)
                            : listing?.total === 1
                              ? '1 item'
                              : listing?.total + ' items'}
                    </div>
                )}
            </section>
            {dialog}
        </main>
    );
}
