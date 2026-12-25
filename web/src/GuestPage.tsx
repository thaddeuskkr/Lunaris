import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Download, File, Folder, Trash2, Upload } from 'lucide-react';
import { api, base, bytes, message, params, type Profile, type Item, type Page } from './api';
import { Brand } from './Branding';
import { useConfirmation } from './Confirmation';
import { ActionLink, Button, Icon, LoadError } from './controls';
import { Preview } from './FileViews';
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

export function GuestPage(props: Props) {
    const [path, set] = useState(currentPath);
    useEffect(() => {
        const sync = () => set(currentPath());
        window.addEventListener('hashchange', sync);
        return () => window.removeEventListener('hashchange', sync);
    }, []);
    const relative = props.info.folder && props.info.permissions & guest.read ? path : '';
    return <GuestView {...props} path={relative} key={relative} />;
}

function GuestView({ profile, apiPath, info, path }: Props & { path: string }) {
    const read = !!(info.permissions & guest.read),
        get = !!(info.permissions & guest.get),
        write = !!(info.permissions & guest.write),
        remove = !!(info.permissions & guest.delete);
    const [result, set] = useState<Pick<Page, 'items' | 'total' | 'cursor'> | { item: Item }>();
    const [loading, busy] = useState(false);
    const [error, fail] = useState('');
    const [uploading, sending] = useState(false);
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
    const url = (target: string) => base + apiPath + '/download' + (target ? params({ path: target }) : '');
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
                fail(message(e));
                set(undefined);
            }
        } finally {
            if (!current.signal.aborted) busy(false);
        }
    }
    useEffect(() => {
        if (info.folder && read) load();
        return () => request.current?.abort();
    }, [read]);

    async function upload(files: File[]) {
        if (uploading || !files.length) return;
        sending(true);
        let count = 0;
        try {
            for (const file of files) {
                notice('Uploading ' + (count + 1) + ' of ' + files.length + ' · ' + file.name);
                await api(apiPath + '/file' + params({ path, name: file.name }), file, 'PUT');
                count++;
            }
            notice(count === 1 ? 'File uploaded' : count + ' files uploaded');
        } catch (e) {
            notice(count + ' of ' + files.length + ' uploaded. ' + message(e));
        } finally {
            sending(false);
            if (read) load();
        }
    }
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
                    upload(Array.from(e.target.files || []));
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
        <ActionLink href={url(path)} tone={write && !file ? 'secondary' : 'primary'}>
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

    // No listing or preview request is made on a blind upload or download link.
    if (!read)
        return (
            <main className="login">
                <div className="glass login-card stack guest-card">
                    {brand}
                    <div className="shared-target">
                        {info.folder ? <Folder /> : <File />}
                        <h1>{info.name}</h1>
                        <p className="muted">
                            {!info.folder
                                ? bytes(info.size || 0)
                                : info.permissions === guest.write
                                  ? 'Upload only. Files in this folder are private.'
                                  : 'Shared folder'}
                        </p>
                    </div>
                    {uploadButton}
                    {status && <p role="status">{status}</p>}
                    {downloadButton}
                    {info.folder && (get || remove) && (
                        <details>
                            <summary>{remove ? 'Use a file path' : 'Download a specific file'}</summary>
                            <label className="block my-3">
                                File path
                                <input
                                    value={known}
                                    onChange={(e) => enter(e.target.value)}
                                    placeholder="Folder/filename.ext"
                                />
                            </label>
                            <div className="flex gap-2 flex-wrap">
                                {get && known && (
                                    <ActionLink tone="secondary" href={url(known)}>
                                        Download file
                                    </ActionLink>
                                )}
                                {remove && (
                                    <Button
                                        tone="danger"
                                        disabled={!known}
                                        onClick={() => confirmDelete(known)}
                                    >
                                        Delete file
                                    </Button>
                                )}
                            </div>
                        </details>
                    )}
                    {!info.folder && remove && (
                        <Button tone="danger" onClick={() => confirmDelete('')}>
                            Delete file
                        </Button>
                    )}
                    {expires}
                </div>
                {dialog}
            </main>
        );
    return (
        <main className="shell guest-shell">
            <section className="workspace glass">
                <header className="between">
                    {brand}
                    {expires}
                </header>
                <div className="body guest-content">
                    <div className="titlebar">
                        <div className="heading min-w-0">
                            {path && (
                                <ActionLink
                                    tone="quiet"
                                    className="icon-btn"
                                    aria-label="Up a folder"
                                    href={href(parts.slice(0, -1).join('/'))}
                                >
                                    <ArrowLeft />
                                </ActionLink>
                            )}
                            <h1 title={name}>{name}</h1>
                        </div>
                        {(file || listing) && (
                            <div className="flex gap-2 flex-wrap">
                                {file && remove && (
                                    <Icon
                                        icon={Trash2}
                                        label="Delete file"
                                        onClick={() => confirmDelete(path)}
                                    />
                                )}
                                {downloadButton}
                                {uploadButton}
                            </div>
                        )}
                    </div>
                    {path && (
                        <nav aria-label="Folder path" className="guest-crumbs">
                            {[info.name, ...parts].map((label, i) =>
                                i === parts.length ? (
                                    <span key={i}>{label}</span>
                                ) : (
                                    <a key={i} href={href(parts.slice(0, i).join('/'))}>
                                        {label}
                                        <ChevronRight />
                                    </a>
                                ),
                            )}
                        </nav>
                    )}
                    {status && (
                        <p role="status" className="muted mb-3">
                            {status}
                        </p>
                    )}
                    {error && <LoadError retry={() => load()}>{error}</LoadError>}
                    {loading && !listing && <p role="status">Opening…</p>}
                    {file && (
                        <Preview file={file} zoom={1} source={apiPath + '/preview' + params({ path })} />
                    )}
                    {listing && (
                        <div className="guest-files" aria-label="Shared files" role="region">
                            {listing.items.map((item) => (
                                <div className="line" key={item.Path}>
                                    <a className="guest-name" href={href(item.Path)}>
                                        <FileIcon item={item} />
                                        <span className="truncate">{item.Name}</span>
                                    </a>
                                    <small className="guest-modified">
                                        {new Date(item.Modified).toLocaleDateString()}
                                    </small>
                                    <small className="guest-size">
                                        {item.Dir ? 'Folder' : bytes(item.Size)}
                                    </small>
                                    {get && (
                                        <ActionLink
                                            tone="quiet"
                                            className="icon-btn"
                                            aria-label={'Download ' + item.Name}
                                            title={item.Dir ? 'Download ZIP' : 'Download'}
                                            href={url(item.Path)}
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
                            {listing.cursor && (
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
                    {(file || listing) && (
                        <footer>
                            {file
                                ? bytes(file.Size)
                                : listing?.total === 1
                                  ? '1 item'
                                  : listing?.total + ' items'}
                        </footer>
                    )}
                </div>
            </section>
            {dialog}
        </main>
    );
}
