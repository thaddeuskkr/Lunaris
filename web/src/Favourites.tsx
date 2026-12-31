import { useListingMotion, useTurn } from './motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useConfirmation } from './Confirmation';
import { ArrowUp, FolderOpen, RefreshCw, Star, X, Library, Clock3, Eraser } from 'lucide-react';
import { api, message, type Item, type Volume } from './api';
import { Icon, LoadError } from './controls';
import { FileCells, fileType, nameHints, navigateFiles } from './FileViews';
import { itemSize } from './Listing';
import { ViewSwitch } from './FileToolbar';

type Favourite = { volume: string; item: Item; location?: string };
type SavedRow = {
    volume?: string;
    item: Item;
    share?: { apiPath: string; location: string; download: boolean; locked: boolean };
};

// Keep one writer per workspace. A slow response must never move an older
// photo ahead of a newer one, or repopulate a list the user just cleared.
export function createRecentVisits() {
    const pending = new Map<string, { id: string; share: string }>();
    let timer: number | undefined;
    let writing: Promise<void> | undefined;
    let next = 0;
    function schedule() {
        if (!pending.size || writing || timer !== undefined) return;
        const delay = next - performance.now();
        if (delay > 0) timer = window.setTimeout(send, delay);
        else send();
    }
    function send() {
        clearTimeout(timer);
        timer = undefined;
        // Only adjacent visits to the same share can use one request.
        // Protected links also need their own path-scoped unlock cookie.
        const share = pending.values().next().value!.share;
        const ids: string[] = [];
        for (const [key, visit] of pending) {
            if (visit.share !== share) break;
            pending.delete(key);
            ids.push(visit.id);
        }
        next = performance.now() + 250;
        writing = api<void>(
            share ? share + '/browser/recent' : '/recent',
            share ? { paths: ids } : ids.length === 1 ? { id: ids[0] } : { ids },
        )
            // Recording an open is best effort. Never interrupt the viewer.
            .catch(() => {})
            .finally(() => {
                writing = undefined;
                schedule();
            });
    }
    async function flush() {
        while (writing || pending.size) {
            if (!writing) send();
            await writing;
        }
    }
    function record(id: string, share = '') {
        const key = JSON.stringify([share, id]);
        pending.delete(key);
        pending.set(key, { id, share });
        // The server retains only the latest 100 distinct items.
        if (pending.size > 100) pending.delete(pending.keys().next().value!);
        schedule();
    }
    return { record, flush };
}

export function Favourites({
    volumes,
    id,
    title,
    hidden,
    version,
    query,
    grid,
    view,
    refresh,
    flushRecent,
    locate,
    removed,
    error,
}: {
    volumes: Volume[];
    id: string;
    title: string;
    hidden: boolean;
    version: number;
    query: string;
    grid: boolean;
    view: (grid: boolean) => void;
    refresh: () => void;
    flushRecent: ReturnType<typeof createRecentVisits>['flush'];
    locate: (entry: Favourite, parent: boolean, origin: HTMLElement) => void;
    removed: (item: Item, endpoint: string, collection: string) => void;
    error: (e: unknown) => void;
}) {
    const recent = id === 'recent';
    const favourites = id === 'favourites';
    const endpoint = favourites ? '/favourites' : recent ? '/recent' : '/collections/' + id + '/items';
    const unpin = 'Remove from ' + (favourites ? 'favourites' : recent ? 'recent' : 'collection');
    const Symbol = favourites ? Star : recent ? Clock3 : Library;
    const confirmation = useConfirmation();
    const [items, setItems] = useState<Favourite[]>(),
        [failure, setFailure] = useState(''),
        [pending, setPending] = useState('');
    const access = useMemo(
        () => JSON.stringify(volumes.map((v) => [v.ID, v.Rights, v.RulesRevision])),
        [volumes],
    );
    useEffect(() => {
        const c = new AbortController();
        setFailure('');
        async function load() {
            if (recent) await flushRecent();
            const entries = await api<SavedRow[]>(endpoint, undefined, 'GET', c.signal);
            return entries.map(({ volume, item, share }): Favourite => ({
                volume: volume ?? '',
                location: share?.location,
                item: share ? { ...item, shared: { ...share, review: false } } : item,
            }));
        }
        load().then(
            (entries) => {
                if (!c.signal.aborted) setItems(entries);
            },
            (e) => {
                if (!c.signal.aborted) setFailure(message(e));
            },
        );
        return () => c.abort();
    }, [version, access, endpoint, recent, flushRecent]);
    const hints = useMemo(() => nameHints(items?.map((f) => f.item.Name) ?? []), [items]);
    const [sort, order] = useState(''),
        [descending, reverse] = useState(false);
    const drives = useMemo(() => new Map(volumes.map((v) => [v.ID, v.Name])), [volumes]);
    const term = query.trim().toLowerCase();
    const rows = useMemo(() => {
        const rows = items?.filter(
            ({ volume, item, location }) =>
                (location || drives.has(volume)) &&
                (!term ||
                    ((location ?? drives.get(volume)) + '/' + (item.Path || item.Name))
                        .toLowerCase()
                        .includes(term)),
        );
        if (sort)
            rows?.sort(({ item: a }, { item: b }) => {
                if (sort === 'Size') {
                    if (a.Dir !== b.Dir) return a.Dir ? -1 : 1;
                    const left = itemSize(a),
                        right = itemSize(b);
                    if ((left === undefined) !== (right === undefined)) return left === undefined ? 1 : -1;
                    const by =
                        (left ?? 0) - (right ?? 0) ||
                        a.Name.localeCompare(b.Name) ||
                        a.Path.localeCompare(b.Path);
                    return descending ? -by : by;
                }
                const by =
                    sort === 'Modified'
                        ? a.Modified - b.Modified
                        : sort === 'Type'
                          ? fileType(a).localeCompare(fileType(b))
                          : a.Name.localeCompare(b.Name);
                return descending ? -by : by;
            });
        return rows;
    }, [items, drives, term, sort, descending]);
    const listing = useRef<HTMLDivElement>(null);
    const captureOrder = useListingMotion(listing, grid, JSON.stringify([term, hidden]), rows);
    const sortArrow = useTurn(descending ? 180 : 0);
    const restoreFocus = useRef<number | null>(null);
    useLayoutEffect(() => {
        const index = restoreFocus.current;
        if (index === null || pending || !listing.current) return;
        restoreFocus.current = null;
        if (hidden || document.activeElement !== document.body) return;
        const stars = listing.current.querySelectorAll<HTMLElement>('.saved-star');
        (stars[Math.min(index, stars.length - 1)] ?? listing.current).focus();
    }, [items, pending, hidden]);
    async function remove(item: Item, index: number) {
        const id = item.ID;
        restoreFocus.current = index;
        setPending(id);
        try {
            if (recent) {
                await flushRecent();
                await api('/recent/' + id, undefined, 'DELETE');
            } else {
                await api(endpoint, { ids: [id], remove: true }, 'PUT');
                removed(item, endpoint, title);
            }
            captureOrder();
            setItems((prev) => prev?.filter((entry) => entry.item.ID !== id));
            refresh();
        } catch (e) {
            error(e);
        } finally {
            setPending('');
        }
    }
    return (
        <div className="body favourites" style={{ display: hidden ? 'none' : undefined }}>
            <div className="titlebar">
                <div className="heading">
                    <h1>{title}</h1>
                </div>
                <div className="file-tools">
                    <span className="root-count" role="status">
                        {!failure && rows && (rows.length === 1 ? '1 item' : rows.length + ' items')}
                    </span>
                    <div className="view-actions">
                        {recent && !!items?.length && (
                            <Icon
                                icon={Eraser}
                                label="Clear recent items"
                                onClick={() =>
                                    confirmation.ask({
                                        title: 'Clear recent items?',
                                        action: 'Clear recent items',
                                        children:
                                            'This clears the list on all your devices. Files stay in place.',
                                        confirm: async () => {
                                            await flushRecent();
                                            await api('/recent', undefined, 'DELETE');
                                            refresh();
                                        },
                                    })
                                }
                            />
                        )}
                        {confirmation.dialog}
                        <Icon
                            icon={RefreshCw}
                            label={'Refresh ' + (favourites ? 'favourites' : title)}
                            onClick={refresh}
                        />
                        <ViewSwitch grid={grid} view={view} />
                    </div>
                </div>
            </div>
            <div className="file-area" data-search="">
                {!grid && !!rows?.length && (
                    <div className="row labels">
                        <span />
                        {['Name', 'Modified', 'Size', 'Type'].map((k) => (
                            <button
                                key={k}
                                aria-description={
                                    sort === k
                                        ? descending
                                            ? 'Sorted descending'
                                            : 'Sorted ascending'
                                        : undefined
                                }
                                onClick={() => {
                                    captureOrder();
                                    reverse(k === sort && !descending);
                                    order(k);
                                }}
                            >
                                {k}
                                {sort === k && (
                                    <ArrowUp ref={sortArrow} className={descending ? 'descending' : ''} />
                                )}
                            </button>
                        ))}
                    </div>
                )}
                <div
                    className={'listing ' + (grid ? 'grid-view' : 'list-view')}
                    ref={listing}
                    tabIndex={0}
                    role="region"
                    aria-label={title}
                    aria-busy={!items && !failure}
                    onKeyDown={navigateFiles}
                >
                    {failure ? (
                        <LoadError retry={refresh}>{failure}</LoadError>
                    ) : !rows ? (
                        <p role="status" className="muted my-4">
                            Loading {title}…
                        </p>
                    ) : !rows.length ? (
                        <div className="empty" role="status">
                            <div className="empty-symbol">
                                <Symbol />
                            </div>
                            <h2>
                                {term
                                    ? favourites
                                        ? 'No matching favourites'
                                        : 'No matching items'
                                    : favourites
                                      ? 'No favourites yet'
                                      : recent
                                        ? 'No recent items'
                                        : 'Empty collection'}
                            </h2>
                            <p>
                                {term
                                    ? 'Try another file, folder or drive name.'
                                    : recent
                                      ? 'Open a file or folder or upload a file to see it here.'
                                      : !favourites
                                        ? 'Choose Add to collection from a file or folder’s menu.'
                                        : 'Choose Add to favourites from a file or folder’s menu to keep it here.'}
                            </p>
                        </div>
                    ) : (
                        rows.map((entry, index) => {
                            const { volume, item } = entry;
                            const drive = entry.location ?? drives.get(volume)!;
                            const name = drive + ' / ' + (item.Path || item.Name);
                            const read = item.shared ? !item.shared.locked : !!((item.Rights ?? 0) & 2);
                            return (
                                <div
                                    className="row entry"
                                    key={item.ID}
                                    onClick={(e) => {
                                        if ((e.target as Element).closest('.filename'))
                                            locate(
                                                entry,
                                                false,
                                                e.currentTarget.querySelector<HTMLElement>('.filename')!,
                                            );
                                    }}
                                >
                                    <button
                                        className="saved-star"
                                        aria-label={unpin + ' · ' + name}
                                        title={unpin}
                                        disabled={!!pending}
                                        onClick={() => remove(item, index)}
                                    >
                                        {favourites ? <Star fill="currentColor" /> : <X />}
                                    </button>
                                    <FileCells
                                        item={item}
                                        hint={hints.get(item.Name)}
                                        grid={grid}
                                        read={read}
                                        search
                                        drive={drive}
                                    />
                                    <button
                                        className="more"
                                        aria-label={'Show in folder · ' + name}
                                        title="Show in folder"
                                        onClick={(e) => locate(entry, true, e.currentTarget)}
                                    >
                                        <FolderOpen />
                                    </button>
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
        </div>
    );
}
