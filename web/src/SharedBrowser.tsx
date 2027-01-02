import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
    ArrowLeft,
    CloudUpload,
    Download,
    Ellipsis,
    FileUp,
    FolderInput,
    FolderOpen,
    FolderPlus,
    Images,
    Info,
    Library,
    Link2,
    Share2,
    Star,
    StarOff,
    Trash2,
    X,
} from 'lucide-react';
import {
    api,
    localTime,
    base,
    download,
    isRaw,
    markings,
    message,
    params,
    parentPath,
    request,
    setSharedFavourite,
    withMarkings,
    type FileMarks,
    type Item,
    type Profile,
} from './api';
import { confirmDiscard, type Workspace } from './navigation';
import {
    FolderFilterSummary,
    ListingHeader,
    folderQuery,
    folderVisibility,
    sortLabel,
    useBrowsing,
    viewActions,
    type useVisibility,
} from './Browsing';
import { FolderDescription } from './TextPreview';
import { Compare, canCompare } from './Compare';
import type { LibraryState } from './Collections';
import { Button, Icon, LoadError, loadingButton, MoreFiles } from './controls';
import { DialogLayer } from './DialogLayer';
import { FileSelect } from './FileSelect';
import {
    mergePages,
    reconcileSelection,
    sharedPage,
    useFileSelection,
    type SharedListing,
} from './fileSelection';
import { FolderOptions, SelectResults } from './FolderTools';
import { accessLabel, permissionNames, SharedStar } from './DirectShares';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import { FileToolbar } from './FileToolbar';
import {
    useRowActions,
    FileEntry,
    FileRows,
    Inspector,
    useListingHints,
    navigateFiles,
    SelectionBar,
    SelectionSummary,
    useSortedListing,
    Viewer,
    ViewerLayer,
} from './FileViews';
import { guest, UploadResults, useSubmissions, type GuestInfo } from './GuestPage';
import { CopyField, LinkDialog, LinkFilename } from './LinkDialog';
import { OpenShare } from './Links';
import { focusRow, useBand } from './Listing';
import { canQueue, type FolderQuery, type Play } from './audioQueue';
import { arrive, fadeIn } from './motion';
import { markingKey, type EditMarkings } from './Photos';
import { FoldingBar, Reveal, usePresence } from './Reveal';
import { SharedActions, type SharedAction } from './SharedActions';
import './shared-browser.css';

type Props = {
    visibility: ReturnType<typeof useVisibility>;
    apiPath: string;
    library: LibraryState;
    recordVisit: (path: string, share: string) => void;
    onSearchable: (value: boolean) => void;
    profile: Profile;
    workspace: Workspace;
    mobile: boolean;
    play: Play;
    queueActions: (files: Item[], order: FolderQuery) => FileAction[];
    query: string;
    clear: () => void;
    favourited: (removed: boolean) => void;
};
type Position = { folder: string; file?: string };
const empty: Item[] = [];
const directory = (folder = '') => ({ folder });
const direct = { view: 1, edit: 2, move: 4, delete: 8, share: 16, upload: 32 };

function position(info: GuestInfo): Position {
    if (!(info.permissions & guest.read)) return directory();
    if (!info.folder) return location.hash === '#files' ? directory() : { folder: '', file: '' };
    const hash = new URLSearchParams(location.hash.slice(1));
    return { folder: hash.get('path') || '', file: hash.get('file') ?? undefined };
}

export function SharedBrowser(props: Props) {
    const { workspace, profile, apiPath } = props;
    const submissions = useSubmissions(apiPath, profile);
    const [version, refresh] = useState(0);
    const [fromLibrary] = useState<string | undefined>(() => {
        const params = new URLSearchParams(location.hash.slice(1));
        if (params.has('saved') || params.has('favourite')) return history.state?.entity ?? 'favourites';
        return history.state?.fromLibrary;
    });
    const label = !fromLibrary
        ? 'Back to Shared with me'
        : fromLibrary === 'favourites'
          ? 'Back to favourites'
          : fromLibrary === 'recent'
            ? 'Back to Recent'
            : 'Back to ' + (props.library.rows.find((c) => c.id === fromLibrary)?.name ?? 'collection');
    const back = (
        <a
            className="btn quiet back-link icon-btn"
            {...workspace.link(fromLibrary ? 'favourites' : 'shared', fromLibrary)}
            aria-label={label}
            title={label}
        >
            <ArrowLeft />
        </a>
    );
    return (
        <div className="shared-browser" tabIndex={-1}>
            <OpenShare key={version} profile={profile} path={apiPath} back={back}>
                {(info) => (
                    <SharedFiles
                        {...props}
                        submissions={submissions}
                        back={back}
                        info={info}
                        reopen={() => refresh((v) => v + 1)}
                    />
                )}
            </OpenShare>
        </div>
    );
}

function SharedFiles({
    visibility,
    apiPath,
    library,
    recordVisit,
    profile,
    workspace,
    mobile,
    play,
    queueActions,
    query,
    clear,
    back,
    info,
    reopen,
    onSearchable,
    favourited,
    submissions,
}: Props & {
    submissions: ReturnType<typeof useSubmissions>;
    info: GuestInfo;
    back: ReactNode;
    reopen: () => void;
}) {
    const account = info.rights !== undefined;
    const savedLink = apiPath.startsWith('/public/saved-');
    const [starring, setStarring] = useState(false);
    const read = !!(info.permissions & guest.read),
        get = !!(info.permissions & guest.get);
    const [{ folder: path, file }, locate] = useState(() => position(info));
    const [term, search] = useState('');
    const [page, setPage] = useState<SharedListing & { path: string }>();
    const [loading, wait] = useState(read);
    const [failure, fail] = useState('');
    const [error, report] = useState('');
    const [notice, notify] = useState('');
    const [version, refresh] = useState(0);
    const [inspecting, inspect] = useState(false);
    const [selected, setSelected] = useState<Item[]>([]);
    const [criterion, setCriterion] = useState('');
    function select(items: Item[], label = '') {
        setSelected(items);
        setCriterion(label);
    }
    const reveal = useRef<string | undefined>(history.state?.reveal);
    const [target, point] = useState<Item>();
    const [action, show] = useState<SharedAction>();
    const [copy, setCopy] = useState<{ name: string; url: string }>();
    const [comparing, compare] = useState(false);
    const [drag, hover] = useState(false);
    const [known, enter] = useState('');
    const scroll = useRef<HTMLDivElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const anchor = useRef(0);
    const origin = useRef<HTMLElement>(null);
    const pending = useRef<AbortController>(null);
    const writes = useRef(Promise.resolve(true));
    const { menu, trigger, context, close } = useFileMenu();
    const popup = usePresence(menu);
    const [viewOptions, showOptions] = useState(false);
    const directFolder = account && read && info.folder;
    const browsing = useBrowsing(
        profile,
        directFolder ? 'share:' + apiPath : 'shared',
        { Browsing: info.browsing },
        read,
        directFolder ? path : '',
        directFolder,
    );
    const { grid, desc, columns, density } = browsing;
    const sort = !directFolder && browsing.sort === 'captured' ? 'modified' : browsing.sort;
    const [revealing, setRevealing] = useState<string | undefined>(() => reveal.current);
    const display = folderVisibility(
        visibility,
        path,
        info.hiddenLocked,
        () => navigate(directory()),
        directFolder ? browsing.defaults : undefined,
        revealing,
    );
    const { showHidden, toggleDots } = display;
    const folderFilters = directFolder && !term && !revealing ? browsing.summary : '';
    const hideRaw = directFolder && browsing.hideRaw && !(revealing && isRaw(revealing));
    const items = page?.items ?? empty;
    const { selectedSet, visible, offPage, allLoaded, mark, selectAll } = useFileSelection(
        items,
        selected,
        select,
        anchor,
    );
    const shared = { apiPath, download: get, review: !!page?.review };
    const listingParams = {
        path,
        q: term,
        ...(directFolder
            ? folderQuery(sort, desc, showHidden, hideRaw, folderFilters)
            : { sort, desc: desc ? '1' : '0' }),
    };
    const fallback = page?.folder === false && (info.folder || file !== undefined);
    const previewing = file !== undefined || fallback;
    const files = useMemo(() => (previewing ? items.filter((it) => !it.Dir) : empty), [items, previewing]);
    const hints = useListingHints(items);
    const match = file === undefined ? -1 : files.findIndex((it) => it.Path === file);
    const index = match < 0 && fallback && files.length ? 0 : match;
    const preview = files[index];
    const folder = info.folder && page?.folder !== false;
    const rights = page?.rights ?? info.rights ?? info.permissions;
    const awaitingFolder = read && (!page || page.path !== path);
    const upload = folder && !awaitingFolder && !!(rights & (account ? direct.upload : guest.write));
    const available = account
        ? permissionNames(rights)
        : [
              read ? 'Preview' : '',
              get ? 'Download' : '',
              upload ? 'Upload' : '',
              rights & guest.delete ? 'Delete' : '',
              rights & guest.review ? 'Review files' : '',
          ].filter(Boolean);
    const locationName = info.folder ? info.name : account ? 'Shared with me' : 'Public link';
    const root: Item = {
        ID: 'root',
        Path: path,
        Name: path.split('/').pop() || info.name,
        Size: info.size || 0,
        Modified: 0,
        Dir: folder,
        shareRights: rights,
        Favourite: page?.favourite,
    };
    // Record only a loaded preview or the actual folder being browsed.
    // A flat selection's virtual root has no folder identity.
    const visit =
        preview?.Path ??
        (page?.folder && page.path === path && !info.selection && !term && file === undefined
            ? path
            : undefined);
    useEffect(() => {
        if (visit !== undefined) recordVisit(visit, apiPath);
    }, [visit, apiPath, recordVisit]);
    const hidden = !!preview || (mobile && inspecting);
    useLayoutEffect(() => {
        onSearchable(read && folder && !hidden);
        return () => onSearchable(false);
    }, [read, folder, hidden, onSearchable]);
    const scope = JSON.stringify([path, term, folderFilters, hideRaw, directFolder && showHidden]);
    const { displayed, windowed, changeSort } = useSortedListing(
        scroll,
        { ...browsing, sort },
        scope,
        items,
        page?.total ?? 0,
        loading,
    );

    useBand(scroll, { items, selected, select, scope, disabled: hidden || !read || !page });
    function navigate(next: Position, replace = false) {
        if (!confirmDiscard()) return;
        reveal.current = undefined;
        const suffix = !info.folder
            ? next.file === undefined
                ? '#files'
                : ''
            : next.folder || next.file
              ? '#' + new URLSearchParams({ path: next.folder, ...(next.file ? { file: next.file } : {}) })
              : '';
        const href = location.pathname + suffix;
        if (href !== location.pathname + location.hash) {
            if (replace) history.replaceState(history.state, '', href);
            else history.pushState(null, '', href);
        }
        if (next.folder !== path) {
            setRevealing(undefined);
            clear();
            search('');
        }
        locate(next);
    }
    function up() {
        if (!info.folder) navigate(directory(), true);
        else if (page?.folder === false) navigate(directory(parentPath(path)), true);
        else navigate(directory(path), true);
    }
    function open(it: Item) {
        origin.current = document.activeElement as HTMLElement;
        if (it.Dir) navigate(directory(it.Path));
        else navigate({ folder: path, file: it.Path });
    }
    useEffect(() => {
        const restore = () => {
            setRevealing(history.state?.reveal);
            locate(position(info));
        };
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [info]);
    useEffect(() => {
        const timer = setTimeout(() => search(info.folder ? query.trim() : ''), 180);
        return () => clearTimeout(timer);
    }, [query, info.folder]);
    useLayoutEffect(() => {
        anchor.current = 0;
        select([]);
        compare(false);
        inspect(false);
        close();
        point(undefined);
        report('');
        notify('');
        setPage(undefined);
        if (scroll.current) scroll.current.scrollTop = 0;
    }, [scope]);
    useLayoutEffect(() => {
        if (preview && origin.current)
            document.querySelector<HTMLElement>('.shared-browser .viewer')?.focus({ preventScroll: true });
        else if (origin.current?.isConnected) {
            origin.current.focus({ preventScroll: true });
            origin.current = null;
        }
    }, [!!preview]);
    function reload() {
        refresh((v) => v + 1);
    }
    async function load(cursor = '', advance = false) {
        const from = location.href;
        if (!read) return;
        pending.current?.abort();
        const controller = new AbortController();
        pending.current = controller;
        const { signal } = controller;
        wait(true);
        fail('');
        try {
            const result = await sharedPage(shared, { ...listingParams, cursor }, signal);
            if (signal.aborted) return;
            const next = result.items;
            if (!cursor && selected.length) {
                const verified = await reconcileSelection(
                    selected,
                    next,
                    result.cursor,
                    listingParams,
                    signal,
                    { ...shared, review: result.review },
                );
                if (signal.aborted) return;
                setSelected((old) => (old === selected ? verified : old));
            }
            setPage((old) => ({
                ...result,
                path,
                items: cursor && old ? mergePages(old.items, next) : next,
            }));
            if (advance && from === location.href) {
                const first = next.find((it) => !it.Dir);
                if (first) navigate({ folder: path, file: first.Path }, true);
            }
        } catch (e) {
            if (!signal.aborted) {
                fail(message(e));
                if (!cursor) {
                    close();
                    point(undefined);
                    setPage(undefined);
                    select([]);
                }
            }
        } finally {
            if (!signal.aborted) wait(false);
        }
    }
    useEffect(() => {
        void load();
        return () => pending.current?.abort();
    }, [scope, sort, desc, version]);
    useEffect(() => {
        if (submissions.changed?.path === path) reload();
    }, [submissions.changed]);
    useEffect(() => {
        if (!page?.folder || file === undefined || preview || loading || failure) return;
        if (page.cursor) void load(page.cursor);
        else if (!term) navigate(directory(file), true);
        else up();
    }, [page, file, loading, failure]);
    useEffect(() => {
        if (reveal.current === undefined || !page || hidden || loading || failure || term) return;
        const index = items.findIndex((it) => it.Path === reveal.current);
        if (index < 0 && page.cursor) {
            void load(page.cursor);
            return;
        }
        reveal.current = undefined;
        if (index >= 0) {
            anchor.current = index;
            select([items[index]]);
            focusRow(scroll.current, index);
        }
    }, [page, hidden, loading, failure, term]);

    function step(by: number) {
        const next = files[index + by];
        if (next) navigate({ folder: path, file: next.Path }, true);
        else if (by > 0 && page?.cursor && !loading) void load(page.cursor, true);
    }
    const [reviewDirty, markDirty] = useState(false);
    useEffect(() => {
        if (reviewDirty && !preview && !inspecting && !comparing) {
            markDirty(false);
            if (folderFilters) reload();
        }
    }, [reviewDirty, preview, inspecting, comparing, folderFilters]);
    const editMarkings: EditMarkings = (targets, patch, onFailure) => {
        const marks = markings(targets[0])!;
        const run = async () => {
            try {
                const changes = await api<Record<string, FileMarks>>(
                    apiPath + '/browser/markings',
                    {
                        paths: targets.map((it) => it.Path),
                        review: !!targets[0].shared?.review,
                        sharedFlags: marks.SharedFlags,
                        sharedTags: marks.SharedTags,
                        ...patch,
                    },
                    'PUT',
                );
                const apply = (rows: Item[]) =>
                    rows.map((it) =>
                        Object.hasOwn(changes, it.Path)
                            ? withMarkings(it, {
                                  ...changes[it.Path],
                                  Embedded: it.Photo?.Embedded,
                              })
                            : it,
                    );
                setPage((old) => old && { ...old, items: apply(old.items) });
                setSelected(apply);
                markDirty(true);
                report('');
                return true;
            } catch (e) {
                (onFailure || report)(message(e));
                return false;
            }
        };
        return (writes.current = writes.current.then(run));
    };
    async function star(targets: Item[]) {
        if (starring) return;
        const remove = targets.every((it) => it.Favourite);
        const paths = targets.map((it) => it.Path);
        setStarring(true);
        report('');
        try {
            const { closed } = await setSharedFavourite(apiPath, paths, remove);
            if (closed) {
                workspace.go('favourites');
                return;
            }
            const changed = new Set(paths);
            const apply = (rows: Item[]) =>
                rows.map((it) => (changed.has(it.Path) ? { ...it, Favourite: !remove } : it));
            setSelected(apply);
            setPage(
                (old) =>
                    old && {
                        ...old,
                        favourite: changed.has(old.path) ? !remove : old.favourite,
                        items: apply(old.items),
                    },
            );
            favourited(remove);
        } catch (e) {
            report(message(e));
        } finally {
            setStarring(false);
        }
    }
    function collect(targets: Item[]) {
        library.edit({ shared: { apiPath, paths: targets.map((it) => it.Path) } });
    }
    const collectButton = (targets: Item[]) => (
        <Icon label="Add to collection" icon={Library} onClick={() => collect(targets)} />
    );
    const starButton = (targets: Item[]) => (
        <SharedStar
            active={targets.every((it) => !!it.Favourite)}
            disabled={starring}
            toggle={() => star(targets)}
        />
    );
    async function downloadSelection() {
        const query = new URLSearchParams();
        for (const item of selected) query.append('path', item.Path);
        const url = apiPath + '/browser/archive?' + query;
        try {
            await request(url, undefined, 'HEAD');
            download(base + url);
        } catch (e) {
            report(message(e));
        }
    }
    async function save(it: Item, link = false) {
        const url =
            apiPath +
            '/download' +
            (link
                ? '/' + (it.Path || it.Name).split('/').map(encodeURIComponent).join('/')
                : params({ path: it.Path }));
        try {
            if (
                link &&
                (it.Path || it.Name).split('/').some((part) => !part || part === '.' || part === '..')
            )
                throw Error('Enter a relative file path.');
            await request(url, undefined, 'HEAD');
            if (link) setCopy({ name: it.Name, url: location.origin + base + url });
            else download(base + url);
        } catch (e) {
            report(message(e));
        }
    }
    function runAction(mode: SharedAction['mode'], item: Item) {
        if (confirmDiscard()) show({ mode, item });
    }
    function complete() {
        if (!action) return;
        const { mode, item } = action;
        show(undefined);
        select([]);
        inspect(false);
        if (mode === 'delete' && !item.Path) {
            workspace.go('shared');
            return;
        }
        if (mode === 'mkdir') {
            notify('Folder created');
            reload();
            return;
        }
        if (mode === 'move' || mode === 'delete') {
            if (preview || item.Path === path) navigate(directory(parentPath(item.Path)), true);
            if (!item.Path) {
                reopen();
                return;
            }
        }
        if (mode === 'replace') {
            reopen();
            return;
        }
        reload();
    }
    function uploadFiles(files: FileList | null, destination = path) {
        if (!upload || !files) return;
        if (submissions.uploading) {
            report('Wait for your current uploads to finish before adding more files.');
            return;
        }
        report('');
        notify('');
        void submissions.upload(read ? destination : '', Array.from(files));
    }
    function drop(e: React.DragEvent, destination: string) {
        e.preventDefault();
        e.stopPropagation();
        hover(false);
        uploadFiles(e.dataTransfer.files, destination);
    }
    const choose = (it: Item) => {
        point(it);
        return undefined;
    };
    const rowActions = useRowActions({ mark, open, choose, context, drop });
    const more = (it: Item) => (
        <Icon
            label={'Actions for ' + it.Name}
            icon={Ellipsis}
            {...(it === root && loadingButton(awaitingFolder, !!failure && !page))}
            {...trigger('item', 'actions:' + it.ID, () => choose(it))}
        />
    );
    const canDelete = (it: Item) => !it.WebDAVLocked && !!(it.shareRights! & 8) && (account || !it.Dir);
    const menuItem = target ?? root;
    const queueItems =
        menuItem.ID === 'root'
            ? folder && !info.selection && !awaitingFolder
                ? [{ ...menuItem, shared }]
                : []
            : selectedSet.has(menuItem.ID)
              ? selected
              : [menuItem];
    const actions: FileAction[] =
        popup.value?.type === 'sort'
            ? viewActions(
                  { ...browsing, sort },
                  changeSort,
                  () => showOptions(!viewOptions),
                  directFolder && folder
                      ? {
                            read,
                            list: true,
                            visibility: display,
                            hideRaw,
                            revealing: !!revealing,
                            clearReveal: () => setRevealing(undefined),
                        }
                      : undefined,
              )
            : popup.value?.type === 'new'
              ? [['New folder', FolderPlus, () => runAction('mkdir', root), account && upload]]
              : [
                    ['Open', FolderOpen, () => open(menuItem), !preview && menuItem.ID !== 'root'],
                    ...(read && get && canQueue(queueItems)
                        ? queueActions(queueItems, (folder) =>
                              directFolder
                                  ? browsing.unfilteredQuery(folder, showHidden)
                                  : { sort, desc: desc ? '1' : '0' },
                          )
                        : []),
                    [
                        'Details',
                        Info,
                        () => {
                            select([menuItem]);
                            inspect(true);
                        },
                        !preview && menuItem.ID !== 'root',
                    ],
                    [
                        menuItem.Dir ? 'Download ZIP' : 'Download',
                        Download,
                        () => save(menuItem),
                        get && !preview,
                    ],
                    [
                        'Direct download link',
                        Link2,
                        () => save(menuItem, true),
                        !account && !savedLink && get && !menuItem.Dir,
                    ],
                    [
                        menuItem.Favourite ? 'Remove from favourites' : 'Add to favourites',
                        menuItem.Favourite ? StarOff : Star,
                        () => star([menuItem]),
                        !starring && !(menuItem.ID === 'root' && info.selection),
                        'organize',
                    ],
                    [
                        'Add to collection',
                        Library,
                        () => collect([menuItem]),
                        !(menuItem.ID === 'root' && info.selection),
                        'organize',
                    ],
                    [
                        'Replace file',
                        FileUp,
                        () => runAction('replace', menuItem),
                        account &&
                            !menuItem.WebDAVLocked &&
                            !menuItem.Dir &&
                            !!(menuItem.shareRights! & direct.edit),
                    ],
                    [
                        'Move or rename',
                        FolderInput,
                        () => runAction('move', menuItem),
                        account && !menuItem.WebDAVLocked && !!(menuItem.shareRights! & direct.move),
                    ],
                    [
                        'Share',
                        Share2,
                        () => runAction('share', menuItem),
                        account && !menuItem.Path && !!(menuItem.shareRights! & direct.share),
                        'share',
                    ],
                    [
                        'Delete original',
                        Trash2,
                        () => runAction('delete', menuItem),
                        canDelete(menuItem),
                        'danger',
                    ],
                ];
    useEffect(() => {
        function key(e: KeyboardEvent) {
            if (
                e.defaultPrevented ||
                e.isComposing ||
                menu ||
                action ||
                document.querySelector('dialog[open],:popover-open,.shell.switched') ||
                (e.target as Element)?.closest(
                    'input:not([type=checkbox]),textarea,select,[contenteditable],.media-dock,video,audio',
                )
            )
                return;
            const k = e.key.toLowerCase();
            if (e.ctrlKey || e.metaKey) {
                if (!hidden && directFolder && folder && toggleDots && e.shiftKey && e.code === 'Period') {
                    e.preventDefault();
                    if (!e.repeat) {
                        setRevealing(undefined);
                        toggleDots();
                    }
                    return;
                }
                if (k === 'a' && !hidden) {
                    e.preventDefault();
                    selectAll();
                }
                return;
            }
            const targets = preview ? [preview] : selected.filter((it) => !it.Dir);
            const patch = markingKey(k);
            if (
                patch &&
                targets.length &&
                targets.length <= 500 &&
                targets.every((it) =>
                    patch.flag !== undefined ? it.Photo?.CanFlag : markings(it)?.CanColour,
                )
            ) {
                e.preventDefault();
                if (!e.repeat) void editMarkings(targets, patch);
                return;
            }
            if (k === 'escape') {
                if (preview) up();
                else if (inspecting) inspect(false);
                else select([]);
            } else if (preview) {
                if (k === 'arrowleft' || k === 'arrowright') {
                    e.preventDefault();
                    step(k === 'arrowleft' ? -1 : 1);
                }
            } else if (k === 'backspace' && path) {
                e.preventDefault();
                navigate(directory(parentPath(path)));
            } else if (selected.length === 1) {
                const it = selected[0];
                if (k === 'delete' && canDelete(it)) runAction('delete', it);
                if (k === 'f2' && account && !it.WebDAVLocked && it.shareRights! & direct.move)
                    runAction('move', it);
                if (k === 'enter' && !(e.target as Element).closest('button,a')) open(it);
            }
        }
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    const access = (
        <>
            <h3 className="location">{account ? 'Your access' : 'Public link'}</h3>
            <p>{available.join(' · ')}</p>
            {!!info.expires && <p className="muted">Expires {localTime.format(info.expires * 1000)}</p>}
            {page?.review && <p>Review changes are visible to the sender.</p>}
        </>
    );
    const details = (
        <Inspector
            shareInfo={access}
            manage={{}}
            read
            write={upload}
            download={get ? save : undefined}
            items={selected}
            volume=""
            name={locationName}
            path={path}
            close={() => inspect(false)}
            docked={!mobile}
            editMarkings={editMarkings}
        />
    );
    const count = page?.total ?? 0;
    const selectionScope = JSON.stringify([scope, sort, desc, version]);
    const selectionLoading = loading || !page || page.path !== path || query.trim() !== term;
    const comparable = canCompare(selected, read);
    const knownItem = { ...root, Path: known, Name: known || info.name, Dir: false };
    const blind = !!info.folder && !read;
    return (
        <>
            <FoldingBar>
                {error && (
                    <div className="shared-warning" role="alert">
                        {error}
                        <Icon label="Dismiss" icon={X} onClick={() => report('')} />
                    </div>
                )}
            </FoldingBar>
            <ViewerLayer>
                {preview && (
                    <Viewer
                        watchLocks={
                            !!profile.protocols?.webdav &&
                            !!(
                                preview.shareRights! &
                                (account ? direct.edit | direct.move | direct.delete : guest.delete)
                            )
                        }
                        file={preview}
                        files={files}
                        index={index}
                        count={files.length + (page?.cursor ? count - items.length : 0)}
                        volume={locationName}
                        opened={() => {}}
                        play={(source, index, converted) =>
                            play(
                                source,
                                index,
                                converted,
                                folder && !term
                                    ? { items, rights: 3, cursor: page?.cursor, query: listingParams }
                                    : undefined,
                            )
                        }
                        changed={reload}
                        save={save}
                        editMarkings={editMarkings}
                        step={step}
                        loading={loading}
                        error={failure}
                        disabledNext={index === files.length - 1 && !page?.cursor}
                        retryNext={!!failure}
                        more={page?.cursor ? () => void load(page.cursor) : undefined}
                        back={<Icon label="Back to files" icon={ArrowLeft} onClick={up} />}
                        drawer={
                            (
                                account
                                    ? !!(
                                          preview.shareRights! &
                                          (direct.edit |
                                              direct.move |
                                              direct.delete |
                                              (preview.Path ? 0 : direct.share))
                                      )
                                    : (get && !savedLink) || canDelete(preview)
                            ) ? (
                                more(preview)
                            ) : (
                                <>
                                    {starButton([preview])}
                                    {collectButton([preview])}
                                </>
                            )
                        }
                    />
                )}
            </ViewerLayer>
            {mobile && inspecting && !preview && details}
            <div
                className="body"
                ref={hidden ? undefined : arrive}
                inert={hidden}
                aria-hidden={hidden || undefined}
                style={{ display: hidden ? 'none' : undefined }}
                onDragOver={(e) => {
                    e.preventDefault();
                    if (upload) hover(true);
                }}
                onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) hover(false);
                }}
                onDrop={(e) => drop(e, path)}
            >
                <input
                    hidden
                    multiple
                    type="file"
                    ref={picker}
                    onChange={(e) => {
                        uploadFiles(e.target.files);
                        e.target.value = '';
                    }}
                />
                <FileToolbar
                    volume={{ ID: 'shared', Name: locationName, Rights: 3, Personal: false, Quota: 0 }}
                    parts={path ? path.split('/') : []}
                    open={(p) => navigate(directory(p))}
                    drop={drop}
                    back={back}
                    grid={grid}
                    view={(grid) => browsing.save({ grid })}
                    inspecting={inspecting}
                    toggleDetails={read ? () => inspect(!inspecting) : undefined}
                    write={account && upload}
                    canUpload={upload}
                    checkingUpload={awaitingFolder && !failure}
                    uploadFiles={() => picker.current?.click()}
                    storageFull={false}
                    sortDescription={sortLabel(sort, desc)}
                    selectionMenu={
                        read &&
                        folder && (
                            <FileSelect
                                key={selectionScope}
                                query={listingParams}
                                shared={shared}
                                read
                                total={count}
                                searching={!!term}
                                loading={selectionLoading}
                                disabled={!!failure}
                                pending={writes}
                                replacing={!!selected.length}
                                select={select}
                            />
                        )
                    }
                    navigation={read && folder && (get || !info.selection) ? more(root) : undefined}
                    status={
                        read && (
                            <small className="muted shared-mode">
                                {account
                                    ? accessLabel(rights)
                                    : page?.review
                                      ? 'Review files'
                                      : 'Public link'}
                            </small>
                        )
                    }
                    itemCount={
                        page
                            ? (items.length < count ? items.length + ' of ' : '') +
                              count +
                              (count === 1 ? ' item' : ' items')
                            : ''
                    }
                    mobile={mobile}
                    searching={!!term}
                    refresh={reopen}
                    trigger={trigger}
                    triggerNew={trigger}
                />
                <FoldingBar>
                    {viewOptions && read && (
                        <FolderOptions
                            {...{ grid, columns, density }}
                            save={browsing.save}
                            close={() => showOptions(false)}
                        />
                    )}
                </FoldingBar>
                <FoldingBar>
                    {folderFilters && folder && (
                        <div className="search-summary">
                            <FolderFilterSummary summary={folderFilters} save={browsing.save} />
                        </div>
                    )}
                </FoldingBar>
                {submissions.recoveryError && (
                    <p role="alert">Could not confirm cancellation. Reload to try again.</p>
                )}
                <FoldingBar>{notice && <p role="status">{notice}</p>}</FoldingBar>
                <UploadResults submissions={submissions} root={info.name} />
                {!read ? (
                    <div className="share-notice" ref={fadeIn}>
                        {upload && <CloudUpload className="upload-symbol" />}
                        <h2>{blind ? (upload ? 'Upload only' : 'Folder contents are hidden') : info.name}</h2>
                        {upload && (
                            <p>
                                Drop files or choose Upload. Only your uploads appear here. Duplicate names
                                keep both copies.
                            </p>
                        )}
                        {get && (
                            <Button tone="secondary" onClick={() => save(root)}>
                                <Download />
                                {blind ? 'Download ZIP' : 'Download'}
                            </Button>
                        )}
                        {blind && (get || canDelete(knownItem)) && (
                            <label>
                                File path
                                <input
                                    placeholder={info.selection ? 'filename.ext' : 'Folder/filename.ext'}
                                    value={known}
                                    onChange={(e) => enter(e.target.value)}
                                />
                            </label>
                        )}
                        {!!known && get && (
                            <Button tone="secondary" onClick={() => save(knownItem)}>
                                Download file
                            </Button>
                        )}
                        {get && !savedLink && (!blind || known) && (
                            <Button tone="quiet" onClick={() => save(knownItem, true)}>
                                Direct download link
                            </Button>
                        )}
                        {canDelete(knownItem) && (
                            <Button
                                tone="danger"
                                disabled={blind && !known}
                                onClick={() => runAction('delete', knownItem)}
                            >
                                Delete original
                            </Button>
                        )}
                    </div>
                ) : (
                    <div className="directory">
                        <div
                            className="file-area"
                            data-search={term ? '' : undefined}
                            data-no-date={!(columns & 1) || undefined}
                            data-no-size={!(columns & 2) || undefined}
                            data-no-type={!(columns & 4) || undefined}
                            style={
                                grid && density !== 100
                                    ? ({ '--density': density / 100 } as React.CSSProperties)
                                    : undefined
                            }
                        >
                            {directFolder &&
                                page?.folder &&
                                page.path === path &&
                                !term &&
                                display.showNotes &&
                                !failure && (
                                    <FolderDescription
                                        key={path}
                                        url={apiPath + '/browser/description' + params({ path })}
                                        version={version}
                                        stacked={false}
                                        open={(item, button) => {
                                            origin.current = button;
                                            if (items.some((it) => it.Path === item.Path))
                                                navigate({ folder: path, file: item.Path });
                                            else navigate(directory(item.Path));
                                        }}
                                    />
                                )}
                            {!grid && (
                                <ListingHeader
                                    {...{ sort, desc, changeSort }}
                                    all={allLoaded}
                                    partial={visible > 0}
                                    empty={!items.length}
                                    toggle={selectAll}
                                />
                            )}
                            <div
                                ref={scroll}
                                className={
                                    'listing ' + (grid ? 'grid-view' : 'list-view') + (drag ? ' drag' : '')
                                }
                                role="region"
                                aria-label={term ? 'Search results' : 'Files'}
                                aria-busy={loading}
                                tabIndex={0}
                                data-loaded={displayed.length}
                                data-windowed={windowed || undefined}
                                onKeyDown={navigateFiles}
                                onClick={(e) => {
                                    if (e.target === e.currentTarget) select([]);
                                }}
                            >
                                <FileRows
                                    items={displayed}
                                    root={scroll}
                                    hidden={hidden}
                                    windowed={windowed}
                                    freeze={false}
                                >
                                    {(it, i) => (
                                        <FileEntry
                                            key={it.ID}
                                            item={it}
                                            index={i}
                                            chosen={selectedSet.has(it.ID)}
                                            pane="shared"
                                            actions={rowActions}
                                            trigger={trigger}
                                            hints={hints}
                                            grid={grid}
                                            read
                                            captureSort={sort === 'captured'}
                                            search={!!term}
                                            actionName={it.Name}
                                        />
                                    )}
                                </FileRows>
                                {failure ? (
                                    <LoadError retry={reopen}>{failure}</LoadError>
                                ) : loading ? (
                                    <p className="muted my-3" role="status">
                                        Loading files…
                                    </p>
                                ) : !items.length ? (
                                    <div className="empty" role="status">
                                        <FolderOpen />
                                        <p>
                                            {term || folderFilters
                                                ? 'No matching files.'
                                                : 'This folder is empty.'}
                                        </p>
                                        {folderFilters && (
                                            <Button
                                                tone="secondary"
                                                onClick={() => browsing.save({ skipFilters: true })}
                                            >
                                                Show all files
                                            </Button>
                                        )}
                                    </div>
                                ) : page?.cursor ? (
                                    <MoreFiles cursor={page.cursor} loading={loading} load={load} />
                                ) : null}
                            </div>
                            <SelectionBar
                                className="selection floating"
                                role="group"
                                aria-label="Selection actions"
                            >
                                {!!selected.length && (
                                    <>
                                        <Icon icon={X} label="Clear selection" onClick={() => select([])} />
                                        <SelectionSummary
                                            selected={selected}
                                            loaded={items.length}
                                            total={count}
                                            offPage={offPage}
                                            criterion={criterion}
                                            more={!!page?.cursor}
                                        >
                                            {page?.cursor &&
                                                selected.length < count &&
                                                !selectionLoading &&
                                                !failure &&
                                                !hidden && (
                                                    <SelectResults
                                                        key={selectionScope + ':' + selected.length}
                                                        query={listingParams}
                                                        shared={shared}
                                                        total={count}
                                                        select={select}
                                                        error={(e) => report(message(e))}
                                                    />
                                                )}
                                        </SelectionSummary>
                                        <div className="shared-selection-actions">
                                            <Icon label="Details" icon={Info} onClick={() => inspect(true)} />
                                            {selected.length > 1 &&
                                                selected.length <= 500 &&
                                                collectButton(selected)}
                                            {selected.length > 1 &&
                                                selected.length <= 500 &&
                                                starButton(selected)}
                                            {comparable && (
                                                <Icon
                                                    label="Compare photos"
                                                    icon={Images}
                                                    onClick={() => compare(true)}
                                                />
                                            )}
                                            {get && selected.length > 1 && selected.length <= 500 && (
                                                <Icon
                                                    label="Download ZIP"
                                                    icon={Download}
                                                    onClick={downloadSelection}
                                                />
                                            )}
                                            {get && selected.length === 1 && (
                                                <Icon
                                                    label="Download"
                                                    icon={Download}
                                                    onClick={() => save(selected[0])}
                                                />
                                            )}
                                            {selected.length === 1 && more(selected[0])}
                                        </div>
                                    </>
                                )}
                            </SelectionBar>
                        </div>
                        {!mobile && (
                            <Reveal open={inspecting} className="details-slot">
                                {details}
                            </Reveal>
                        )}
                    </div>
                )}
            </div>
            {popup.value && (
                <FileMenu
                    key={popup.value.type}
                    {...popup.props}
                    menu={popup.value}
                    heading={popup.value.type === 'item' ? menuItem.Name : undefined}
                    options={actions}
                    close={close}
                />
            )}
            <DialogLayer>
                {action && (
                    <SharedActions
                        action={action}
                        apiPath={apiPath}
                        close={() => show(undefined)}
                        complete={complete}
                    />
                )}
            </DialogLayer>
            <DialogLayer>
                {comparing && comparable && (
                    <Compare files={selected} edit={editMarkings} close={() => compare(false)} />
                )}
            </DialogLayer>
            <DialogLayer>
                {copy && (
                    <LinkDialog close={() => setCopy(undefined)}>
                        <h2 id="link-title">Direct download link</h2>
                        <LinkFilename name={copy.name} />
                        <p className="muted mb-4">
                            Anyone with this address has the same access as the original link.
                        </p>
                        <CopyField href={copy.url} download close={() => setCopy(undefined)} />
                    </LinkDialog>
                )}
            </DialogLayer>
        </>
    );
}
