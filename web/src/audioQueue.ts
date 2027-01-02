import { api, kind, params, parentPath, type Item, type Page, type SharedSource } from './api';
import { sharedPage } from './fileSelection';

export type TrackFolder = {
    items: Item[];
    rights: number;
    query: Record<string, string>;
    cursor?: string;
};

export type Play = (source: Item | Item[], index?: number, converted?: boolean, folder?: TrackFolder) => void;
export type Queue = {
    // Restored queues resolve each ID against current access as the track is reached.
    tracks: (Item | string)[];
    volume: string;
    index: number;
    converted: boolean;
    request: number;
    resumeAt?: number;
    repeat?: 'all' | 'one';
    order?: number[];
    more?: Omit<TrackFolder, 'items'> & { shared?: SharedSource };
};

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
    folder?: TrackFolder,
): Pick<Queue, 'tracks' | 'index' | 'more'> {
    if (Array.isArray(source)) return { tracks: source, index };
    if (folder) {
        const { query, rights, cursor } = folder;
        const tracks = songs(folder.items, rights, query.path);
        const position = tracks.findIndex((item) => item.ID === source.ID);
        if (position >= 0)
            return {
                tracks,
                index: position,
                more: cursor ? { query, rights, cursor, shared: source.shared } : undefined,
            };
    }
    return { tracks: [source], index: 0 };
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

export function shuffle(count: number, current: number) {
    const order = Array.from({ length: count }, (_, i) => i);
    [order[0], order[current]] = [current, 0];
    for (let i = count - 1; i > 1; --i) {
        const j = 1 + Math.floor(Math.random() * i);
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}
