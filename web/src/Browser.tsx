import { motion } from 'motion/react';
import { SidebarHighlight, SidebarNavigation } from './SidebarNavigation';
import { DialogLayer } from './DialogLayer';
import { useTurn } from './motion';
import { UndoList, useUndoList } from './UndoList';
import { Compare } from './Compare';
import { Images } from 'lucide-react';
import { pairType, markingKey, type EditMarkings } from './Photos';
import { useFileReview, type Plan } from './FileReview';
import {
    SecondPane,
    commonRights,
    itemIDs,
    mergePages,
    readPages,
    toggleLoaded,
    reconcileSelection,
    type PaneActions,
    type PaneDetails,
    type PaneLocation,
    type PaneSnapshot,
} from './SecondPane';
import { Columns2, Rows2 } from 'lucide-react';
import { FolderOptions, PathEditor, SelectResults } from './FolderTools';
import { SlidersHorizontal } from 'lucide-react';
import { FileSelect } from './FileSelect';
import { browseLabels, sortFields, useBrowsing } from './Browsing';
import { markings, withMarkings, type FileMarks } from './api';
import { Library as LibraryIcon, FolderSearch } from 'lucide-react';
import { CollectionEditor, LibraryLinks, useLibrary } from './Collections';
import { Favourites, createRecentVisits } from './Favourites';
import { DriveHistory } from './DriveHistory';
import { Star, StarOff, History } from 'lucide-react';
import { useSidebarTooltip } from './SidebarTooltip';
import { StorageUsage, useStorageUsage } from './Storage';
import { Reveal, FoldingBar, usePresence } from './Reveal';
import { ResizablePanel } from './ResizablePanel';
import { Brand } from './Branding';
import {
    Button,
    Icon,
    ActionLink,
    MoreFiles,
    NoticeIcon,
    useMediaQuery,
    type NoticeStatus,
} from './controls';
import {
    useState,
    useEffect,
    useMemo,
    useLayoutEffect,
    useRef,
    useCallback,
    type DragEvent,
    type ReactNode,
} from 'react';
import {
    CircleAlert,
    Eye,
    EyeOff,
    LogOut,
    Link2,
    Share2,
    Users,
    QrCode,
    FileArchive,
    FileDown,
    ListMusic,
    Play,
    ArrowUpDown,
    RotateCcw,
    Keyboard,
    ArrowUp,
    ArrowDown,
    ChevronDown,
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
    request,
    bytes,
    isRaw,
    parentPath,
    join,
    kind,
    message,
    params,
    type Item,
    type Page,
    type Profile,
    type Volume,
} from './api';
import { retries, withDeadline } from './transferRetry';
import { engine, dropEntries, downloadSource, canPause, type Upload, type ArchiveFormat } from './engine';
import { notifyTransfers } from './TransferAlerts';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import { FileToolbar } from './FileToolbar';
import { pasteProblem, useFileClipboard } from './FileClipboard';
import { BatchRename } from './BatchRename';
import { ActiveFilters, Finder, IndexHint, contentFilter, filterParams, type Filters } from './Search';
import {
    useWorkspace,
    isServerSection,
    SettingsLinks,
    personal,
    leaveAfterLogout,
    hasUnsavedChanges,
    confirmDiscard,
    useLeaveWarning,
} from './navigation';
import { AccountMenu, PersonalSettings, UploadPolicy } from './Account';
import { lazyPage } from './LazyPage';
import { useBand, focusRow, useFolderWatch } from './Listing';
import { jobName, useJobs, queueJob, watchJob, type Job } from './Jobs';
import {
    Transfers,
    TransferIndicator,
    activeUploadIDs,
    useUploadHistory,
    type UploadCheck,
} from './Transfers';
import { SharedBrowser } from './SharedBrowser';
import { SharedWithMe } from './DirectShares';
import { ShareDialog, CopyDialog, useLinkStatus, LinkStatus } from './Links';
import { Confirmation } from './Confirmation';
import {
    navigateFiles,
    FileCells,
    FileRows,
    useSortedListing,
    SelectionBar,
    SelectionCount,
    useStackedGridRow,
    FileLabel,
    useListingHints,
    Inspector,
    Viewer,
    ViewerLayer,
    NameEditor,
    type Edit,
} from './FileViews';
import { createPlaylist, type Queue } from './Media';
import { MediaDock, restoreQueue } from './MediaDock';
import { FolderDescription } from './TextPreview';
import { apple, shortcuts } from './Shortcuts';
import { createPortal } from 'react-dom';

const Admin = lazyPage(async () => (await import('./Panels')).Admin, <p role="status">Loading…</p>);

// Match the drawer layout in style.css, including phones rotated to landscape.
const drawerQuery = '(max-width: 800px), (pointer: coarse) and (max-height: 480px)';
// Keep both folders in view on wider phones rotated to landscape.
const stackedQuery = '(max-width: 739px), (max-width: 800px) and (min-height: 481px)';
const openOverlay =
    '#account-menu:popover-open, #search-options:popover-open, .file-popover:popover-open, #recent-actions:popover-open, dialog[open]';

type Toast = {
    check?: string;
    status: NoticeStatus;
    title: ReactNode;
    detail?: ReactNode;
    undo?: string | { endpoint: string; id: string; collection: string } | null;
    action?: { transfer: number | string } | { target: string; volume: string };
};

type TreeProps = {
    showHidden: boolean;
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
function BranchArrow({ open }: { open: boolean }) {
    const ref = useTurn(open ? 90 : 0);
    return <ChevronRight ref={ref} />;
}
function Tree(props: TreeProps) {
    const { path, volume, current, open, version, drop } = props;
    const [items, set] = useState<Pick<Item, 'Path' | 'Name' | 'HasSubfolders'>[]>([]),
        [cursor, more] = useState(''),
        [expanded, toggle] = useState(() => new Set<string>());
    const [failed, setFailed] = useState<string>();
    const request = useRef<AbortController | null>(null);
    const selected = useRef<HTMLDivElement>(null);
    function load(after = '') {
        request.current?.abort();
        setFailed(undefined);
        const controller = new AbortController();
        request.current = controller;
        api<Page>(
            '/files' +
                params({ volume, path, dirs: '1', hidden: props.showHidden ? '1' : '0', cursor: after }),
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
    }, [path, volume, version, props.showHidden]);

    // Follow just this level of the path. A manual collapse lasts until navigation.
    const prefix = path ? path + '/' : '';
    const name = current.startsWith(prefix) ? current.slice(prefix.length).split('/')[0] : '';
    const child = prefix + name;
    useEffect(() => {
        if (name) toggle((old) => (old.has(child) ? old : new Set(old).add(child)));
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
                const on = !!f.HasSubfolders && expanded.has(f.Path);
                return (
                    <div key={f.Path}>
                        <div
                            ref={current === f.Path ? selected : undefined}
                            className={'branch ' + (current === f.Path ? 'selected' : '')}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => drop(e, f.Path)}
                        >
                            {current === f.Path && <SidebarHighlight folder />}
                            {f.HasSubfolders && (
                                <button
                                    aria-label={(on ? 'Collapse ' : 'Expand ') + f.Name}
                                    aria-expanded={on}
                                    onClick={() => {
                                        const next = new Set(expanded);
                                        if (on) next.delete(f.Path);
                                        else next.add(f.Path);
                                        toggle(next);
                                    }}
                                >
                                    <BranchArrow open={on} />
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
function DeleteDialog({
    volume,
    selected,
    cancel,
    confirm,
}: {
    volume: Volume;
    selected: Item[];
    cancel: () => void;
    confirm: () => Promise<void>;
}) {
    const first = selected[0];
    return (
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
            onCancel={cancel}
            confirm={confirm}
        >
            {selected.length === 1 ? (
                <>
                    {volume.Retention ? 'Move to Trash' : 'Permanently delete'}{' '}
                    <b>{join(volume.Name, first.Path)}</b>
                    {first.Dir && ' and all its contents'}?
                </>
            ) : (
                <DeleteTargets items={selected} volume={volume.Name} retained={!!volume.Retention} />
            )}{' '}
            {volume.Retention
                ? 'This drive retains deleted items for ' + volume.Retention + ' days.'
                : 'This cannot be undone.'}
        </Confirmation>
    );
}
function DeleteTargets({ items, volume, retained }: { items: Item[]; volume: string; retained: boolean }) {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
        const parent = parentPath(item.Path);
        if (!groups.has(parent)) groups.set(parent, []);
        groups.get(parent)!.push(item);
    }
    return (
        <>
            {retained ? 'Move these items to Trash?' : 'Permanently delete these items?'}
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
    const sharedDrives = useMemo(() => volumes.filter((v) => !v.Personal), [profile.volumes]);
    const codes = useMemo(() => driveCodes(sharedDrives), [profile.volumes]);
    const byVolume = useMemo(() => new Map(volumes.map((v) => [v.ID, v])), [profile.volumes]);
    const home = volumes.find((v) => v.Personal);
    const [vid, choose] = useState(
        () =>
            initialVolume ||
            (location.pathname === '/history' && new URLSearchParams(location.search).get('volume')) ||
            localStorage.getItem('volume:' + profile.user.ID) ||
            '',
    );
    // Respect a saved choice. Avoid opening an upload-only drive by default.
    const volume = byVolume.get(vid) || sharedDrives.find((v) => v.Rights & 1) || home || sharedDrives[0],
        id = volume?.ID || '',
        driveRights = volume?.Rights || 0;
    const [folderAccess, setFolderAccess] = useState<{ id: string; path: string; rights: number }>();
    const [includeHidden, showDots] = useState(
        () => localStorage.getItem('hidden:' + profile.user.ID) !== '0',
    );
    const showHidden = includeHidden && !volume?.HiddenLocked;
    const noteSetting = 'readme:' + profile.user.ID;
    const [showNotes, setNotes] = useState(() => localStorage.getItem(noteSetting) !== '0');
    const [folderLink, setFolderLink] = useState<{ volume: string; path: string; id: string }>();
    const [playback, setPlayback] = useState<Queue | undefined>(() => restoreQueue(profile.user.ID));
    function play(tracks: Item[], index = 0, converted = false, volume = fromFavourite || id) {
        setPlayback((prior) => ({
            tracks,
            index,
            converted,
            volume,
            request: (prior?.request ?? 0) + 1,
        }));
    }
    useEffect(() => {
        if (
            playback &&
            playback.volume !== 'shared' &&
            !volumes.some((v) => v.ID === playback.volume && (v.Rights & 3) === 3)
        )
            setPlayback(undefined);
    }, [volumes, playback]);
    const [path, setPath] = useState(() =>
            initialItem ? (initialItem.Dir ? initialItem.Path : parentPath(initialItem.Path)) : '',
        ),
        [input, search] = useState(''),
        [q, query] = useState(''),
        [filters, filter] = useState<Filters>();
    const searching = !!(q || filters);
    const rights =
        driveRights &
        (folderAccess?.id === id && folderAccess.path === path ? folderAccess.rights : driveRights);
    const list = !!(driveRights & 1),
        read = !!(rights & 2),
        write = !!(rights & 4);
    const browsing = useBrowsing(profile.user.ID, id, volume?.Browsing ?? profile.browsing, read, path);
    const { sort, desc } = browsing;
    // Show in folder must be able to reveal a file hidden by this view.
    const [revealing, setRevealing] = useState<'raw' | 'file'>();
    const folderFilters = searching || revealing ? '' : browsing.summary;
    const hideRaw = browsing.hideRaw && revealing !== 'raw';
    function toggleDots() {
        if (showHidden && path.split('/').some((n) => n.startsWith('.'))) open('');
        localStorage.setItem('hidden:' + profile.user.ID, showHidden ? '0' : '1');
        showDots(!showHidden);
    }
    const workspace = useWorkspace(
        profile.user.Admin,
        profile.appearance,
        volume?.Name,
        path,
        profile.appearance.ShowUploadProgress ? engine.uploadStatus() : '',
        initialItem?.Dir ? undefined : initialItem,
    );
    const [version, tick] = useState(0);
    const library = useLibrary(volumes, version);
    const { section, link, fileView, showFile, go, libraryID, sharePath } = workspace;
    const libraryName =
        libraryID === 'favourites'
            ? 'Favourites'
            : libraryID === 'recent'
              ? 'Recent'
              : (library.rows.find((c) => c.id === libraryID)?.name ?? 'Collection');
    const savedView = useBrowsing(profile.user.ID, 'library:' + libraryID, profile.browsing, true);

    const fromFavourite = fileView && 'preview' in fileView ? fileView.fromFavourite : undefined;
    const viewerDrive = fromFavourite ? byVolume.get(fromFavourite) : volume;
    const queue = section === 'queue';
    const favourites = section === 'favourites';
    const fromSecond = fileView?.second;
    const keepFavourites = favourites || (!!fromFavourite && !fromSecond);
    const past = section === 'history';
    const shared = section === 'shared';
    const saved = favourites || past || shared;
    const collection = queue || saved;
    const historyDrives = useMemo(
        () => volumes.filter((v) => v.HasHistory && (v.Rights & 3) === 3),
        [profile.volumes],
    );
    const historyID =
        (past && workspace.retained.volume) ||
        historyDrives.find((v) => v.ID === id)?.ID ||
        historyDrives[0]?.ID;
    const historyDrive = historyDrives.find((v) => v.ID === historyID);
    const settings = section && !collection ? section : undefined;
    const [sharedSearchable, setSharedSearchable] = useState(false);
    const [savedSearch, filterSaved] = useState('');
    const [transferSearch, filterTransfers] = useState('');
    const [transferFocus, focusTransfer] = useState<number | string>();
    const searchText = saved ? savedSearch : queue ? transferSearch : input;
    const searchLabel = shared
        ? sharePath
            ? 'Search shared files'
            : 'Search shared items'
        : past
          ? 'Search trash and versions'
          : favourites
            ? libraryID === 'favourites'
                ? 'Search favourites'
                : 'Search ' + libraryName
            : queue
              ? 'Search transfers'
              : 'Search files';
    const scope = path.split('/').pop() || volume?.Name;
    const destination = join(volume?.Name || '', path);
    const [revealTarget, reveal] = useState<string>();
    useEffect(() => {
        if (!queue) filterTransfers('');
        filterSaved('');
    }, [queue, keepFavourites, past, libraryID, shared, sharePath]);
    useEffect(() => {
        // A retry can fail again with the same task key.
        if (transferFocus !== undefined) focusTransfer(undefined);
    }, [transferFocus]);
    const [items, set] = useState<Item[]>([]),
        [cursor, more] = useState(''),
        [revision, setRevision] = useState(''),
        [total, count] = useState(0),
        [folderWithChildren, setFolderWithChildren] = useState<string>(),
        [loading, busy] = useState(true),
        [selected, setSelected] = useState<Item[]>([]);
    const selectionRights = useMemo(
        () => commonRights(selected, rights, driveRights),
        [selected, rights, driveRights],
    );
    const del = !!(selectionRights & 8),
        move = !!(selectionRights & 32) && !!(selectionRights & 4),
        canRead = read && !!(selectionRights & 2);
    const [editing, edit] = useState<Edit>(),
        [deleting, confirmDelete] = useState(false);
    const [selectionCriterion, setSelectionCriterion] = useState('');
    function select(next: Item[], criterion = '') {
        setSelectionCriterion(criterion);
        confirmDelete(false);
        edit(undefined);
        setSelected(next);
    }
    function targetForMenu(item: Item) {
        if (selectedSet.has(item.ID)) return;
        select([item]);
        if (selected.length) return () => select(selected, selectionCriterion);
    }
    useEffect(() => {
        if (!write || (!move && editing?.op === 'rename')) edit(undefined);
        if (!del) confirmDelete(false);
    }, [write, del, move]);
    const [folderTools, showFolderTools] = useState(false);
    const stacked = useMediaQuery(stackedQuery);
    const mobile = useMediaQuery(drawerQuery);
    const compact = collapsed && !mobile;
    const { hint, tooltip } = useSidebarTooltip(compact);
    const [targetPane, setSecond] = useState<PaneLocation>();
    const paneMotion = usePresence(targetPane);
    const second = paneMotion.value;
    const incoming = useRef<PaneLocation | undefined>(undefined);
    const otherDrive = volumes.find((v) => v.ID === second?.id && v.Rights & 1);
    const showingSplit = !!(second && otherDrive && list);
    const split = showingSplit && !!targetPane;
    const foldTools = useMediaQuery(
        split && !stacked ? '(max-height: 360px)' : '(min-width: 520px) and (max-height: 288px)',
    );
    const secondMenu = useFileMenu();
    const [secondActive, activateSecond] = useState(false);
    const [secondWritable, setSecondWritable] = useState(false);
    const secondaryUpload = split && secondActive;
    const uploadDrive = secondaryUpload ? otherDrive : volume;
    const uploadPath = secondaryUpload ? second.path : path;
    const canUpload = secondaryUpload ? secondWritable : write;
    const uploadName = join(uploadDrive?.Name ?? '', uploadPath);
    const uploadTarget = useRef<{ drive: Volume; path: string } | undefined>(undefined);
    function focusPane(event: { target: EventTarget }) {
        if (split && event.target instanceof Element && event.target.closest('.directory'))
            activateSecond(!!event.target.closest('.second-pane'));
    }
    useLayoutEffect(() => {
        showFolderTools(false);
        if (!split) {
            activateSecond(false);
            secondMenu.close();
        }
    }, [split]);
    const [inspect, inspectFiles] = useState(() => localStorage.inspector === 'open');
    const direct =
        (fromFavourite || initialVolume === id) && fileView && 'preview' in fileView
            ? fileView.direct
            : undefined;
    // A linked file may be past page one. Never scan the entire folder to open it.
    const hints = useListingHints(items);
    const previewing = !!fileView && 'preview' in fileView;
    const filesInView = useMemo(
        () => (previewing ? items.filter((x) => !x.Dir && (x.Rights ?? rights) & 2) : []),
        [items, rights, previewing],
    );
    const duplicateGroups = useMemo(() => {
        const groups = new Map<string, number>();
        if (filters?.duplicates)
            for (const item of items) {
                if (item.Duplicate && !groups.has(item.Duplicate))
                    groups.set(item.Duplicate, groups.size + 1);
            }
        return groups;
    }, [items, filters]);
    const linked =
        direct ??
        (fileView && 'preview' in fileView
            ? (fileView.description ?? selected.find((f) => f.ID === fileView.preview && !f.Dir))
            : undefined);
    const standalone = linked && (!!fromFavourite || !filesInView.some((f) => f.ID === linked.ID));
    const previewFiles = standalone ? [linked] : filesInView;
    const closeView = () => {
        if ((direct || !window.navigation) && !confirmDiscard()) return;
        if (direct && !fromFavourite) go();
        else history.back();
    };
    const previewIndex =
        fileView &&
        'preview' in fileView &&
        (fromFavourite ? viewerDrive && (viewerDrive.Rights & 3) === 3 : read && list)
            ? previewFiles.findIndex((x) => x.ID === fileView.preview)
            : -1;
    const [linkedEdit, setLinkedEdit] = useState<{ id: string; marks: FileMarks }>();
    const currentFile = previewFiles[previewIndex];
    const recentID =
        currentFile?.ID ||
        (!section && !fileView && !searching && folderLink?.volume === id && folderLink.path === path
            ? folderLink.id
            : '');
    const [visits] = useState(createRecentVisits);
    useEffect(() => {
        if (recentID) visits.record(recentID);
    }, [recentID, visits]);
    useEffect(() => {
        const flush = () => void visits.flush();
        window.addEventListener('pagehide', flush);
        return () => {
            window.removeEventListener('pagehide', flush);
            flush();
        };
    }, [visits]);
    const preview =
        standalone && linkedEdit && currentFile?.ID === linkedEdit.id
            ? withMarkings(currentFile, linkedEdit.marks)
            : currentFile;
    useEffect(() => {
        setLinkedEdit(undefined);
    }, [direct?.ID]);
    useEffect(() => {
        if (fromFavourite && !preview) history.back();
    }, [fromFavourite, preview]);
    const detailView = !!fileView && 'details' in fileView && list;
    const inspecting = list && !section && !preview && (detailView || (!mobile && !split && inspect));
    function details(show = true) {
        if (detailView) {
            history.back();
            return;
        }
        if (mobile || split) {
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
        if (direction > 0 && retryNext) {
            void load(cursor);
            return;
        }
        const next = previewFiles[previewIndex + direction];
        if (!next || !confirmDiscard()) return;
        // Commit navigation immediately, even while the previous image is decoding.
        showFile({
            preview: next.ID,
            direct: direct ? next : undefined,
            fromFavourite,
            second: !!fromSecond,
        });
    }
    const { grid, columns, density } = browsing;
    const view = (grid: boolean) => browsing.save({ grid });
    const [viewOptions, showOptions] = useState(false);

    const { menu, trigger, context, close: closeMenu } = useFileMenu();
    const {
        clip,
        copy,
        consume,
        changed: notifyTabs,
    } = useFileClipboard(profile.user.ID, () => tick((n) => n + 1));
    const [renaming, renameBatch] = useState<{ volume: string; paths: string[]; secondary?: boolean }>();
    const [removing, remove] = useState<{ volume: Volume; path: string; items: Item[] }>();
    const [otherDetails, inspectOther] = useState<PaneDetails>();
    const internalDrag = useRef<{ volume: string; paths: string[] } | null>(null);
    const [pasting, pasteBusy] = useState(false);
    const [toast, say] = useState<Toast>(),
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
    const scopeKey = JSON.stringify([
        id,
        path,
        q,
        filters,
        folderFilters,
        sort,
        desc,
        list,
        showHidden,
        hideRaw,
    ]);
    const [loadedScope, setLoadedScope] = useState('');
    const clipboardBar = useRef<HTMLDivElement>(null);
    const pasteButton = useRef<HTMLButtonElement>(null);
    const listingRequest = useRef<AbortController | null>(null),
        loadedPages = useRef(1);
    const files = useRef<HTMLInputElement>(null),
        folder = useRef<HTMLInputElement>(null),
        finder = useRef<HTMLInputElement>(null),
        last = useRef(0),
        scroll = useRef<HTMLDivElement>(null);
    const scrollPosition = useRef(0);
    // Re-list on return. Cache positions only, never file data or permissions.
    type Position = { top: number; pages: number; focused?: string; activate?: boolean };
    const positions = useRef(new Map<string, Position>());
    const returning = useRef<Position | undefined>(undefined);
    const position = useMemo<Position>(() => ({ top: 0, pages: 1 }), [scopeKey]);
    useLayoutEffect(() => {
        const cache = positions.current;
        const saved = cache.get(scopeKey);
        returning.current = saved;
        if (saved) Object.assign(position, saved);
        cache.delete(scopeKey);
        cache.set(scopeKey, position);
        if (cache.size > 80) cache.delete(cache.keys().next().value!);
    }, [position, scopeKey]);
    const returnFocus = useRef<HTMLElement | null>(null);
    const [loadError, setLoadError] = useState<{ message: string; after: string }>();
    const drawerButton = useRef<HTMLButtonElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const workspacePane = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        if (!settings || (mobile && !side)) return;
        document
            .querySelector('#sidebar .sidebar-page:not([inert]) .admin-links [aria-current]')
            ?.scrollIntoView({ block: 'nearest' });
    }, [settings, mobile, side]);
    const drawerOpen = useRef(false);
    useLayoutEffect(() => {
        if (side) closeButton.current?.focus();
        else if (drawerOpen.current) drawerButton.current?.focus();
        drawerOpen.current = side;
    }, [side, mobile]);
    const hidden = !!(section || preview || detailView);
    const sortArrow = useTurn(desc ? 180 : 0);
    useStackedGridRow(scroll, showingSplit && stacked && grid && !hidden, items);
    useLayoutEffect(() => {
        if (!hidden && scroll.current) scroll.current.scrollTop = scrollPosition.current;
    }, [hidden]);
    useLayoutEffect(() => {
        const saved = returning.current;
        const root = scroll.current;
        if (
            !root ||
            !saved ||
            loading ||
            loadedScope !== scopeKey ||
            hidden ||
            (!items.length && !saved.activate)
        )
            return;
        returning.current = undefined;
        if (revealTarget) return;
        root.scrollTop = saved.top;
        scrollPosition.current = root.scrollTop;
        if (saved.activate) root.focus({ preventScroll: true });
        if (saved.focused && (document.activeElement === document.body || document.activeElement === root)) {
            const index = items.findIndex((item) => item.ID === saved.focused);
            if (index >= 0) focusRow(root, index, '.filename', true);
        }
    }, [loadedScope, scopeKey, loading, items, hidden, revealTarget]);
    const { displayed, windowed, sorting, captureOrder } = useSortedListing(
        scroll,
        grid,
        JSON.stringify([
            id,
            path,
            q,
            filters,
            hidden,
            folderFilters,
            showHidden,
            hideRaw,
            list,
            volume?.RulesRevision,
        ]),
        items,
        total,
        loading,
    );
    // Move focus with the active pane. Keep the initiating file focused on return.
    const mounted = useRef(false);
    const pane = sharePath
        ? '.shared-browser'
        : preview
          ? '.viewer'
          : detailView
            ? '.inspector'
            : favourites
              ? '.favourites .listing'
              : section
                ? '.admin-page'
                : '.listing';
    useLayoutEffect(() => {
        if (!mounted.current) {
            mounted.current = true;
            return;
        }
        const target = returnFocus.current;
        if (favourites && target?.isConnected && target.closest('.favourites')) {
            target.focus({ preventScroll: true });
            returnFocus.current = null;
        } else if (
            pane === '.listing' &&
            target?.isConnected &&
            (scroll.current?.contains(target) || target.closest('.second-pane'))
        ) {
            target.focus({ preventScroll: true });
        } else if (pane !== '.listing' || document.activeElement === document.body) {
            workspacePane.current?.querySelector<HTMLElement>(pane)?.focus({ preventScroll: true });
        }
        if (pane === '.listing') returnFocus.current = null;
    }, [pane, section, path, id]);
    const reviewing = !!editing || deleting;
    useBand(scroll, {
        items,
        selected,
        select,
        scope: scopeKey,
        disabled: hidden || reviewing || !list || !volume,
    });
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
    function jobNotice(job: Job) {
        const failed = job.state === 'failed';
        const kind = jobName(job.kind);
        if (job.undo) recentActions.remember(job.undo, kind + ' · ' + job.label);
        say((current) =>
            current?.status === 'error' && !failed
                ? current
                : {
                      status: failed ? 'error' : job.state === 'done' ? 'success' : 'info',
                      title: kind + (failed ? ' failed' : job.state === 'done' ? ' complete' : ' cancelled'),
                      detail: failed ? (
                          <>
                              <bdi>{job.stoppedAt || job.label}</bdi> · {job.error}
                          </>
                      ) : (
                          job.label
                      ),
                      action: failed ? { transfer: job.id } : undefined,
                      undo: job.undo,
                  },
        );
    }
    function pendingJob(id: string) {
        say((current) =>
            current?.status === 'error'
                ? current
                : {
                      status: 'info',
                      title: 'Job queued',
                      detail: 'Continuing on the server.',
                      action: { transfer: id },
                  },
        );
    }
    const jobs = useJobs(false, refreshHistory, queue, jobNotice, reverse);
    const refresh = useCallback(() => {
        refreshHistory();
        select([]);
    }, []);
    const open = (p: string, next = id, push = false) => {
        if ((fileView || sharePath) && !confirmDiscard()) return false;
        if (section || fileView) go();
        else if (push || p !== path || next !== id || searching)
            history.pushState({ folder: { volume: next, path: p } }, '', '/');
        activateSecond(false);
        if (next !== id) choose(next);
        setRevealing(undefined);
        search('');
        query('');
        filter(undefined);
        setPath(p);
        reveal(undefined);
        select([]);
        closeMenu();
        toggle(false);
        return true;
    };
    useLayoutEffect(() => {
        if (section || !id) return;
        const folder = { volume: id, path, q, filters };
        if (fileView) {
            // A direct item URL has no folder entry on its initial load.
            if (direct && !history.state?.folder) history.replaceState({ folder, fileView }, '');
            return;
        }
        const href = !path
            ? '/drive/' + id
            : folderLink?.volume === id && folderLink.path === path
              ? '/item/' + folderLink.id
              : undefined;
        history.replaceState({ folder }, '', href);
    }, [id, path, section, fileView, folderLink, q, filters]);
    useEffect(() => {
        function restore() {
            const folder = history.state?.folder;
            if (!folder || !volumes.some((v) => v.ID === folder.volume)) return;
            if (
                folder.volume === id &&
                folder.path === path &&
                (folder.q || '') === q &&
                JSON.stringify(folder.filters) === JSON.stringify(filters)
            )
                return;
            choose(folder.volume);
            setRevealing(undefined);
            localStorage.setItem('volume:' + profile.user.ID, folder.volume);
            setPath(folder.path);
            search(folder.q || '');
            query(folder.q || '');
            filter(folder.filters);
            reveal(undefined);
        }
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [id, path, profile, q, filters]);
    useEffect(() => {
        if (vid !== id) {
            choose(id);
            setRevealing(undefined);
            setPath('');
            search('');
            query('');
            filter(undefined);
        }
    }, [id]);
    // Only reset the workspace on entry and exit. Stepping between photos
    // must not queue a second set of updates for each key press.
    useEffect(() => {
        say(undefined);
        toggle(false);
        closeMenu();
        secondMenu.close();
        edit(undefined);
        confirmDelete(false);
        hover(undefined);
    }, [section, !!fileView, sharePath]);
    useEffect(() => {
        if (!mobile) toggle(false);
    }, [mobile]);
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
                canUpload &&
                !section &&
                !preview &&
                !detailView &&
                !editing &&
                !deleting &&
                !menu &&
                !secondMenu.menu &&
                !document.querySelector(openOverlay) &&
                !(
                    e.target instanceof Element &&
                    e.target.closest('input:not([type=checkbox]),textarea,select,[contenteditable]')
                ) &&
                !e.defaultPrevented &&
                e.clipboardData?.files.length
            ) {
                e.preventDefault();
                enqueue(e.clipboardData.files, uploadPath, uploadDrive);
            }
        };
        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
    });
    const selectedSet = useMemo(() => itemIDs(selected), [selected]);
    const visible = useMemo(
        () =>
            selectedSet.size ? items.reduce((count, item) => count + Number(selectedSet.has(item.ID)), 0) : 0,
        [items, selectedSet],
    );
    const offPage = selected.length - visible;
    const pageSummary =
        (offPage > 0 ? offPage + ' outside this page · ' : '') +
        items.length +
        ' of ' +
        total +
        ' loaded · ' +
        Math.max(0, total - selected.length) +
        ' unselected';
    useLayoutEffect(() => {
        if (!selectionCriterion) return;
        scroll.current?.querySelector('.entry.chosen')?.scrollIntoView({ block: 'nearest' });
    }, [selectionCriterion]);
    const allLoaded = items.length > 0 && visible === items.length;
    const active = engine.tasks.filter((t) => t.state !== 'Completed');
    const nextCheck = useRef(0);
    const [checks, setChecks] = useState<UploadCheck[]>([]);
    useLeaveWarning(checks.length > 0 || active.some((t) => canPause(t) || (t.state === 'Paused' && !t.id)));
    let unfinished = 0;
    if (uploads.history?.length) {
        const activeIDs = activeUploadIDs(active);
        for (const row of uploads.history) if (row.state !== 'done' && !activeIDs.has(row.id)) unfinished++;
    }
    const listingParams: Record<string, string> = useMemo(
        () => ({
            ...filterParams(filters),
            ...(folderFilters && { defaults: '1' }),
            hidden: showHidden ? '1' : '0',
            hideRaw: hideRaw ? '1' : '0',
            volume: id,
            path,
            sort,
            q,
            desc: desc ? '1' : '0',
        }),
        [filters, folderFilters, showHidden, hideRaw, id, path, sort, q, desc],
    );
    const load = useCallback(
        async (after = '') => {
            if (after && listingRequest.current) return;
            listingRequest.current?.abort();
            setLoadError(undefined);
            if (!id || !list) {
                set([]);
                count(0);
                busy(false);
                return;
            }
            const { signal } = (listingRequest.current = new AbortController());
            busy(true);
            try {
                // Keep the loaded portion on a background refresh, including edits or previews past page one.
                const incomingPane = incoming.current;
                const snapshot =
                    !after &&
                    incomingPane?.id === id &&
                    incomingPane.path === path &&
                    (incomingPane.q || '') === q &&
                    JSON.stringify(incomingPane.filters) === JSON.stringify(filters)
                        ? incomingPane.resume
                        : undefined;
                const pages = after ? 1 : (snapshot?.pages ?? loadedPages.current);
                const result = await readPages(
                    { ...listingParams, watch: searching ? '0' : '1' },
                    after,
                    pages,
                    signal,
                    (page) => {
                        setRevision(page.revision ?? '');
                        setFolderAccess({ id, path, rights: page.rights ?? driveRights });
                        if (page.folderID) setFolderLink({ volume: id, path, id: page.folderID });
                    },
                );
                if (!result || signal.aborted) return;
                const { page, rows, count: loaded } = result;
                if (snapshot) {
                    const verified = await reconcileSelection(
                        snapshot.selected,
                        rows,
                        page.cursor,
                        listingParams,
                        signal,
                    );
                    if (signal.aborted) return;
                    setSelected(verified);
                    returning.current = {
                        top: snapshot.top,
                        pages: loaded,
                        focused: snapshot.focused,
                        activate: true,
                    };
                }
                if (!after && incoming.current === incomingPane) incoming.current = undefined;
                loadedPages.current = after ? loadedPages.current + 1 : loaded;
                position.pages = loadedPages.current;
                set((old) => (after || loaded > 1 ? mergePages(after ? old : [], rows) : rows));
                // Folders sort first, including those outside the sidebar's loaded page.
                if (!after && !searching) setFolderWithChildren(rows[0]?.Dir ? path : undefined);
                setLoadedScope(scopeKey);
                count(page.total);
                more(page.cursor);
            } catch (e) {
                if (!signal.aborted) setLoadError({ message: message(e), after });
            } finally {
                if (!signal.aborted) {
                    listingRequest.current = null;
                    busy(false);
                }
            }
        },
        [listingParams, version, list, driveRights, volume?.RulesRevision],
    );
    useEffect(() => {
        loadedPages.current = position.pages;
        setLoadedScope('');
        last.current = 0;
        count(0);
        set([]);
        more('');
        scrollPosition.current = 0;
        if (scroll.current) scroll.current.scrollTop = 0;
    }, [id, path, sort, q, filters, folderFilters, desc, list, showHidden, hideRaw]);
    useLayoutEffect(() => {
        select([]);
        if (!list) {
            search('');
            query('');
            filter(undefined);
        }
        if (!read && contentFilter(filters)) filter(undefined);
    }, [id, path, q, filters, folderFilters, hideRaw, list, read]);
    useEffect(() => {
        if (!selected.length || loading || loadError || loadedScope !== scopeKey) return;
        // Index just the selection, even when thousands of rows are loaded.
        const byID = new Map<string, Item | undefined>();
        const unseen = cursor ? new Set<string>() : undefined;
        for (const old of selected) {
            byID.set(old.ID, undefined);
            unseen?.add(old.Path);
        }
        for (const item of items) {
            if (byID.has(item.ID)) byID.set(item.ID, item);
            unseen?.delete(item.Path);
        }
        const current: Item[] = [];
        for (const old of selected) {
            const item = byID.get(old.ID);
            // A re-sort can push selected IDs onto the next page.
            if (item?.Path === old.Path) current.push(item);
            else if (!item && unseen?.has(old.Path)) current.push(old);
        }
        if (current.length !== selected.length) select(current);
        else setSelected(current);
    }, [items, loading, cursor, loadError, loadedScope, scopeKey]);
    // Direct visits to settings don't need a folder behind them.
    // Once opened, keep its rows, scroll position and refreshes across navigation.
    const [hasBrowsed, setHasBrowsed] = useState(!settings);
    const listingActive = hasBrowsed || !settings;
    useEffect(() => {
        if (!listingActive) return;
        setHasBrowsed(true);
        void load();
        return () => listingRequest.current?.abort();
    }, [load, listingActive]);
    useFolderWatch(scroll, {
        volume: id,
        path,
        sort,
        revision,
        items,
        paused:
            hidden || reviewing || searching || loading || !!menu || !!loadError || loadedScope !== scopeKey,
        refresh: () => {
            if (!listingRequest.current) void load();
        },
    });
    // The listing and its retry control are hidden while a file is open.
    const atPageEnd = !!preview && !standalone && previewIndex === previewFiles.length - 1 && !!cursor;
    const retryNext = atPageEnd && loadError?.after === cursor;
    useEffect(() => {
        if (atPageEnd && !loading && !loadError && !listingRequest.current && loadedScope === scopeKey)
            void load(cursor);
    }, [atPageEnd, cursor, loading, loadError, loadedScope, scopeKey, load]);
    useEffect(() => {
        if (input) reveal(undefined);
        const t = setTimeout(() => query(input.trim()), 250);
        return () => clearTimeout(t);
    }, [input]);
    useEffect(() => {
        // Refreshing the workspace also walks account storage and reloads
        // the folder tree. Keep one timer during a batch, then flush promptly
        // when the last upload finishes, pauses or fails.
        let refresh: number | undefined;
        engine.changed = () => {
            const busy = engine.tasks.some((t) => !t.source && canPause(t));
            if (busy && refresh !== undefined) return;
            clearTimeout(refresh);
            refresh = window.setTimeout(
                () => {
                    refresh = undefined;
                    refreshHistory();
                },
                busy ? 2000 : 200,
            );
        };
        return () => {
            clearTimeout(refresh);
            engine.changed = () => {};
        };
    }, [refreshHistory]);
    useEffect(() => {
        void engine.recoverCancellation(profile.user.ID).catch(error);
    }, [profile.user.ID, error]);
    useEffect(() => {
        engine.update = () => render((n) => n + 1);
        engine.idle = (failed) => notifyTransfers(profile.user.ID, profile.appearance.AppName, failed);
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
            const source = byVolume.get(task.volume);
            const drive = source?.Name ?? 'Unavailable volume';
            const detail = task.source ? downloadSource(task, drive) : join(drive, task.path);
            const renamed = task.localName && (task.archive || task.localName !== task.path.split('/').pop());
            const title = renamed ? (
                <>
                    Downloaded as <bdi>{task.localName}</bdi>
                </>
            ) : task.source ? (
                'Downloaded'
            ) : task.skipped === 'identical' ? (
                'Identical file already present'
            ) : task.skipped ? (
                'Kept the newer or matching file'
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
            engine.update = engine.completed = engine.uploadFailed = () => {};
            engine.idle = () => {};
        };
    }, [profile.volumes, profile.user.ID, profile.appearance.AppName]);
    useEffect(() => {
        if (!toast || (toast.check && !toast.action)) return;
        const t = setTimeout(
            () => {
                if (!notice.props.ref.current?.matches(':focus-within')) say(undefined);
            },
            toast.undo ? 15000 : toast.action ? 9000 : 4500,
        );
        return () => clearTimeout(t);
    }, [toast]);
    const recentActions = useUndoList(profile.user.ID);
    const [undoing, undoBusy] = useState(false);
    async function reverse(id: NonNullable<Toast['undo']>) {
        if (undoing) return;
        undoBusy(true);
        try {
            if (typeof id !== 'string') {
                await api(id.endpoint, { ids: [id.id] }, 'PUT');
                say({ status: 'success', title: 'Restored to ' + id.collection });
                return;
            }
            const result = await api<{ count: number; job?: string }>('/undo/' + id + '?background=1', {});
            recentActions.remove(id);
            jobs.reload();
            if (result.job) {
                watchJob(result.job, {
                    pending: pendingJob,
                    finished: (job) => {
                        if (job.state !== 'done') return jobNotice(job);
                        say({ status: 'success', title: 'Undone', detail: result.count + ' restored' });
                        reload();
                    },
                });
                return;
            }
            say({
                status: 'success',
                title: 'Undone',
                detail: result.count + ' ' + (result.count === 1 ? 'item' : 'items') + ' restored',
            });
            reload();
        } catch (e) {
            if (typeof id === 'string' && e instanceof ApiError && e.status === 404) recentActions.remove(id);
            const done = e instanceof ApiError ? e.failedIndex : undefined;
            say({
                status: 'error',
                title: 'Couldn’t finish undo',
                detail: (done ? done + ' already restored. ' : '') + message(e),
                undo: e instanceof ApiError && e.status === 404 ? null : id,
            });
        } finally {
            refresh();
            undoBusy(false);
        }
    }
    const [batch, report] = useState<{
        job: string;
        op: string;
        to: string;
        volume: string;
        chosen: string[];
        from: string;
        target: string;
        skipped: Set<number>;
        completed: number;
        retry: string[];
        failed: number;
        error: string;
    }>();
    const fileReview = useFileReview();
    const [comparison, compare] = useState<{ items: Item[]; secondary?: string }>();
    async function act(
        op: string,
        to = path,
        name = '',
        chosen = paths,
        from = id,
        targetID = id,
        secondary = false,
        retryOf?: string,
    ) {
        const skipped = new Set<number>();
        try {
            const mutation = {
                op: op === 'group' ? 'move' : op,
                newFolder: op === 'group',
                volume: from,
                toVolume: from === targetID ? undefined : targetID,
                to,
                name,
                paths: chosen,
            };
            const targetDrive = byVolume.get(targetID);
            const plan = await api<Plan>('/files/plan', mutation);
            const decisions = await fileReview.review({
                plan,
                paths: chosen,
                action: (
                    {
                        group: 'New folder with selection',
                        mkdir: 'Create folder',
                        create: 'Create file',
                        delete: 'Delete',
                        rename: 'Rename',
                        copy: 'Copy',
                        move: 'Move',
                    } as Record<string, string>
                )[op],
                destination: join(targetDrive?.Name ?? '', to),
                retention: targetDrive?.Retention,
            });
            if (!decisions) {
                if (!secondary && (op === 'rename' || op === 'create' || op === 'mkdir')) edit(undefined);
                return;
            }
            plan.conflicts.forEach((c, i) => {
                if (decisions[i] === 'skip') skipped.add(c.index);
            });
            const operation = { ...mutation, decisions, proof: plan.proof };
            const complete = (
                summary: { target: string; completed: number; skipped: number },
                undo?: string | null,
            ) => {
                const labels: Record<string, string> = {
                    copy: 'Copied',
                    group: 'Moved to new folder',
                    move: 'Moved',
                    delete: targetDrive?.Retention ? 'Moved to Trash' : 'Deleted',
                    rename: 'Renamed',
                };
                const creating = op === 'mkdir' || op === 'create';
                const locating =
                    (searching || targetID !== id) && (creating || op === 'move' || op === 'copy');
                const target = summary.target;
                const single = chosen.find((_, i) => !skipped.has(i));
                recentActions.remember(
                    undo,
                    labels[op] + ' · ' + (summary.completed === 1 ? single : summary.completed + ' items'),
                );
                say((current) =>
                    current?.status === 'error' && !retryOf
                        ? current
                        : {
                              status: 'success',
                              title: !summary.completed ? 'Skipped' : labels[op] || 'Created',
                              undo,
                              detail: summary.skipped
                                  ? summary.completed + ' completed · ' + summary.skipped + ' skipped'
                                  : locating
                                    ? join(targetDrive?.Name ?? '', chosen.length === 1 ? target : to)
                                    : undefined,
                              action:
                                  locating && list && !!target && chosen.length === 1
                                      ? { target, volume: targetID }
                                      : undefined,
                          },
                );
            };
            if (['move', 'copy', 'group', 'delete'].includes(op)) {
                await queueJob(
                    { operation },
                    {
                        pending: pendingJob,
                        finished: (job) => {
                            notifyTabs();
                            if (job.state === 'done') {
                                // A reviewed retry is a fresh job. Retire the stale Retry
                                // control only after the remaining items have succeeded.
                                if (retryOf)
                                    void api('/jobs/' + retryOf, { action: 'dismiss' }).then(
                                        jobs.reload,
                                        jobs.reload,
                                    );
                                complete(
                                    {
                                        target: job.target ?? '',
                                        completed: job.total - (job.skipped ?? 0),
                                        skipped: job.skipped ?? 0,
                                    },
                                    job.undo,
                                );
                                return;
                            }
                            if (
                                job.state === 'failed' &&
                                chosen.length > 1 &&
                                chosen[job.done] &&
                                op !== 'group'
                            ) {
                                const failed = job.done;
                                report({
                                    job: job.id,
                                    skipped,
                                    completed: failed - [...skipped].filter((i) => i < failed).length,
                                    retry: chosen.filter((_, i) => i >= failed && !skipped.has(i)),
                                    op,
                                    to,
                                    volume: id,
                                    chosen,
                                    from,
                                    target: targetID,
                                    failed,
                                    error: job.error || 'Operation failed',
                                });
                            }
                            jobNotice(job);
                        },
                    },
                );
                if (batch?.volume === id && batch.op === op) report(undefined);
                if (op === 'move' || op === 'copy') consume(chosen);
                if (!secondary) {
                    captureOrder();
                    clearSelection();
                }
                return;
            }
            const result = await request('/files', operation);
            if (secondary) refreshHistory();
            else {
                captureOrder();
                refresh();
            }
            complete(await result.json(), result.headers.get('X-Lunaris-Undo'));
        } catch (e) {
            if (!secondary || op === 'delete') refreshHistory();
            if (op !== 'copy' && op !== 'move') throw e;
            if (
                chosen.length === 1 &&
                e instanceof ApiError &&
                e.status === 409 &&
                e.message === 'Destination exists'
            ) {
                const file = chosen[0].split('/').pop();
                say({
                    status: 'error',
                    title: 'Name already in use',
                    detail: (
                        <>
                            <bdi>{file}</bdi> already exists in <bdi>{join(volume.Name, to)}</bdi>. Nothing
                            was replaced. Rename the source or choose another folder.
                        </>
                    ),
                });
            } else error(e);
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
                captureSort={sort === 'captured'}
                destination={searching && draft.op !== 'rename' ? destination : undefined}
                cancel={() => edit(undefined)}
                submit={async (name) => {
                    if (draft.op === 'playlist') {
                        createPlaylist(name, draft.tracks, path, id);
                        edit(undefined);
                        return;
                    }
                    if (draft.op === 'group') {
                        await act('group', join(path, name), '', draft.paths);
                        edit(undefined);
                        return;
                    }
                    return draft.op === 'rename'
                        ? act('rename', path, name, [draft.item.Path])
                        : act(draft.op, path, '', [join(path, name)]);
                }}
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
    function previewFile(f: Item) {
        scrollPosition.current = scroll.current?.scrollTop ?? 0;
        returnFocus.current =
            scroll.current?.querySelector<HTMLButtonElement>(
                '[data-file-index="' + items.indexOf(f) + '"] .filename',
            ) ?? null;
        showFile({ preview: f.ID });
    }
    function enter(f: Item) {
        if (f.Dir) {
            position.focused = f.ID;
            position.top = scroll.current?.scrollTop ?? 0;
            open(f.Path);
        } else if ((f.Rights ?? rights) & 2) {
            if (kind(f.Name, true) === 'audio') play([f]);
            else previewFile(f);
        } else {
            select([f]);
            details();
        }
    }
    function showInFolder(target: string, volume = id) {
        const parent = parentPath(target);
        if (!open(parent, volume)) return;
        setRevealing(isRaw(target) ? 'raw' : 'file');
        // An unchanged folder keeps its listing mounted while Transfers is open.
        // Recheck it before focusing a path that may have changed on disk.
        if (listingActive && parent === path && volume === id && !searching) {
            setLoadedScope('');
            set([]);
            count(0);
            more('');
            load();
        }
        reveal(target);
    }
    function followNotice(action: NonNullable<Toast['action']>) {
        if ((settings || (preview && 'transfer' in action)) && !confirmDiscard()) return;
        say(undefined);
        if ('transfer' in action) {
            filterTransfers('');
            focusTransfer(action.transfer);
            go('queue');
        } else showInFolder(action.target, action.volume);
    }
    useEffect(() => {
        if (!revealTarget || loading || hidden || loadError || loadedScope !== scopeKey || searching) return;
        const index = items.findIndex((f) => f.Path === revealTarget);
        if (index < 0) {
            if (cursor) void load(cursor);
            return;
        }
        select([items[index]]);
        focusRow(scroll.current, index);
        reveal(undefined);
    }, [items, revealTarget, loading, hidden, loadError, loadedScope, scopeKey, searching]);
    const pendingSearchFocus = useRef(false);
    useEffect(() => {
        if (!pendingSearchFocus.current || loading || input.trim() !== q || loadedScope !== scopeKey) return;
        pendingSearchFocus.current = false;
        if (!hidden && document.activeElement === finder.current)
            scroll.current?.querySelector<HTMLElement>('.entry .filename')?.focus();
    }, [loading, input, q, loadedScope, scopeKey, hidden]);
    function clearSearch() {
        if (saved) filterSaved('');
        else if (queue) filterTransfers('');
        else {
            search('');
            query('');
            filter(undefined);
        }
        finder.current?.focus();
    }
    function paste() {
        if (!clip || !canPaste || pasting) return;
        pasteBusy(true);
        act(clip.op, path, '', clip.paths, clip.volume, id).finally(() => pasteBusy(false));
    }
    function hold(op: 'copy' | 'move') {
        if (paths.length > 5000) return error('Choose up to 5,000 items.');

        const locations = new Set(paths.map(parentPath));
        const parent = locations.values().next().value;
        const source =
            locations.size > 1
                ? volume.Name + ' · ' + locations.size + ' folders'
                : parent
                  ? join(volume.Name, parent)
                  : volume.Name;
        copy({
            op,
            paths,
            volume: id,
            source,
            directory: paths.length === 1 && first.Dir,
            rights: selectionRights,
        });
    }
    function save(chosen = selected, format: 'auto' | ArchiveFormat = 'auto', source = id) {
        engine
            .save(source, chosen, profile.archiveName, format)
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
    function announceUpload(dest: string, drive = volume) {
        say({
            status: 'info',
            title: 'Keep this tab open while uploading',
            detail: 'To ' + join(drive.Name, dest) + ' · Only recorded uploads can be resumed in Transfers.',
        });
    }
    function drop(e: DragEvent, dest: string, destination: Volume = volume) {
        e.stopPropagation();
        e.preventDefault();
        hover(undefined);
        if (!(destination.Rights & 4)) return error('Write access required');
        const local = e.dataTransfer.getData('application/x-lunaris');
        if (local) {
            // Only accept paths from this tab's own drag, never a drop payload.
            const source = internalDrag.current;
            internalDrag.current = null;
            if (source)
                act(e.altKey ? 'copy' : 'move', dest, '', source.paths, source.volume, destination.ID);
            return;
        }
        if (storageFull) return warnStorageFull();
        const entries = Array.from(e.dataTransfer.items)
            .map((x) => x.webkitGetAsEntry?.())
            .filter(Boolean) as FileSystemEntry[];
        if (entries.length) {
            dropEntries(entries, dest)
                .then(({ files, dirs }) => queueUploads(files, dest, destination, dirs))
                .catch(error);
        } else enqueue(e.dataTransfer.files, dest, destination);
    }
    function pickUpload(input: HTMLInputElement | null) {
        if (!input || !canUpload || !uploadDrive) return;
        // The native picker may return after focus has moved to another pane.
        uploadTarget.current = { drive: uploadDrive, path: uploadPath };
        input.click();
    }
    function pickedUpload(input: HTMLInputElement) {
        const target = uploadTarget.current;
        uploadTarget.current = undefined;
        if (target || canUpload)
            enqueue(input.files, target?.path ?? uploadPath, target?.drive ?? uploadDrive);
        input.value = '';
    }
    async function pasteDevice(dest = path, drive = volume) {
        const hint = 'Use ' + (apple ? '⌘V' : 'Ctrl+V') + ' in the folder to paste files or images.';
        try {
            if (!navigator.clipboard?.read) throw new Error(hint);
            const pasted = await navigator.clipboard.read();
            const files: File[] = [];
            for (const item of pasted) {
                const type = item.types.find((t) =>
                    ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(t),
                );
                if (!type) continue;
                const blob = await item.getType(type);
                const filename =
                    'Pasted ' +
                    new Date().toISOString().replaceAll(':', '-') +
                    '-' +
                    (files.length + 1) +
                    '.' +
                    type.slice(6);
                files.push(blob instanceof File && blob.name ? blob : new File([blob], filename, { type }));
            }
            if (!files.length) return error('No supported image on the clipboard. ' + hint);
            enqueue(files, dest, drive);
        } catch {
            error(hint);
        }
    }
    function enqueue(batch: FileList | File[] | null, dest = path, drive = volume) {
        if (!batch?.length) return;
        if (storageFull) return warnStorageFull();
        queueUploads(
            Array.from(batch, (file) => ({ file, path: join(dest, file.webkitRelativePath || file.name) })),
            dest,
            drive,
        ).catch(error);
    }
    function forgetCheck(id: string) {
        setChecks((all) => all.filter((c) => c.id !== id));
        say((current) => (current?.check === id ? undefined : current));
    }
    function queueUploads(
        batch: { file: File; path: string }[],
        dest: string,
        drive: Volume,
        dirs: string[] = [],
    ) {
        const name = batch.length === 1 ? batch[0].file.name : batch.length + ' files';
        return checkUpload({ id: 'check-' + ++nextCheck.current, batch, dest, drive, dirs, name });
    }
    async function checkUpload(check: UploadCheck) {
        const { id, batch, dest, drive, dirs, name } = check;
        const destination = join(drive.Name, dest);
        const { policy, ttl } = profile.preferences.transfers;
        if (batch.length) {
            setChecks((all) => [...all.filter((c) => c.id !== id), { ...check, failure: undefined }]);
            say({ status: 'info', check: id, title: 'Checking ' + name + ' for ' + destination + '…' });
        }
        const plan: Plan = { warnings: [], conflicts: [], proof: '' };
        const proofs: string[] = [],
            keep: string[] = [];
        // Only planning is safe to retry as a batch. Nothing has been enqueued yet.
        try {
            for (let i = 0; i < batch.length; i += 200) {
                const planRequest = {
                    volume: drive.ID,
                    policy,
                    files: batch
                        .slice(i, i + 200)
                        .map(({ file, path }) => ({ path, size: file.size, mtime: file.lastModified })),
                };
                const signal = new AbortController().signal;
                const page = await retries(signal, profile.uploadRetries).run(() =>
                    withDeadline(signal, 90_000, (attempt) =>
                        api<Plan & { reviews: string[]; keep: string[] }>(
                            '/uploads/plan',
                            planRequest,
                            'POST',
                            attempt,
                        ),
                    ),
                );
                proofs.push(...page.reviews);
                keep.push(...page.keep);
                plan.conflicts.push(...page.conflicts.map((c) => ({ ...c, index: c.index + i })));
                plan.warnings = [...new Set([...plan.warnings, ...page.warnings])];
            }
        } catch (e) {
            const failure = e instanceof ApiError ? message(e) : 'Check your connection and try again.';
            setChecks((all) => all.map((c) => (c.id === id ? { ...c, failure } : c)));
            say({
                status: 'error',
                check: id,
                title: 'Upload not started · ' + name,
                detail: 'To ' + destination + ' · ' + failure,
                action: { transfer: id },
            });
            return;
        }
        if (batch.length) forgetCheck(id);
        const values = await fileReview.review({
            plan,
            paths: batch.map((f) => f.path),
            destination: join(drive.Name, dest),
            action: 'Upload',
            retention: drive.Retention,
        });
        if (!values) return;
        const choices = new Map(plan.conflicts.map((c, i) => [c.index, values[i]]));
        const pending: Upload[] = [];
        for (const [i, { file, path }] of batch.entries()) {
            const choice = choices.get(i);
            if (choice === 'skip') continue;
            const next = policy === 'ask' ? (choice === 'replace' ? 'replace' : 'rename') : policy;
            pending.push({
                file,
                path,
                policy: next,
                ttl,
                review: (next === 'rename' ? keep[i] : proofs[i]) || undefined,
            });
        }
        if (pending.length) {
            announceUpload(dest, drive);
            engine.add(drive.ID, pending);
        } else if (batch.length) say({ status: 'info', title: 'All uploads skipped' });
        for (const dir of dirs) await act('mkdir', dest, '', [dir], drive.ID, drive.ID);
        if (dirs.length) refreshHistory();
    }
    function clearSelection() {
        const listing = scroll.current;
        if (document.activeElement?.closest('.selection')) {
            (listing?.querySelector<HTMLElement>('.chosen .filename') ?? listing)?.focus({
                preventScroll: true,
            });
        }
        select([]);
    }
    // Serialize marking edits even if the user moves to the next file.
    const edits = useRef(Promise.resolve(true));
    const [reviewDirty, markDirty] = useState(false);
    useEffect(() => {
        if (reviewDirty && !preview && !detailView && !comparison) {
            markDirty(false);
            if (split || folderFilters || filters?.flag || filters?.colour || filters?.tag || favourites)
                refreshHistory();
        }
    }, [
        reviewDirty,
        preview,
        detailView,
        comparison,
        filters,
        folderFilters,
        favourites,
        split,
        refreshHistory,
    ]);
    const editMarkings: EditMarkings = (chosen, patch, onFailure) => {
        const secondID =
            comparison?.secondary ?? (detailView && fromSecond ? otherDetails?.volume.ID : undefined);
        const marks = markings(chosen[0])!;
        const volume = secondID ?? viewerDrive!.ID;
        const submit = async () => {
            try {
                const updated = await api<Record<string, FileMarks>>(
                    '/photos',
                    {
                        volume,
                        ids: chosen.map((it) => it.ID),
                        sharedFlags: marks.SharedFlags,
                        sharedTags: marks.SharedTags,
                        ...patch,
                    },
                    'PUT',
                );
                const apply = (list: Item[]) => list.map((it) => withMarkings(it, updated[it.ID]));
                set(apply);
                setSelected(apply);
                if (secondID) {
                    compare((previous) => previous && { ...previous, items: apply(previous.items) });
                    inspectOther(
                        (previous) => previous && { ...previous, selected: apply(previous.selected) },
                    );
                }
                if (standalone) setLinkedEdit({ id: chosen[0].ID, marks: updated[chosen[0].ID] });
                markDirty(true);
                return true;
            } catch (e) {
                if (onFailure) onFailure(message(e));
                else error(e);
                refreshHistory();
                return false;
            }
        };
        edits.current = edits.current.then(submit);
        return edits.current;
    };
    function selectAll() {
        select(toggleLoaded(items, selected, allLoaded));
    }
    // Switch the shortcut targets with the rendered frame. A quick flag key
    // during a viewer transition must never edit the previous photo.
    useLayoutEffect(() => {
        const key = (e: KeyboardEvent) => {
            const overlay = document.querySelector(openOverlay);
            if (
                menu ||
                secondMenu.menu ||
                (overlay && !overlay.matches('.marking-popover')) ||
                (e.key === 'Enter' &&
                    (e.target as Element).closest?.('.person, [aria-haspopup="menu"], [role="menuitem"]'))
            )
                return;
            if (side) {
                if (e.key === 'Escape') toggle(false);
                return;
            }
            if (settings || (e.target as Element).closest?.('.second-pane')) return;
            if ((e.target as Element).closest?.('.media-dock') && e.key !== 'Escape') return;
            if (e.defaultPrevented || e.isComposing) return;
            const mod = e.metaKey || e.ctrlKey;
            const k = e.key.toLowerCase();
            if (
                !preview &&
                !detailView &&
                !collection &&
                mod &&
                e.shiftKey &&
                e.code === 'Period' &&
                !volume?.HiddenLocked
            ) {
                e.preventDefault();
                toggleDots();
                return;
            }
            if ((e.target as Element).closest?.('.photo-tags input,.archive-view input')) return;
            if (
                !mod &&
                !e.altKey &&
                !e.shiftKey &&
                !editing &&
                !deleting &&
                (!collection || preview) &&
                !(e.target instanceof HTMLInputElement && e.target.type !== 'checkbox') &&
                !(e.target instanceof HTMLTextAreaElement) &&
                !(e.target instanceof HTMLSelectElement)
            ) {
                const patch = markingKey(k);
                const chosen = preview
                    ? [preview]
                    : detailView && fromSecond
                      ? (otherDetails?.selected ?? [])
                      : selected;
                // Match Details, which explicitly skips selected folders.
                const targets = patch && inspecting ? chosen.filter((f) => !f.Dir) : chosen;
                if (
                    patch &&
                    targets.length &&
                    targets.length <= 500 &&
                    targets.every((f) =>
                        patch.flag !== undefined ? f.Photo?.CanFlag : markings(f)?.CanColour,
                    )
                ) {
                    e.preventDefault();
                    if (!e.repeat) editMarkings(targets, patch);
                    return;
                }
            }
            // Escape dismisses the native markings popover before the viewer.
            if (overlay) return;
            if (preview || detailView) {
                if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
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
            if (collection) return;
            if (k === 'enter' && (e.target as Element).closest?.('button, a')) return;
            if (list && mod && k === 'a') {
                e.preventDefault();
                selectAll();
            }
            if (mod && k === 'c' && first && canRead) hold('copy');
            if (mod && k === 'x' && first && write && move) hold('move');
            if (mod && k === 'v' && canPaste) {
                e.preventDefault();
                paste();
            }
            if (k === 'escape') {
                if (first) clearSelection();
                else if (input || filters) clearSearch();
                else if (clip) copy(undefined);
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
            if (k === 'f2' && first && write && move) {
                if (selected.length > 1) renameBatch({ volume: id, paths });
                else if (!offPage) beginEdit({ op: 'rename', item: first });
            }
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
        captureOrder();
        browsing.save({ sort: k, desc: k === sort ? !desc : false });
    }
    const [sharing, share] = useState<{
        items: Item[];
        rights: number;
        access: PaneActions['access'];
        secondary: boolean;
    }>();
    async function saveFavourite(selected: Item[], starred: boolean) {
        try {
            await api('/favourites', { ids: selected.map((f) => f.ID), remove: starred }, 'PUT');
            refreshHistory();
            say({ status: 'success', title: starred ? 'Removed from favourites' : 'Added to favourites' });
        } catch (e) {
            error(e);
        }
    }
    const pauseShareStatus = !!sharing || !!section;
    const access = useLinkStatus(list ? id : '', items, path, pauseShareStatus);
    const inspectorProps = {
        editMarkings,
        download: (file: Item) => save([file]),
        access: access[selected.length === 1 ? first.Path : path],
        manage: link('sharing'),
        read: canRead,
        write: write && !!(selectionRights & 4),
        showInFolder: searching ? showInFolder : undefined,
    };
    const sourceRights = clip ? clip.rights & (byVolume.get(clip.volume)?.Rights ?? 0) : 0;
    const pasteRights = clip?.op === 'copy' ? 2 : clip?.volume === id ? 4 | 32 : 2 | 4 | 8 | 32;
    const pasteHint = useMemo(
        () => (clip?.volume === id ? pasteProblem(clip.paths, path) : ''),
        [clip, id, path],
    );
    const canPaste = !!clip && list && write && (sourceRights & pasteRights) === pasteRights && !pasteHint;
    const clipName = clip?.paths.length === 1 ? clip.paths[0].split('/').pop() : undefined;
    const clipAction = clip?.op === 'copy' ? 'Copy' : 'Move';
    const [manualCopy, showCopy] = useState('');
    async function copyLink(kind: 'item' | 'download', item: Item) {
        const href = location.origin + '/' + kind + '/' + item.ID;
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
    const bundled = selected.length > 1 || first?.Dir;
    const selectionName =
        selected.length > 1 ? selected.length + ' selected items' : searching ? first?.Path : first?.Name;
    const menuHeading =
        popup.value?.type === 'item'
            ? selectionName
            : (split || searching || (mobile && !!uploadPath)) && popup.value?.type === 'upload'
              ? 'Upload to ' + uploadName
              : (split || searching) && popup.value?.type === 'new'
                ? 'In ' + destination
                : undefined;
    const existingAccess = 'Only people who already have access can open this link.';
    function canCompare(selected: Item[], canRead: boolean) {
        return (
            canRead &&
            selected.length >= 2 &&
            selected.length <= 4 &&
            selected.every((it) => !it.Dir && kind(it.Name, true) === 'image')
        );
    }
    // Bind every command to the listing that supplied the selection. Both panes
    // can have checked files, even at identical relative paths on different drives.
    function actionsFor(pane: PaneActions): FileAction[] {
        const {
            volume,
            selected,
            selectionRights,
            write,
            canRead,
            searching,
            offPage,
            enter,
            previewFile,
            hold,
            beginEdit,
            second: other,
        } = pane;
        const secondary = !!other;
        const id = volume.ID;
        const first = selected[0];
        const move = (selectionRights & 36) === 36;
        const del = !!(selectionRights & 8);
        const starred = selected.every((f) => f.Favourite);
        const canShare =
            canRead &&
            !!(selectionRights & 16) &&
            (selected.length === 1 ||
                (selected.length > 1 && selected.length <= 5000 && selected.every((item) => !item.Dir)));
        const songs =
            canRead &&
            list &&
            selected.length > 0 &&
            selected.every((it) => !it.Dir && kind(it.Name, true) === 'audio');
        const singleSong = songs && selected.length === 1;
        const linkable = selected.length === 1 && (first.Dir || canRead);
        const privateLinks: FileAction[] = [
            [
                mobile ? 'Copy link' : 'Copy private link',
                Link2,
                () => copyLink('item', first),
                linkable,
                'link',
                existingAccess,
            ],
            [
                mobile ? 'Copy download link' : 'Copy private download link',
                FileDown,
                () => copyLink('download', first),
                selected.length === 1 && canRead,
                'link',
                existingAccess,
            ],
            [
                mobile ? 'Show QR code' : 'Show private QR code',
                QrCode,
                () => showCopy(location.origin + '/item/' + first.ID),
                linkable,
                'link',
                existingAccess,
            ],
        ];
        return [
            [
                singleSong ? 'Play' : 'Open',
                singleSong ? Play : FolderOpen,
                () => (singleSong ? play(selected, 0, false, id) : enter(first)),
                selected.length === 1 && (first.Dir || canRead),
            ],
            ['Preview', Eye, () => previewFile(first), singleSong],
            [
                'Compare photos',
                Images,
                () => compare({ items: selected, secondary: secondary ? id : undefined }),
                canCompare(selected, canRead),
            ],
            [
                'Show in folder',
                Folder,
                () => (other ? other.locate(first) : showInFolder(first.Path, id)),
                searching && selected.length === 1,
            ],
            [
                'Download',
                Download,
                () => save(selected, 'auto', id),
                canRead && selected.length === 1 && !first.Dir,
            ],
            ...(canRead && selected.length === 1 && first.Photo?.Pair
                ? [
                      [
                          'Download ' + pairType(first.Photo.Pair),
                          FileDown,
                          () => save([first.Photo!.Pair!], 'auto', id),
                          true,
                      ] as FileAction,
                  ]
                : []),
            [
                'Download archive',
                FileArchive,
                [
                    ...(['zip', 'tar', 'tar.gz', 'tar.xz'] as const).map((format): FileAction => [
                        'Download as ' + format.toUpperCase(),
                        FileArchive,
                        () => save(selected, format, id),
                        true,
                    ]),
                    [
                        'Prepare resumable ZIP',
                        FileArchive,
                        () =>
                            queueJob({
                                operation: {
                                    volume: id,
                                    op: 'archive',
                                    paths: selected.map((item) => item.Path),
                                    format: 'zip',
                                },
                            })
                                .then(() =>
                                    say({
                                        status: 'info',
                                        title: 'Preparing ZIP',
                                        detail: 'Download it from Transfers within 24 hours.',
                                    }),
                                )
                                .catch(error),
                        true,
                    ],
                ],
                list && canRead,
            ],
            [
                secondary ? 'Open in main pane' : 'Open in second pane',
                mobile ? Rows2 : Columns2,
                () => (secondary ? open(first.Path, id) : setSecond({ id, path: first.Path })),
                selected.length === 1 && first.Dir && !!(selectionRights & 1),
            ],
            ['Details', Info, pane.details, true],
            ['Copy', Copy, () => hold('copy'), canRead, 'organize'],
            ['Cut', Scissors, () => hold('move'), write && move, 'organize'],
            [
                selected.length > 1 ? 'Batch rename' : 'Rename',
                Pencil,
                () =>
                    selected.length > 1
                        ? renameBatch({ volume: id, paths: selected.map((it) => it.Path), secondary })
                        : beginEdit({ op: 'rename', item: first }),
                selected.length > 0 &&
                    selected.length <= 5000 &&
                    (selected.length > 1 || !offPage) &&
                    write &&
                    move,
                'organize',
            ],
            [
                starred ? 'Remove from favourites' : 'Add to favourites',
                starred ? StarOff : Star,
                () => saveFavourite(selected, starred),
                selected.length > 0 && selected.length <= 500,
                'organize',
            ],
            [
                'Add to collection',
                LibraryIcon,
                () => library.edit({ ids: selected.map((it) => it.ID) }),
                selected.length > 0 && selected.length <= 500,
                'organize',
            ],
            [
                'File history',
                History,
                () => go('history', first.Path, id),
                !!volume?.HasHistory && selected.length === 1 && !first.Dir && canRead,
            ],
            ['Play selection', Play, () => play(selected, 0, false, id), songs && selected.length > 1],
            [
                'Create playlist',
                ListMusic,
                () => beginEdit({ op: 'playlist', tracks: selected }),
                songs && write && selected.length <= 5000,
            ],
            ['Private links', Link2, privateLinks, linkable && !canShare, 'link', existingAccess],
            [
                'Share',
                Share2,
                () => share({ items: selected, rights: selectionRights, access: pane.access, secondary }),
                canShare,
                'share',
                'Give people access or create a public link.',
            ],
            [
                'New folder with selection',
                FolderPlus,
                () => beginEdit({ op: 'group', paths: selected.map((x) => x.Path) }),
                write && move && selected.length <= 5000,
                'organize',
            ],
            [
                'Delete',
                Trash2,
                () => (other ? remove({ volume, path: other.path, items: selected }) : confirmDelete(true)),
                del,
                'danger',
            ],
        ];
    }
    const sortDescription =
        'Sorted by ' +
        (sort === 'captured' ? 'capture date' : sort) +
        ', ' +
        (desc ? 'descending' : 'ascending');
    const options: FileAction[] =
        popup.value?.type === 'item'
            ? actionsFor({
                  volume,
                  selected,
                  selectionRights,
                  canRead,
                  write,
                  searching,
                  offPage: !!offPage,
                  details,
                  enter,
                  previewFile,
                  hold,
                  beginEdit,
                  access: first ? access[first.Path] : undefined,
              })
            : popup.value?.type === 'upload'
              ? [
                    ['Upload files', FileUp, () => pickUpload(files.current), canUpload],
                    ['Upload folder', FolderUp, () => pickUpload(folder.current), canUpload],
                ]
              : popup.value?.type === 'sort'
                ? [
                      [
                          grid ? 'Thumbnail size' : 'List columns',
                          SlidersHorizontal,
                          () => showOptions(!viewOptions),
                          true,
                      ],
                      ...Object.entries(sortFields).map(([k, label]): FileAction => [
                          label,
                          sort === k ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown,
                          () => changeSort(k),
                          k !== 'captured' || read,
                          'order',
                          k === sort ? sortDescription : undefined,
                      ]),
                      [
                          hideRaw ? 'Show paired RAWs' : browseLabels.HideRaw,
                          hideRaw ? Eye : EyeOff,
                          () => {
                              setRevealing(undefined);
                              browsing.save({ hideRaw: !hideRaw });
                          },
                          read && list,
                      ],
                      [
                          showHidden ? 'Hide hidden files' : 'Show hidden files',
                          showHidden ? EyeOff : Eye,
                          toggleDots,
                          !volume?.HiddenLocked,
                      ],
                      [
                          showNotes ? 'Hide folder descriptions' : 'Show folder descriptions',
                          showNotes ? EyeOff : Eye,
                          () => {
                              localStorage.setItem(noteSetting, showNotes ? '0' : '1');
                              setNotes(!showNotes);
                          },
                          read && list,
                      ],
                      [
                          'Reset folder view',
                          RotateCcw,
                          () => {
                              setRevealing(undefined);
                              browsing.save();
                          },
                          list &&
                              (browsing.overridden ||
                                  hideRaw !== browsing.hideRaw ||
                                  !!(revealing && browsing.summary)),
                          undefined,
                          'Restore the default layout, sort order, RAW visibility and filters for this folder.',
                      ],
                  ]
                : [
                      ['New folder', FolderPlus, () => beginEdit({ op: 'mkdir' }), write],
                      ['New file', FilePlus2, () => beginEdit({ op: 'create' }), write],
                      ['Paste here', ClipboardPaste, paste, canPaste],
                      ['Paste from clipboard', ClipboardPaste, () => pasteDevice(), write],
                  ];
    const backText = fromSecond
        ? 'Back to second pane'
        : fromFavourite
          ? libraryID === 'favourites'
              ? 'Back to favourites'
              : 'Back to ' + libraryName
          : 'Back to files';
    const backInHeading = !!preview || queue || past || shared || (detailView && !mobile);
    const backProps = {
        tone: backInHeading ? 'quiet' : 'secondary',
        className: backInHeading ? 'back-link icon-btn' : 'back-link',
        ...(settings && !mobile ? hint(backText) : { title: backText }),
        'aria-label': backText,
    } as const;
    const backLabel = (
        <>
            <ArrowLeft />
            {!backInHeading && <span>{backText}</span>}
        </>
    );
    const back =
        preview || detailView ? (
            <Button {...backProps} onClick={closeView}>
                {backLabel}
            </Button>
        ) : settings || queue || shared || (past && workspace.retained.file) ? (
            <ActionLink {...link()} {...backProps}>
                {backLabel}
            </ActionLink>
        ) : null;
    function driveButton(v: Volume) {
        const active = v.ID === id && !section;
        return (
            <button
                key={v.ID}
                aria-label={v.Name}
                {...hint(v.Name)}
                className={active ? 'selected' : ''}
                aria-current={active && !path ? 'location' : undefined}
                onClick={() => {
                    localStorage.setItem('volume:' + profile.user.ID, v.ID);
                    open('', v.ID);
                }}
            >
                {active && <SidebarHighlight />}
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
    const treeVisible = !collection && (mobile ? side : !collapsed);
    const splitToggle = !hidden && list && (
        <Icon
            label={split ? 'Close split view' : 'Split view'}
            icon={mobile ? Rows2 : Columns2}
            active={split}
            aria-pressed={split}
            onClick={() => setSecond(split ? undefined : { id, path })}
        />
    );
    const showTransfers = !hidden || saved || (!queue && active.length > 0);
    const drawerToggle = mobile && (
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
    );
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
            <SidebarNavigation area={settings && workspace.area}>
                {settings && back}
                {settings ? (
                    <motion.nav layoutScroll className="nav admin-links" aria-label={workspace.area}>
                        <p className="nav-label">{workspace.area}</p>
                        <SettingsLinks {...workspace} hint={hint} />
                    </motion.nav>
                ) : (
                    <div className="sidebar-files">
                        <motion.div layoutScroll className="sidebar-scroll">
                            {(volumes.length > 0 || saved || profile.hasSharedItems) && (
                                <nav className="nav" aria-label="Locations">
                                    <p className="nav-label">Locations</p>
                                    {sharedDrives.map(driveButton)}
                                    {home && driveButton(home)}
                                    {(profile.hasSharedItems || shared) && (
                                        <a
                                            {...link('shared')}
                                            {...hint('Shared with me')}
                                            aria-label="Shared with me"
                                            aria-current={shared ? 'page' : undefined}
                                        >
                                            {shared && <SidebarHighlight />}
                                            <Users />
                                            <span className="truncate">Shared with me</span>
                                        </a>
                                    )}
                                    {(saved || volumes.some((v) => v.Rights & 1)) && (
                                        <LibraryLinks
                                            library={library}
                                            userID={profile.user.ID}
                                            compact={compact}
                                            workspace={workspace}
                                            active={favourites}
                                            hint={hint}
                                            refresh={refreshHistory}
                                            apply={(row) => {
                                                if (!row.search || !open(row.path, row.volume, true)) return;
                                                search(row.search.query);
                                                query(row.search.query);
                                                filter(row.search.filters);
                                            }}
                                        />
                                    )}
                                </nav>
                            )}
                            <div className="tree-wrap" hidden={collection} inert={!treeVisible}>
                                {list && (
                                    <Tree
                                        {...{
                                            path: '',
                                            volume: id,
                                            current: path,
                                            open,
                                            version,
                                            drop,
                                            showHidden,
                                        }}
                                        listingFailed={!!loadError}
                                        currentHasSubfolders={folderWithChildren === path}
                                        visible={treeVisible}
                                        key={id}
                                    />
                                )}
                            </div>
                        </motion.div>
                        {(past || historyDrives.length > 0) && (
                            <div className="nav sidebar-history">
                                <a
                                    {...link('history', historyID)}
                                    {...hint('Trash and versions')}
                                    aria-label="Trash and versions"
                                    aria-current={past ? 'page' : undefined}
                                >
                                    {past && <SidebarHighlight />}
                                    <History />
                                    <span>Trash and versions</span>
                                </a>
                            </div>
                        )}
                        <StorageUsage volume={volume} usage={usage} hint={compact ? hint : undefined} />
                    </div>
                )}
            </SidebarNavigation>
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
                collapsed={compact}
                inert={mobile && !side}
                resizable={!collapsed && !mobile}
                close={() => toggle(false)}
            >
                {nav}
            </ResizablePanel>
            <section ref={workspacePane} className="workspace glass" inert={side}>
                {(showTransfers || queue || (mobile && !preview)) && (
                    <header>
                        {drawerToggle}
                        {mobile && settings && (
                            <ActionLink
                                {...link()}
                                className="back-link icon-btn"
                                tone="quiet"
                                aria-label="Back to files"
                                title="Back to files"
                            >
                                <ArrowLeft />
                            </ActionLink>
                        )}
                        {mobile && settings && <strong className="truncate">{workspace.area}</strong>}
                        {mobile && detailView && back}
                        {((!hidden && list) ||
                            queue ||
                            favourites ||
                            (shared && (!sharePath || sharedSearchable)) ||
                            (past && historyDrive)) && (
                            <Finder
                                key={collection ? section : JSON.stringify([id, path, read])}
                                tools={
                                    collection
                                        ? undefined
                                        : {
                                              volume,
                                              term: input,
                                              volumes,
                                              location: destination,
                                              filters,
                                              apply: (next) => {
                                                  reveal(undefined);
                                                  filter(next);
                                              },
                                              locate: showInFolder,
                                              issues: () => {
                                                  open('');
                                                  filter({ integrity: '1' });
                                              },
                                              refresh: refreshHistory,
                                          }
                                }
                            >
                                <Search />
                                <input
                                    placeholder={
                                        mobile && collection
                                            ? 'Search'
                                            : collection
                                              ? searchLabel + '…'
                                              : 'Search in ' + scope
                                    }
                                    title={
                                        collection ? searchLabel : 'Search in ' + scope + ' and subfolders'
                                    }
                                    name="search"
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    enterKeyHint="search"
                                    spellCheck={false}
                                    onKeyDown={(e) => {
                                        if (e.nativeEvent.isComposing) return;
                                        if (
                                            e.key === 'ArrowDown' &&
                                            !e.altKey &&
                                            !e.ctrlKey &&
                                            !e.metaKey &&
                                            !e.shiftKey &&
                                            (favourites || !collection)
                                        ) {
                                            e.preventDefault();
                                            if (
                                                !favourites &&
                                                (input.trim() !== q || loading || loadedScope !== scopeKey)
                                            ) {
                                                pendingSearchFocus.current = true;
                                            } else
                                                workspacePane.current
                                                    ?.querySelector<HTMLElement>(pane + ' .entry .filename')
                                                    ?.focus();
                                            return;
                                        }
                                        if (e.key === 'Enter' && matchMedia('(pointer: coarse)').matches) {
                                            // Results update as you type. Dismiss the keyboard to reveal them.
                                            e.preventDefault();
                                            e.currentTarget.blur();
                                            return;
                                        }
                                        if (e.key !== 'Escape') return;
                                        e.preventDefault();
                                        if (searchText || (!collection && filters)) clearSearch();
                                        else workspacePane.current?.querySelector<HTMLElement>(pane)?.focus();
                                    }}
                                    aria-label={searchLabel}
                                    value={searchText}
                                    ref={finder}
                                    onBlur={() => {
                                        pendingSearchFocus.current = false;
                                    }}
                                    onChange={(e) =>
                                        (saved ? filterSaved : queue ? filterTransfers : search)(
                                            e.target.value,
                                        )
                                    }
                                />
                                {searchText ? (
                                    <Icon label="Clear search" icon={X} onClick={clearSearch} />
                                ) : (
                                    <kbd>{shortcuts.Search}</kbd>
                                )}
                            </Finder>
                        )}
                        {mobile && foldTools && !hidden && list && (
                            <Button
                                className="folder-tools-toggle"
                                tone="secondary"
                                aria-expanded={folderTools}
                                onClick={() => showFolderTools(!folderTools)}
                            >
                                Folder tools <ChevronDown />
                            </Button>
                        )}
                        {!!recentActions.actions.length && !hidden && (
                            <UndoList actions={recentActions.actions} undo={reverse} busy={undoing} />
                        )}
                        {!mobile && splitToggle}{' '}
                        {showTransfers && (
                            <TransferIndicator
                                unfinished={unfinished + jobs.running}
                                active={active}
                                link={link}
                                checks={checks}
                            />
                        )}
                    </header>
                )}
                {shared &&
                    (sharePath ? (
                        <SharedBrowser
                            key={sharePath}
                            apiPath={sharePath}
                            library={library}
                            recordVisit={visits.record}
                            onSearchable={setSharedSearchable}
                            favourited={(removed) =>
                                say({
                                    status: 'success',
                                    title: removed ? 'Removed from favourites' : 'Added to favourites',
                                })
                            }
                            query={savedSearch}
                            clear={() => filterSaved('')}
                            profile={profile}
                            mobile={mobile}
                            workspace={workspace}
                            play={(tracks, index, converted) => play(tracks, index, converted, 'shared')}
                        />
                    ) : (
                        <SharedWithMe link={link} query={savedSearch} back={back} />
                    ))}
                {past && (
                    <DriveHistory
                        key={JSON.stringify([historyID, workspace.retained.file])}
                        jobs={jobs.jobs}
                        openJob={(transfer) => followNotice({ transfer })}
                        back={back}
                        volumes={historyDrives}
                        volume={historyDrive}
                        admin={profile.user.Admin}
                        requested={workspace.retained.volume ?? undefined}
                        file={workspace.retained.file}
                        choose={(next) => go('history', undefined, next)}
                        query={savedSearch}
                        refresh={props.refresh}
                    />
                )}
                {keepFavourites && (
                    <Favourites
                        flushRecent={visits.flush}
                        hidden={!favourites}
                        key={libraryID}
                        id={libraryID}
                        title={libraryName}
                        removed={(item, endpoint, collection) =>
                            say({
                                status: 'success',
                                title: 'Removed from ' + collection,
                                detail: item.Name,
                                undo: item.shared ? undefined : { endpoint, id: item.ID, collection },
                            })
                        }
                        {...{ volumes, version, error }}
                        grid={savedView.grid}
                        view={(grid) => savedView.save({ grid })}
                        query={savedSearch}
                        refresh={refreshHistory}
                        locate={({ volume, item }, parent, origin) => {
                            if (item.shared) {
                                if (
                                    parent &&
                                    item.Dir &&
                                    !item.Path &&
                                    item.shared.apiPath.startsWith('/direct-shares/')
                                ) {
                                    go('shared', item.shared.apiPath);
                                    return;
                                }
                                const hash = new URLSearchParams({
                                    saved: item.ID,
                                    ...(parent ? { parent: '1' } : {}),
                                });
                                go('shared', libraryID, item.shared.apiPath + '#' + hash);
                                return;
                            }
                            // A preview is a temporary view. Only explicit navigation
                            // changes the working folder or the next upload destination.
                            if (!parent && !item.Dir && (item.Rights ?? 0) & 2) {
                                if (kind(item.Name, true) === 'audio') return play([item], 0, false, volume);
                                returnFocus.current = origin;
                                showFile({ preview: item.ID, direct: item, fromFavourite: volume });
                                return;
                            }
                            localStorage.setItem('volume:' + profile.user.ID, volume);
                            if (!showHidden && item.Path.split('/').some((n) => n.startsWith('.')))
                                showDots(true);
                            if (!parent && item.Dir) open(item.Path, volume);
                            else showInFolder(item.Path, volume);
                        }}
                    />
                )}
                {queue && (
                    <Transfers
                        jobs={jobs}
                        {...{ profile, uploads, active, showInFolder, back, checks, forgetCheck }}
                        retryCheck={(id) => {
                            const check = checks.find((c) => c.id === id && c.failure);
                            if (check) checkUpload(check).catch(error);
                        }}
                        query={transferSearch}
                        focusKey={transferFocus}
                        refresh={refreshHistory}
                    />
                )}
                {settings && (
                    <>
                        <nav
                            className="admin-tabs"
                            aria-label={workspace.area}
                            data-admin={!personal(settings) || undefined}
                        >
                            <SettingsLinks {...workspace} />
                        </nav>
                        {personal(settings) ? (
                            <PersonalSettings
                                key={settings}
                                tab={settings}
                                {...{ profile, signOut, reload, workspace }}
                            />
                        ) : (
                            <Admin
                                key={isServerSection(settings) ? 'server-settings' : settings}
                                workspace={workspace}
                                {...props}
                                tab={settings}
                                defaults={profile.browsing}
                                passwordPolicy={profile.passwordPolicies.Accounts}
                            />
                        )}
                    </>
                )}
                <DialogLayer>
                    {library.draft && (
                        <CollectionEditor
                            {...library}
                            draft={library.draft}
                            close={() => library.edit(undefined)}
                            done={(text, deleted) => {
                                library.edit(undefined);
                                if (favourites && deleted === libraryID) go('favourites');
                                refreshHistory();
                                say({ status: 'success', title: text });
                            }}
                        />
                    )}
                </DialogLayer>
                <ViewerLayer key={JSON.stringify([id, path])}>
                    {preview && viewerDrive && (
                        <Viewer
                            opened={(p) => open(p, viewerDrive.ID)}
                            file={preview}
                            back={back}
                            drawer={!showTransfers && drawerToggle}
                            changed={refreshHistory}
                            play={play}
                            volume={viewerDrive.Name}
                            files={previewFiles}
                            more={cursor && !standalone ? () => void load(cursor) : undefined}
                            loading={loading}
                            error={loadError?.message}
                            index={previewIndex}
                            count={standalone ? 1 : total - items.length + previewFiles.length}
                            disabledNext={!retryNext && previewIndex === previewFiles.length - 1}
                            retryNext={retryNext}
                            step={step}
                            editMarkings={editMarkings}
                            save={(shown) => save([shown], 'auto', viewerDrive.ID)}
                        />
                    )}
                </ViewerLayer>
                <div
                    className="body"
                    inert={hidden}
                    aria-hidden={hidden || undefined}
                    style={{ display: hidden ? 'none' : undefined }}
                >
                    <input
                        ref={files}
                        hidden
                        multiple
                        type="file"
                        onChange={(e) => pickedUpload(e.currentTarget)}
                    />
                    <input
                        ref={folder}
                        hidden
                        multiple
                        type="file"
                        {...{ webkitdirectory: '' }}
                        onChange={(e) => pickedUpload(e.currentTarget)}
                    />
                    <FileToolbar
                        {...{
                            parts,
                            open,
                            drop,
                            searching,
                            grid,
                            view,
                            write,
                            canUpload,
                            storageFull,
                            sortDescription,
                            itemCount,
                            mobile,
                            trigger,
                        }}
                        volume={volume}
                        triggerNew={secondaryUpload ? secondMenu.trigger : trigger}
                        uploadDestination={split ? uploadName : undefined}
                        inspecting={inspecting}
                        navigation={
                            list && (
                                <>
                                    {' '}
                                    <PathEditor
                                        key={id + ':' + path}
                                        volume={id}
                                        name={volume.Name}
                                        path={path}
                                        open={open}
                                        hidden={showHidden}
                                    />
                                    {mobile && splitToggle}
                                </>
                            )
                        }
                        selectionMenu={
                            <FileSelect
                                read={read}
                                total={total}
                                key={scopeKey}
                                query={listingParams}
                                searching={searching}
                                disabled={
                                    loading ||
                                    !!loadError ||
                                    !!editing ||
                                    !!section ||
                                    loadedScope !== scopeKey
                                }
                                pending={edits}
                                replacing={!!selected.length}
                                select={select}
                            />
                        }
                        toggleDetails={list ? () => details(!inspecting) : undefined}
                        refresh={props.refresh}
                        status={
                            <>
                                {!write && list && !searching && (
                                    <small className="shrink-0 muted" role="status">
                                        {rights & 8 ? 'No uploads' : !read ? 'List only' : 'Read only'}
                                    </small>
                                )}
                                {searching && list && (
                                    <Icon
                                        label="Save smart folder"
                                        icon={FolderSearch}
                                        onClick={() =>
                                            library.edit({
                                                smart: { volume: id, path, search: { query: q, filters } },
                                            })
                                        }
                                    />
                                )}
                                <LinkStatus access={access[path]} />
                            </>
                        }
                    />
                    <FoldingBar>
                        {viewOptions && list && (
                            <FolderOptions
                                {...{ grid, density, columns }}
                                save={browsing.save}
                                close={() => showOptions(false)}
                            />
                        )}
                    </FoldingBar>
                    <FoldingBar>
                        {(filters || folderFilters || sort === 'captured') && list && (
                            <div className="search-summary">
                                {folderFilters && (
                                    <div className="applied-filters">
                                        <span className="truncate pl-3" title={folderFilters}>
                                            Folder filters · {folderFilters}
                                        </span>
                                        <Icon
                                            label="Clear folder filters"
                                            icon={X}
                                            onClick={() => browsing.save({ skipFilters: true })}
                                        />
                                    </div>
                                )}
                                {filters && (
                                    <ActiveFilters filters={filters} clear={() => filter(undefined)} />
                                )}
                                {!hidden && (
                                    <IndexHint
                                        key={id + version}
                                        volume={id}
                                        content={
                                            read &&
                                            (sort === 'captured' || !!folderFilters || contentFilter(filters))
                                        }
                                        refresh={refreshHistory}
                                    />
                                )}
                            </div>
                        )}
                    </FoldingBar>
                    <FoldingBar>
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

                                    <Icon
                                        icon={X}
                                        label="Dismiss item search"
                                        onClick={() => reveal(undefined)}
                                    />
                                </div>
                            )}
                    </FoldingBar>
                    <FoldingBar>
                        {clip && (
                            <div className="clipboard" ref={clipboardBar} tabIndex={-1}>
                                <div className="min-w-0 flex-1">
                                    {clipName ? (
                                        <details className="clip-name" key={clip.paths[0]}>
                                            <summary
                                                aria-label={clipAction + ' ' + clipName}
                                                title={clipName}
                                            >
                                                {clipAction}
                                                <FileLabel
                                                    item={{ Name: clipName, Dir: clip.directory }}
                                                    compact
                                                />
                                                <ChevronRight />
                                            </summary>
                                            <bdi>{clipName}</bdi>
                                        </details>
                                    ) : (
                                        <strong>
                                            {clipAction} {clip.paths.length} items
                                        </strong>
                                    )}
                                    <div className="clip-location">
                                        <small>
                                            From <bdi>{clip.source}</bdi>
                                            {!split &&
                                                !canPaste &&
                                                !pasteHint &&
                                                (clip.volume !== id &&
                                                clip.op === 'move' &&
                                                (sourceRights & pasteRights) !== pasteRights
                                                    ? ' · Moving across drives also requires Read and Delete on the source.'
                                                    : ' · Pasting is unavailable here.')}
                                        </small>
                                        {(!split || mobile) && pasteHint && (
                                            <small role="status">{pasteHint}</small>
                                        )}
                                        {(split || searching || clip.volume !== id) && canPaste && (
                                            <small>
                                                To <bdi>{destination}</bdi>
                                            </small>
                                        )}
                                    </div>
                                </div>
                                {canPaste && (
                                    <Button
                                        ref={pasteButton}
                                        compact
                                        onClick={paste}
                                        disabled={pasting}
                                        aria-label={
                                            split && !pasting
                                                ? 'Paste into ' + (path.split('/').at(-1) || volume.Name)
                                                : undefined
                                        }
                                        title={split ? 'Paste into ' + destination : undefined}
                                    >
                                        <ClipboardPaste />
                                        {pasting ? (
                                            'Pasting…'
                                        ) : split && mobile ? (
                                            'Paste'
                                        ) : split ? (
                                            <span className="truncate">
                                                Paste into {path.split('/').at(-1) || volume.Name}
                                            </span>
                                        ) : (
                                            'Paste here'
                                        )}
                                    </Button>
                                )}
                                <Icon label="Cancel paste" icon={X} onClick={() => copy(undefined)} />
                            </div>
                        )}
                    </FoldingBar>
                    {write && <UploadPolicy value={profile.preferences.transfers} />}
                    <FoldingBar>
                        {batch?.volume === id && (
                            <div className="batch-result">
                                <div className="between">
                                    <div role="alert">
                                        {batch.completed} of {batch.chosen.length} completed ·{' '}
                                        {batch.skipped.size} skipped · 1 failed · {batch.retry.length - 1} not
                                        attempted
                                        <p>
                                            <bdi>{batch.chosen[batch.failed]}</bdi> — {batch.error}
                                        </p>
                                        <small>
                                            Check the failed item for partial changes before retrying.
                                        </small>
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
                                                act(
                                                    batch.op,
                                                    batch.to,
                                                    '',
                                                    batch.retry,
                                                    batch.from,
                                                    batch.target,
                                                    false,
                                                    batch.job,
                                                );
                                            }}
                                        >
                                            Retry remaining
                                        </Button>
                                        {batch.retry.length > 1 && (
                                            <Button
                                                compact
                                                tone="quiet"
                                                onClick={() => {
                                                    report(undefined);
                                                    act(
                                                        batch.op,
                                                        batch.to,
                                                        '',
                                                        batch.retry.slice(1),
                                                        batch.from,
                                                        batch.target,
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
                                        {batch.op !== 'delete' &&
                                            ' in ' + join(byVolume.get(batch.target)?.Name ?? '', batch.to)}
                                    </summary>
                                    {batch.chosen.map((p, i) => (
                                        <small key={i}>
                                            {batch.skipped.has(i)
                                                ? 'Skipped'
                                                : i < batch.failed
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
                    </FoldingBar>
                    <div
                        className="directory"
                        data-split={showingSplit || undefined}
                        data-stacked={(showingSplit && stacked) || undefined}
                        data-active-pane={split ? (secondaryUpload ? 'second' : 'main') : undefined}
                        onPointerDownCapture={focusPane}
                        onFocusCapture={focusPane}
                    >
                        <div
                            className="file-area"
                            data-search={searching ? '' : undefined}
                            data-no-date={!(columns & 1) || undefined}
                            data-no-size={!(columns & 2) || undefined}
                            data-no-type={!(columns & 4) || undefined}
                            style={
                                grid && density !== 100
                                    ? ({ '--density': density / 100 } as React.CSSProperties)
                                    : undefined
                            }
                        >
                            {showNotes &&
                                read &&
                                list &&
                                !hidden &&
                                !searching &&
                                (loadedScope === scopeKey || sorting) &&
                                !loadError && (
                                    <FolderDescription
                                        key={JSON.stringify([id, path, volume.RulesRevision])}
                                        volume={id}
                                        path={path}
                                        version={version}
                                        stacked={stacked && showingSplit}
                                        open={(item, origin) => {
                                            scrollPosition.current = scroll.current?.scrollTop ?? 0;
                                            returnFocus.current = origin;
                                            showFile({ preview: item.ID, description: item });
                                        }}
                                    />
                                )}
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
                                    {[
                                        'name',
                                        sort === 'captured' ? 'captured' : 'modified',
                                        'size',
                                        'type',
                                    ].map((k) => (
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
                                            {sort === k && (
                                                <ArrowUp
                                                    ref={sortArrow}
                                                    className={desc ? 'descending' : ''}
                                                />
                                            )}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <div
                                key={JSON.stringify([id, path, q, filters])}
                                className={
                                    'listing ' +
                                    (grid && list ? 'grid-view ' : 'list-view ') +
                                    (drag !== undefined ? 'drag' : '')
                                }
                                ref={scroll}
                                data-loaded={displayed.length}
                                inert={displayed !== items}
                                data-windowed={windowed || undefined}
                                tabIndex={0}
                                role="region"
                                aria-label={searching ? 'Search results' : 'Files'}
                                aria-busy={loading}
                                onKeyDown={editing || deleting ? undefined : navigateFiles}
                                onScroll={(e) => {
                                    if (!hidden && !returning.current && loadedScope === scopeKey)
                                        position.top = scrollPosition.current = e.currentTarget.scrollTop;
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
                                <FileRows
                                    items={displayed}
                                    root={scroll}
                                    hidden={hidden}
                                    windowed={windowed}
                                    freeze={!!editing}
                                >
                                    {(f, i) => {
                                        if (editing?.op === 'rename' && editing.item.ID === f.ID)
                                            return editor(editing);
                                        const chosen = selectedSet.has(f.ID);
                                        return (
                                            <div
                                                key={f.ID}
                                                data-file-index={i}
                                                onFocus={() => {
                                                    position.focused = f.ID;
                                                }}
                                                data-destination={f.Dir ? f.Path : undefined}
                                                draggable={
                                                    chosen
                                                        ? write && move
                                                        : ((f.Rights ?? rights) & 36) === 36
                                                }
                                                onDragStart={(e) => {
                                                    internalDrag.current = {
                                                        volume: id,
                                                        paths: chosen ? paths : [f.Path],
                                                    };
                                                    e.dataTransfer.setData(
                                                        'application/x-lunaris',
                                                        'selection',
                                                    );
                                                    if (!chosen) select([f]);
                                                }}
                                                onDragEnd={() => (internalDrag.current = null)}
                                                onDrop={f.Dir ? (e) => drop(e, f.Path) : undefined}
                                                className={'row entry ' + (chosen ? 'chosen' : '')}
                                                onContextMenu={(e) => {
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    context('item', e, targetForMenu(f));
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
                                                    if (!(e.target as Element).closest('button,input'))
                                                        enter(f);
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    aria-label={'Select ' + (searching ? f.Path : f.Name)}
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
                                                    captureSort={sort === 'captured'}
                                                    access={access[f.Path]}
                                                    hint={hints.get(f.Name)}
                                                    item={f}
                                                    grid={grid}
                                                    read={!!((f.Rights ?? rights) & 2)}
                                                    search={searching}
                                                    duplicateGroup={
                                                        f.Duplicate
                                                            ? duplicateGroups.get(f.Duplicate)
                                                            : undefined
                                                    }
                                                />
                                                <button
                                                    className="more"
                                                    aria-label={
                                                        'Actions for ' +
                                                        (chosen && selected.length > 1
                                                            ? selectionName
                                                            : searching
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
                                {cursor && !loadError && loadedScope === scopeKey && (
                                    <MoreFiles
                                        cursor={cursor}
                                        loading={loading || hidden || !!revealTarget}
                                        load={load}
                                    />
                                )}
                                {!displayed.length && !editing && !loadError && (
                                    <div className="empty" role="status">
                                        <div className="empty-symbol">
                                            {searching ? <Search /> : <FolderOpen />}
                                        </div>
                                        <h2>
                                            {loading
                                                ? 'Loading…'
                                                : !volume
                                                  ? 'No storage available'
                                                  : !list
                                                    ? write
                                                        ? 'Upload to ' + volume.Name
                                                        : 'Browsing unavailable'
                                                    : searching || folderFilters
                                                      ? 'No matches'
                                                      : 'This folder is empty'}
                                        </h2>
                                        {!loading && !list && write && (
                                            <p>
                                                You can add files and folders here. Existing files are hidden.
                                            </p>
                                        )}
                                        {!loading && write && !searching && !folderFilters && (
                                            <p>
                                                {storageFull
                                                    ? 'Storage full. Free up space before uploading.'
                                                    : 'Drop files here or use Upload to get started.'}
                                            </p>
                                        )}
                                        {!loading && (searching || folderFilters) && list && (
                                            <Button
                                                tone="secondary"
                                                onClick={() => {
                                                    if (browsing.summary)
                                                        browsing.save({ skipFilters: true });
                                                    clearSearch();
                                                }}
                                            >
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
                            <DialogLayer>
                                {deleting && first && del && (
                                    <DeleteDialog
                                        volume={volume}
                                        selected={selected}
                                        cancel={() => confirmDelete(false)}
                                        confirm={() => act('delete')}
                                    />
                                )}
                            </DialogLayer>
                            <DialogLayer>
                                {removing && (
                                    <DeleteDialog
                                        volume={removing.volume}
                                        selected={removing.items}
                                        cancel={() => remove(undefined)}
                                        confirm={() =>
                                            act(
                                                'delete',
                                                removing.path,
                                                '',
                                                removing.items.map((f) => f.Path),
                                                removing.volume.ID,
                                                removing.volume.ID,
                                                true,
                                            )
                                        }
                                    />
                                )}
                            </DialogLayer>
                            <SelectionBar
                                className="selection floating"
                                data-on-clipboard={
                                    (clip &&
                                        clip.volume === id &&
                                        clip.paths.length === paths.length &&
                                        paths.every((p, i) => clip.paths[i] === p)) ||
                                    undefined
                                }
                                role="group"
                                aria-label="Selection actions"
                            >
                                {first && !editing && (
                                    <>
                                        <Icon label="Clear selection" icon={X} onClick={clearSelection} />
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
                                                {selectionCriterion && (
                                                    <span
                                                        className="selection-origin"
                                                        title={selectionCriterion}
                                                    >
                                                        {selectionCriterion}
                                                    </span>
                                                )}
                                            </span>
                                            {(cursor || offPage > 0) && (
                                                <small>
                                                    <span className="selection-summary" title={pageSummary}>
                                                        {pageSummary}
                                                    </span>
                                                    {cursor &&
                                                        selected.length < total &&
                                                        !loading &&
                                                        !loadError &&
                                                        loadedScope === scopeKey &&
                                                        !hidden &&
                                                        !deleting && (
                                                            <SelectResults
                                                                key={
                                                                    scopeKey +
                                                                    ':' +
                                                                    version +
                                                                    ':' +
                                                                    selected.length
                                                                }
                                                                query={listingParams}
                                                                total={total}
                                                                select={select}
                                                                error={error}
                                                            />
                                                        )}
                                                </small>
                                            )}
                                        </div>
                                        <div className="selection-actions">
                                            {canCompare(selected, canRead) && (
                                                <Button
                                                    tone="quiet"
                                                    aria-label="Compare photos"
                                                    onClick={() => compare({ items: selected })}
                                                >
                                                    <Images />
                                                    <span>Compare</span>
                                                </Button>
                                            )}
                                            {canRead && (
                                                <Button
                                                    tone="quiet"
                                                    aria-label={bundled ? 'Download ZIP' : 'Download'}
                                                    onClick={() => save()}
                                                >
                                                    <Download />
                                                    <span>
                                                        {bundled ? (
                                                            <>
                                                                <span className="download-verb">
                                                                    Download{' '}
                                                                </span>
                                                                ZIP
                                                            </>
                                                        ) : (
                                                            'Download'
                                                        )}
                                                    </span>
                                                </Button>
                                            )}
                                            <Button
                                                tone="quiet"
                                                aria-label="Details"
                                                onClick={() => details()}
                                            >
                                                <Info />
                                                <span>Details</span>
                                            </Button>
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
                                    </>
                                )}
                            </SelectionBar>
                            <footer>
                                <span role="status">{list && itemCount}</span>
                                <a className="ml-auto flex items-center gap-2" {...link('shortcuts')}>
                                    <Keyboard /> Keyboard shortcuts
                                </a>
                            </footer>
                        </div>
                        {showingSplit && (
                            <SecondPane
                                presence={paneMotion.props}
                                pauseShareStatus={pauseShareStatus}
                                pendingEdits={edits}
                                recordVisit={visits.record}
                                profile={profile}
                                volume={otherDrive}
                                location={second}
                                fileMenu={secondMenu}
                                setWritable={setSecondWritable}
                                actionsFor={actionsFor}
                                inspect={(info, origin) => {
                                    returnFocus.current = origin;
                                    inspectOther(info);
                                    showFile({ details: true, second: true });
                                }}
                                batchRename={(items) =>
                                    renameBatch({
                                        volume: second.id,
                                        paths: items.map((it) => it.Path),
                                        secondary: true,
                                    })
                                }
                                remove={(items) => remove({ volume: otherDrive, path: second.path, items })}
                                submitEdit={(draft, name) =>
                                    draft.op === 'group'
                                        ? act(
                                              'group',
                                              join(second.path, name),
                                              '',
                                              draft.paths,
                                              second.id,
                                              second.id,
                                              true,
                                          )
                                        : act(
                                              draft.op,
                                              second.path,
                                              draft.op === 'rename' ? name : '',
                                              [
                                                  draft.op === 'rename'
                                                      ? draft.item.Path
                                                      : join(second.path, name),
                                              ],
                                              second.id,
                                              second.id,
                                              true,
                                          )
                                }
                                change={setSecond}
                                swap={(snapshot: PaneSnapshot) => {
                                    const resume = {
                                        selected,
                                        pages: loadedPages.current,
                                        top: scroll.current?.scrollTop ?? 0,
                                        focused: position.focused ?? selected[0]?.ID,
                                    };
                                    if (!open(second.path, second.id)) return;
                                    incoming.current = { ...second, resume: snapshot };
                                    search(second.q || '');
                                    query(second.q || '');
                                    filter(second.filters);
                                    setSecond({ id, path, q, filters, resume });
                                    refreshHistory();
                                }}
                                close={() => setSecond(undefined)}
                                version={version}
                                hidden={includeHidden}
                                stacked={stacked}
                                clipboard={{
                                    clip,
                                    copy,
                                    pasting,
                                    destination: canPaste ? destination : undefined,
                                    jump: () => {
                                        activateSecond(false);
                                        const bar = clipboardBar.current;
                                        if (!bar) return;
                                        (pasteButton.current ?? bar).focus({ preventScroll: true });
                                        bar.scrollIntoView({ block: 'start' });
                                    },
                                }}
                                drag={internalDrag}
                                drop={drop}
                                pasteDevice={() => pasteDevice(second.path, otherDrive)}
                                paste={() => {
                                    if (!clip || pasting) return;
                                    pasteBusy(true);
                                    act(
                                        clip.op,
                                        second.path,
                                        '',
                                        clip.paths,
                                        clip.volume,
                                        second.id,
                                        true,
                                    ).finally(() => pasteBusy(false));
                                }}
                                preview={(item, origin) => {
                                    returnFocus.current = origin;
                                    showFile({
                                        preview: item.ID,
                                        direct: item,
                                        fromFavourite: second.id,
                                        second: true,
                                    });
                                }}
                                download={(items) => save(items, 'auto', second.id)}
                                error={error}
                            />
                        )}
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
                {detailView && fromSecond && otherDetails && (
                    <Inspector
                        {...inspectorProps}
                        back={!mobile && back}
                        items={otherDetails.selected}
                        access={otherDetails.access}
                        volume={otherDetails.volume.ID}
                        name={otherDetails.volume.Name}
                        path={otherDetails.path}
                        read={otherDetails.canRead}
                        write={!!(otherDetails.selectionRights & 4)}
                        download={(file) => save([file], 'auto', otherDetails.volume.ID)}
                        showInFolder={
                            otherDetails.searching
                                ? (target) => showInFolder(target, otherDetails.volume.ID)
                                : undefined
                        }
                        close={() => details(false)}
                    />
                )}
                {detailView && !fromSecond && (
                    <Inspector
                        {...inspectorProps}
                        back={!mobile && back}
                        items={selected}
                        volume={id}
                        name={volume.Name}
                        path={path}
                        close={() => details(false)}
                    />
                )}
                <MediaDock
                    user={profile.user.ID}
                    queue={playback}
                    change={setPlayback}
                    onNowPlaying={workspace.setNowPlaying}
                />
            </section>
            <DialogLayer>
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
            </DialogLayer>
            {fileReview.dialog}
            <DialogLayer>
                {comparison && (
                    <Compare
                        files={comparison.items.map(
                            (f) =>
                                selected.find((x) => x.ID === f.ID) ?? items.find((x) => x.ID === f.ID) ?? f,
                        )}
                        edit={editMarkings}
                        close={() => compare(undefined)}
                    />
                )}
            </DialogLayer>
            <DialogLayer>
                {renaming && (
                    <BatchRename
                        user={profile.user.ID}
                        volume={renaming.volume}
                        paths={renaming.paths}
                        close={() => renameBatch(undefined)}
                        changed={(count, undo) => {
                            recentActions.remember(
                                undo,
                                'Renamed ' + count + (count === 1 ? ' item' : ' items'),
                            );
                            if (renaming.secondary) refreshHistory();
                            else refresh();
                            if (count)
                                say({
                                    status: 'success',
                                    undo,
                                    title: 'Renamed ' + count + (count === 1 ? ' item' : ' items'),
                                });
                        }}
                    />
                )}
            </DialogLayer>
            <DialogLayer>
                {sharing && (
                    <ShareDialog
                        passwordPolicy={profile.passwordPolicies.SharedLinks}
                        privateLinks={
                            sharing.items.length === 1 && (
                                <div className="existing-links">
                                    <small>For people who already have drive access</small>
                                    <div className="flex flex-wrap gap-1">
                                        <Button
                                            compact
                                            tone="quiet"
                                            onClick={() => {
                                                share(undefined);
                                                copyLink('item', sharing.items[0]);
                                            }}
                                        >
                                            <Link2 />
                                            Copy link
                                        </Button>
                                        <Button
                                            compact
                                            tone="quiet"
                                            onClick={() => {
                                                share(undefined);
                                                copyLink('download', sharing.items[0]);
                                            }}
                                        >
                                            <FileDown />
                                            Copy download link
                                        </Button>
                                        <Icon
                                            label="Show private QR code"
                                            icon={QrCode}
                                            onClick={() => {
                                                share(undefined);
                                                showCopy(location.origin + '/item/' + sharing.items[0].ID);
                                            }}
                                        />
                                    </div>
                                </div>
                            )
                        }
                        access={sharing.items.length === 1 ? sharing.access : undefined}
                        items={sharing.items}
                        rights={sharing.rights}
                        close={() => {
                            share(undefined);
                            // A right-click menu has no trigger to restore focus to.
                            requestAnimationFrame(() => {
                                if (document.activeElement === document.body) {
                                    workspacePane.current
                                        ?.querySelector<HTMLButtonElement>(
                                            sharing.secondary
                                                ? '.second-pane .other-actions [aria-haspopup]'
                                                : '.selection-actions [aria-haspopup]',
                                        )
                                        ?.focus();
                                }
                            });
                        }}
                    />
                )}
            </DialogLayer>
            <DialogLayer>
                {manualCopy && <CopyDialog href={manualCopy} close={() => showCopy('')} />}
            </DialogLayer>
            {popup.value && (
                <FileMenu
                    key={popup.value.type}
                    menu={popup.value}
                    heading={menuHeading}
                    {...popup.props}
                    options={options}
                    expandLinks={!mobile}
                    close={closeMenu}
                />
            )}
            {tooltip}
            {notice.value &&
                createPortal(
                    <div {...notice.props} className="toast">
                        <NoticeIcon status={notice.value.status} />
                        <div role={notice.value.status === 'error' ? 'alert' : 'status'} className="min-w-0">
                            <div className="toast-copy">
                                <strong>{notice.value.title}</strong>
                                {notice.value.detail && <div className="muted">{notice.value.detail}</div>}
                            </div>
                            {notice.value.undo && (
                                <Button
                                    tone="quiet"
                                    compact
                                    disabled={undoing}
                                    onClick={() => reverse(notice.value!.undo!)}
                                >
                                    <RotateCcw />
                                    {undoing ? 'Undoing…' : 'Undo'}
                                </Button>
                            )}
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
