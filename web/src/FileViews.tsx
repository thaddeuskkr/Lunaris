import {
    type KeyboardEvent,
    type ComponentProps,
    type ReactNode,
    memo,
    ViewTransition,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Info, Maximize, Minus, Plus, X } from 'lucide-react';
import { api, base, bytes, kind, message, params, request, type Item } from './api';
import { Button, Icon } from './controls';
import { FileIcon } from './ui';
import { LinkStatus, type LinkAccess } from './Links';
import { ResizablePanel } from './ResizablePanel';

export function navigateFiles(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return;
    const listing = e.currentTarget;
    const target = e.target as HTMLElement;
    const entry = target.closest('.entry');
    if (e.key === ' ' && target.matches('.filename')) {
        e.preventDefault();
        entry?.querySelector<HTMLInputElement>('input')?.click();
        return;
    }
    const grid = listing.classList.contains('grid-view');
    const keys = ['Home', 'End', 'ArrowDown', 'ArrowUp'];
    if (grid) keys.push('ArrowLeft', 'ArrowRight');
    if (!keys.includes(e.key)) return;
    const rows = Array.from(listing.querySelectorAll<HTMLElement>('.entry'));
    if (!rows.length) return;
    const index = rows.findIndex((row) => row === entry);
    const columns =
        grid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')
            ? getComputedStyle(listing).gridTemplateColumns.split(' ').length
            : 1;
    const rowStart = index - (index % columns);
    const moves: Record<string, number> = {
        Home: 0,
        End: rows.length - 1,
        ArrowDown: rowStart + columns < rows.length ? index + columns : index,
        ArrowUp: rowStart > 0 ? index - columns : index,
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
    };
    const next = index < 0 && e.key !== 'End' ? 0 : moves[e.key];
    const row = rows[Math.max(0, Math.min(next, rows.length - 1))];
    const control = target.matches('input') ? 'input' : target.matches('.more') ? '.more' : '.filename';
    e.preventDefault();
    row.querySelector<HTMLElement>(control)?.focus();
}

const modifiedDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

// Keep the version with the extension. The two parts wrap only when they won't fit together.
export function FileLabel({ item: { Name, Dir }, compact = false }: { item: Item; compact?: boolean }) {
    const dot = Dir ? -1 : Name.lastIndexOf('.');
    const stem = dot > 0 ? Name.slice(0, dot) : Name;
    let split = stem.length;
    if (stem.length > 12) {
        // Prefer a whole trailing phrase, shorter in tiles and beside the Size column.
        const end = stem.slice(compact ? -17 : -25);
        const tail = end.match(/[\s_.-]([\p{L}\p{N}].{4,})$/u)?.[1] ?? Array.from(stem).slice(-10).join('');
        split -= tail.length;
    }
    return (
        <span className="file-label">
            <span>{Name.slice(0, split)}</span>
            {split < Name.length && (
                <span>
                    <bdi>{Name.slice(split)}</bdi>
                </span>
            )}
        </span>
    );
}

function ResultParent({ path }: { path: string }) {
    const parent = path.substring(0, path.lastIndexOf('/'));
    const split = parent.lastIndexOf('/');
    const ancestors = parent.substring(0, split);
    return (
        <small className="result-parent">
            {ancestors && (
                <>
                    <span dir={ancestors.includes('/') ? 'rtl' : 'ltr'}>
                        <bdi>{ancestors}</bdi>
                    </span>
                    /
                </>
            )}
            <bdi>{parent.slice(split + 1) || 'Drive root'}</bdi>
        </small>
    );
}

// Keep thumbnails and metadata independent of selection, menu and transfer updates.
export const FileCells = memo(function FileCells({
    item,
    grid,
    read,
    search,
    access,
}: {
    access?: LinkAccess;
    item: Item;
    grid: boolean;
    read: boolean;
    search: boolean;
}) {
    const { Name, Path, Dir, Size, Modified } = item;
    return (
        <>
            <button
                className="filename"
                aria-label={search ? Path : Name}
                aria-description={
                    !Dir && !read
                        ? 'Open details. Preview is unavailable with this level of access.'
                        : undefined
                }
                title={Path}
            >
                <FileIcon item={item} grid={grid} read={read} />
                <span>
                    <FileLabel item={item} compact={grid || !search} />
                    {search && <ResultParent path={Path} />}
                </span>
                <LinkStatus access={access} />
            </button>
            <span>{modifiedDate.format(Modified)}</span>
            <span>{Dir ? (grid ? '' : '—') : bytes(Size)}</span>
            <span>
                {Dir ? 'Folder' : Name.includes('.') ? Name.split('.').at(-1)?.toUpperCase() : 'File'}
            </span>
        </>
    );
});

export type Edit = { op: 'mkdir' | 'create' } | { op: 'rename'; item: Item };

export function NameEditor({
    edit,
    destination,
    cancel,
    submit,
}: {
    edit: Edit;
    destination?: string;
    cancel: () => void;
    submit: (name: string) => Promise<void>;
}) {
    const item = edit.op === 'rename' ? edit.item : undefined;
    const dir = item?.Dir ?? edit.op === 'mkdir';
    const initial = item?.Name ?? (dir ? 'Untitled folder' : 'Untitled file');
    const input = useRef<HTMLInputElement>(null);
    const [error, fail] = useState('');
    const [busy, saving] = useState(false);
    useLayoutEffect(() => {
        const field = input.current!;
        field.focus();
        const dot = initial.lastIndexOf('.');
        const end = item && !dir && dot > 0 ? dot : initial.length;
        // On iOS an offscreen selection can swallow taps on the adjacent actions.
        const overflows =
            item && matchMedia('(pointer: coarse)').matches && field.scrollWidth > field.clientWidth;
        field.setSelectionRange(overflows ? end : 0, end);
        if (overflows) field.scrollLeft = field.scrollWidth;
        field.form?.scrollIntoView({ block: 'nearest' });
    }, []);
    return (
        <form
            className="row entry name-editor chosen"
            aria-label={item ? 'Rename' : dir ? 'New folder' : 'New file'}
            onContextMenu={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                const name = input.current!.value;
                if (item && name === initial) return cancel();
                if (
                    !name.trim() ||
                    name === '.' ||
                    name === '..' ||
                    /[\\/\x00\r\n]/.test(name) ||
                    /^\.lunaris/i.test(name)
                ) {
                    fail('Enter a valid name without slashes or a reserved prefix.');
                    input.current?.focus();
                    return;
                }
                if (new TextEncoder().encode(name).length > 255) {
                    fail('Names can contain up to 255 bytes.');
                    input.current?.focus();
                    return;
                }
                saving(true);
                try {
                    await submit(name);
                } catch (e) {
                    fail(message(e));
                    saving(false);
                    input.current?.focus();
                }
            }}
        >
            {destination && (
                <small id="name-destination">
                    Create in <bdi>{destination}</bdi>
                </small>
            )}
            <div className="edit-field">
                <FileIcon
                    item={item ?? { ID: '', Name: initial, Dir: dir, Modified: 0, Path: '', Size: 0 }}
                />
                <div className="min-w-0 flex-1">
                    <input
                        aria-label={dir ? 'Folder name' : 'File name'}
                        ref={input}
                        defaultValue={initial}
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        autoComplete="off"
                        readOnly={busy}
                        aria-invalid={!!error}
                        aria-describedby={error ? 'name-error' : destination ? 'name-destination' : undefined}
                        onChange={() => fail('')}
                    />
                    {error && (
                        <small id="name-error" role="alert">
                            {error}
                        </small>
                    )}
                </div>
            </div>
            <span>{item ? new Date(item.Modified).toLocaleDateString() : 'Just now'}</span>
            <span>{dir ? '—' : bytes(item?.Size ?? 0)}</span>
            <div className="edit-controls">
                <Icon type="submit" label={item ? 'Rename' : 'Create'} icon={Check} disabled={busy} />
                <Icon label="Cancel" icon={X} onClick={cancel} disabled={busy} />
            </div>
        </form>
    );
}

function typeName(item: Item) {
    if (item.Dir) return 'Folder';
    const i = item.Name.lastIndexOf('.');
    return i > 0 && i < item.Name.length - 1 ? item.Name.slice(i + 1).toUpperCase() + ' file' : 'File';
}

export function Inspector({
    docked = false,
    access,
    manage,
    read,
    showInFolder,
    items,
    volume,
    name,
    path,
    close,
}: {
    docked?: boolean;
    access?: LinkAccess;
    manage: ComponentProps<'a'>;
    read: boolean;
    showInFolder?: (target: string) => void;
    items: Item[];
    volume: string;
    name: string;
    path: string;
    close: () => void;
}) {
    const single = items.length === 1 ? items[0] : undefined;
    const [size, set] = useState('');
    useEffect(() => {
        if (!items.length) return;
        const controller = new AbortController();
        const { signal } = controller;
        async function measure() {
            // Search results can contain both a folder and its descendants.
            const folders = new Set(items.filter((x) => x.Dir).map((x) => x.Path));
            let total = 0;
            set('Calculating…');
            for (const item of items) {
                let parent = item.Path;
                while (parent.includes('/')) {
                    parent = parent.slice(0, parent.lastIndexOf('/'));
                    if (folders.has(parent)) break;
                }
                if (parent !== item.Path && folders.has(parent)) continue;
                total += item.Dir
                    ? await api<number>(
                          '/size' + params({ volume, path: item.Path }),
                          undefined,
                          'GET',
                          signal,
                      )
                    : item.Size;
                if (signal.aborted) return;
            }
            set(bytes(total));
        }
        measure().catch((e) => {
            if (!signal.aborted) set(message(e));
        });
        return () => controller.abort();
    }, [items, volume]);
    const locations = new Set(items.map((x) => x.Path.split('/').slice(0, -1).join('/')));
    const location =
        locations.size > 1
            ? 'Multiple folders'
            : [name, ...(locations.values().next().value ?? path).split('/')].filter(Boolean).join(' / ');
    const dirs = items.filter((x) => x.Dir).length;
    return (
        <ResizablePanel panel="details" resizable={docked}>
            <div className="between">
                <h2>Details</h2>
                <Icon label="Close details" icon={X} onClick={close} />
            </div>
            <div className="detail-heading">
                {single ? <FileIcon key={single.ID} item={single} /> : <Info />}
                <h3>
                    {single?.Name ??
                        (items.length ? items.length + ' selected' : path.split('/').at(-1) || name)}
                </h3>
            </div>
            {!items.length ? (
                <p className="muted">Select files or folders to see their details.</p>
            ) : (
                <dl>
                    {single ? (
                        <>
                            <dt>Type</dt>
                            <dd>{typeName(single)}</dd>
                        </>
                    ) : (
                        <>
                            <dt>Files</dt>
                            <dd>{items.length - dirs}</dd>
                            <dt>Folders</dt>
                            <dd>{dirs}</dd>
                        </>
                    )}
                    <dt>{single ? 'Size' : 'Total size'}</dt>
                    <dd aria-live="polite">{size}</dd>
                    {single && (
                        <>
                            <dt>Modified</dt>
                            <dd>{new Date(single.Modified).toLocaleString()}</dd>
                        </>
                    )}
                </dl>
            )}
            <h3 className="location">Location</h3>
            <p>{location}</p>
            {showInFolder && single && (
                <Button tone="secondary" className="mt-3" onClick={() => showInFolder(single.Path)}>
                    Show in folder
                </Button>
            )}
            {!read && (
                <p className="muted mt-3">
                    You can browse names and details. Reading files requires Read access.
                </p>
            )}
            {items.length < 2 && <LinkStatus access={access} manage={manage} folder={single?.Dir ?? true} />}
        </ResizablePanel>
    );
}

type ViewerProps = {
    file: Item;
    volume: string;
    index: number;
    count: number;
    disabledNext: boolean;
    step: (direction: number) => void;
    save: () => void;
};
export function Viewer({ file, volume, index, count, disabledNext, step, save }: ViewerProps) {
    const [image, adjust] = useState({ id: file.ID, zoom: 1 });
    const zoom = image.id === file.ID ? image.zoom : 1;
    const scale = (zoom: number) => adjust({ id: file.ID, zoom });
    return (
        <section className="viewer" tabIndex={-1} aria-label="File viewer">
            <div className="between viewer-heading">
                <div className="min-w-0">
                    <small className="truncate">
                        {[volume, ...file.Path.split('/').slice(0, -1)].join(' / ')}
                    </small>
                    <h1 aria-live="polite" title={file.Name}>
                        {file.Name}
                    </h1>
                </div>
                <Button tone="secondary" aria-label="Download" onClick={save}>
                    <Download />
                    <span>Download</span>
                </Button>
            </div>
            <ViewTransition
                key={file.ID}
                default="none"
                enter={{ next: 'from-right', previous: 'from-left', default: 'none' }}
                exit={{ next: 'to-left', previous: 'to-right', default: 'none' }}
            >
                <Preview
                    file={file}
                    zoom={zoom}
                    fallback={
                        <Button onClick={save}>
                            <Download /> Download file
                        </Button>
                    }
                />
            </ViewTransition>
            <footer>
                <span>{bytes(file.Size)}</span>
                <div className="flex items-center gap-1">
                    <Icon
                        label="Previous file"
                        icon={ChevronLeft}
                        disabled={!index}
                        onClick={() => step(-1)}
                    />
                    {index + 1} of {count}
                    <Icon
                        label="Next file"
                        icon={ChevronRight}
                        disabled={disabledNext}
                        onClick={() => step(1)}
                    />
                </div>
                {kind(file.Name) === 'image' && (
                    <div className="zoom-controls flex items-center">
                        <Icon
                            label="Zoom out"
                            icon={Minus}
                            disabled={zoom <= 0.5}
                            onClick={() => scale(zoom - 0.25)}
                        />
                        <Icon label="Fit image" icon={Maximize} onClick={() => scale(1)} />
                        <Icon
                            label="Zoom in"
                            icon={Plus}
                            disabled={zoom >= 4}
                            onClick={() => scale(zoom + 0.25)}
                        />
                    </div>
                )}
            </footer>
        </section>
    );
}

export function Preview({
    file,
    zoom,
    source,
    fallback,
}: {
    fallback?: ReactNode;
    file: Item;
    zoom: number;
    source?: string;
}) {
    const k = kind(file.Name),
        url = source ?? '/files/' + file.ID + '?preview',
        src = base + url;
    const [text, set] = useState('Loading…'),
        [error, fail] = useState('');
    const mediaError = () => fail('Unable to preview this file.');
    useEffect(() => {
        if (k !== 'text' || !file.Size) return;
        const c = new AbortController();
        request(url, undefined, 'GET', c.signal, { Range: 'bytes=0-262143' })
            .then((r) => r.text())
            .then(set)
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [url, file.Size]);
    return (
        <div className="preview">
            {error ? (
                <p role="alert">{error}</p>
            ) : k === 'image' ? (
                <div className="zoom-area" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}>
                    <img src={src} alt={file.Name} onError={mediaError} />
                </div>
            ) : k === 'video' ? (
                <video controls src={src} onError={mediaError} />
            ) : k === 'text' && !file.Size ? (
                <p className="muted">This file is empty.</p>
            ) : k === 'text' ? (
                <pre tabIndex={0}>
                    {text}
                    {file.Size > 262144 ? '\n… Preview limited to 256 KB' : ''}
                </pre>
            ) : (
                <div className="media-info">
                    <FileIcon item={file} />
                    <h2>{file.Name}</h2>
                    <p className="muted">
                        {typeName(file)} · {bytes(file.Size)}
                    </p>
                    {k === 'audio' ? (
                        <audio controls src={src} onError={mediaError} />
                    ) : (
                        <>
                            <p>Preview unavailable for this file type</p>
                            {fallback}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
