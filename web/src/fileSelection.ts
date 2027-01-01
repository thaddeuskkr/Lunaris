import { useMemo, type RefObject } from 'react';
import { api, compactPage, params, scopedFile, type Item, type Page, type SharedSource } from './api';

export type SharedListing = Pick<Page, 'items' | 'cursor' | 'total'> & {
    folder: boolean;
    favourite: boolean;
    rights: number;
    review: boolean;
};

export function listingEndpoint(shared?: SharedSource) {
    return shared ? shared.apiPath + '/browser/list' : '/files';
}

// Shared listings use relative paths, including aliases on multi-file links.
// Scope every item before deduplication or use by a file action.
export async function sharedPage(shared: SharedSource, query: Record<string, string>, signal?: AbortSignal) {
    const page = await api<SharedListing>(listingEndpoint(shared) + params(query), undefined, 'GET', signal);
    const source = { ...shared, review: page.review };
    page.items = compactPage(page.items).map((it) => scopedFile(it, source));
    return page;
}

async function selectionPage(query: Record<string, string>, signal?: AbortSignal, shared?: SharedSource) {
    if (!shared) return api<Page>('/files' + params(query), undefined, 'GET', signal);
    const page = await sharedPage(shared, query, signal);
    if (!page.folder || page.review !== shared.review)
        throw new Error('Sharing changed. Refresh and select again.');
    return page;
}

export function useFileSelection(
    items: Item[],
    selected: Item[],
    select: (items: Item[]) => void,
    anchor: RefObject<number>,
) {
    const selectedSet = useMemo(() => itemIDs(selected), [selected]);
    const visible = useMemo(
        () =>
            selectedSet.size ? items.reduce((count, item) => count + Number(selectedSet.has(item.ID)), 0) : 0,
        [items, selectedSet],
    );
    const offPage = selected.length - visible;
    const allLoaded = items.length > 0 && visible === items.length;
    function mark(f: Item, i: number, shift = false) {
        if (shift) {
            select(items.slice(Math.min(anchor.current, i), Math.max(anchor.current, i) + 1));
            return;
        }
        anchor.current = i;
        select(selectedSet.has(f.ID) ? selected.filter((x) => x.ID !== f.ID) : [...selected, f]);
    }
    function selectAll() {
        select(toggleLoaded(items, selected, allLoaded));
    }
    return { selectedSet, visible, offPage, allLoaded, mark, selectAll };
}

function itemIDs(items: Item[]) {
    const ids = new Set<string>();
    for (const item of items) ids.add(item.ID);
    return ids;
}

function toggleLoaded(items: Item[], selected: Item[], allLoaded: boolean) {
    if (!selected.length) return items.slice();
    const loaded = itemIDs(items);
    const offPage = selected.filter((item) => !loaded.has(item.ID));
    return allLoaded ? offPage : offPage.concat(items);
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
    shared?: SharedSource,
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
        const page = await selectionPage({ ...query, cursor }, signal, shared);
        if (signal?.aborted) return [];
        collect(page.items);
        if (cursor === page.cursor) throw new Error('The folder changed. Refresh to check the selection.');
        cursor = page.cursor;
    }
    return chosen.flatMap((f) => valid.get(f.ID) ?? []);
}
// Replace a selection only after all its pages agree. A cancelled request,
// changed total or overlapping page must leave the previous selection intact.
export async function collectSelection(
    query: Record<string, string>,
    signal: AbortSignal,
    report: (count: number, total: number) => void,
    total?: number,
    shared?: SharedSource,
) {
    const rows = new Map<string, Item>();
    let cursor = '';
    do {
        const page = await selectionPage({ ...query, cursor }, signal, shared);
        signal.throwIfAborted();
        total ??= page.total;
        const before = rows.size;
        for (const item of page.items) rows.set(item.ID, item);
        if (
            page.total !== total ||
            rows.size !== before + page.items.length ||
            (page.cursor ? !page.items.length || rows.size >= total : rows.size !== total)
        )
            throw new Error('The folder changed. Refresh and select again.');
        report(rows.size, total);
        cursor = page.cursor;
    } while (cursor);
    return [...rows.values()];
}
