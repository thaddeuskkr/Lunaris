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
    Share2,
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
import { engine, dropEntries } from './engine';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import { FileToolbar } from './FileToolbar';
import { useWorkspace, SettingsLinks, personal, leaveAfterLogout, hasUnsavedChanges } from './navigation';
import { AccountMenu, PersonalSettings, UploadPolicy } from './Account';
import { Admin } from './Panels';
import { Transfers, TransferIndicator } from './Transfers';
import { ShareDialog, CopyDialog } from './Links';
import { Confirmation } from './Confirmation';
import { navigateFiles, FileCells, Inspector, Viewer, NameEditor, type Edit } from './FileViews';
import { apple, shortcuts } from './Shortcuts';
import { createPortal } from 'react-dom';

type Toast = { status: NoticeStatus; title: ReactNode; detail?: string };

type TreeProps = {
    path: string;
    volume: string;
    open: (p: string) => void;
    current: string;
    currentHasSubfolders: boolean;
    visible: boolean;
    version: number;
    drop: (e: DragEvent, p: string) => void;
    error: (e: unknown) => void;
};
function Tree(props: TreeProps) {
    const { path, volume, current, open, version, drop, error } = props;
    const [items, set] = useState<Pick<Item, 'Path' | 'Name' | 'HasSubfolders'>[]>([]),
        [cursor, more] = useState(''),
        [expanded, toggle] = useState<string[]>([]);
    const request = useRef<AbortController | null>(null);
    const selected = useRef<HTMLDivElement>(null);
    function load(after = '') {
        request.current?.abort();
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
            .catch(error);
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
            {cursor && <button onClick={() => load(cursor)}>More folders</button>}
        </div>
    );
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
    const searchText = queue ? transferSearch : input;
    const searchLabel = queue ? 'Search transfers' : 'Search files';
    useEffect(() => {
        if (!queue) filterTransfers('');
    }, [queue]);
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
    const [mobile, setMobile] = useState(() => matchMedia('(max-width: 800px)').matches);
    const compact = collapsed && !mobile;
    const { hint, tooltip } = useSidebarTooltip(compact);
    const [inspect, inspectFiles] = useState(() => localStorage.inspector === 'open');
    const direct = initialVolume === id && fileView && 'preview' in fileView ? fileView.direct : undefined;
    // A linked file may be past page one. Never scan the entire folder to open it.
    const filesInView = useMemo(() => items.filter((x) => !x.Dir), [items]);
    const standalone = direct && !filesInView.some((f) => f.ID === direct.ID);
    const previewFiles = standalone ? [direct] : filesInView;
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
    const [clip, copy] = useState<{ op: string; paths: string[]; volume: string }>(),
        [toast, say] = useState<Toast>(),
        [side, toggle] = useState(false),
        [drag, hover] = useState<string>();
    const notice = usePresence(toast);
    const dropTarget = usePresence(drag === undefined ? '' : drag || volume?.Name);
    const popup = usePresence(menu);
    const [, render] = useState(0);
    const usage = useStorageUsage(version, profile.storageLimit, !settings);
    const storageFull = !!usage && usage.limit > 0 && usage.used >= usage.limit;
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
        if (wasReviewing.current && !reviewing && !hidden && document.activeElement === document.body)
            (scroll.current?.querySelector<HTMLElement>('.chosen .filename') ?? scroll.current)?.focus({
                preventScroll: true,
            });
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
        else if (p !== path || next !== id) history.pushState({ folder: { volume: next, path: p } }, '', '/');
        if (next !== id) choose(next);
        search('');
        query('');
        setPath(p);
        select([]);
        closeMenu();
        toggle(false);
    };
    useLayoutEffect(() => {
        if (section || !id) return;
        const folder = { volume: id, path };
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
    }, [id, path, section, fileView, folderLink]);
    useEffect(() => {
        function restore() {
            const folder = history.state?.folder;
            if (!folder || !volumes.some((v) => v.ID === folder.volume)) return;
            if (folder.volume === id && folder.path === path) return;
            choose(folder.volume);
            localStorage.setItem('volume:' + profile.user.ID, folder.volume);
            setPath(folder.path);
            search('');
            query('');
        }
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [id, path, profile]);
    useEffect(() => {
        copy(undefined);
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
        const mobile = matchMedia('(max-width: 800px)');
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
    const selectedSet = useMemo(() => new Set(paths), [paths]);
    const active = engine.tasks.filter((t) => t.state !== 'Completed');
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
        last.current = 0;
        count(0);
        set([]);
        more('');
        select([]);
        scrollPosition.current = 0;
        if (scroll.current) scroll.current.scrollTop = 0;
    }, [id, path, sort, q, desc, list]);
    useEffect(() => {
        if (!selected.length) return;
        const byID = new Map(items.map((item) => [item.ID, item]));
        const current = selected.flatMap((old) => {
            const item = byID.get(old.ID);
            return item?.Path === old.Path ? [item] : [];
        });
        if (current.length !== selected.length) select(current);
        else setSelected(current);
    }, [items]);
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
        const t = setTimeout(() => query(input.trim()), 250);
        return () => clearTimeout(t);
    }, [input]);
    useEffect(() => {
        engine.update = () => render((n) => n + 1);
        engine.changed = refreshHistory;
        engine.uploadFailed = (file, reason) =>
            say({
                status: 'error',
                title: (
                    <>
                        Upload failed for <bdi>{file}</bdi>
                    </>
                ),
                detail: reason,
            });
        engine.completed = (task) => {
            const detail = join(
                volumes.find((v) => v.ID === task.volume)?.Name ?? 'Unavailable volume',
                task.path,
            );
            // A successful sibling can finish just after a failure in the same batch.
            say((current) =>
                current?.status === 'error' || current?.status === 'warning'
                    ? current
                    : { status: 'success', title: task.source ? 'Downloaded' : 'Uploaded', detail },
            );
        };
        return () => {
            engine.update = engine.changed = engine.completed = engine.uploadFailed = () => {};
        };
    }, [profile.volumes]);
    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => say(undefined), 4500);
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
            say({ status: 'success', title: labels[op] || 'Created' });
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
        confirmDelete(false);
        if (next.op !== 'rename') select([]);
        edit(next);
    }
    function editor(draft: Edit) {
        return (
            <NameEditor
                key={draft.op === 'rename' ? draft.item.ID : draft.op}
                edit={draft}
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
        select(selectedSet.has(f.Path) ? selected.filter((x) => x.ID !== f.ID) : [...selected, f]);
    }
    function enter(f: Item) {
        if (f.Dir) open(f.Path);
        else if (read) {
            scrollPosition.current = scroll.current?.scrollTop ?? 0;
            returnFocus.current =
                scroll.current?.querySelectorAll<HTMLButtonElement>('.filename')[items.indexOf(f)] ?? null;
            showFile({ preview: f.ID });
        }
    }
    function clearSearch() {
        if (queue) filterTransfers('');
        else {
            search('');
            query('');
        }
        finder.current?.focus();
    }
    function paste() {
        if (clip && id === clip.volume) act(clip.op, path, '', clip.paths);
    }
    function hold(op: string) {
        copy({ op, paths, volume: id });
        say({ status: 'info', title: paths.length + ' ready to ' + op });
    }
    function save(chosen = selected) {
        engine
            .save(id, chosen, profile.archiveName)
            .then(() => {
                if (!('showSaveFilePicker' in window))
                    say({ status: 'info', title: 'Sent to browser downloads' });
            })
            .catch(error);
    }
    function warnStorageFull() {
        say({ status: 'warning', title: 'Storage full', detail: 'Free up space before uploading.' });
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
        if (entries.length)
            dropEntries(entries, id, dest)
                .then(() => tick((n) => n + 1))
                .catch(error);
        else enqueue(e.dataTransfer.files, dest);
    }
    function enqueue(batch: FileList | null, dest = path) {
        if (!batch?.length) return;
        if (storageFull) return warnStorageFull();
        for (const file of Array.from(batch))
            engine.add(file, id, join(dest, file.webkitRelativePath || file.name));
    }
    function selectAll() {
        select(selected.length === items.length ? [] : items);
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
            if ((mod && k === 'k') || k === '/') {
                e.preventDefault();
                finder.current?.focus();
                return;
            }
            if (queue) return;
            if (k === 'enter' && (e.target as Element).closest?.('button, a')) return;
            if (mod && k === 'a') {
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
            if (k === 'f2' && selected.length === 1 && write && del) beginEdit({ op: 'rename', item: first });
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
    const [manualCopy, showCopy] = useState('');
    async function copyLink(kind: 'item' | 'download') {
        const href = location.origin + '/' + kind + '/' + first.ID;
        try {
            await navigator.clipboard.writeText(href);
            say({ status: 'success', title: kind === 'item' ? 'Link copied' : 'Download link copied' });
        } catch {
            showCopy(href);
        }
    }
    const actions: FileAction[] = [
        ['Open', FolderOpen, () => enter(first), selected.length === 1 && (first.Dir || read)],
        ['Download', Download, () => save(), read],
        ['Copy link', Link2, () => copyLink('item'), selected.length === 1 && (first.Dir || read)],
        ['Copy download link', FileDown, () => copyLink('download'), selected.length === 1 && read],
        ['Share', Share2, () => share(first), selected.length === 1 && read && !!(rights & 16)],
        ['Copy', Copy, () => hold('copy'), read && write],
        ['Cut', Scissors, () => hold('move'), write && del],
        [
            'Rename',
            Pencil,
            () => beginEdit({ op: 'rename', item: first }),
            selected.length === 1 && write && del,
        ],
        ['Details', Info, () => details(), true],
        ['Delete', Trash2, () => confirmDelete(true), del],
    ];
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
                  ])
                : [
                      ['New folder', FolderPlus, () => beginEdit({ op: 'mkdir' }), write],
                      ['New file', FilePlus2, () => beginEdit({ op: 'create' }), write],
                      ['Paste here', ClipboardPaste, paste, !!clip && clip.volume === id],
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
    function driveButton(v: Volume, index = 0) {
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
                        <b className="volume-code">
                            {Array.from(v.Name)[0]?.toUpperCase()}
                            {index + 1}
                        </b>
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
                <>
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
                                    {...{ path: '', volume: id, current: path, open, version, drop, error }}
                                    currentHasSubfolders={folderWithChildren === path}
                                    visible={treeVisible}
                                    key={id}
                                />
                            )}
                        </div>
                    </div>
                    <StorageUsage usage={usage} hint={compact ? hint : undefined} />
                </>
            )}
            <div className="lower">
                <AccountMenu {...{ profile, error, workspace, reload, signOut, hint }} />
            </div>
        </>
    );
    return (
        <main className={'shell' + (side ? ' switched' : '') + (collapsed ? ' collapsed' : '')}>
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
                        {(!hidden || queue) && (
                            <div className="finder">
                                <Search />
                                <input
                                    placeholder={searchLabel + '…'}
                                    name="search"
                                    autoComplete="off"
                                    spellCheck={false}
                                    onKeyDown={(e) => {
                                        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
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
                        {showTransfers && <TransferIndicator active={active} link={link} />}
                    </header>
                )}
                {queue && (
                    <Transfers
                        {...{ profile, version, link, active }}
                        query={transferSearch}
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
                                {...{ profile, signOut, reload }}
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
                        {...{ parts, open, drop, q, grid, view, write, storageFull, itemCount, trigger }}
                        volume={volume}
                        inspecting={inspecting}
                        toggleDetails={list ? () => details(!inspecting) : undefined}
                        refresh={props.refresh}
                        paste={clip?.volume === id ? paste : undefined}
                    />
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
                        <div className="file-area">
                            {!grid && list && (
                                <div className="row labels">
                                    <input
                                        type="checkbox"
                                        disabled={!items.length}
                                        ref={(box) => {
                                            if (box)
                                                box.indeterminate =
                                                    selected.length > 0 && selected.length < items.length;
                                        }}
                                        checked={items.length > 0 && selected.length === items.length}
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
                                    const chosen = selectedSet.has(f.Path);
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
                                                aria-label={'Select ' + f.Name}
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
                                            <FileCells item={f} grid={grid} read={read} search={!!q} />
                                            <button
                                                className="more"
                                                aria-label={'Actions for ' + f.Name}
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
                                        <Button tone="secondary" onClick={() => load(loadError.after)}>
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
                                                    ? 'Listing disabled'
                                                    : q
                                                      ? 'No matches'
                                                      : 'This folder is empty'}
                                        </h2>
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
                                        <>
                                            This permanently deletes the selected items from{' '}
                                            <b>{join(volume.Name, path)}</b>
                                            {selected.some((x) => x.Dir) &&
                                                ', including everything inside selected folders'}
                                            .
                                        </>
                                    )}{' '}
                                    This cannot be undone.
                                </Confirmation>
                            )}
                            {first && !editing ? (
                                <div className="selection" role="group" aria-label="Selection actions">
                                    <Icon label="Clear selection" icon={X} onClick={() => select([])} />
                                    <b role="status">{selected.length} selected</b>
                                    {selected.every((x) => !x.Dir) && (
                                        <span className="muted truncate">
                                            {bytes(selected.reduce((n, x) => n + x.Size, 0))}
                                        </span>
                                    )}
                                    <div className="ml-auto" />
                                    {actions
                                        .slice(1)
                                        .filter((a) => a[3])
                                        .map(([name, icon, fn]) => (
                                            <Icon key={name} label={name} icon={icon} onClick={fn} />
                                        ))}
                                    <Icon label="Actions" icon={Ellipsis} {...trigger('item')} />
                                </div>
                            ) : (
                                <footer>
                                    <span role="status">{itemCount}</span>
                                    <a className="ml-auto flex items-center gap-2" {...link('shortcuts')}>
                                        <Keyboard /> Keyboard shortcuts
                                    </a>
                                </footer>
                            )}
                        </div>
                        {!mobile && !hidden && (
                            <Reveal open={inspecting} className="details-slot">
                                <Inspector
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
            {sharing && <ShareDialog item={sharing} rights={rights} close={() => share(undefined)} />}
            {manualCopy && <CopyDialog href={manualCopy} close={() => showCopy('')} />}
            {popup.value && (
                <FileMenu menu={popup.value} {...popup.props} options={options} close={closeMenu} />
            )}
            {tooltip}
            {notice.value &&
                createPortal(
                    <div {...notice.props} className="toast">
                        <NoticeIcon status={notice.value.status} />
                        <div role={notice.value.status === 'error' ? 'alert' : 'status'} className="min-w-0">
                            <strong>{notice.value.title}</strong>
                            {notice.value.detail && <div className="muted">{notice.value.detail}</div>}
                        </div>
                        <Icon label="Dismiss notification" icon={X} onClick={() => say(undefined)} />
                    </div>,
                    document.body,
                )}
        </main>
    );
}
