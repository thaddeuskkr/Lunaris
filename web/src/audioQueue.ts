import { api, kind, params, parentPath, type Item, type Page, type SharedSource } from './api';
import { collectSelection, sharedPage } from './fileSelection';

export type TrackFolder = {
    items: Item[];
    rights: number;
    query: Record<string, string>;
    cursor?: string;
};

export type Play = (source: Item | Item[], index?: number, converted?: boolean, folder?: TrackFolder) => void;
export type Placement = 'next' | 'end';
export type FolderQuery = (path: string) => Record<string, string>;
export type QueueTrack = { ID: string; file: Item | string; volume: string; added?: Placement };
export type Queue = {
    // Restored queues resolve each ID against current access as the track is reached.
    tracks: QueueTrack[];
    current: QueueTrack;
    converted: boolean;
    request: number;
    resumeAt?: number;
    repeat?: 'all' | 'one';
    order?: QueueTrack[];
    more?: Omit<TrackFolder, 'items'> & { shared?: SharedSource; volume: string };
};

// Every occurrence needs a stable key, including repeated additions of the same file.
let nextEntryID = 0;
export function entries(
    files: (Item | string)[],
    volume: string | string[],
    added?: Placement,
): QueueTrack[] {
    return files.map((file, i) => ({
        ID: String(++nextEntryID),
        file,
        volume: typeof volume === 'string' ? volume : volume[i],
        added,
    }));
}

export function fileID({ file }: QueueTrack) {
    return typeof file === 'string' ? file : file.ID;
}

export function saveQueue(queue: Queue) {
    // Shared paths and credentials never belong in tab storage.
    const { current, repeat, converted } = queue;
    const tracks = queue.tracks.filter((entry) => entry.volume !== 'shared');
    const order = queue.order?.filter((entry) => entry.volume !== 'shared');
    const volume = tracks.every((entry) => entry.volume === current.volume)
        ? current.volume
        : tracks.map((entry) => entry.volume);
    const indices = order && new Map(tracks.map((entry, i) => [entry, i]));
    return JSON.stringify({
        tracks: tracks.map(fileID),
        index: tracks.indexOf(current),
        order: order?.map((entry) => indices!.get(entry)),
        volume,
        repeat,
        converted,
    });
}

export function canQueue(files: Item[]) {
    return files.length > 0 && files.every((file) => file.Dir || kind(file.Name, true) === 'audio');
}

export function enqueueTracks(files: Item[], volume: string, placement: Placement) {
    const additions = entries(files, volume, placement);
    return (queue: Queue | undefined): Queue => {
        if (!queue)
            return {
                tracks: additions,
                current: additions[0],
                converted: false,
                request: 1,
                resumeAt: placement === 'end' ? 0 : undefined,
            };
        const insert = (sequence: QueueTrack[]) => {
            if (placement === 'end') return sequence.concat(additions);
            const at = sequence.indexOf(queue.current) + 1;
            return sequence.slice(0, at).concat(additions, sequence.slice(at));
        };
        return { ...queue, tracks: insert(queue.tracks), order: queue.order && insert(queue.order) };
    };
}

// Complete the folder ahead of explicit appends. Only deduplicate folder pages,
// since the user can deliberately queue another copy of any track.
export function finishFolder(queue: Queue, extra: QueueTrack[]): Queue {
    const seen = new Set(queue.tracks.filter((entry) => !entry.added).map(fileID));
    const remaining = extra.filter((entry) => {
        const id = fileID(entry);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    const tail = queue.tracks.findIndex((entry) => entry.added === 'end');
    const tracks =
        tail < 0
            ? queue.tracks.concat(remaining)
            : queue.tracks.slice(0, tail).concat(remaining, queue.tracks.slice(tail));
    return { ...queue, tracks, more: undefined };
}

export function selectTrack(queue: Queue, current: QueueTrack, paused = false): Queue {
    return {
        ...queue,
        current,
        converted: current === queue.current && queue.converted,
        request: queue.request + 1,
        resumeAt: paused ? 0 : undefined,
    };
}

export function reorder(queue: Queue, sequence: QueueTrack[]): Queue {
    return queue.order ? { ...queue, order: sequence } : { ...queue, tracks: sequence };
}

export function removeTrack(queue: Queue, entry: QueueTrack, paused: boolean): Queue | undefined {
    if (queue.tracks.length === 1) return;
    const tracks = queue.tracks.filter((t) => t !== entry);
    const order = tracks.length > 1 ? queue.order?.filter((t) => t !== entry) : undefined;
    const next = { ...queue, tracks, order };
    if (tracks.length === 1 && next.repeat === 'all') next.repeat = 'one';
    if (queue.current !== entry) return next;
    const position = (queue.order ?? queue.tracks).indexOf(entry);
    const sequence = order ?? tracks;
    const following = sequence[position] ?? (queue.repeat === 'all' ? sequence[0] : undefined);
    return selectTrack(next, following ?? sequence[sequence.length - 1], paused || !following);
}

function songs(items: Item[], rights: number, path: string) {
    return items.filter(
        (item) =>
            !item.Dir &&
            (item.Rights ?? rights) & 2 &&
            kind(item.Name, true) === 'audio' &&
            parentPath(item.Path) === path,
    );
}

// A file starts at its position in the folder. Explicit selections and
// playlists keep their own order, including duplicate playlist entries.
export function queueTracks(
    source: Item | Item[],
    index: number,
    volume: string,
    folder?: TrackFolder,
): Pick<Queue, 'tracks' | 'current' | 'more'> {
    if (!Array.isArray(source) && folder) {
        const { query, rights, cursor } = folder;
        const tracks = entries(songs(folder.items, rights, query.path), volume);
        const position = tracks.findIndex((item) => fileID(item) === source.ID);
        if (position >= 0)
            return {
                tracks,
                current: tracks[position],
                more: cursor ? { query, rights, cursor, shared: source.shared, volume } : undefined,
            };
    }
    const tracks = entries(Array.isArray(source) ? source : [source], volume);
    return { tracks, current: tracks[index] };
}

// Finish paging the original listing without blocking playback or navigating
// the browser. A folder refresh can repeat an ID across a page boundary.
export async function remainingTracks(folder: NonNullable<Queue['more']>, signal: AbortSignal) {
    const { query, rights, shared } = folder;
    const tracks: Item[] = [];
    let cursor = folder.cursor;
    while (cursor && !signal.aborted) {
        const next = { ...query, watch: '0', audioOnly: '1', cursor };
        const page = shared
            ? await sharedPage(shared, next, signal)
            : await api<Page>('/files' + params(next), undefined, 'GET', signal);
        tracks.push(...songs(page.items, rights, query.path));
        if (cursor === page.cursor) break;
        cursor = page.cursor;
    }
    return tracks;
}

// Expand each folder in place. Fetch pages sequentially and publish once, so
// an error on a later page cannot leave a partial album in the queue.
export async function expandTracks(files: Item[], volume: string, order: FolderQuery, signal: AbortSignal) {
    const tracks: Item[] = [];
    for (const file of files) {
        if (!file.Dir) {
            tracks.push(file);
            continue;
        }
        const query = {
            ...order(file.Path),
            path: file.Path,
            ...(!file.shared && { volume }),
            watch: '0',
            audioOnly: '1',
        };
        const album = await collectSelection(query, signal, () => {}, undefined, file.shared);
        for (const track of songs(album, file.Rights ?? 3, file.Path)) tracks.push(track);
    }
    return tracks;
}

export function shuffle({ tracks, current }: Queue) {
    const order = [current, ...tracks.filter((entry) => entry !== current)];
    for (let i = order.length - 1; i > 1; --i) {
        const j = 1 + Math.floor(Math.random() * i);
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}
