import { useBand, focusRow, useFolderWatch } from './Listing';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type RefObject } from 'react';
import {
    ArrowLeftRight,
    ArrowUp,
    ArrowDown,
    ChevronLeft,
    Copy,
    Scissors,
    ClipboardPaste,
    Download,
    Ellipsis,
    FilePlus2,
    FolderPlus,
    Search,
    X,
} from 'lucide-react';
import {
    api,
    compactPage,
    parentPath,
    join,
    params,
    message,
    type Item,
    type Page,
    type Profile,
    type Volume,
} from './api';
import { Icon, Button, Select, LoadError, MoreFiles } from './controls';
import { FileMenu, type useFileMenu, type FileAction } from './FileMenu';
import { FoldingBar, usePresence } from './Reveal';
import { apple } from './Shortcuts';
import { createPlaylist } from './Media';
import {
    NameEditor,
    type Edit,
    FileCells,
    FileRows,
    useSortedListing,
    SelectionBar,
    SelectionCount,
    useListingHints,
    navigateFiles,
    useStackedGridRow,
} from './FileViews';
import { sortFields, useBrowsing } from './Browsing';
import { FileSelect } from './FileSelect';
import { ViewSwitch } from './FileToolbar';
import { PathEditor, SelectResults } from './FolderTools';
import { pasteProblem, type useFileClipboard } from './FileClipboard';
import { useLinkStatus, LinkStatus, type LinkAccess } from './Links';
import { filterParams, filterSummary, type Filters } from './Search';
import './split.css';

const empty: Item[] = [];
export type PaneSnapshot = {
    top: number;
    pages: number;
    selected: Item[];
    focused?: string;
};
export type PaneLocation = { id: string; path: string; q?: string; filters?: Filters; resume?: PaneSnapshot };

// A refresh may need several pages to restore the scroll position.
// Keep the raw order for selection checks, then merge any renamed IDs.
export async function readPages(
    query: Record<string, string>,
    after: string,
    pages: number,
    signal: AbortSignal,
    firstPage?: (page: Page) => void,
) {
    let cursor = after;
    const rows: Item[] = [];
    for (let n = 1; n <= pages; n++) {
        const paramsForPage: Record<string, string> = { ...query, cursor };
        // The primary pane watches the first page only. The second pane
        // keeps the revision returned with its final page.
        if (firstPage && (after || n > 1)) paramsForPage.watch = '0';
        const page = await api<Page>('/files' + params(paramsForPage), undefined, 'GET', signal);
        if (signal.aborted) return;
        if (!after && n === 1) firstPage?.(page);
        if (cursor && cursor === page.cursor) throw Error('The folder changed. Refresh to load more.');
        rows.push(...compactPage(page.items));
        cursor = page.cursor;
        if (!cursor || n === pages) return { page, rows, count: n };
    }
}

export function itemIDs(items: Item[]) {
    const ids = new Set<string>();
    for (const item of items) ids.add(item.ID);
    return ids;
}

export function toggleLoaded(items: Item[], selected: Item[], allLoaded: boolean) {
    if (!selected.length) return items.slice();
    const loaded = itemIDs(items);
    const offPage = selected.filter((item) => !loaded.has(item.ID));
    return allLoaded ? offPage : offPage.concat(items);
}

export function commonRights(items: Item[], rights: number, initial = rights) {
    return items.reduce((mask, item) => mask & (item.Rights ?? rights), initial);
}

// A rename can move an already displayed ID past the page cursor.
// Prefer its latest name and position, keeping a single selectable row.
export function mergePages(previous: Item[], incoming: Item[]) {
    const rows = new Map<string, Item>();
    for (const file of previous) rows.set(file.ID, file);
    for (const file of incoming) {
        rows.delete(file.ID);
        rows.set(file.ID, file);
    }
    return [...rows.values()];
}

// Swaps and resorting may move selected rows off the visible pages. Keep only
// the requested IDs, and use fresh metadata and rights before enabling actions.
export async function reconcileSelection(
    chosen: Item[],
    rows: Item[],
    cursor: string,
    query: Record<string, string>,
    signal?: AbortSignal,
) {
    if (!chosen.length) return [];
    const wanted = new Map<string, string>();
    for (const item of chosen) wanted.set(item.ID, item.Path);
    const valid = new Map<string, Item>();
    function collect(items: Item[]) {
        for (const f of items) if (wanted.get(f.ID) === f.Path) valid.set(f.ID, f);
    }
    collect(rows);
    while (cursor && valid.size < wanted.size) {
        const page = await api<Page>('/files' + params({ ...query, cursor }), undefined, 'GET', signal);
        if (signal?.aborted) return [];
        collect(page.items);
        if (cursor === page.cursor) throw new Error('The folder changed. Refresh to check the selection.');
        cursor = page.cursor;
    }
    return chosen.flatMap((f) => valid.get(f.ID) ?? []);
}
type Clipboard = ReturnType<typeof useFileClipboard>;

export type PaneActions = {
    volume: Volume;
    selected: Item[];
    selectionRights: number;
    write: boolean;
    canRead: boolean;
    offPage: boolean;
    searching: boolean;
    enter: (item: Item) => void;
    previewFile: (item: Item) => void;
    hold: (op: 'copy' | 'move') => void;
    beginEdit: (edit: Edit) => void;
    access?: LinkAccess;
    details: () => void;
    second?: { path: string; locate: (item: Item) => void };
};

export type PaneDetails = Pick<
    PaneActions,
    'selected' | 'volume' | 'access' | 'canRead' | 'selectionRights' | 'searching'
> & { path: string };

export function SecondPane({
    presence,
    pauseShareStatus,
    pendingEdits,
    inspect,
    fileMenu,
    actionsFor,
    submitEdit,
    batchRename,
    remove,
    setWritable,
    recordVisit,
    profile,
    volume,
    location,
    change,
    swap,
    close,
    version,
    hidden,
    stacked,
    clipboard,
    drag,
    drop,
    paste,
    pasteDevice,
    preview,
    download,
    error,
}: {
    presence: ReturnType<typeof usePresence>['props'];
    pauseShareStatus: boolean;
    pendingEdits: RefObject<Promise<boolean>>;
    inspect: (details: PaneDetails, origin: HTMLElement) => void;
    fileMenu: ReturnType<typeof useFileMenu>;
    actionsFor: (pane: PaneActions) => FileAction[];
    submitEdit: (draft: Edit, name: string) => Promise<void>;
    batchRename: (items: Item[]) => void;
    remove: (items: Item[]) => void;
    setWritable: (allowed: boolean) => void;
    recordVisit: (id: string) => void;
    profile: Profile;
    volume: Volume;
    location: PaneLocation;
    change: (next: PaneLocation) => void;
    swap: (snapshot: PaneSnapshot) => void;
    close: () => void;
    version: number;
    hidden: boolean;
    stacked: boolean;
    clipboard: Pick<Clipboard, 'copy' | 'clip'> & {
        destination?: string;
        jump: () => void;
        pasting: boolean;
    };
    drag: RefObject<{ volume: string; paths: string[] } | null>;
    drop: (e: DragEvent, to: string, volume: Volume) => void;
    paste: () => void;
    pasteDevice: () => void;
    preview: (item: Item, origin: HTMLElement) => void;
    download: (items: Item[]) => void;
    error: (e: unknown) => void;
}) {
    const { id, path, q = '', filters } = location;
    const [term, search] = useState(q);
    const [searching, toggleSearch] = useState(!!q || !!filters);
    const [page, show] = useState<Page>();
    const [failure, warn] = useState('');
    const [loading, busy] = useState(true);
    const [chosen, setChosen] = useState<Item[]>([]);
    const [editing, edit] = useState<Edit>();
    const { menu, trigger, context, close: closeMenu } = fileMenu;
    const popup = usePresence(menu);
    function select(items: Item[]) {
        edit(undefined);
        setChosen(items);
    }
    const [hover, over] = useState<{ path: string; action: string }>();
    const dropTarget = usePresence(hover);
    const field = useRef<HTMLInputElement>(null);
    const focused = useRef<string | undefined>(undefined);
    const feedback = useRef<HTMLDivElement>(null);
    const listing = useRef<HTMLDivElement>(null);
    const request = useRef<AbortController | null>(null);
    const anchor = useRef(0);
    const rights = (page?.rights ?? volume.Rights) & volume.Rights;
    const writable = !!page && !!(rights & 4);
    useLayoutEffect(() => {
        setWritable(writable);
        return () => setWritable(false);
    }, [setWritable, writable]);
    const browsing = useBrowsing(
        profile.user.ID,
        id,
        volume.Browsing ?? profile.browsing,
        !!(rights & 2),
        path,
    );
    const { grid, sort, desc, columns, density } = browsing;
    const query = useMemo(
        () => ({
            ...filterParams(filters),
            watch: !q && !filters ? '1' : '0',
            hidden: hidden && !volume.HiddenLocked ? '1' : '0',
            volume: id,
            path,
            q,
            sort,
            desc: desc ? '1' : '0',
            hideRaw: browsing.hideRaw ? '1' : '0',
            ...(browsing.summary && !q && !filters && { defaults: '1' }),
        }),
        [id, path, q, filters, sort, desc, browsing.hideRaw, browsing.summary, hidden, volume.HiddenLocked],
    );
    const items = page?.items ?? empty;
    useStackedGridRow(listing, stacked && grid, items);
    const access = useLinkStatus(id, items, path, pauseShareStatus);
    const hints = useListingHints(items);
    const selected = useMemo(() => itemIDs(chosen), [chosen]);
    const mask = useMemo(() => commonRights(chosen, rights), [chosen, rights]);
    const read = !!(mask & 2),
        move = (mask & 36) === 36;
    const { clip, copy } = clipboard;
    const [held, rememberClip] = useState<Clipboard['clip']>();
    const local = stacked && clip && clip === held;
    useLayoutEffect(() => {
        // Copy and Cut insert a destination above both panes. Keep their feedback in reach.
        const status = feedback.current;
        if (!local || !status) return;
        const reveal = () => status.scrollIntoView({ block: 'nearest' });
        reveal();
        const bar = status.closest('.body')?.querySelector('.folding-bar:has(.clipboard)');
        if (!bar) return;
        const observer = new ResizeObserver(reveal);
        observer.observe(bar);
        return () => observer.disconnect();
    }, [local, clip]);
    const need = clip?.op === 'copy' ? 2 : clip?.volume === id ? 36 : 46;
    const allowPaste =
        clip &&
        rights & 4 &&
        (clip.rights & need) === need &&
        (clip.volume !== id || !pasteProblem(clip.paths, path));
    const defaults = !q && !filters ? browsing.summary : '';
    const summary = filters ? filterSummary(filters) : defaults ? 'Folder filters · ' + defaults : '';
    const [pages, remember] = useState(1);
    const positions = useRef(new Map<string, { top: number; pages: number }>());
    const scope = JSON.stringify(query);
    useBand(listing, { items, selected: chosen, select, scope, disabled: !!editing });
    useFolderWatch(listing, {
        volume: id,
        path,
        sort,
        revision: page?.revision,
        items,
        paused: !!(loading || editing || failure || q || filters || menu),
        refresh: () => {
            if (!request.current) void load('', pages, chosen);
        },
    });
    const restore = useRef<number | undefined>(undefined);
    const previous = useRef('');
    const consumed = useRef<PaneSnapshot | undefined>(undefined);
    const restoreFocus = useRef(false);
    async function load(after = '', n = 1, retain: Item[] = []) {
        if (after && request.current) return;
        request.current?.abort();
        const c = new AbortController();
        request.current = c;
        busy(true);
        warn('');
        try {
            const result = await readPages(query, after, n, c.signal);
            if (!result || c.signal.aborted) return;
            const { page, rows, count } = result;
            if (!after && retain.length) {
                const verified = await reconcileSelection(retain, rows, page.cursor, query, c.signal);
                if (c.signal.aborted) return;
                select(verified);
            }
            show({ ...page, items: after || count > 1 ? mergePages(after ? items : [], rows) : rows });
            remember(after ? pages + 1 : count);
        } catch (e) {
            if (!c.signal.aborted) warn(message(e));
        } finally {
            if (!c.signal.aborted) {
                request.current = null;
                busy(false);
            }
        }
    }
    useLayoutEffect(() => {
        const root = listing.current;
        const key = JSON.stringify([id, path, q, filters, defaults, query.hidden, query.hideRaw]);
        const same = key === previous.current;
        previous.current = key;
        const resume = location.resume !== consumed.current ? location.resume : undefined;
        consumed.current = location.resume;
        const old = resume ?? positions.current.get(scope);
        restore.current = old?.top ?? 0;
        const active = root?.contains(document.activeElement);
        if (resume || !same) focused.current = resume?.focused;
        restoreFocus.current = !!active;
        if (active) root?.focus({ preventScroll: true });
        closeMenu();
        show(undefined);
        select([]);
        anchor.current = 0;
        void load('', old?.pages ?? (same ? pages : 1), resume?.selected ?? (same ? chosen : []));
        return () => {
            request.current?.abort();
            const map = positions.current;
            if (map.size > 60) map.delete(map.keys().next().value!);
            if (root) map.set(scope, { top: root.scrollTop, pages: Number(root.dataset.pages) || 1 });
        };
    }, [scope, volume.RulesRevision, version, location.resume]);
    useLayoutEffect(() => {
        if (!page || restore.current === undefined || !listing.current) return;
        const el = listing.current;
        el.scrollTop = restore.current;
        restore.current = undefined;
        if (
            restoreFocus.current &&
            (document.activeElement === el || document.activeElement === document.body)
        ) {
            const i = page.items.findIndex((item) => item.ID === focused.current);
            if (i < 0) el.focus({ preventScroll: true });
            else focusRow(el, i, '.filename', true);
        }
    }, [page]);
    const { displayed, windowed, captureOrder } = useSortedListing(
        listing,
        grid,
        JSON.stringify([id, path, q, filters, defaults, query.hidden, query.hideRaw, volume.RulesRevision]),
        items,
        page?.total ?? 0,
        loading,
    );
    function changeSort(field: string, descending: boolean) {
        captureOrder();
        browsing.save({ sort: field, desc: descending });
    }
    useEffect(() => {
        search(q);
        toggleSearch(!!q || !!filters);
    }, [id, path, q, filters]);
    useEffect(() => {
        if (presence.inert || term.trim() === q) return;
        const t = setTimeout(() => change({ ...location, q: term.trim() }), 250);
        return () => clearTimeout(t);
    }, [term, q, id, path, filters, presence.inert]);
    useEffect(() => {
        if (!q && !filters && page?.folderID) recordVisit(page.folderID);
    }, [page?.folderID, q, filters, recordVisit]);
    function go(path: string) {
        listing.current?.focus({ preventScroll: true });
        change({ id, path });
    }
    function up() {
        go(parentPath(path));
    }
    function hold(op: 'copy' | 'move') {
        if (chosen.length > 5000) return error('Choose up to 5,000 items.');
        const next = {
            op,
            volume: id,
            paths: chosen.map((it) => it.Path),
            rights: mask,
            source: join(volume.Name, path),
            directory: chosen.length === 1 && chosen[0].Dir,
        };
        rememberClip(next);
        copy(next);
    }
    function targetForMenu(f: Item) {
        if (selected.has(f.ID)) return;
        select([f]);
        if (chosen.length) return () => select(chosen);
    }
    function beginEdit(draft: Edit) {
        if (draft.op !== 'rename') select([]);
        edit(draft);
    }
    function cancelEdit() {
        edit(undefined);
        requestAnimationFrame(() => {
            const root = listing.current;
            (root?.querySelector<HTMLElement>('.chosen .filename') ?? root)?.focus({ preventScroll: true });
        });
    }
    function editor(draft: Edit) {
        return (
            <NameEditor
                secondary
                key={draft.op === 'rename' ? draft.item.ID : draft.op}
                edit={draft}
                captureSort={sort === 'captured'}
                destination={draft.op === 'rename' ? undefined : join(volume.Name, path)}
                cancel={cancelEdit}
                submit={async (name) => {
                    if (draft.op === 'playlist') createPlaylist(name, draft.tracks, path, id);
                    else await submitEdit(draft, name);
                    cancelEdit();
                }}
            />
        );
    }
    function mark(f: Item, i: number, shift: boolean) {
        if (shift) {
            select(items.slice(Math.min(i, anchor.current), Math.max(i, anchor.current) + 1));
            return;
        }
        anchor.current = i;
        select(selected.has(f.ID) ? chosen.filter((x) => x.ID !== f.ID) : [...chosen, f]);
    }
    const selectionName =
        chosen.length > 1
            ? chosen.length + ' selected items'
            : q || filters
              ? chosen[0]?.Path
              : chosen[0]?.Name;
    function detailsFor(selected: Item[], origin: HTMLElement) {
        const selectionRights = commonRights(selected, rights);
        inspect(
            {
                volume,
                path,
                selected,
                selectionRights,
                canRead: !!(selectionRights & 2),
                searching: !!(q || filters),
                access: selected.length === 1 ? access[selected[0].Path] : undefined,
            },
            origin,
        );
    }
    function menuActions(): FileAction[] {
        if (popup.value?.type === 'new')
            return [
                ['New folder', FolderPlus, () => beginEdit({ op: 'mkdir' }), writable],
                ['New file', FilePlus2, () => beginEdit({ op: 'create' }), writable],
                ['Paste here', ClipboardPaste, paste, !!allowPaste],
                ['Paste from clipboard', ClipboardPaste, pasteDevice, writable],
            ];
        if (!chosen.length) return [];
        const origin = listing.current?.querySelector<HTMLElement>('.chosen .filename') ?? listing.current!;
        const previewFile = (f: Item) => preview(f, origin);
        return actionsFor({
            volume,
            selected: chosen,
            selectionRights: mask,
            write: writable,
            canRead: read,
            offPage: !items.some((item) => item.ID === chosen[0].ID),
            searching: !!(q || filters),
            hold,
            beginEdit,
            enter: (f) => (f.Dir ? go(f.Path) : previewFile(f)),
            previewFile,
            access: access[chosen[0].Path],
            details: () => detailsFor(chosen, origin),
            second: {
                path,
                locate: (item) => {
                    listing.current?.focus({ preventScroll: true });
                    change({
                        id,
                        path: parentPath(item.Path),
                        resume: { selected: [item], focused: item.ID, pages: 1, top: 0 },
                    });
                },
            },
        });
    }
    return (
        <section
            {...presence}
            className="file-area second-pane"
            aria-label="Second pane"
            data-search={q || filters ? '' : undefined}
            onPointerDown={(e) => {
                if (e.target === listing.current) listing.current.focus({ preventScroll: true });
            }}
            data-no-date={!(columns & 1) || undefined}
            data-no-size={!(columns & 2) || undefined}
            data-no-type={!(columns & 4) || undefined}
            style={
                grid && density !== 100 ? ({ '--density': density / 100 } as React.CSSProperties) : undefined
            }
            onKeyDown={(e) => {
                if (menu || e.nativeEvent.isComposing || (e.target as Element).closest('.file-select'))
                    return;
                if (editing) {
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                    }
                    return;
                }
                if (e.defaultPrevented || (e.target as Element).closest('select,input:not([type=checkbox])'))
                    return;
                const key = e.key.toLowerCase();
                const mod = e.metaKey || e.ctrlKey;
                if (key === 'f2' || key === 'delete' || (apple && e.metaKey && key === 'backspace')) {
                    const focusedItem =
                        (e.target as Element).closest('.entry') &&
                        items.find((f) => f.ID === focused.current);
                    const targets = chosen.length ? chosen : focusedItem ? [focusedItem] : [];
                    if (!targets.length) return;
                    const allowed = commonRights(targets, rights);
                    if (key === 'f2') {
                        if (!writable || (allowed & 36) !== 36 || targets.length > 5000) return;
                        if (targets.length === 1 && !items.some((f) => f.ID === targets[0].ID)) return;
                        if (!chosen.length) select(targets);
                        if (targets.length > 1) batchRename(targets);
                        else beginEdit({ op: 'rename', item: targets[0] });
                    } else if (allowed & 8) {
                        if (!chosen.length) select(targets);
                        remove(targets);
                    }
                } else if (mod && key === 'n' && e.shiftKey && writable) beginEdit({ op: 'mkdir' });
                else if ((!mod && key === '/') || (mod && key === 'k')) {
                    toggleSearch(true);
                    field.current?.focus();
                    field.current?.select();
                } else if (mod) {
                    if (key === 'a') {
                        select(
                            toggleLoaded(
                                items,
                                chosen,
                                items.every((item) => selected.has(item.ID)),
                            ),
                        );
                    } else if (key === 'v' && allowPaste) paste();
                    else if (key === 'c' && read && chosen.length) hold('copy');
                    else if (key === 'x' && move && chosen.length) hold('move');
                    else return;
                } else if (key === 'escape' && chosen.length) select([]);
                else if (key === 'escape' && searching) {
                    search('');
                    toggleSearch(false);
                    go(path);
                } else if (key === 'backspace' && path) up();
                else return;
                e.preventDefault();
            }}
        >
            <div className="other-toolbar">
                <Select
                    aria-label="Second drive"
                    value={id}
                    onChange={(e) => change({ id: e.target.value, path: '' })}
                >
                    {(profile.volumes ?? [])
                        .filter((v) => v.Rights & 1)
                        .map((v) => (
                            <option key={v.ID} value={v.ID}>
                                {v.Name}
                            </option>
                        ))}
                </Select>
                <Icon
                    label="Search second pane"
                    icon={Search}
                    aria-pressed={searching}
                    active={searching}
                    onClick={() => {
                        if (searching) {
                            search('');
                            go(path);
                        }
                        toggleSearch(!searching);
                    }}
                />
                <Icon
                    label="Swap panes"
                    icon={ArrowLeftRight}
                    onClick={() =>
                        swap({
                            selected: chosen,
                            pages,
                            top: listing.current?.scrollTop ?? 0,
                            focused: focused.current ?? chosen[0]?.ID,
                        })
                    }
                />
                <Icon label="Close second pane" icon={X} onClick={close} />
            </div>
            <div className="other-path">
                {!!path && <Icon label="Up in second pane" icon={ChevronLeft} onClick={up} />}
                <strong className="truncate" title={join(volume.Name, path)}>
                    {path || 'Drive root'}
                </strong>
                <LinkStatus access={access[path]} />
                <PathEditor
                    key={id + path}
                    volume={id}
                    name={volume.Name}
                    path={path}
                    open={go}
                    hidden={hidden && !volume.HiddenLocked}
                    secondary
                />
                <FileSelect
                    key={scope}
                    secondary
                    read={!!(rights & 2)}
                    total={page?.total ?? 0}
                    query={query}
                    searching={!!q || !!filters}
                    disabled={loading || !!failure || !!editing || !page}
                    pending={pendingEdits}
                    replacing={!!chosen.length}
                    select={select}
                />
                <ViewSwitch grid={grid} view={(grid) => browsing.save({ grid })} />
            </div>
            <FoldingBar>
                {searching && (
                    <div className="other-query">
                        <input
                            ref={field}
                            type="search"
                            aria-label="Search files in second pane"
                            placeholder="Search in this folder"
                            autoFocus
                            value={term}
                            onChange={(e) => search(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    if (chosen.length) return select([]);
                                    search('');
                                    go(path);
                                    toggleSearch(false);
                                }
                            }}
                        />
                    </div>
                )}
            </FoldingBar>
            <FoldingBar>
                {summary && (
                    <div className="other-filters">
                        <span title={summary}>{summary}</span>
                        <Icon
                            icon={X}
                            label={filters ? 'Clear second pane filters' : 'Clear second folder filters'}
                            onClick={() =>
                                filters ? change({ id, path, q }) : browsing.save({ skipFilters: true })
                            }
                        />
                    </div>
                )}
            </FoldingBar>
            <div className="other-sort">
                <Select
                    aria-label="Sort second pane"
                    value={sort}
                    onChange={(e) => changeSort(e.target.value, false)}
                >
                    {Object.entries(sortFields)
                        .filter(([k]) => k !== 'captured' || rights & 2)
                        .map(([k, v]) => (
                            <option key={k} value={k}>
                                {v}
                            </option>
                        ))}
                </Select>
                <Icon
                    label={desc ? 'Sort ascending' : 'Sort descending'}
                    icon={desc ? ArrowDown : ArrowUp}
                    onClick={() => changeSort(sort, !desc)}
                />
                {allowPaste ? (
                    <Button
                        compact
                        tone="secondary"
                        title={'Paste into ' + join(volume.Name, path)}
                        onClick={paste}
                    >
                        <ClipboardPaste />
                        <span className="truncate">Paste into {path.split('/').at(-1) || volume.Name}</span>
                    </Button>
                ) : (
                    page && (
                        <small className="muted">
                            {page.total} {page.total === 1 ? 'item' : 'items'}
                        </small>
                    )
                )}
            </div>
            <div
                ref={listing}
                data-loaded={displayed.length}
                inert={displayed !== items}
                data-windowed={windowed || undefined}
                role="region"
                aria-label="Second folder"
                tabIndex={0}
                aria-busy={loading}
                data-pages={pages}
                onKeyDown={editing ? undefined : navigateFiles}
                onContextMenu={(e) => {
                    if (!writable) return;
                    e.preventDefault();
                    context('new', e);
                }}
                onClick={(e) => {
                    if (e.target === e.currentTarget) select([]);
                }}
                className={
                    'listing ' + (grid ? 'grid-view' : 'list-view') + (hover?.path === path ? ' drag' : '')
                }
                onDragOver={(e) => {
                    e.preventDefault();
                    const target =
                        (e.target as Element).closest<HTMLElement>('[data-destination]')?.dataset
                            .destination ?? path;
                    const action = drag.current ? (e.altKey ? 'Copy' : 'Move') : 'Upload';
                    e.dataTransfer.dropEffect = action === 'Move' ? 'move' : 'copy';
                    if (hover?.path !== target || hover.action !== action) over({ path: target, action });
                }}
                onDragLeave={(e) => {
                    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
                        over(undefined);
                }}
                onDrop={(e) => {
                    over(undefined);
                    drop(
                        e,
                        (e.target as Element).closest<HTMLElement>('[data-destination]')?.dataset
                            .destination ?? path,
                        { ...volume, Rights: rights },
                    );
                }}
            >
                {editing && editing.op !== 'rename' && editor(editing)}
                <FileRows
                    root={listing}
                    items={displayed}
                    hidden={false}
                    windowed={windowed}
                    freeze={!!editing}
                >
                    {(f, i) => {
                        if (editing?.op === 'rename' && editing.item.ID === f.ID) return editor(editing);
                        const picked = selected.has(f.ID);
                        return (
                            <div
                                key={f.ID}
                                data-file-index={i}
                                className={'row entry ' + (picked ? 'chosen' : '')}
                                data-destination={f.Dir ? f.Path : undefined}
                                data-drop={hover?.path === f.Path || undefined}
                                onFocus={() => {
                                    focused.current = f.ID;
                                }}
                                draggable={!!((picked ? mask : (f.Rights ?? rights)) & (2 | 32))}
                                onDragStart={(e) => {
                                    drag.current = {
                                        volume: id,
                                        paths: picked ? chosen.map((x) => x.Path) : [f.Path],
                                    };
                                    e.dataTransfer.setData('application/x-lunaris', 'selection');
                                    if (!picked) select([f]);
                                }}
                                onDragEnd={() => {
                                    drag.current = null;
                                    over(undefined);
                                }}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    context('item', e, targetForMenu(f));
                                }}
                                onClick={(e) => {
                                    const target = (e.target as Element).closest<HTMLElement>('.filename');
                                    if (!target || e.shiftKey || e.metaKey || e.ctrlKey)
                                        return mark(f, i, e.shiftKey);
                                    if (f.Dir) go(f.Path);
                                    else if ((f.Rights ?? rights) & 2) preview(f, target);
                                    else {
                                        select([f]);
                                        detailsFor([f], target);
                                    }
                                }}
                            >
                                <input
                                    type="checkbox"
                                    checked={picked}
                                    aria-label={'Select ' + f.Path}
                                    onChange={() => {}}
                                />
                                <FileCells
                                    item={f}
                                    read={!!((f.Rights ?? rights) & 2)}
                                    grid={grid}
                                    hint={hints.get(f.Name)}
                                    search={!!q || !!filters}
                                    captureSort={sort === 'captured'}
                                    access={access[f.Path]}
                                />
                                <button
                                    className="more"
                                    aria-label={
                                        'Actions for ' +
                                        (picked && chosen.length > 1
                                            ? selectionName
                                            : q || filters
                                              ? f.Path
                                              : f.Name)
                                    }
                                    {...trigger('item', f.ID, () => targetForMenu(f))}
                                >
                                    <Ellipsis />
                                </button>
                            </div>
                        );
                    }}
                </FileRows>
                {failure ? (
                    <LoadError retry={() => (page?.cursor ? load(page.cursor) : load('', pages))}>
                        {failure}
                    </LoadError>
                ) : page?.cursor ? (
                    <MoreFiles cursor={page.cursor} loading={loading} load={load} />
                ) : (
                    !displayed.length && (
                        <div className="empty" role="status">
                            {loading
                                ? 'Loading…'
                                : q || filters || defaults
                                  ? 'No matching files'
                                  : 'Empty folder'}
                        </div>
                    )
                )}
            </div>
            {dropTarget.value && (
                <div {...dropTarget.props} className="dropping" role="status">
                    {dropTarget.value.action} to {join(volume.Name, dropTarget.value.path)}
                </div>
            )}
            {popup.value && (
                <FileMenu
                    key={popup.value.type}
                    menu={popup.value}
                    {...popup.props}
                    heading={popup.value.type === 'item' ? selectionName : 'In ' + join(volume.Name, path)}
                    options={menuActions()}
                    expandLinks={!stacked}
                    close={closeMenu}
                />
            )}
            <SelectionBar
                className="other-actions selection floating"
                role="group"
                aria-label="Second pane selection"
            >
                {chosen.length > 0 && !editing && (
                    <>
                        <Icon
                            icon={X}
                            label="Clear second selection"
                            onClick={() => {
                                listing.current?.focus();
                                select([]);
                            }}
                        />
                        <SelectionCount count={chosen.length} />
                        {read && <Icon icon={Download} label="Download" onClick={() => download(chosen)} />}
                        {read && <Icon icon={Copy} label="Copy" onClick={() => hold('copy')} />}
                        {move && <Icon icon={Scissors} label="Cut" onClick={() => hold('move')} />}
                        <Icon icon={Ellipsis} label="More actions" {...trigger('item', 'selection')} />
                        {local && (
                            <div className="pane-clipboard" ref={feedback}>
                                <span role="status">
                                    <bdi className="truncate">
                                        {clip.paths.length === 1
                                            ? clip.paths[0].split('/').pop()
                                            : clip.paths.length + ' items'}
                                    </bdi>
                                    {clip.op === 'copy' ? ' ready to copy' : ' ready to move'}
                                </span>
                                <Button
                                    tone="quiet"
                                    compact
                                    disabled={clipboard.pasting}
                                    onClick={() => {
                                        listing.current?.focus({ preventScroll: true });
                                        copy();
                                    }}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    tone="secondary"
                                    compact
                                    onClick={clipboard.jump}
                                    title={clipboard.destination}
                                >
                                    <ArrowUp />
                                    <span className="truncate">
                                        {clipboard.destination
                                            ? 'Go to ' + clipboard.destination.split('/').pop()
                                            : 'Choose destination'}
                                    </span>
                                </Button>
                            </div>
                        )}
                        {page?.cursor && chosen.length < page.total && !loading && (
                            <SelectResults
                                key={scope + version + chosen.length}
                                query={query}
                                total={page.total}
                                select={select}
                                error={error}
                            />
                        )}
                    </>
                )}
            </SelectionBar>
        </section>
    );
}
