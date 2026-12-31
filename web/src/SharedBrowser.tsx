import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
    ArrowLeft,
    ArrowUp,
    ArrowDown,
    ArrowUpDown,
    SlidersHorizontal,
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
    compactPage,
    base,
    download,
    markings,
    message,
    params,
    parentPath,
    request,
    scopedFile,
    setSharedFavourite,
    withMarkings,
    type FileMarks,
    type Item,
    type Page,
    type Profile,
} from './api';
import { confirmDiscard, type Workspace } from './navigation';
import { useBrowsing, sortFields } from './Browsing';
import { Compare } from './Compare';
import type { LibraryState } from './Collections';
import { Button, Icon, LoadError, MoreFiles } from './controls';
import { DialogLayer } from './DialogLayer';
import { FolderOptions } from './FolderTools';
import { accessLabel, permissionNames, SharedStar } from './DirectShares';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import { FileToolbar } from './FileToolbar';
import {
    FileCells,
    FileRows,
    Inspector,
    useListingHints,
    navigateFiles,
    SelectionBar,
    SelectionCount,
    useSortedListing,
    Viewer,
    ViewerLayer,
} from './FileViews';
import { guest, UploadResults, useSubmissions, type GuestInfo } from './GuestPage';
import { CopyField, LinkDialog, LinkFilename } from './LinkDialog';
import { OpenShare } from './Links';
import { focusRow } from './Listing';
import type { Play } from './Media';
import { arrive, fadeIn } from './motion';
import { markingKey, type EditMarkings } from './Photos';
import { FoldingBar, Reveal, usePresence } from './Reveal';
import { SharedActions, type SharedAction } from './SharedActions';
import './shared-browser.css';

type Props = {
    apiPath: string;
    library: LibraryState;
    recordVisit: (path: string, share: string) => void;
    onSearchable: (value: boolean) => void;
    profile: Profile;
    workspace: Workspace;
    mobile: boolean;
    play: Play;
    query: string;
    clear: () => void;
    favourited: (removed: boolean) => void;
};
type Listing = Pick<Page, 'items' | 'cursor' | 'total'> & {
    folder: boolean;
    favourite: boolean;
    rights: number;
    review: boolean;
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
    const submissions = useSubmissions(apiPath, profile.uploadRetries);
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
    apiPath,
    library,
    recordVisit,
    profile,
    workspace,
    mobile,
    play,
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
    const [page, setPage] = useState<Listing & { path: string }>();
    const [loading, wait] = useState(read);
    const [failure, fail] = useState('');
    const [error, report] = useState('');
    const [notice, notify] = useState('');
    const [version, refresh] = useState(0);
    const [inspecting, inspect] = useState(false);
    const [chosen, select] = useState<string[]>([]);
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
    const browsing = useBrowsing(profile.user.ID, 'shared', profile.browsing, read);
    const { grid, desc, columns, density } = browsing;
    const sort = browsing.sort === 'captured' ? 'modified' : browsing.sort;
    const items = page?.items ?? empty;
    const chosenPaths = useMemo(() => new Set(chosen), [chosen]);
    const selected = useMemo(
        () => (chosenPaths.size ? items.filter((it) => chosenPaths.has(it.Path)) : empty),
        [items, chosenPaths],
    );
    const fallback = page?.folder === false && (info.folder || file !== undefined);
    const previewing = file !== undefined || fallback;
    const files = useMemo(() => (previewing ? items.filter((it) => !it.Dir) : empty), [items, previewing]);
    const hints = useListingHints(items);
    const match = file === undefined ? -1 : files.findIndex((it) => it.Path === file);
    const index = match < 0 && fallback && files.length ? 0 : match;
    const preview = files[index];
    const folder = info.folder && page?.folder !== false;
    const rights = page?.rights ?? info.rights ?? info.permissions;
    const upload = folder && !!(rights & (account ? direct.upload : guest.write));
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
    const scope = JSON.stringify([path, term]);
    const { displayed, windowed, captureOrder } = useSortedListing(
        scroll,
        grid,
        scope,
        items,
        page?.total ?? 0,
        loading,
    );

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
        const restore = () => locate(position(info));
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [info]);
    useEffect(() => {
        const timer = setTimeout(() => search(info.folder ? query.trim() : ''), 180);
        return () => clearTimeout(timer);
    }, [query, info.folder]);
    useLayoutEffect(() => {
        select([]);
        compare(false);
        inspect(false);
        close();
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
            const url =
                apiPath + '/browser/list' + params({ path, q: term, sort, desc: desc ? '1' : '0', cursor });
            const result = await api<Listing>(url, undefined, 'GET', signal);
            if (signal.aborted) return;
            const shared = { apiPath, download: get, review: result.review };
            const next = compactPage(result.items).map((it) => scopedFile(it, shared));
            setPage((old) => ({ ...result, path, items: cursor && old ? [...old.items, ...next] : next }));
            if (advance && from === location.href) {
                const first = next.find((it) => !it.Dir);
                if (first) navigate({ folder: path, file: first.Path }, true);
            }
        } catch (e) {
            if (!signal.aborted) {
                fail(message(e));
                if (!cursor) setPage(undefined);
            }
        } finally {
            if (!signal.aborted) wait(false);
        }
    }
    useEffect(() => {
        void load();
        return () => pending.current?.abort();
    }, [scope, sort, desc, version, submissions.changed]);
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
            select([items[index].Path]);
            focusRow(scroll.current, index);
        }
    }, [page, hidden, loading, failure, term]);
    function changeSort(field: string) {
        captureOrder();
        browsing.save({ sort: field, desc: field === sort ? !desc : false });
    }
    function toggle(it: Item, i: number, shift: boolean) {
        if (shift)
            select(
                items
                    .slice(Math.min(i, anchor.current), Math.max(i, anchor.current) + 1)
                    .map((it) => it.Path),
            );
        else {
            anchor.current = i;
            select((old) => (old.includes(it.Path) ? old.filter((p) => p !== it.Path) : [...old, it.Path]));
        }
    }
    const all = !!items.length && selected.length === items.length;
    function toggleAll() {
        select(all ? [] : items.map((it) => it.Path));
    }
    function step(by: number) {
        const next = files[index + by];
        if (next) navigate({ folder: path, file: next.Path }, true);
        else if (by > 0 && page?.cursor && !loading) void load(page.cursor, true);
    }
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
                setPage(
                    (old) =>
                        old && {
                            ...old,
                            items: old.items.map((it) => {
                                if (!Object.hasOwn(changes, it.Path)) return it;
                                return withMarkings(it, {
                                    ...changes[it.Path],
                                    Embedded: it.Photo?.Embedded,
                                });
                            }),
                        },
                );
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
            setPage(
                (old) =>
                    old && {
                        ...old,
                        favourite: changed.has(old.path) ? !remove : old.favourite,
                        items: old.items.map((it) =>
                            changed.has(it.Path) ? { ...it, Favourite: !remove } : it,
                        ),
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
    const more = (it: Item) => (
        <Icon
            label={'Actions for ' + it.Name}
            icon={Ellipsis}
            {...trigger('item', 'actions:' + it.ID, () => choose(it))}
        />
    );
    const canDelete = (it: Item) => !!(it.shareRights! & 8) && (account || !it.Dir);
    const menuItem = target ?? root;
    const actions: FileAction[] =
        popup.value?.type === 'sort'
            ? [
                  [
                      grid ? 'Thumbnail size' : 'List columns',
                      SlidersHorizontal,
                      () => showOptions(!viewOptions),
                      true,
                  ],
                  ...['name', 'modified', 'size', 'type'].map((key): FileAction => [
                      sortFields[key as keyof typeof sortFields],
                      sort === key ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown,
                      () => changeSort(key),
                      true,
                      'order',
                  ]),
                  [
                      desc ? 'Ascending' : 'Descending',
                      desc ? ArrowUp : ArrowDown,
                      () => changeSort(sort),
                      true,
                  ],
              ]
            : popup.value?.type === 'new'
              ? [['New folder', FolderPlus, () => runAction('mkdir', root), account && upload]]
              : [
                    ['Open', FolderOpen, () => open(menuItem), !preview && menuItem.ID !== 'root'],
                    [
                        'Details',
                        Info,
                        () => {
                            select([menuItem.Path]);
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
                        account && !menuItem.Dir && !!(menuItem.shareRights! & direct.edit),
                    ],
                    [
                        'Move or rename',
                        FolderInput,
                        () => runAction('move', menuItem),
                        account && !!(menuItem.shareRights! & direct.move),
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
                if (k === 'a' && !hidden) {
                    e.preventDefault();
                    toggleAll();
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
                if (k === 'f2' && account && it.shareRights! & direct.move) runAction('move', it);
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
            {!!info.expires && (
                <p className="muted">Expires {new Date(info.expires * 1000).toLocaleString()}</p>
            )}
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
                        file={preview}
                        files={files}
                        index={index}
                        count={files.length + (page?.cursor ? count - items.length : 0)}
                        volume={locationName}
                        opened={() => {}}
                        play={play}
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
                    uploadFiles={() => picker.current?.click()}
                    storageFull={false}
                    sortDescription={sort + ' ' + (desc ? 'descending' : 'ascending')}
                    selectionMenu={null}
                    navigation={read && folder && page && (get || !info.selection) ? more(root) : undefined}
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
                                Drop files here or choose Upload. Only your submissions appear here. Matching
                                names keep both copies.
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
                            {!grid && (
                                <div className="row labels">
                                    <input
                                        type="checkbox"
                                        aria-label="Select loaded items"
                                        checked={all}
                                        disabled={!items.length}
                                        onChange={toggleAll}
                                        ref={(el) => {
                                            if (el) el.indeterminate = !!selected.length && !all;
                                        }}
                                    />
                                    {['name', 'modified', 'size', 'type'].map((key) => (
                                        <button key={key} onClick={() => changeSort(key)}>
                                            {key}
                                            {sort === key && <ArrowUp className={desc ? 'descending' : ''} />}
                                        </button>
                                    ))}
                                </div>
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
                                        <div
                                            key={it.ID}
                                            data-file-index={i}
                                            className={
                                                'row entry ' + (chosenPaths.has(it.Path) ? 'chosen' : '')
                                            }
                                            onClick={(e) => {
                                                if (
                                                    (e.target as Element).closest('.filename') &&
                                                    !e.metaKey &&
                                                    !e.ctrlKey &&
                                                    !e.shiftKey
                                                )
                                                    open(it);
                                                else toggle(it, i, e.shiftKey);
                                            }}
                                            onDoubleClick={(e) => {
                                                if (!(e.target as Element).closest('button,input')) open(it);
                                            }}
                                            onContextMenu={(e) => {
                                                e.preventDefault();
                                                choose(it);
                                                context('item', e);
                                            }}
                                            onDrop={it.Dir ? (e) => drop(e, it.Path) : undefined}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={chosenPaths.has(it.Path)}
                                                aria-label={'Select ' + (term ? it.Path : it.Name)}
                                                onClick={(e) => e.stopPropagation()}
                                                onChange={(e) =>
                                                    toggle(
                                                        it,
                                                        i,
                                                        e.nativeEvent instanceof MouseEvent &&
                                                            e.nativeEvent.shiftKey,
                                                    )
                                                }
                                            />
                                            <FileCells
                                                item={it}
                                                grid={grid}
                                                read
                                                search={!!term}
                                                hint={hints.get(it.Name)}
                                            />
                                            <button
                                                className="more"
                                                aria-label={'Actions for ' + it.Name}
                                                {...trigger('item', it.ID, () => choose(it))}
                                            >
                                                <Ellipsis />
                                            </button>
                                        </div>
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
                                        <p>{term ? 'No matching files.' : 'This folder is empty.'}</p>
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
                                        <div className="selection-count" role="status">
                                            <SelectionCount count={selected.length} />
                                        </div>
                                        <div className="shared-selection-actions">
                                            <Icon label="Details" icon={Info} onClick={() => inspect(true)} />
                                            {selected.length > 1 &&
                                                selected.length <= 500 &&
                                                collectButton(selected)}
                                            {selected.length > 1 &&
                                                selected.length <= 500 &&
                                                starButton(selected)}
                                            {selected.length === 2 && selected.every((it) => it.Photo) && (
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
                {comparing && selected.length === 2 && (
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
