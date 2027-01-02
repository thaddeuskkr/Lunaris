import type { useFileMenu } from './FileMenu';
import type { useListingHints } from './FileLabel';
import type { useBrowsing } from './Browsing';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { usePresence } from './Reveal';
import { DialogLayer, useLayerSession } from './DialogLayer';
import {
    arrive,
    captureRowChange,
    fadeIn,
    play,
    useListingMotion,
    useChangeMotion,
    ReducedMotion,
} from './motion';
import { WindowedRows, focusRow, recordFolderSize, refreshSizeOrder, useItemSize } from './Listing';
import { FileLabel, type NameHint } from './FileLabel';
export { FileLabel, useListingHints, nameHints } from './FileLabel';
import {
    Component,
    useContext,
    isValidElement,
    type DragEvent,
    type KeyboardEvent,
    type ComponentProps,
    type RefObject,
    type ReactNode,
    memo,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { Compare, Histogram } from './Compare';
import { PreviewFileList, usePreviewFiles } from './PreviewFileList';
import { ImagePreview, type ImageZoom, useImageZoom, ZoomControls } from './ImagePreview';
import {
    Images,
    ChartNoAxesColumn,
    Check,
    ChevronLeft,
    ChevronRight,
    Download,
    Ellipsis,
    Info,
    RotateCw,
    X,
} from 'lucide-react';
import {
    fileURL,
    api,
    parentPath,
    base,
    bytes,
    shortDate,
    kind,
    markings,
    message,
    params,
    request,
    type Item,
} from './api';
import { Button, Icon } from './controls';
import { FileIcon } from './ui';
import { AccessSummary, directShareLabel, LinkStatus, type LinkAccess } from './Links';
import { ResizablePanel } from './ResizablePanel';
import { AudioPreview, MediaDetails, PlaylistPreview, VideoPreview, SharedVideo } from './Media';
import type { Play } from './audioQueue';
import { MarkIcons, MarkingEditor, ViewerMarkings, markSummary, pairType, type EditMarkings } from './Photos';
import { ArchivePreview, archiveType } from './ArchivePreview';
import { lazyPage } from './LazyPage';
import { TextPreview } from './TextPreview';
import { LockDeadline, useLockDeadline } from './WebDAVLock';

export function SelectionCount({ count }: { count: number }) {
    const number = useRef<HTMLSpanElement>(null);
    const previous = useRef(count);
    useLayoutEffect(() => {
        if (number.current && count !== previous.current) {
            const offset = count > previous.current ? '0.22em' : '-0.22em';
            void play(
                number.current,
                { transform: [`translateY(${offset})`, 'none'], opacity: ['0.64', '1'] },
                0.15,
            );
        }
        previous.current = count;
    }, [count]);
    return (
        <span>
            <span ref={number} className="inline-block tabular-nums">
                {count}
            </span>{' '}
            selected
        </span>
    );
}

export function SelectionSummary({
    selected,
    loaded,
    total,
    offPage,
    criterion,
    more,
    children,
}: {
    selected: Item[];
    loaded: number;
    total: number;
    offPage: number;
    criterion: string;
    more: boolean;
    children?: ReactNode;
}) {
    const pageSummary =
        (offPage > 0 ? offPage + ' outside this page · ' : '') +
        loaded +
        ' of ' +
        total +
        ' loaded · ' +
        Math.max(0, total - selected.length) +
        ' unselected';
    return (
        <div role="status" className="selection-count">
            <span className="selection-main">
                <b>
                    <SelectionCount count={selected.length} />
                </b>
                {selected.every((x) => !x.Dir) && (
                    <span className="muted">
                        {' · '}
                        {bytes(selected.reduce((n, x) => n + x.Size, 0))}
                    </span>
                )}
                {criterion && (
                    <span className="selection-origin" title={criterion}>
                        {criterion}
                    </span>
                )}
            </span>
            {(more || offPage > 0) && (
                <small>
                    <span className="selection-summary" title={pageSummary}>
                        {pageSummary}
                    </span>
                    {children}
                </small>
            )}
        </div>
    );
}

// A floating toolbar must leave enough scroll range to uncover the last item.
export function SelectionBar({ children, ...attributes }: ComponentProps<'div'>) {
    const { value, props } = usePresence(children);
    useLayoutEffect(() => {
        const bar = props.ref.current;
        const area = bar?.parentElement;
        if (!bar || !area) return;
        const measure = () => {
            // The viewer hides the listing. Keep its scroll range until focus returns.
            if (bar.offsetHeight) area.style.setProperty('--selection-height', bar.offsetHeight + 'px');
        };
        const observer = new ResizeObserver(measure);
        measure();
        observer.observe(bar);
        return () => {
            observer.disconnect();
            area.style.removeProperty('--selection-height');
        };
    }, [!!value]);
    return value ? (
        <div {...attributes} {...props}>
            {value}
        </div>
    ) : null;
}

// The listing is size-contained. In a phone split, let its first grid row
// set the minimum even when marks, text wrapping or density change its height.
export function useStackedGridRow(listing: RefObject<HTMLDivElement | null>, active: boolean, items: Item[]) {
    useLayoutEffect(() => {
        if (!active) return;
        const panel = listing.current;
        if (!panel) return;
        let tile: HTMLElement | null = null;
        const measure = () => {
            // A window shift removes the observed tile. Its final resize reports
            // zero, so follow a mounted tile before measuring the pane minimum.
            if (!tile?.isConnected) {
                observer.disconnect();
                tile = panel.querySelector<HTMLElement>('.entry');
                if (!tile) return;
                observer.observe(tile);
            }
            const height = tile.offsetHeight;
            if (height) panel.style.setProperty('--grid-row-height', height + 'px');
        };
        const observer = new ResizeObserver(measure);
        measure();
        return () => {
            observer.disconnect();
            panel.style.removeProperty('--grid-row-height');
        };
    }, [listing, active, items]);
}

export function navigateFiles(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return;
    const listing = e.currentTarget;
    const target = e.target as HTMLElement;
    const entry = target.closest('.entry');
    if (e.key === ' ' && target.matches('.filename')) {
        const checkbox = entry?.querySelector<HTMLInputElement>('input[type=checkbox]');
        if (!checkbox) return;
        e.preventDefault();
        checkbox.click();
        return;
    }
    const grid = listing.classList.contains('grid-view');
    const keys = ['Home', 'End', 'ArrowDown', 'ArrowUp'];
    if (grid) keys.push('ArrowLeft', 'ArrowRight');
    if (!keys.includes(e.key)) return;
    // Paged folders already carry absolute indices. Only the saved view needs a DOM lookup.
    const rows = listing.dataset.loaded ? undefined : Array.from(listing.querySelectorAll('.entry'));
    const count = rows?.length ?? Number(listing.dataset.loaded);
    if (!count) return;
    const index = rows
        ? entry
            ? rows.indexOf(entry)
            : -1
        : Number(entry?.getAttribute('data-file-index') ?? -1);
    const columns =
        grid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')
            ? getComputedStyle(listing).gridTemplateColumns.split(' ').length
            : 1;
    const rowStart = index - (index % columns);
    const moves: Record<string, number> = {
        Home: 0,
        End: count - 1,
        ArrowDown: rowStart + columns < count ? index + columns : index,
        ArrowUp: rowStart > 0 ? index - columns : index,
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
    };
    const next = index < 0 && e.key !== 'End' ? 0 : moves[e.key];
    const at = Math.max(0, Math.min(next, count - 1));
    const control = target.matches('input')
        ? 'input'
        : target.matches('.more')
          ? '.more'
          : target.matches('.saved-star')
            ? '.saved-star'
            : '.filename';
    e.preventDefault();
    if (rows) rows[at]?.querySelector<HTMLElement>(control)?.focus();
    else focusRow(listing, at, control);
}

export function fileDate(item: Item | undefined, captureSort = false) {
    if (captureSort) return item?.Captured ? shortDate.format(new Date(item.Captured)) : '—';
    return item ? shortDate.format(item.Modified) : 'Just now';
}

export function fileType({ Dir, Name }: Item, describe = false) {
    if (Dir) return 'Folder';
    const dot = Name.lastIndexOf('.');
    if (dot <= 0 || dot === Name.length - 1) return 'File';
    return Name.slice(dot + 1).toUpperCase() + (describe ? ' file' : '');
}

function hasSelectedParent(path: string, folders: Set<string>) {
    for (let parent = parentPath(path); parent; parent = parentPath(parent))
        if (folders.has(parent)) return true;
    return false;
}

function ResultParent({ path, group }: { path: string; group?: number }) {
    const parent = parentPath(path);
    const split = parent.lastIndexOf('/');
    const ancestors = parent.substring(0, split);
    const folder = parent.slice(split + 1) || 'Drive root';
    const tail = Array.from(folder).slice(-9).join('');
    return (
        <small className="result-parent" title={parent || folder}>
            {group && <b>Set {group} ·&nbsp;</b>}
            {ancestors && (
                <>
                    <span dir={ancestors.includes('/') ? 'rtl' : 'ltr'}>
                        <bdi>{ancestors}</bdi>
                    </span>
                    /
                </>
            )}
            <span className="result-folder">
                {tail !== folder && (
                    <span>
                        <bdi>{folder.slice(0, -tail.length)}</bdi>
                    </span>
                )}
                <span>
                    <bdi>{tail}</bdi>
                </span>
            </span>
        </small>
    );
}

export function useSortedListing(
    root: RefObject<HTMLDivElement | null>,
    { grid, sort, desc, save }: ReturnType<typeof useBrowsing>,
    location: string,
    items: Item[],
    total: number,
    loading: boolean,
) {
    const [prior, retain] = useState<{ location: string; items: Item[]; total: number }>();
    const sorting = prior?.location === location;
    const pending = sorting && loading && !items.length ? prior : undefined;
    const displayed = pending?.items ?? items;
    // Decide from the folder total so appending pages never changes the row layout.
    const windowed = (pending?.total ?? total) > 100;
    const capture = useListingMotion(root, grid, location, displayed, loading);
    useLayoutEffect(() => {
        if (!loading || !sorting) retain(undefined);
    }, [loading, location]);
    function captureOrder() {
        capture();
        if (items.length) retain({ location, items, total });
    }
    function changeSort(field: string, descending = field === sort && !desc) {
        captureOrder();
        save({ sort: field, desc: descending });
    }
    return { displayed, windowed, sorting, captureOrder, changeSort };
}

type RowsProps = ComponentProps<typeof WindowedRows<Item>>;
type RowChange = ReturnType<typeof captureRowChange>;

// Keep the mounted rows for scroll and focus restoration, but don't recreate
// hundreds of hidden controls and handlers on each step through the viewer.
// Always render with fresh handlers when the listing becomes visible again.
export class FileRows extends Component<RowsProps, {}, RowChange> {
    shouldComponentUpdate(next: RowsProps) {
        return !this.props.hidden || !next.hidden || this.props.items !== next.items;
    }

    getSnapshotBeforeUpdate(previous: RowsProps) {
        const { root, hidden, freeze, items } = this.props;
        if (hidden || previous.hidden || !root.current) return null;
        if (
            freeze === previous.freeze &&
            (!items.length || !previous.items.length || items.length === previous.items.length)
        )
            return null;
        return captureRowChange(root.current);
    }

    componentDidUpdate(_: RowsProps, __: unknown, move: RowChange) {
        move?.();
    }

    render() {
        return <WindowedRows {...this.props} />;
    }
}

type RowActions = {
    mark: (item: Item, index: number, shift: boolean) => void;
    open: (item: Item, target: HTMLElement) => void;
    choose: (item: Item) => (() => void) | undefined;
    context: ReturnType<typeof useFileMenu>['context'];
    focus?: (item: Item) => void;
    dragStart?: (event: DragEvent, item: Item, chosen: boolean) => void;
    dragEnd?: () => void;
    drop?: (event: DragEvent, path: string) => void;
};

// Events need the latest selection, permissions and destination, even on rows whose
// appearance didn't change. Only read this ref in event handlers, never during render.
export function useRowActions(actions: RowActions) {
    const current = useRef(actions);
    useLayoutEffect(() => {
        current.current = actions;
    });
    return current;
}

export const FileEntry = memo(function FileEntry({
    index,
    chosen,
    actions,
    trigger,
    actionName,
    draggable,
    destination,
    hovered,
    pane,
    hints,
    ...cells
}: Omit<ComponentProps<typeof FileCells>, 'hint'> & {
    index: number;
    chosen: boolean;
    actions: RefObject<RowActions>;
    trigger: ReturnType<typeof useFileMenu>['trigger'];
    actionName: string;
    draggable?: boolean;
    destination?: string;
    hovered?: boolean;
    pane?: 'second' | 'shared';
    hints: ReturnType<typeof useListingHints>;
}) {
    const { item, search } = cells;
    const secondary = pane === 'second';
    return (
        <div
            data-file-index={index}
            className={'row entry ' + (chosen ? 'chosen' : '')}
            data-destination={destination}
            data-drop={hovered || undefined}
            draggable={draggable}
            onFocus={() => actions.current.focus?.(item)}
            onDragStart={(e) => actions.current.dragStart?.(e, item, chosen)}
            onDragEnd={() => actions.current.dragEnd?.()}
            onDrop={item.Dir ? (e) => actions.current.drop?.(e, item.Path) : undefined}
            onContextMenu={(e) => {
                e.preventDefault();
                if (pane !== 'shared') e.stopPropagation();
                actions.current.context('item', e, actions.current.choose(item));
            }}
            onClick={(e) => {
                const target = (e.target as Element).closest<HTMLElement>('.filename');
                if (target && !e.metaKey && !e.ctrlKey && !e.shiftKey) actions.current.open(item, target);
                else actions.current.mark(item, index, e.shiftKey);
            }}
            onDoubleClick={
                secondary
                    ? undefined
                    : (e) => {
                          if (!(e.target as Element).closest('button,input'))
                              actions.current.open(item, e.currentTarget);
                      }
            }
        >
            <input
                type="checkbox"
                checked={chosen}
                aria-label={'Select ' + (secondary || search ? item.Path : item.Name)}
                onClick={secondary ? undefined : (e) => e.stopPropagation()}
                onChange={
                    secondary
                        ? () => {}
                        : (e) =>
                              actions.current.mark(
                                  item,
                                  index,
                                  e.nativeEvent instanceof MouseEvent && e.nativeEvent.shiftKey,
                              )
                }
            />
            <FileCells {...cells} hint={hints.get(item.Name)} />
            <button
                className="more"
                aria-label={'Actions for ' + actionName}
                {...trigger('item', item.ID, () => actions.current.choose(item))}
            >
                <Ellipsis />
            </button>
        </div>
    );
});

// Keep thumbnails and metadata independent of selection, menu and transfer updates.
export const FileCells = memo(function FileCells({
    item,
    grid,
    read,
    search,
    captureSort,
    duplicateGroup,
    hint,
    drive,
    access,
}: {
    access?: LinkAccess;
    item: Item;
    grid: boolean;
    read: boolean;
    search: boolean;
    captureSort?: boolean;
    duplicateGroup?: number;
    hint?: NameHint;
    drive?: string;
}) {
    const { Name, Path, Dir, Captured } = item;
    const size = useItemSize(item);
    const marks = markings(item);
    const description = markSummary(marks);
    const locked = item.shared?.locked;
    const hintText = locked
        ? 'Link password required'
        : item.WebDAVLocked
          ? 'Locked by WebDAV'
          : !Dir && !read
            ? 'Open details. Preview is unavailable with this level of access.'
            : description;
    const sharing = directShareLabel(access);
    const date = locked ? '—' : fileDate(item, captureSort);
    return (
        <>
            <button
                className="filename"
                aria-label={drive ? drive + ' / ' + (Path || Name) : search ? Path : Name}
                aria-description={
                    hintText && sharing ? hintText + ' · ' + sharing : hintText || sharing || undefined
                }
                title={[Path, description, item.WebDAVLocked && 'Locked by WebDAV']
                    .filter(Boolean)
                    .join(' · ')}
            >
                <FileIcon item={item} grid={grid} read={read} />
                <span>
                    <span className="marked-name">
                        <FileLabel item={item} hint={hint} compact={grid || !search} />
                        {marks && <MarkIcons marks={marks} />}
                    </span>
                    {!grid && !search && size && <small className="row-size">{size}</small>}
                    {search && (
                        <ResultParent
                            path={drive ? drive + '/' + (Path || Name) : Path}
                            group={duplicateGroup}
                        />
                    )}
                </span>
                <LinkStatus access={access} />
            </button>
            <span title={captureSort ? Captured : undefined}>{date}</span>
            <span>
                {locked
                    ? '—'
                    : grid && captureSort && !Dir
                      ? Captured
                          ? date
                          : 'No capture date'
                      : grid && Dir
                        ? ''
                        : (size ?? '—')}
            </span>
            <span>{fileType(item)}</span>
        </>
    );
});

export type Edit =
    | { op: 'group'; paths: string[] }
    | { op: 'mkdir' | 'create' }
    | { op: 'rename'; item: Item }
    | { op: 'playlist'; tracks: Item[] };

export function NameEditor({
    secondary = false,
    edit,
    captureSort,
    destination,
    cancel,
    submit,
}: {
    secondary?: boolean;
    edit: Edit;
    captureSort: boolean;
    destination?: string;
    cancel: () => void;
    submit: (name: string) => Promise<void>;
}) {
    const fieldId = secondary ? 'second-name' : 'name';
    const item = edit.op === 'rename' ? edit.item : undefined;
    const size = useItemSize(item);
    const dir = item?.Dir ?? (edit.op === 'mkdir' || edit.op === 'group');
    const playlist = edit.op === 'playlist';
    const initial = item?.Name ?? (dir ? 'Untitled folder' : playlist ? 'Playlist.m3u8' : 'Untitled file');
    const input = useRef<HTMLInputElement>(null);
    const [error, fail] = useState('');
    const [busy, saving] = useState(false);
    useLayoutEffect(() => {
        const field = input.current!;
        field.focus();
        const dot = initial.lastIndexOf('.');
        const end = (item || playlist) && !dir && dot > 0 ? dot : initial.length;
        // On iOS an offscreen selection can swallow taps on the adjacent actions.
        const overflows =
            item && matchMedia('(pointer: coarse)').matches && field.scrollWidth > field.clientWidth;
        field.setSelectionRange(overflows ? end : 0, end);
        if (overflows) field.scrollLeft = field.scrollWidth;
        field.form?.scrollIntoView({ block: 'nearest' });
    }, []);
    return (
        <form
            ref={fadeIn}
            className="row entry name-editor chosen"
            aria-label={item ? 'Rename' : dir ? 'New folder' : playlist ? 'New playlist' : 'New file'}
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
                <small className="name-destination" id={fieldId + '-destination'}>
                    Create in <bdi>{destination}</bdi>
                </small>
            )}
            <div className="edit-field">
                <FileIcon
                    item={item ?? { ID: '', Name: initial, Dir: dir, Modified: 0, Path: '', Size: 0 }}
                />
                <div className="min-w-0 flex-1">
                    <input
                        aria-label={dir ? 'Folder name' : playlist ? 'Playlist name' : 'File name'}
                        ref={input}
                        defaultValue={initial}
                        spellCheck={false}
                        autoCapitalize="none"
                        autoCorrect="off"
                        autoComplete="off"
                        readOnly={busy}
                        aria-invalid={!!error}
                        aria-describedby={
                            error ? fieldId + '-error' : destination ? fieldId + '-destination' : undefined
                        }
                        onChange={() => fail('')}
                    />
                    {error && (
                        <small id={fieldId + '-error'} role="alert">
                            {error}
                        </small>
                    )}
                </div>
            </div>
            <span>{fileDate(item, captureSort)}</span>
            <span>{size ?? (dir ? '—' : bytes(0))}</span>
            <div className="edit-controls">
                <Icon type="submit" label={item ? 'Rename' : 'Create'} icon={Check} disabled={busy} />
                <Icon label="Cancel" icon={X} onClick={cancel} disabled={busy} />
            </div>
        </form>
    );
}

export function Inspector({
    editMarkings,
    shareInfo,
    download,
    docked = false,
    back,
    access,
    manage,
    read,
    write,
    showInFolder,
    items,
    volume,
    name,
    path,
    close,
}: {
    editMarkings: EditMarkings;
    shareInfo?: ReactNode;
    download?: (file: Item) => void;
    docked?: boolean;
    back?: ReactNode;
    access?: LinkAccess;
    manage: ComponentProps<'a'>;
    read: boolean;
    write: boolean;
    showInFolder?: (target: string) => void;
    items: Item[];
    volume: string;
    name: string;
    path: string;
    close: () => void;
}) {
    const single = items.length === 1 ? items[0] : undefined;
    read = read && ((single?.Rights ?? 3) & 3) === 3;
    write = write && !!((single?.Rights ?? 4) & 4);
    const [size, set] = useState('');
    const [revision, recalculate] = useState(0);
    const fresh = useRef(false);
    useEffect(() => {
        if (!items.length) return;
        const controller = new AbortController();
        const { signal } = controller;
        const changed = new Set<string>();
        async function measure() {
            // Search results can contain both a folder and its descendants.
            const folders = new Set<string>();
            for (const item of items) if (item.Dir) folders.add(item.Path);
            let total = 0,
                count = 0,
                dirs = 0;
            const refresh = fresh.current;
            fresh.current = false;
            set('Calculating…');
            for (const item of items) {
                if (folders.size && hasSelectedParent(item.Path, folders)) continue;
                if (item.Dir) {
                    const measured = await api<{ files: number; folders: number; bytes: number }>(
                        item.shared
                            ? fileURL(item, '/size')
                            : '/size' +
                                  params({
                                      volume,
                                      path: item.Path,
                                      details: '1',
                                      ...(refresh ? { refresh: '1' } : {}),
                                  }),
                        undefined,
                        'GET',
                        signal,
                    );
                    if (signal.aborted) return;
                    if (recordFolderSize(item, measured.bytes)) changed.add(item.ID);
                    total += measured.bytes;
                    count += measured.files;
                    dirs += measured.folders;
                } else {
                    total += item.Size;
                    count++;
                }
                if (signal.aborted) return;
            }
            set(
                bytes(total) +
                    (folders.size
                        ? ' · ' +
                          count.toLocaleString() +
                          (count === 1 ? ' file' : ' files') +
                          (dirs ? ' · ' + dirs.toLocaleString() + (dirs === 1 ? ' folder' : ' folders') : '')
                        : ''),
            );
        }
        measure()
            .catch((e) => {
                if (!signal.aborted) set(message(e));
            })
            .finally(() => {
                if (!signal.aborted) refreshSizeOrder(changed);
            });
        return () => controller.abort();
    }, [items, volume, revision]);
    const location = useMemo(() => {
        const folder = items.length ? parentPath(items[0].Path) : path;
        return items.some((item) => parentPath(item.Path) !== folder)
            ? 'Multiple folders'
            : [name, ...folder.split('/')].filter(Boolean).join(' / ');
    }, [items, path, name]);
    const files = useMemo(() => items.filter((x) => !x.Dir), [items]);
    const dirs = items.length - files.length;
    const heading = useChangeMotion<HTMLDivElement>(single?.ID ?? (items.length || path));
    return (
        <ResizablePanel panel="details" resizable={docked}>
            <div className={back ? 'flex items-center gap-2' : 'between'}>
                {back}
                <h2>Details</h2>
                {!back && <Icon label="Close details" icon={X} onClick={close} />}
            </div>
            <div ref={heading} className="detail-heading">
                {single ? <FileIcon key={single.ID} item={single} read={read} /> : <Info />}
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
                            <dd>{fileType(single, true)}</dd>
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
                    <dd aria-live="polite">
                        {size}
                        {dirs > 0 && (
                            <Icon
                                icon={RotateCw}
                                label="Recalculate size"
                                disabled={size === 'Calculating…'}
                                onClick={() => {
                                    fresh.current = true;
                                    recalculate((v) => v + 1);
                                }}
                            />
                        )}
                    </dd>
                    {single && (
                        <>
                            <dt>Modified</dt>
                            <dd>{new Date(single.Modified).toLocaleString()}</dd>
                        </>
                    )}
                </dl>
            )}
            {read &&
                files.length > 0 &&
                files.every(markings) &&
                (files.length <= 500 ? (
                    <>
                        {dirs > 0 && (
                            <small className="muted">
                                Markings apply to selected files only. Folders are skipped.
                            </small>
                        )}
                        <MarkingEditor
                            items={files}
                            edit={editMarkings}
                            guest={single?.shared?.review || files[0]?.shared?.review}
                            download={download}
                        />
                    </>
                ) : (
                    <p className="muted">Select up to 500 files to edit markings.</p>
                ))}
            {read &&
                single &&
                !single.Dir &&
                single.shared?.download !== false &&
                ['image', 'video', 'audio'].includes(kind(single.Name, true)) && (
                    <MediaDetails file={single} key={single.ID} />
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
            {!shareInfo && !write && (!items.length || single?.Dir) && (
                <p className="muted mt-3">You need Write access to create files or upload to this folder.</p>
            )}
            {shareInfo ||
                (items.length < 2 && (
                    <AccessSummary
                        key={JSON.stringify([volume, single?.Path ?? path])}
                        volume={volume}
                        path={single?.Path ?? path}
                        access={access}
                        manage={manage}
                        folder={single?.Dir ?? true}
                    />
                ))}
        </ResizablePanel>
    );
}

type ViewerProps = {
    watchLocks?: boolean;
    opened: (p: string) => void;
    back: ReactNode;
    drawer: ReactNode;
    changed: () => void;
    play: Play;
    file: Item;
    volume: string;
    index: number;
    count: number;
    disabledNext: boolean;
    retryNext: boolean;
    step: (direction: number) => void;
    save: (file: Item) => void;
    editMarkings: EditMarkings;
};
export function ViewerLayer({ children }: { children: ReactNode }) {
    const reduced = useContext(ReducedMotion);
    // Keep the decoded photo and reverse its exit on an immediate reopen.
    // Editors still get a fresh session so discarded drafts stay discarded.
    const photo = isValidElement<ViewerProps>(children) && kind(children.props.file.Name, true) === 'image';
    const session = useLayerSession(!!children, photo);
    return session ? (
        <AnimatePresence key={session} mode="popLayout" custom={reduced}>
            {children}
        </AnimatePresence>
    ) : null;
}

export function Viewer({
    ref,
    files,
    more,
    loading,
    error,
    ...props
}: ViewerProps & {
    ref?: ComponentProps<'div'>['ref'];
    files: Item[];
    more?: () => void;
    loading: boolean;
    error?: string;
}) {
    const present = useIsPresent();
    const list = usePreviewFiles();
    const canBrowse = files.length > 1 || !!more;
    return (
        <motion.div
            ref={ref}
            className="preview-layout"
            inert={!present}
            aria-hidden={!present || undefined}
            initial={false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.215, ease: [0.28, 0.21, 0.23, 1] }}
            exit="close"
            variants={{
                close: (reduced: boolean) => ({
                    opacity: 0,
                    y: reduced ? 0 : 4,
                    transition: { duration: reduced ? 0 : 0.185, ease: [0.28, 0.12, 0.35, 1] },
                }),
            }}
        >
            <ViewerBody {...props} listButton={canBrowse && list.button} />
            <DialogLayer>
                {canBrowse && list.mounted && (
                    <PreviewFileList
                        list={list}
                        files={files}
                        current={props.file}
                        choose={(index) => props.step(index - props.index)}
                        more={more}
                        loading={loading}
                        error={error}
                    />
                )}
            </DialogLayer>
        </motion.div>
    );
}

function ViewerBody({
    watchLocks,
    listButton,
    file: original,
    opened,
    back,
    drawer,
    volume,
    index,
    count,
    disabledNext,
    retryNext,
    step,
    save,
    editMarkings,
    play,
    changed,
}: ViewerProps & { listButton: ReactNode }) {
    const [alternate, switchFile] = useState('');
    const [histogram, display] = useState(false),
        [comparing, compare] = useState(false);
    useEffect(() => {
        if (alternate && alternate !== original.ID) switchFile('');
    }, [original.ID, alternate]);
    const pair = original.Photo?.Pair;
    const file = alternate === original.ID && pair ? pair : original;
    const other = file === original ? pair : original;
    const present = useIsPresent();
    const expires = useLockDeadline(file, present && (!!watchLocks || !!file.WebDAVLocked));
    const heading = useChangeMotion<HTMLHeadingElement>(file.ID);
    const zoom = useImageZoom(file.ID);
    const originalAllowed = file.shared?.download !== false;
    const [currentSize, measure] = useState<{ id: string; size: number }>();
    return (
        <section ref={arrive} className="viewer" tabIndex={-1} aria-label="File viewer">
            <div className="between flex-wrap viewer-heading">
                {back}
                <div className="min-w-0 flex-1 basis-20">
                    <small className="truncate">
                        {[volume, ...file.Path.split('/').slice(0, -1)].join(' / ')}
                    </small>
                    <h1 ref={heading} aria-live="polite" aria-label={file.Name} title={file.Name}>
                        <FileLabel item={{ Name: file.Name, Dir: file.Dir }} compact />
                    </h1>
                </div>
                <div className="ml-auto flex items-center gap-2">
                    {other && (
                        <Button
                            tone="quiet"
                            className="view-pair"
                            aria-label={'View ' + pairType(other)}
                            title={other.Name}
                            onClick={() => switchFile(file === original ? original.ID : '')}
                        >
                            <span>View</span> {pairType(other)}
                        </Button>
                    )}
                    {originalAllowed && (
                        <Button
                            tone="secondary"
                            aria-label="Download"
                            title={'Download ' + file.Name}
                            onClick={() => save(file)}
                        >
                            <Download />
                            <span>Download</span>
                        </Button>
                    )}
                    {listButton}
                    {drawer}
                </div>
                {!!expires && <LockDeadline expires={expires} />}
            </div>
            {originalAllowed && archiveType.test(file.Name) ? (
                <ArchivePreview
                    key={file.ID}
                    file={file}
                    opened={opened}
                    changed={changed}
                    download={() => save(file)}
                />
            ) : (
                <Preview
                    key={kind(file.Name, true) === 'image' ? 'image' : file.ID}
                    file={file}
                    locked={!!expires}
                    play={play}
                    source={!originalAllowed ? fileURL(file, '?preview') : undefined}
                    changed={originalAllowed ? changed : undefined}
                    measure={measure}
                    zoom={zoom}
                    fallback={
                        originalAllowed && (
                            <Button onClick={() => save(file)}>
                                <Download /> Download file
                            </Button>
                        )
                    }
                />
            )}
            {/* The preview and histogram are siblings for the same file. */}
            {kind(file.Name, true) === 'image' && <Histogram open={histogram} file={file} />}
            <DialogLayer>
                {comparing && other && <Compare files={[file, other]} close={() => compare(false)} />}
            </DialogLayer>
            {original.Photo && (
                <MarkingEditor
                    viewer
                    guest={original.shared?.review}
                    items={[original]}
                    edit={editMarkings}
                />
            )}
            <footer>
                <span>{bytes(currentSize?.id === file.ID ? currentSize.size : file.Size)}</span>
                <div className="flex items-center gap-1">
                    <Icon
                        label="Previous file"
                        icon={ChevronLeft}
                        disabled={!index}
                        onClick={() => step(-1)}
                    />
                    {index + 1} of {count}
                    <Icon
                        label={retryNext ? 'Retry loading files' : 'Next file'}
                        icon={retryNext ? RotateCw : ChevronRight}
                        disabled={disabledNext}
                        onClick={() => step(1)}
                    />
                </div>
                {original.Marks && <ViewerMarkings key={original.ID} file={original} edit={editMarkings} />}
                {kind(file.Name, true) === 'image' && (
                    <div className="zoom-controls flex items-center">
                        {other && (
                            <Icon label="Compare JPEG and RAW" icon={Images} onClick={() => compare(true)} />
                        )}
                        {originalAllowed && (
                            <Icon
                                label="Histogram"
                                icon={ChartNoAxesColumn}
                                active={histogram}
                                aria-pressed={histogram}
                                onClick={() => display(!histogram)}
                            />
                        )}
                        <ZoomControls zoom={zoom} />
                    </div>
                )}
            </footer>
        </section>
    );
}

const PDFPreview = lazyPage(
    () => import('./PDFPreview').then((m) => m.PDFPreview),
    <p role="status">Opening PDF…</p>,
);

export function Preview({
    file,
    locked,
    zoom,
    source,
    downloadAllowed,
    play,
    changed,
    measure,
    fallback,
}: {
    fallback?: ReactNode;
    locked?: boolean;
    file: Item;
    zoom: ImageZoom;
    source?: string;
    downloadAllowed?: boolean;
    play?: Play;
    changed?: () => void;
    measure?: (value: { id: string; size: number }) => void;
}) {
    const k = kind(file.Name, true) === 'image' ? 'image' : kind(file.Name, !source),
        url =
            source ??
            fileURL(file, k === 'image' && kind(file.Name) !== 'image' ? '/thumbnail?large=1' : '?preview'),
        src = base + url;
    const [text, set] = useState('Loading…'),
        [error, fail] = useState('');
    useLayoutEffect(() => fail(''), [src]);
    const mediaError = () => fail('Unable to preview this file.');
    useEffect(() => {
        if (k !== 'text' || !file.Size || changed) return;
        const c = new AbortController();
        request(url, undefined, 'GET', c.signal, { Range: 'bytes=0-262143' })
            .then((r) => r.text())
            .then(set)
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [url, file.Size, changed]);
    const unsupported = (
        <div className="media-info">
            <FileIcon item={file} />
            <h2>{file.Name}</h2>
            <p className="muted">
                {fileType(file, true)} · {bytes(file.Size)}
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
    );
    return (
        <div ref={k === 'image' ? undefined : fadeIn} className="preview">
            {error ? (
                <div className="media-info">
                    <p role="alert">{error}</p>
                    {!source && k === 'image' && fallback}
                </div>
            ) : k === 'image' ? (
                <ImagePreview src={src} name={file.Name} zoom={zoom} onError={mediaError} />
            ) : k === 'video' && play && !source ? (
                <VideoPreview file={file} play={play} />
            ) : k === 'audio' && play && !source ? (
                <AudioPreview file={file} play={play} />
            ) : k === 'playlist' && play && !source ? (
                <PlaylistPreview file={file} play={play} />
            ) : k === 'video' ? (
                <SharedVideo src={src} onError={mediaError} />
            ) : k === 'pdf' && (!source || downloadAllowed) ? (
                <PDFPreview key={src} src={src} fallback={fallback} />
            ) : (k === 'text' || k === 'file') && changed && !source ? (
                <TextPreview
                    key={file.ID}
                    file={file}
                    locked={locked}
                    changed={changed}
                    measure={measure}
                    unknownFallback={k === 'file' ? unsupported : undefined}
                />
            ) : k === 'text' && !file.Size ? (
                <p className="muted">This file is empty.</p>
            ) : k === 'text' ? (
                <pre tabIndex={0}>
                    {text}
                    {file.Size > 262144 ? '\n… Preview limited to 256 KB' : ''}
                </pre>
            ) : (
                unsupported
            )}
        </div>
    );
}
