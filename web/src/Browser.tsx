import { useSidebarTooltip } from './SidebarTooltip';
import { StorageUsage, useStorageUsage } from './Storage';
import { Reveal, usePresence } from './Reveal';
import { ResizablePanel } from './ResizablePanel';
import { Brand } from './Branding';
import { Button, Icon, ActionLink, NoticeIcon, type NoticeStatus } from './controls';
import {
    useState,
    useEffect,
    useMemo,
    addTransitionType,
    startTransition,
    useLayoutEffect,
    useRef,
    useCallback,
    type DragEvent,
    type ReactNode,
} from 'react';
import {
    CircleAlert,
    LogOut,
    Link2,
    Globe,
    Share2,
    FileArchive,
    FileDown,
    ArrowUpDown,
    Keyboard,
    ArrowUp,
    ArrowDown,
    ChevronRight,
    ArrowLeft,
    Search,
    Folder,
    FolderPlus,
    FilePlus2,
    FolderUp,
    FileUp,
    Download,
    Copy,
    Scissors,
    Pencil,
    Trash2,
    Info,
    Ellipsis,
    HardDrive,
    Lock,
    X,
    ClipboardPaste,
    FolderOpen,
    PanelLeft,
    PanelLeftClose,
    PanelLeftOpen,
    CloudUpload,
} from 'lucide-react';
import {
    api,
    ApiError,
    bytes,
    join,
    message,
    params,
    type Item,
    type Page,
    type Profile,
    type Volume,
} from './api';
import { engine, dropEntries, downloadSource, canPause } from './engine';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import { FileToolbar } from './FileToolbar';
import {
    useWorkspace,
    SettingsLinks,
    personal,
    leaveAfterLogout,
    hasUnsavedChanges,
    confirmDiscard,
    useLeaveWarning,
} from './navigation';
import { AccountMenu, PersonalSettings, UploadPolicy } from './Account';
import { Admin } from './Panels';
import { Transfers, TransferIndicator, useUploadHistory } from './Transfers';
import { ShareDialog, CopyDialog, useLinkStatus, LinkStatus } from './Links';
import { Confirmation } from './Confirmation';
import { navigateFiles, FileCells, Inspector, Viewer, NameEditor, type Edit } from './FileViews';
import { apple, shortcuts } from './Shortcuts';
import { createPortal } from 'react-dom';

// Match the drawer layout in style.css, including phones rotated to landscape.
const drawerQuery = '(max-width: 800px), (pointer: coarse) and (max-height: 480px)';

type Toast = {
    status: NoticeStatus;
    title: ReactNode;
    detail?: string;
    action?: { transfer: number } | { target: string; volume: string };
};

type TreeProps = {
    path: string;
    volume: string;
    open: (p: string) => void;
    current: string;
    currentHasSubfolders: boolean;
    listingFailed: boolean;
    visible: boolean;
    version: number;
    drop: (e: DragEvent, p: string) => void;
};
function Tree(props: TreeProps) {
    const { path, volume, current, open, version, drop } = props;
    const [items, set] = useState<Pick<Item, 'Path' | 'Name' | 'HasSubfolders'>[]>([]),
        [cursor, more] = useState(''),
        [expanded, toggle] = useState<string[]>([]);
    const [failed, setFailed] = useState<string>();
    const request = useRef<AbortController | null>(null);
    const selected = useRef<HTMLDivElement>(null);
    function load(after = '') {
        request.current?.abort();
        setFailed(undefined);
        const controller = new AbortController();
        request.current = controller;
        api<Page>(
            '/files' + params({ volume, path, dirs: '1', cursor: after }),
            undefined,
            'GET',
            controller.signal,
        )
            .then((p) => {
                if (controller.signal.aborted) return;
                set((old) => (after ? [...old, ...p.items] : p.items));
                more(p.cursor);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(after);
            });
    }
    useEffect(() => {
        load();
        return () => request.current?.abort();
    }, [path, volume, version]);

    // Follow just this level of the path. A manual collapse lasts until navigation.
    const prefix = path ? path + '/' : '';
    const name = current.startsWith(prefix) ? current.slice(prefix.length).split('/')[0] : '';
    const child = prefix + name;
    useEffect(() => {
        if (name) toggle((old) => (old.includes(child) ? old : [...old, child]));
    }, [current, child, name]);
    // A search result can be beyond the loaded page. Show the known branch without scanning all siblings.
    const branches =
        name && cursor && !items.some((f) => f.Path === child)
            ? [
                  ...items,
                  { Name: name, Path: child, HasSubfolders: current !== child || props.currentHasSubfolders },
              ]
            : items;
    useLayoutEffect(() => {
        if (props.visible) selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [current, props.visible, items]);
    return (
        <div className="tree">
            {!path && branches.length > 0 && <p className="nav-label">Folders</p>}
            {branches.map((f) => {
                const on = !!f.HasSubfolders && expanded.includes(f.Path);
                return (
                    <div key={f.Path}>
                        <div
                            ref={current === f.Path ? selected : undefined}
                            className={'branch ' + (current === f.Path ? 'selected' : '')}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => drop(e, f.Path)}
                        >
                            {f.HasSubfolders && (
                                <button
                                    aria-label={(on ? 'Collapse ' : 'Expand ') + f.Name}
                                    aria-expanded={on}
                                    onClick={() =>
                                        toggle(
                                            on ? expanded.filter((x) => x !== f.Path) : [...expanded, f.Path],
                                        )
                                    }
                                >
                                    <ChevronRight />
                                </button>
                            )}
                            <button
                                aria-current={current === f.Path ? 'location' : undefined}
                                title={f.Name}
                                onClick={() => open(f.Path)}
                            >
                                <Folder />
                                <span className="truncate">{f.Name}</span>
                            </button>
                        </div>
                        {f.HasSubfolders && (
                            <Reveal open={on} className="subtree">
                                <Tree {...props} path={f.Path} />
                            </Reveal>
                        )}
                    </div>
                );
            })}
            {failed !== undefined
                ? !(path === current && props.listingFailed) && (
                      <Button tone="quiet" compact onClick={() => load(failed)}>
                          Retry folders
                      </Button>
                  )
                : cursor && <button onClick={() => load(cursor)}>More folders</button>}
        </div>
    );
}
function DeleteTargets({ items, volume }: { items: Item[]; volume: string }) {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
        const parent = item.Path.split('/').slice(0, -1).join('/');
        if (!groups.has(parent)) groups.set(parent, []);
        groups.get(parent)!.push(item);
    }
    return (
        <>
            Permanently delete these items?
            <div className="targets" tabIndex={0} role="region" aria-label="Items to delete">
                {Array.from(groups, ([parent, rows]) => (
                    <div key={parent}>
                        <b>
                            <bdi>{parent ? join(volume, parent) : volume}</bdi>
                        </b>
                        {rows.map((f) => (
                            <div key={f.ID}>
                                <bdi>{f.Name}</bdi>
                                {f.Dir && ' and all its contents'}
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </>
    );
}

function driveCodes(drives: Volume[]) {
    const used = new Set<string>();
    const codes = new Map<string, string>();
    for (const v of [...drives].sort((a, b) => a.ID.localeCompare(b.ID))) {
        const words = v.Name.trim().split(/[\s_-]+/u);
        const chars = Array.from(v.Name.toUpperCase());
        const initials =
            words.length > 1
                ? words
                      .slice(0, 2)
                      .map((w) => Array.from(w)[0])
                      .join('')
                      .toUpperCase()
                : chars.slice(0, 2).join('');
        let code = initials;
        for (const next of [...chars.slice(2), ...v.ID.toUpperCase()]) {
            if (!used.has(code)) break;
            code = chars[0] + next;
        }
        let suffix = 2;
        while (used.has(code)) code = chars[0] + suffix++;
        used.add(code);
        codes.set(v.ID, code);
    }
    return codes;
}

export default function Browser({
    profile,
    reload,
    initialVolume,
    initialItem,
}: {
    profile: Profile;
    reload: () => void;
    initialVolume?: string;
    initialItem?: Item;
}) {
    const [signingOut, reviewSignOut] = useState(false);
    const signOut = () => reviewSignOut(true);
    const [collapsed, collapse] = useState(() => localStorage.sidebar === 'collapsed');
    const volumes = profile.volumes || [];
    const sharedDrives = volumes.filter((v) => !v.Personal);
    const codes = useMemo(() => driveCodes(sharedDrives), [profile.volumes]);
    const home = volumes.find((v) => v.Personal);
    const [vid, choose] = useState(
        () => initialVolume || localStorage.getItem('volume:' + profile.user.ID) || '',
    );
    // Respect a saved choice. Avoid opening an upload-only drive by default.
    const volume =
            volumes.find((v) => v.ID === vid) ||
            sharedDrives.find((v) => v.Rights & 1) ||
            home ||
            sharedDrives[0],
        id = volume?.ID || '',
        rights = volume?.Rights || 0;
    const list = !!(rights & 1),
        read = !!(rights & 2),
        write = !!(rights & 4),
        del = !!(rights & 8);
    const [folderLink, setFolderLink] = useState<{ volume: string; path: string; id: string }>();
    const [path, setPath] = useState(() =>
            initialItem
                ? initialItem.Dir
                    ? initialItem.Path
                    : initialItem.Path.split('/').slice(0, -1).join('/')
                : '',
        ),
        [input, search] = useState(''),
        [q, query] = useState(''),
        [sort, order] = useState('name'),
        [desc, reverse] = useState(false);
    const workspace = useWorkspace(
        profile.user.Admin,
        profile.appearance,
        volume?.Name,
        path,
        profile.appearance.ShowUploadProgress ? engine.uploadStatus() : '',
        initialItem?.Dir ? undefined : initialItem,
    );
    const { section, link, fileView, showFile, go } = workspace;
    const queue = section === 'queue';
    const settings = section && !queue ? section : undefined;
    const [transferSearch, filterTransfers] = useState('');
    const [transferFocus, focusTransfer] = useState<number>();
    const searchText = queue ? transferSearch : input;
    const searchLabel = queue ? 'Search transfers' : 'Search files';
    const scope = path.split('/').pop() || volume?.Name;
    const destination = join(volume?.Name || '', path);
    const [revealTarget, reveal] = useState<string>();
    useEffect(() => {
        if (!queue) filterTransfers('');
    }, [queue]);
    useEffect(() => {
        // A retry can fail again with the same task key.
        if (transferFocus !== undefined) focusTransfer(undefined);
    }, [transferFocus]);
    const [items, set] = useState<Item[]>([]),
        [cursor, more] = useState(''),
        [total, count] = useState(0),
        [folderWithChildren, setFolderWithChildren] = useState<string>(),
        [loading, busy] = useState(true),
        [selected, setSelected] = useState<Item[]>([]);
    const [editing, edit] = useState<Edit>(),
        [deleting, confirmDelete] = useState(false);
    function select(next: Item[]) {
        confirmDelete(false);
        edit(undefined);
        setSelected(next);
    }
    useEffect(() => {
        if (!write || (!del && editing?.op === 'rename')) edit(undefined);
        if (!del) confirmDelete(false);
    }, [write, del]);
    const [mobile, setMobile] = useState(() => matchMedia(drawerQuery).matches);
    const compact = collapsed && !mobile;
    const { hint, tooltip } = useSidebarTooltip(compact);
    const [inspect, inspectFiles] = useState(() => localStorage.inspector === 'open');
    const direct = initialVolume === id && fileView && 'preview' in fileView ? fileView.direct : undefined;
    // A linked file may be past page one. Never scan the entire folder to open it.
    const filesInView = useMemo(() => items.filter((x) => !x.Dir), [items]);
    const linked =
        direct ??
        (fileView && 'preview' in fileView
            ? selected.find((f) => f.ID === fileView.preview && !f.Dir)
            : undefined);
    const standalone = linked && !filesInView.some((f) => f.ID === linked.ID);
    const previewFiles = standalone ? [linked] : filesInView;
    const closeView = () => (direct ? go() : history.back());
    const previewIndex =
        fileView && 'preview' in fileView && read && list
            ? previewFiles.findIndex((x) => x.ID === fileView.preview)
            : -1;
    const preview = previewFiles[previewIndex];
    const detailView = !!fileView && 'details' in fileView && list;
    const inspecting = list && !section && !preview && (detailView || (!mobile && inspect));
    function details(show = true) {
        if (detailView) {
            history.back();
            return;
        }
        if (mobile) {
            if (show) {
                returnFocus.current = scroll.current?.querySelector('.chosen .filename') ?? null;
                showFile({ details: true });
            }
            return;
        }
        localStorage.inspector = show ? 'open' : 'closed';
        inspectFiles(show);
    }
    function step(direction: number) {
        const next = previewFiles[previewIndex + direction];
        if (!next) return;
        const move = () => showFile({ preview: next.ID, direct: direct ? next : undefined });
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return move();
        startTransition(() => {
            addTransitionType(direction > 0 ? 'next' : 'previous');
            move();
        });
    }
    const [grid, view] = useState(() => localStorage.view === 'grid'),
        [version, tick] = useState(0);
    const { menu, trigger, context, close: closeMenu } = useFileMenu();
    const [clip, copy] = useState<{ op: string; paths: string[]; volume: string; source: string }>(),
        [toast, say] = useState<Toast>(),
        [side, toggle] = useState(false),
        [drag, hover] = useState<string>();
    const notice = usePresence(toast);
    const noticeAction = notice.value?.action;
    const dropTarget = usePresence(drag === undefined ? '' : drag || volume?.Name);
    const popup = usePresence(menu);
    const [, render] = useState(0);
    const uploads = useUploadHistory(version, queue);
    const usage = useStorageUsage(version, profile.storageLimit, !settings);
    const storageFull = !!usage && usage.limit > 0 && usage.used >= usage.limit;
    const scopeKey = JSON.stringify([id, path, q, sort, desc, list]);
    const [loadedScope, setLoadedScope] = useState('');
    const latest = useRef(0),
        loadedPages = useRef(1);
    const files = useRef<HTMLInputElement>(null),
        folder = useRef<HTMLInputElement>(null),
        finder = useRef<HTMLInputElement>(null),
        last = useRef(0),
        scroll = useRef<HTMLDivElement>(null);
    const scrollPosition = useRef(0);
    const returnFocus = useRef<HTMLElement | null>(null);
    const [loadError, setLoadError] = useState<{ message: string; after: string }>();
    const drawerButton = useRef<HTMLButtonElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const workspacePane = useRef<HTMLElement>(null);
    const drawerOpen = useRef(false);
    useLayoutEffect(() => {
        if (side) closeButton.current?.focus();
        else if (drawerOpen.current) drawerButton.current?.focus();
        drawerOpen.current = side;
    }, [side, mobile]);
    const hidden = !!(section || preview || detailView);
    useLayoutEffect(() => {
        if (!hidden && scroll.current) scroll.current.scrollTop = scrollPosition.current;
    }, [hidden]);
    // Move focus with the active pane. Keep the initiating file focused on return.
    const mounted = useRef(false);
    const pane = preview ? '.viewer' : detailView ? '.inspector' : section ? '.admin-page' : '.listing';
    useLayoutEffect(() => {
        if (!mounted.current) {
            mounted.current = true;
            return;
        }
        const target = returnFocus.current;
        if (pane === '.listing' && target?.isConnected && scroll.current?.contains(target)) {
            target.focus({ preventScroll: true });
        } else if (pane !== '.listing' || document.activeElement === document.body) {
            workspacePane.current?.querySelector<HTMLElement>(pane)?.focus({ preventScroll: true });
        }
        if (pane === '.listing') returnFocus.current = null;
    }, [pane, section, path, id]);
    const reviewing = !!editing || deleting;
    const wasReviewing = useRef(false);
    useLayoutEffect(() => {
        const focus = document.activeElement;
        if (
            wasReviewing.current &&
            !reviewing &&
            !hidden &&
            (focus === document.body || focus === scroll.current)
        ) {
            // The landscape editor can be several rows away from the original item.
            const file = scroll.current?.querySelector<HTMLElement>('.chosen .filename');
            (file ?? scroll.current)?.focus({ preventScroll: true });
            file?.closest('.entry')?.scrollIntoView({ block: 'nearest' });
        }
        wasReviewing.current = reviewing;
    }, [reviewing, hidden]);
    const error = useCallback((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError'))
            say({ status: 'error', title: message(e) });
    }, []);
    const refreshHistory = useCallback(() => tick((n) => n + 1), []);
    const refresh = useCallback(() => {
        refreshHistory();
        select([]);
    }, []);
    const open = (p: string, next = id) => {
        if (section || fileView) go();
        else if (p !== path || next !== id || q)
            history.pushState({ folder: { volume: next, path: p } }, '', '/');
        if (next !== id) choose(next);
        search('');
        query('');
        setPath(p);
        reveal(undefined);
        select([]);
        closeMenu();
        toggle(false);
    };
    useLayoutEffect(() => {
        if (section || !id) return;
        const folder = { volume: id, path, q };
        if (fileView) {
            if (direct) history.replaceState({ folder, fileView }, '');
            return;
        }
        const href = !path
            ? '/drive/' + id
            : folderLink?.volume === id && folderLink.path === path
              ? '/item/' + folderLink.id
              : undefined;
        history.replaceState({ folder }, '', href);
    }, [id, path, section, fileView, folderLink, q]);
    useEffect(() => {
        function restore() {
            const folder = history.state?.folder;
            if (!folder || !volumes.some((v) => v.ID === folder.volume)) return;
            if (folder.volume === id && folder.path === path && (folder.q || '') === q) return;
            choose(folder.volume);
            localStorage.setItem('volume:' + profile.user.ID, folder.volume);
            setPath(folder.path);
            search(folder.q || '');
            query(folder.q || '');
            reveal(undefined);
        }
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [id, path, profile, q]);
    useEffect(() => {
        if (vid !== id) {
            choose(id);
            setPath('');
            search('');
            query('');
        }
    }, [id]);
    useEffect(() => {
        say(undefined);
        toggle(false);
        closeMenu();
        edit(undefined);
        confirmDelete(false);
        hover(undefined);
    }, [section, fileView]);
    useEffect(() => {
        const mobile = matchMedia(drawerQuery);
        const resize = () => {
            if (!mobile.matches) toggle(false);
            setMobile(mobile.matches);
        };
        mobile.addEventListener('change', resize);
        return () => mobile.removeEventListener('change', resize);
    }, []);
    const itemCount =
        !items.length && (loading || loadError)
            ? ''
            : (items.length < total ? items.length + ' of ' : '') +
              total +
              (total === 1 ? ' item' : ' items');
    const paths = useMemo(() => selected.map((x) => x.Path), [selected]),
        first = selected[0],
        parts = path ? path.split('/') : [];
    useEffect(() => {
        const onPaste = (e: ClipboardEvent) => {
            if (
                write &&
                !section &&
                !preview &&
                !detailView &&
                !editing &&
                !deleting &&
                !menu &&
                !document.querySelector('#account-menu:popover-open, dialog[open]') &&
                !(e.target instanceof HTMLInputElement) &&
                e.clipboardData?.files.length
            )
                enqueue(e.clipboardData.files);
        };
        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
    });
    const selectedSet = useMemo(() => new Set(selected.map((f) => f.ID)), [selected]);
    const visible = useMemo(() => items.filter((x) => selectedSet.has(x.ID)).length, [items, selectedSet]);
    const offPage = selected.length - visible;
    const allLoaded = items.length > 0 && visible === items.length;
    const active = engine.tasks.filter((t) => t.state !== 'Completed');
    useLeaveWarning(active.some((t) => canPause(t) || (t.state === 'Paused' && !t.id)));
    const unfinished =
        uploads.history?.filter((h) => h.state !== 'done' && !active.some((t) => t.id === h.id)).length ?? 0;
    const load = useCallback(
        async (after = '', signal?: AbortSignal) => {
            const current = ++latest.current;
            setLoadError(undefined);
            if (!id || !list) {
                set([]);
                count(0);
                busy(false);
                return;
            }
            busy(true);
            try {
                // Keep the loaded portion on a background refresh, including edits or previews past page one.
                const rows: Item[] = [];
                let cursor = after;
                const pages = after ? 1 : loadedPages.current;
                for (let n = 1; n <= pages; n++) {
                    const page = await api<Page>(
                        '/files' + params({ volume: id, path, sort, q, desc: desc ? '1' : '0', cursor }),
                        undefined,
                        'GET',
                        signal,
                    );
                    if (signal?.aborted || current !== latest.current) return;
                    if (n === 1 && !after && page.folderID)
                        setFolderLink({ volume: id, path, id: page.folderID });
                    rows.push(...page.items);
                    cursor = page.cursor;
                    if (!cursor || n === pages) {
                        loadedPages.current = after ? loadedPages.current + 1 : n;
                        set((old) => (after ? [...old, ...rows] : rows));
                        // The current folder may be outside its parent’s loaded sidebar page.
                        // Folders sort first, regardless of the selected sort direction.
                        if (!after && !q) setFolderWithChildren(rows[0]?.Dir ? path : undefined);
                        setLoadedScope(scopeKey);
                        count(page.total);
                        more(cursor);
                        break;
                    }
                }
            } catch (e) {
                if (!signal?.aborted && current === latest.current)
                    setLoadError({ message: message(e), after });
            } finally {
                if (!signal?.aborted && current === latest.current) busy(false);
            }
        },
        [id, path, sort, q, desc, version, list],
    );
    useEffect(() => {
        loadedPages.current = 1;
        setLoadedScope('');
        last.current = 0;
        count(0);
        set([]);
        more('');
        scrollPosition.current = 0;
        if (scroll.current) scroll.current.scrollTop = 0;
    }, [id, path, sort, q, desc, list]);
    useLayoutEffect(() => {
        select([]);
        if (!list) {
            search('');
            query('');
        }
    }, [id, path, q, list]);
    useEffect(() => {
        if (!selected.length || loading || loadError || loadedScope !== scopeKey) return;
        const byID = new Map(items.map((item) => [item.ID, item]));
        const listed = new Set(items.map((item) => item.Path));
        const current = selected.flatMap((old) => {
            const item = byID.get(old.ID);
            // A re-sort can push selected IDs onto the next page.
            if (!item && cursor && !listed.has(old.Path)) return [old];
            return item?.Path === old.Path ? [item] : [];
        });
        if (current.length !== selected.length) select(current);
        else setSelected(current);
    }, [items, loading, cursor, loadError, loadedScope, scopeKey]);
    // Folders sort first, so once a file is visible all subsequent pages contain only files.
    useEffect(() => {
        if (preview && !standalone && previewIndex === previewFiles.length - 1 && cursor && !loading)
            load(cursor);
    }, [preview?.ID, cursor, standalone]);
    useEffect(() => {
        const c = new AbortController();
        load('', c.signal);
        return () => c.abort();
    }, [load]);
    useEffect(() => {
        if (input) reveal(undefined);
        const t = setTimeout(() => query(input.trim()), 250);
        return () => clearTimeout(t);
    }, [input]);
    useEffect(() => {
        engine.update = () => render((n) => n + 1);
        engine.changed = refreshHistory;
        engine.uploadFailed = (file, reason, key) =>
            say({
                status: 'error',
                title: (
                    <>
                        Upload failed for <bdi>{file}</bdi>
                    </>
                ),
                detail: reason,
                action: { transfer: key },
            });
        engine.completed = (task) => {
            const source = volumes.find((v) => v.ID === task.volume);
            const drive = source?.Name ?? 'Unavailable volume';
            const detail = task.source ? downloadSource(task, drive) : join(drive, task.path);
            const renamed = task.localName && (task.archive || task.localName !== task.path.split('/').pop());
            const title = renamed ? (
                <>
                    Downloaded as <bdi>{task.localName}</bdi>
                </>
            ) : task.source ? (
                'Downloaded'
            ) : (
                'Uploaded'
            );
            // A successful sibling can finish just after a failure in the same batch.
            say((current) =>
                current?.status === 'error' || current?.status === 'warning'
                    ? current
                    : {
                          status: 'success',
                          title,
                          detail,
                          action:
                              !task.source && source && source.Rights & 1
                                  ? { target: task.path, volume: task.volume }
                                  : undefined,
                      },
            );
        };
        return () => {
            engine.update = engine.changed = engine.completed = engine.uploadFailed = () => {};
        };
    }, [profile.volumes]);
    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(
            () => {
                if (!notice.props.ref.current?.matches(':focus-within')) say(undefined);
            },
            toast.action ? 9000 : 4500,
        );
        return () => clearTimeout(t);
    }, [toast]);
    const [batch, report] = useState<{
        op: string;
        to: string;
        volume: string;
        chosen: string[];
        failed: number;
        error: string;
    }>();
    async function act(op: string, to = path, name = '', chosen = paths) {
        try {
            await api('/files', { op, volume: id, to, name, paths: chosen });
            if (batch?.volume === id && batch.op === op) report(undefined);
            if (op === 'move' || op === 'copy') copy(undefined);
            refresh();
            const labels: Record<string, string> = {
                copy: 'Copied',
                move: 'Moved',
                delete: 'Deleted',
                rename: 'Renamed',
            };
            const creating = op === 'mkdir' || op === 'create';
            const locating = q && (creating || op === 'move' || op === 'copy');
            const target = creating ? chosen[0] : join(to, chosen[0]?.split('/').pop() || '');
            say({
                status: 'success',
                title: labels[op] || 'Created',
                detail: locating ? join(volume.Name, chosen.length === 1 ? target : to) : undefined,
                action: locating && list && chosen.length === 1 ? { target, volume: id } : undefined,
            });
        } catch (e) {
            tick((n) => n + 1);
            if (
                e instanceof ApiError &&
                e.failedIndex !== undefined &&
                chosen[e.failedIndex] &&
                ['copy', 'move', 'delete'].includes(op)
            ) {
                say(undefined);
                report({ op, to, volume: id, chosen, failed: e.failedIndex, error: e.message });
                if (op !== 'delete') copy(undefined);
                return;
            }
            if (op === 'copy' || op === 'move') error(e);
            else throw e;
        }
    }
    function beginEdit(next: Edit) {
        say((current) => (current?.status === 'success' ? undefined : current));
        confirmDelete(false);
        if (next.op !== 'rename') select([]);
        edit(next);
    }
    function editor(draft: Edit) {
        return (
            <NameEditor
                key={draft.op === 'rename' ? draft.item.ID : draft.op}
                edit={draft}
                destination={q && draft.op !== 'rename' ? destination : undefined}
                cancel={() => edit(undefined)}
                submit={(name) =>
                    draft.op === 'rename'
                        ? act('rename', path, name, [draft.item.Path])
                        : act(draft.op, path, '', [join(path, name)])
                }
            />
        );
    }
    function mark(f: Item, i: number, shift = false) {
        if (shift) {
            select(items.slice(Math.min(last.current, i), Math.max(last.current, i) + 1));
            return;
        }
        last.current = i;
        select(selectedSet.has(f.ID) ? selected.filter((x) => x.ID !== f.ID) : [...selected, f]);
    }
    function enter(f: Item) {
        if (f.Dir) open(f.Path);
        else if (read) {
            scrollPosition.current = scroll.current?.scrollTop ?? 0;
            returnFocus.current =
                scroll.current?.querySelectorAll<HTMLButtonElement>('.filename')[items.indexOf(f)] ?? null;
            showFile({ preview: f.ID });
        } else {
            select([f]);
            details();
        }
    }
    function showInFolder(target: string, volume = id) {
        open(target.split('/').slice(0, -1).join('/'), volume);
        reveal(target);
    }
    function followNotice(action: NonNullable<Toast['action']>) {
        if (settings && !confirmDiscard()) return;
        say(undefined);
        if ('transfer' in action) {
            filterTransfers('');
            focusTransfer(action.transfer);
            go('queue');
        } else showInFolder(action.target, action.volume);
    }
    useEffect(() => {
        if (!revealTarget || loading || hidden || loadError || loadedScope !== scopeKey || q) return;
        const index = items.findIndex((f) => f.Path === revealTarget);
        if (index < 0) return;
        select([items[index]]);
        scroll.current?.querySelectorAll<HTMLButtonElement>('.filename')[index]?.focus();
        reveal(undefined);
    }, [items, revealTarget, loading, hidden, loadError, loadedScope, scopeKey, q]);
    function clearSearch() {
        if (queue) filterTransfers('');
        else {
            search('');
            query('');
        }
        finder.current?.focus();
    }
    function paste() {
        if (clip && write && list && id === clip.volume && (clip.op === 'copy' ? read : del))
            act(clip.op, path, '', clip.paths);
    }
    function hold(op: string) {
        const locations = new Set(paths.map((p) => p.split('/').slice(0, -1).join('/')));
        const parent = locations.values().next().value;
        const source =
            locations.size > 1
                ? volume.Name + ' · ' + locations.size + ' folders'
                : parent
                  ? join(volume.Name, parent)
                  : volume.Name;
        copy({ op, paths, volume: id, source });
    }
    function save(chosen = selected, format: 'auto' | 'zip' = 'auto') {
        engine
            .save(id, chosen, profile.archiveName, format)
            .then((managed) => {
                say({
                    status: 'info',
                    title: managed ? 'Keep this tab open while downloading' : 'Sent to browser downloads',
                });
            })
            .catch(error);
    }
    function warnStorageFull() {
        say({ status: 'warning', title: 'Storage full', detail: 'Free up space before uploading.' });
    }
    function announceUpload(dest: string) {
        say({
            status: 'info',
            title: 'Keep this tab open while uploading',
            detail: 'To ' + join(volume.Name, dest) + ' · Only recorded uploads can be resumed in Transfers.',
        });
    }
    function drop(e: DragEvent, dest: string) {
        e.stopPropagation();
        e.preventDefault();
        hover(undefined);
        if (!write) return error('Write access required');
        const local = e.dataTransfer.getData('application/x-lunaris');
        if (local) {
            act(e.altKey ? 'copy' : 'move', dest, '', JSON.parse(local));
            return;
        }
        if (storageFull) return warnStorageFull();
        const entries = Array.from(e.dataTransfer.items)
            .map((x) => x.webkitGetAsEntry?.())
            .filter(Boolean) as FileSystemEntry[];
        if (entries.length) {
            announceUpload(dest);
            dropEntries(entries, id, dest)
                .then(() => tick((n) => n + 1))
                .catch(error);
        } else enqueue(e.dataTransfer.files, dest);
    }
    function enqueue(batch: FileList | null, dest = path) {
        if (!batch?.length) return;
        if (storageFull) return warnStorageFull();
        announceUpload(dest);
        for (const file of Array.from(batch))
            engine.add(file, id, join(dest, file.webkitRelativePath || file.name));
    }
    function selectAll() {
        const loaded = new Set(items.map((x) => x.ID));
        const rest = selected.filter((x) => !loaded.has(x.ID));
        select(allLoaded ? rest : [...rest, ...items]);
    }
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (
                menu ||
                document.querySelector('#account-menu:popover-open, dialog[open]') ||
                (e.key === 'Enter' &&
                    (e.target as Element).closest?.('.person, [aria-haspopup="menu"], [role="menuitem"]'))
            )
                return;
            if (side) {
                if (e.key === 'Escape') toggle(false);
                return;
            }
            if (settings) return;
            if (e.defaultPrevented || e.isComposing) return;
            const mod = e.metaKey || e.ctrlKey;
            const k = e.key.toLowerCase();
            if (preview || detailView) {
                if (k === 'escape') closeView();
                if (
                    preview &&
                    !(e.target instanceof HTMLMediaElement) &&
                    !mod &&
                    !e.altKey &&
                    (k === 'arrowleft' || k === 'arrowright')
                ) {
                    e.preventDefault();
                    step(k === 'arrowleft' ? -1 : 1);
                }
                return;
            }
            if (editing || deleting) {
                if (k === 'escape') {
                    edit(undefined);
                    confirmDelete(false);
                }
                return;
            }
            if (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') return;
            if (finder.current && ((mod && k === 'k') || k === '/')) {
                e.preventDefault();
                finder.current?.focus();
                return;
            }
            if (queue) return;
            if (k === 'enter' && (e.target as Element).closest?.('button, a')) return;
            if (list && mod && k === 'a') {
                e.preventDefault();
                selectAll();
            }
            if (mod && k === 'c' && first && read && write) hold('copy');
            if (mod && k === 'x' && first && write && del) hold('move');
            if (mod && k === 'v') paste();
            if (k === 'escape') {
                if (!first && input) clearSearch();
                select([]);
                copy(undefined);
            }
            if (k === 'backspace' && !mod) {
                e.preventDefault();
                open(parts.slice(0, -1).join('/'));
            }
            if (k === 'enter' && first) enter(first);
            if ((k === 'delete' || (apple && e.metaKey && k === 'backspace')) && first && del) {
                e.preventDefault();
                confirmDelete(true);
            }
            if (k === 'f2' && !offPage && selected.length === 1 && write && del)
                beginEdit({ op: 'rename', item: first });
            if (mod && k === 'n' && e.shiftKey && write) {
                e.preventDefault();
                beginEdit({ op: 'mkdir' });
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    const props = {
        error,
        refresh: () => {
            reload();
            refresh();
        },
    };
    function changeSort(k: string) {
        reverse(k === sort ? !desc : false);
        order(k);
    }
    const [sharing, share] = useState<Item>();
    const access = useLinkStatus(list ? id : '', items, path, !!sharing || !!section);
    const inspectorProps = {
        access: access[selected.length === 1 ? first.Path : path],
        manage: link('sharing'),
        read,
        showInFolder: q ? showInFolder : undefined,
    };
    const canPaste = !!clip && clip.volume === id && write && list && (clip.op === 'copy' ? read : del);
    const [manualCopy, showCopy] = useState('');
    async function copyLink(kind: 'item' | 'download') {
        const href = location.origin + '/' + kind + '/' + first.ID;
        try {
            await navigator.clipboard.writeText(href);
            say({
                status: 'success',
                title: kind === 'item' ? 'Link copied' : 'Download link copied',
                detail: 'Requires sign-in and access to this item.',
            });
        } catch {
            showCopy(href);
        }
    }
    const canShare = selected.length === 1 && read && !!(rights & 16);
    const bundled = selected.length > 1 || first?.Dir;
    const selectionName =
        selected.length > 1 ? selected.length + ' selected items' : q ? first?.Path : first?.Name;
    const menuHeading =
        popup.value?.type === 'item'
            ? selectionName
            : q && popup.value?.type === 'upload'
              ? 'Upload to ' + destination
              : q && popup.value?.type === 'new'
                ? 'In ' + destination
                : undefined;
    const existingAccess = 'Only people who already have access can open this link.';
    const actions: FileAction[] = [
        ['Open', FolderOpen, () => enter(first), selected.length === 1 && (first.Dir || read)],
        ['Show in folder', Folder, () => showInFolder(first.Path), !!q && selected.length === 1],
        ['Download', Download, () => save(), read && selected.length === 1 && !first.Dir],
        ['Download as ZIP', FileArchive, () => save(selected, 'zip'), list && read],
        ['Details', Info, () => details(), true],
        [
            'Copy link',
            Link2,
            () => copyLink('item'),
            selected.length === 1 && (first.Dir || read),
            'link',
            existingAccess,
        ],
        [
            'Copy download link',
            FileDown,
            () => copyLink('download'),
            selected.length === 1 && read,
            'link',
            existingAccess,
        ],
        [
            'Share',
            Globe,
            () => share(first),
            canShare,
            'share',
            'Choose what guests can do with a public link.',
        ],
        ['Copy', Copy, () => hold('copy'), read && write],
        ['Cut', Scissors, () => hold('move'), write && del],
        [
            'Rename',
            Pencil,
            () => beginEdit({ op: 'rename', item: first }),
            selected.length === 1 && !offPage && write && del,
        ],
        ['Delete', Trash2, () => confirmDelete(true), del, 'danger'],
    ];
    const sortDescription = 'Sorted by ' + sort + ', ' + (desc ? 'descending' : 'ascending');
    const options: FileAction[] =
        popup.value?.type === 'item'
            ? actions
            : popup.value?.type === 'upload'
              ? [
                    ['Upload files', FileUp, () => files.current?.click(), true],
                    ['Upload folder', FolderUp, () => folder.current?.click(), true],
                ]
              : popup.value?.type === 'sort'
                ? ['name', 'modified', 'size', 'type'].map((k) => [
                      k[0].toUpperCase() + k.slice(1),
                      sort === k ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown,
                      () => changeSort(k),
                      true,
                      undefined,
                      k === sort ? sortDescription : undefined,
                  ])
                : [
                      ['New folder', FolderPlus, () => beginEdit({ op: 'mkdir' }), write],
                      ['New file', FilePlus2, () => beginEdit({ op: 'create' }), write],
                      ['Paste here', ClipboardPaste, paste, canPaste],
                  ];
    const backProps = {
        tone: 'secondary' as const,
        className: 'back-link',
        ...hint('Back to files'),
        'aria-label': 'Back to files',
    };
    const backLabel = (
        <>
            <ArrowLeft />
            <span>Back to files</span>
        </>
    );
    const back =
        preview || detailView ? (
            <Button {...backProps} onClick={closeView}>
                {backLabel}
            </Button>
        ) : section ? (
            <ActionLink {...link()} {...backProps}>
                {backLabel}
            </ActionLink>
        ) : null;
    function driveButton(v: Volume) {
        return (
            <button
                key={v.ID}
                aria-label={v.Name}
                {...hint(v.Name)}
                className={v.ID === id && !section ? 'selected' : ''}
                aria-current={v.ID === id && !path && !section ? 'location' : undefined}
                onClick={() => {
                    localStorage.setItem('volume:' + profile.user.ID, v.ID);
                    open('', v.ID);
                }}
            >
                {v.Personal ? (
                    <Lock />
                ) : (
                    <span className="drive-icon" aria-hidden="true">
                        <HardDrive />
                        <b className="volume-code">{codes.get(v.ID)}</b>
                    </span>
                )}
                <span className="truncate">{v.Name}</span>
            </button>
        );
    }
    const treeVisible = !queue && (mobile ? side : !collapsed);
    const showTransfers = !hidden || (!queue && active.length > 0);
    const nav = (
        <>
            <div className="sidebar-heading between">
                <Brand appearance={profile.appearance} hint={hint} />
                {mobile ? (
                    <Icon ref={closeButton} label="Close sidebar" icon={X} onClick={() => toggle(false)} />
                ) : (
                    <Icon
                        label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        icon={collapsed ? PanelLeftOpen : PanelLeftClose}
                        {...hint(collapsed ? 'Expand sidebar' : 'Collapse sidebar')}
                        onClick={() => {
                            localStorage.sidebar = collapsed ? 'expanded' : 'collapsed';
                            collapse(!collapsed);
                        }}
                    />
                )}
            </div>
            {!mobile && back}
            {settings ? (
                <nav className="nav admin-links" aria-label={workspace.area}>
                    <p className="nav-label">{workspace.area}</p>
                    <SettingsLinks {...workspace} hint={hint} />
                </nav>
            ) : (
                <div className="sidebar-files">
                    <div className="sidebar-scroll">
                        {volumes.length > 0 && (
                            <nav className="nav" aria-label="Locations">
                                <p className="nav-label">Locations</p>
                                {sharedDrives.map(driveButton)}
                                {home && driveButton(home)}
                            </nav>
                        )}
                        <div className="tree-wrap" hidden={queue} inert={!treeVisible}>
                            {list && (
                                <Tree
                                    {...{ path: '', volume: id, current: path, open, version, drop }}
                                    listingFailed={!!loadError}
                                    currentHasSubfolders={folderWithChildren === path}
                                    visible={treeVisible}
                                    key={id}
                                />
                            )}
                        </div>
                    </div>
                    <StorageUsage volume={volume} usage={usage} hint={compact ? hint : undefined} />
                </div>
            )}
            <div className="lower">
                <AccountMenu {...{ profile, error, workspace, reload, signOut, hint }} />
            </div>
        </>
    );
    return (
        <main
            className={'shell' + (side ? ' switched' : '') + (collapsed ? ' collapsed' : '')}
            // WebKit can match :focus-visible when navigation moves focus after a pointer click.
            onPointerDownCapture={(e) => e.currentTarget.setAttribute('data-pointer', '')}
            onKeyDownCapture={(e) => e.currentTarget.removeAttribute('data-pointer')}
        >
            <button
                className="skip"
                hidden={side}
                onClick={() => workspacePane.current?.querySelector<HTMLElement>(pane)?.focus()}
            >
                Skip to main content
            </button>
            <div className="scrim" onClick={() => toggle(false)} />
            <ResizablePanel
                panel="sidebar"
                inert={mobile && !side}
                resizable={!collapsed && !mobile}
                close={() => toggle(false)}
            >
                {nav}
            </ResizablePanel>
            <section ref={workspacePane} className="workspace glass" inert={side}>
                {(showTransfers || queue || mobile) && (
                    <header>
                        <div className="drawer-toggle">
                            <Icon
                                ref={drawerButton}
                                aria-expanded={side}
                                aria-controls="sidebar"
                                label="Toggle sidebar"
                                icon={PanelLeft}
                                onClick={() => toggle(!side)}
                            />
                        </div>
                        {mobile && back}
                        {((!hidden && list) || queue) && (
                            <div className="finder">
                                <Search />
                                <input
                                    placeholder={queue ? 'Search transfers…' : 'Search in ' + scope}
                                    title={queue ? searchLabel : 'Search in ' + scope + ' and subfolders'}
                                    name="search"
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    enterKeyHint="search"
                                    spellCheck={false}
                                    onKeyDown={(e) => {
                                        if (e.nativeEvent.isComposing) return;
                                        if (e.key === 'Enter' && matchMedia('(pointer: coarse)').matches) {
                                            // Results update as you type. Dismiss the keyboard to reveal them.
                                            e.preventDefault();
                                            e.currentTarget.blur();
                                            return;
                                        }
                                        if (e.key !== 'Escape') return;
                                        e.preventDefault();
                                        if (searchText) clearSearch();
                                        else workspacePane.current?.querySelector<HTMLElement>(pane)?.focus();
                                    }}
                                    aria-label={searchLabel}
                                    value={searchText}
                                    ref={finder}
                                    onChange={(e) => (queue ? filterTransfers : search)(e.target.value)}
                                />
                                {searchText ? (
                                    <Icon label="Clear search" icon={X} onClick={clearSearch} />
                                ) : (
                                    <kbd>{shortcuts.Search}</kbd>
                                )}
                            </div>
                        )}
                        {showTransfers && (
                            <TransferIndicator unfinished={unfinished} active={active} link={link} />
                        )}
                    </header>
                )}
                {queue && (
                    <Transfers
                        {...{ profile, uploads, link, active, showInFolder }}
                        query={transferSearch}
                        focusKey={transferFocus}
                        refresh={refreshHistory}
                    />
                )}
                {settings && (
                    <>
                        <nav className="admin-tabs" aria-label={workspace.area}>
                            <SettingsLinks {...workspace} />
                        </nav>
                        {personal(settings) ? (
                            <PersonalSettings
                                key={settings}
                                tab={settings}
                                {...{ profile, signOut, reload, workspace }}
                            />
                        ) : (
                            <Admin key={settings} go={go} {...props} tab={settings} />
                        )}
                    </>
                )}
                {preview && (
                    <Viewer
                        file={preview}
                        volume={volume.Name}
                        index={previewIndex}
                        count={standalone ? 1 : total - items.length + previewFiles.length}
                        disabledNext={previewIndex === previewFiles.length - 1}
                        step={step}
                        save={() => save([preview])}
                    />
                )}
                <div className="body" style={{ display: hidden ? 'none' : undefined }}>
                    <input
                        ref={files}
                        hidden
                        multiple
                        type="file"
                        onChange={(e) => {
                            enqueue(e.target.files);
                            e.target.value = '';
                        }}
                    />
                    <input
                        ref={folder}
                        hidden
                        multiple
                        type="file"
                        {...{ webkitdirectory: '' }}
                        onChange={(e) => {
                            enqueue(e.target.files);
                            e.target.value = '';
                        }}
                    />
                    <FileToolbar
                        {...{
                            parts,
                            open,
                            drop,
                            q,
                            grid,
                            view,
                            write,
                            storageFull,
                            sortDescription,
                            itemCount,
                            trigger,
                        }}
                        volume={volume}
                        inspecting={inspecting}
                        toggleDetails={list ? () => details(!inspecting) : undefined}
                        refresh={props.refresh}
                        status={<LinkStatus access={access[path]} />}
                    />
                    {revealTarget &&
                        !loading &&
                        !loadError &&
                        loadedScope === scopeKey &&
                        !items.some((f) => f.Path === revealTarget) && (
                            <div className="clipboard">
                                <div role="status" className="min-w-0 flex-1 truncate">
                                    {cursor ? 'Looking for ' : 'Item unavailable · '}
                                    <bdi>{revealTarget.split('/').pop()}</bdi>
                                </div>
                                {cursor && (
                                    <Button tone="secondary" compact onClick={() => load(cursor)}>
                                        Load next page
                                    </Button>
                                )}
                                <Icon
                                    icon={X}
                                    label="Dismiss item search"
                                    onClick={() => reveal(undefined)}
                                />
                            </div>
                        )}
                    {clip && (
                        <div className="clipboard">
                            <div className="min-w-0 flex-1">
                                <strong>
                                    {clip.op === 'copy' ? 'Copy' : 'Move'}{' '}
                                    {clip.paths.length === 1 ? (
                                        <bdi>{clip.paths[0].split('/').pop()}</bdi>
                                    ) : (
                                        clip.paths.length + ' items'
                                    )}
                                </strong>
                                <small>
                                    From {clip.source}
                                    {clip.volume !== id
                                        ? ' · Return to the source drive to paste.'
                                        : !canPaste
                                          ? ' · Access changed. Pasting is unavailable.'
                                          : ''}
                                </small>
                                {q && canPaste && (
                                    <small>
                                        To <bdi>{destination}</bdi>
                                    </small>
                                )}
                            </div>
                            {canPaste && (
                                <Button compact onClick={paste} aria-label="Paste">
                                    <ClipboardPaste />
                                    Paste here
                                </Button>
                            )}
                            <Icon label="Cancel paste" icon={X} onClick={() => copy(undefined)} />
                        </div>
                    )}
                    {write && <UploadPolicy value={profile.preferences.transfers} />}
                    {batch?.volume === id && (
                        <div className="batch-result">
                            <div className="between">
                                <div role="alert">
                                    {batch.failed} of {batch.chosen.length} completed ·{' '}
                                    {batch.chosen[batch.failed]} — {batch.error}
                                </div>
                                <Icon
                                    label="Dismiss batch result"
                                    icon={X}
                                    onClick={() => report(undefined)}
                                />
                            </div>
                            {batch.op !== 'delete' && (
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        compact
                                        tone="secondary"
                                        onClick={() => {
                                            report(undefined);
                                            act(batch.op, batch.to, '', batch.chosen.slice(batch.failed));
                                        }}
                                    >
                                        Retry remaining
                                    </Button>
                                    {batch.failed + 1 < batch.chosen.length && (
                                        <Button
                                            compact
                                            tone="quiet"
                                            onClick={() => {
                                                report(undefined);
                                                act(
                                                    batch.op,
                                                    batch.to,
                                                    '',
                                                    batch.chosen.slice(batch.failed + 1),
                                                );
                                            }}
                                        >
                                            Skip failed item and continue
                                        </Button>
                                    )}
                                </div>
                            )}
                            {batch.op === 'delete' && (
                                <small>Review the refreshed selection before retrying Delete.</small>
                            )}
                            <details>
                                <summary>
                                    Review {batch.op} results
                                    {batch.op !== 'delete' && ' in ' + join(volume.Name, batch.to)}
                                </summary>
                                {batch.chosen.map((p, i) => (
                                    <small key={i}>
                                        {i < batch.failed
                                            ? 'Completed'
                                            : i === batch.failed
                                              ? 'Failed'
                                              : 'Not attempted'}{' '}
                                        · {p}
                                    </small>
                                ))}
                            </details>
                        </div>
                    )}
                    <div className="directory">
                        <div className="file-area" data-search={q ? '' : undefined}>
                            {!grid && list && (
                                <div className="row labels">
                                    <input
                                        type="checkbox"
                                        disabled={!items.length}
                                        ref={(box) => {
                                            if (box) box.indeterminate = visible > 0 && !allLoaded;
                                        }}
                                        checked={allLoaded}
                                        aria-label="Select loaded items"
                                        onChange={selectAll}
                                    />
                                    {['name', 'modified', 'size', 'type'].map((k) => (
                                        <button
                                            key={k}
                                            aria-description={
                                                sort === k
                                                    ? desc
                                                        ? 'Sorted descending'
                                                        : 'Sorted ascending'
                                                    : undefined
                                            }
                                            onClick={() => changeSort(k)}
                                        >
                                            {k}
                                            {sort === k && <ArrowUp className={desc ? 'descending' : ''} />}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <div
                                key={JSON.stringify([id, path, q])}
                                className={
                                    'listing ' +
                                    (grid && list ? 'grid-view ' : 'list-view ') +
                                    (drag !== undefined ? 'drag' : '')
                                }
                                ref={scroll}
                                tabIndex={0}
                                role="region"
                                aria-label={q ? 'Search results' : 'Files'}
                                aria-busy={loading}
                                onKeyDown={editing || deleting ? undefined : navigateFiles}
                                onScroll={(e) => {
                                    if (!hidden) scrollPosition.current = e.currentTarget.scrollTop;
                                }}
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    hover(
                                        (e.target as Element).closest<HTMLElement>('[data-destination]')
                                            ?.dataset.destination ?? path,
                                    );
                                }}
                                onDragLeave={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget as Node)) hover(undefined);
                                }}
                                onDrop={(e) => drop(e, path)}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    if (write) context('new', e);
                                }}
                                onClick={(e) => {
                                    if (e.target === e.currentTarget) select([]);
                                }}
                            >
                                {editing && editing.op !== 'rename' && editor(editing)}
                                {items.map((f, i) => {
                                    if (editing?.op === 'rename' && editing.item.ID === f.ID)
                                        return editor(editing);
                                    const chosen = selectedSet.has(f.ID);
                                    return (
                                        <div
                                            key={f.ID}
                                            data-destination={f.Dir ? f.Path : undefined}
                                            draggable={write && del}
                                            onDragStart={(e) => {
                                                e.dataTransfer.setData(
                                                    'application/x-lunaris',
                                                    JSON.stringify(chosen ? paths : [f.Path]),
                                                );
                                                if (!chosen) select([f]);
                                            }}
                                            onDrop={f.Dir ? (e) => drop(e, f.Path) : undefined}
                                            className={'row entry ' + (chosen ? 'chosen' : '')}
                                            onContextMenu={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                if (!chosen) select([f]);
                                                context('item', e);
                                            }}
                                            onClick={(e) => {
                                                if (
                                                    (e.target as Element).closest('.filename') &&
                                                    !e.metaKey &&
                                                    !e.shiftKey &&
                                                    !e.ctrlKey
                                                ) {
                                                    closeMenu();
                                                    enter(f);
                                                } else mark(f, i, e.shiftKey);
                                            }}
                                            onDoubleClick={(e) => {
                                                if (!(e.target as Element).closest('button,input')) enter(f);
                                            }}
                                        >
                                            <input
                                                type="checkbox"
                                                aria-label={'Select ' + (q ? f.Path : f.Name)}
                                                checked={chosen}
                                                onClick={(e) => e.stopPropagation()}
                                                onChange={(e) =>
                                                    mark(
                                                        f,
                                                        i,
                                                        e.nativeEvent instanceof MouseEvent &&
                                                            e.nativeEvent.shiftKey,
                                                    )
                                                }
                                            />
                                            <FileCells
                                                access={access[f.Path]}
                                                item={f}
                                                grid={grid}
                                                read={read}
                                                search={!!q}
                                            />
                                            <button
                                                className="more"
                                                aria-label={
                                                    'Actions for ' +
                                                    (chosen && selected.length > 1
                                                        ? selectionName
                                                        : q
                                                          ? f.Path
                                                          : f.Name)
                                                }
                                                {...trigger('item', f.ID, () => {
                                                    if (!chosen) select([f]);
                                                })}
                                            >
                                                <Ellipsis />
                                            </button>
                                        </div>
                                    );
                                })}
                                {loadError && (
                                    <div className={items.length ? 'load-error' : 'empty'} role="alert">
                                        <CircleAlert />
                                        <p>{loadError.message}</p>
                                        <Button
                                            tone="secondary"
                                            onClick={() =>
                                                loadError.after ? load(loadError.after) : refreshHistory()
                                            }
                                        >
                                            Try again
                                        </Button>
                                    </div>
                                )}
                                {cursor && !loadError && (
                                    <Button
                                        tone="secondary"
                                        className="my-1"
                                        disabled={loading}
                                        onClick={() => load(cursor)}
                                    >
                                        {loading ? 'Loading…' : 'Load more'}
                                    </Button>
                                )}
                                {!items.length && !editing && !loadError && (
                                    <div className="empty" role="status">
                                        <div className="empty-symbol">{q ? <Search /> : <FolderOpen />}</div>
                                        <h2>
                                            {loading
                                                ? 'Loading…'
                                                : !volume
                                                  ? 'No storage available'
                                                  : !list
                                                    ? write
                                                        ? 'Upload to ' + volume.Name
                                                        : 'Browsing unavailable'
                                                    : q
                                                      ? 'No matches'
                                                      : 'This folder is empty'}
                                        </h2>
                                        {!loading && !list && write && (
                                            <p>
                                                You can add files and folders here. Existing files are hidden.
                                            </p>
                                        )}
                                        {!loading && write && !q && (
                                            <p>
                                                {storageFull
                                                    ? 'Storage full. Free up space before uploading.'
                                                    : 'Drop files here or use Upload to get started.'}
                                            </p>
                                        )}
                                        {!loading && q && list && (
                                            <Button tone="secondary" onClick={clearSearch}>
                                                Show all files
                                            </Button>
                                        )}
                                        {!volume && profile.user.Admin && (
                                            <ActionLink {...link('volume')}>Manage volumes</ActionLink>
                                        )}
                                    </div>
                                )}
                            </div>
                            {dropTarget.value && (
                                <div {...dropTarget.props} className="dropping">
                                    <CloudUpload />
                                    <span className="truncate">Drop into {dropTarget.value}</span>
                                </div>
                            )}
                            {deleting && first && del && (
                                <Confirmation
                                    icon={Trash2}
                                    title={
                                        selected.length === 1
                                            ? first.Dir
                                                ? 'Delete folder?'
                                                : 'Delete file?'
                                            : 'Delete ' + selected.length + ' items?'
                                    }
                                    action="Delete"
                                    onCancel={() => confirmDelete(false)}
                                    confirm={() => act('delete')}
                                >
                                    {selected.length === 1 ? (
                                        <>
                                            Permanently delete <b>{join(volume.Name, first.Path)}</b>
                                            {first.Dir && ' and all its contents'}?
                                        </>
                                    ) : (
                                        <DeleteTargets items={selected} volume={volume.Name} />
                                    )}{' '}
                                    This cannot be undone.
                                </Confirmation>
                            )}
                            {first && !editing ? (
                                <div className="selection" role="group" aria-label="Selection actions">
                                    <Icon label="Clear selection" icon={X} onClick={() => select([])} />
                                    <div role="status" className="selection-count">
                                        <b>{selected.length} selected</b>
                                        {(cursor || offPage > 0) && (
                                            <small>
                                                {offPage > 0 ? offPage + ' outside this page · ' : ''}
                                                {items.length} of {total} loaded ·{' '}
                                                {Math.max(0, total - selected.length)} unselected
                                            </small>
                                        )}
                                    </div>
                                    {selected.every((x) => !x.Dir) && (
                                        <span className="muted truncate">
                                            {bytes(selected.reduce((n, x) => n + x.Size, 0))}
                                        </span>
                                    )}
                                    <div className="selection-actions">
                                        {read && (
                                            <Button
                                                tone="quiet"
                                                aria-label={bundled ? 'Download ZIP' : 'Download'}
                                                onClick={() => save()}
                                            >
                                                <Download />
                                                <span>
                                                    {bundled ? (
                                                        <>
                                                            <span className="download-verb">Download </span>
                                                            ZIP
                                                        </>
                                                    ) : (
                                                        'Download'
                                                    )}
                                                </span>
                                            </Button>
                                        )}
                                        <Button tone="quiet" onClick={() => details()}>
                                            <Info />
                                            <span>Details</span>
                                        </Button>
                                        {canShare && (
                                            <Button tone="quiet" onClick={() => share(first)}>
                                                <Share2 />
                                                <span>Share</span>
                                            </Button>
                                        )}
                                        <Button
                                            tone="quiet"
                                            aria-label={
                                                selected.length > 1
                                                    ? 'More actions for ' + selectionName
                                                    : 'More actions'
                                            }
                                            {...trigger('item')}
                                        >
                                            <Ellipsis />
                                            <span>More</span>
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <footer>
                                    <span role="status">{list && itemCount}</span>
                                    <a className="ml-auto flex items-center gap-2" {...link('shortcuts')}>
                                        <Keyboard /> Keyboard shortcuts
                                    </a>
                                </footer>
                            )}
                        </div>
                        {!mobile && !hidden && (
                            <Reveal open={inspecting} className="details-slot">
                                <Inspector
                                    {...inspectorProps}
                                    docked
                                    items={selected}
                                    volume={id}
                                    name={volume.Name}
                                    path={path}
                                    close={() => details(false)}
                                />
                            </Reveal>
                        )}
                    </div>
                </div>
                {detailView && (
                    <Inspector
                        {...inspectorProps}
                        items={selected}
                        volume={id}
                        name={volume.Name}
                        path={path}
                        close={() => details(false)}
                    />
                )}
            </section>
            {signingOut && (
                <Confirmation
                    title="Sign out?"
                    icon={LogOut}
                    action="Sign out"
                    onCancel={() => reviewSignOut(false)}
                    confirm={async () => {
                        await api('/logout', {});
                        leaveAfterLogout();
                    }}
                >
                    This will end the session for <b>{profile.user.Name}</b> on this browser.
                    {active.length > 0 && ' Transfers running in this tab will stop.'}
                    {hasUnsavedChanges() && ' Your unsaved changes will be lost.'}
                </Confirmation>
            )}
            {sharing && (
                <ShareDialog
                    access={access[sharing.Path]}
                    item={sharing}
                    rights={rights}
                    close={() => share(undefined)}
                />
            )}
            {manualCopy && <CopyDialog href={manualCopy} close={() => showCopy('')} />}
            {popup.value && (
                <FileMenu
                    key={popup.value.type}
                    menu={popup.value}
                    heading={menuHeading}
                    {...popup.props}
                    options={options}
                    close={closeMenu}
                />
            )}
            {tooltip}
            {notice.value &&
                createPortal(
                    <div {...notice.props} className="toast">
                        <NoticeIcon status={notice.value.status} />
                        <div role={notice.value.status === 'error' ? 'alert' : 'status'} className="min-w-0">
                            <strong>{notice.value.title}</strong>
                            {notice.value.detail && <div className="muted">{notice.value.detail}</div>}
                            {noticeAction && (
                                <Button tone="quiet" compact onClick={() => followNotice(noticeAction)}>
                                    {'transfer' in noticeAction ? 'View transfer' : 'Show in folder'}
                                </Button>
                            )}
                        </div>
                        <Icon label="Dismiss notification" icon={X} onClick={() => say(undefined)} />
                    </div>,
                    document.body,
                )}
        </main>
    );
}
