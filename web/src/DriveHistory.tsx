import { fadeIn } from './motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { History, RotateCcw, Trash2, RefreshCw, Folder, File } from 'lucide-react';
import { api, bytes, message, params, type Volume } from './api';
import { Button, Icon, LoadError, Select } from './controls';
import { useConfirmation } from './Confirmation';

type Record = {
    id: string;
    path: string;
    size: number;
    kind: 'trash' | 'version';
    dir: number;
    name: string;
    guest: boolean;
    created: number;
    expires: number;
    restore: boolean;
    purge: boolean;
};
type HistoryPage = { items: Record[]; before: number | null };
type HistoryProps = {
    back: ReactNode;
    volumes: Volume[];
    volume?: Volume;
    requested?: string;
    admin: boolean;
    file?: string;
    query: string;
    choose: (id: string) => void;
    refresh: () => void;
};
function date(t: number, timeStyle: 'medium' | 'short' = 'short') {
    return new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle });
}

function copyKey(entry: Record) {
    return [entry.kind, entry.created, entry.path].join('/');
}

export function DriveHistory({
    back,
    volumes,
    volume,
    requested,
    admin,
    file,
    query,
    choose,
    refresh,
}: HistoryProps) {
    const [page, results] = useState<HistoryPage>(),
        [kind, filter] = useState(''),
        [error, fail] = useState<{ message: string; before?: number; restore?: string }>(),
        [status, notify] = useState(''),
        [loading, fetching] = useState(false),
        [busy, working] = useState(false);
    const [selected, select] = useState(() => new Set<string>());
    const [problems, setProblems] = useState(() => new Map<string, string>());
    const { ask, dialog, reviewing } = useConfirmation();
    const request = useRef<AbortController | undefined>(undefined);
    const content = useRef<HTMLDivElement>(null);
    const pendingFocus = useRef<{ index: number; action: 'restore' | 'purge' | 'more' } | null>(null);
    useLayoutEffect(() => {
        const pending = pendingFocus.current;
        if (!pending || reviewing || busy || loading || !content.current) return;
        pendingFocus.current = null;
        // WebKit may return focus to the history pane when a dialog closes.
        // Never pull it back from another control, such as the search field.
        const active = document.activeElement;
        if (active !== document.body && active !== content.current.parentElement) return;
        const rows = Array.from(content.current.querySelectorAll<HTMLElement>('[data-history-row]'));
        if (pending.action === 'more') {
            const target =
                rows[pending.index] ?? content.current.querySelector<HTMLElement>('[data-load-more]');
            target?.focus();
            return;
        }
        const next = [...rows.slice(pending.index), ...rows.slice(0, pending.index).reverse()];
        for (const row of next) {
            const button = row.querySelector<HTMLButtonElement>('[data-action="' + pending.action + '"]');
            if (button) return button.focus();
        }
        content.current.querySelector<HTMLElement>('[data-history-fallback]')?.focus();
    }, [page, busy, loading, reviewing]);
    async function load(before?: number) {
        if (!volume) return;
        request.current?.abort();
        const c = (request.current = new AbortController());
        fail(undefined);
        if (before) pendingFocus.current = { index: page?.items.length ?? 0, action: 'more' };
        fetching(true);
        try {
            const next = await api<HistoryPage>(
                '/history' +
                    params({
                        volume: volume.ID,
                        path: file ?? '',
                        q: query.trim(),
                        kind,
                        before: before ? String(before) : '',
                    }),
                undefined,
                'GET',
                c.signal,
            );
            if (!c.signal.aborted)
                results((prev) =>
                    before && prev ? { items: [...prev.items, ...next.items], before: next.before } : next,
                );
        } catch (e) {
            if (!c.signal.aborted) fail({ message: message(e), before });
        } finally {
            if (!c.signal.aborted) fetching(false);
        }
    }
    useEffect(() => {
        results(undefined);
        select(new Set());
        setProblems(new Map());
        notify('');
        pendingFocus.current = null;
        fail(undefined);
        const timer = setTimeout(() => load(), query ? 180 : 0);
        return () => {
            clearTimeout(timer);
            request.current?.abort();
        };
    }, [volume?.ID, volume?.RulesRevision, query, kind, file]);
    function removed(entry: Record, index: number, action: 'restore' | 'purge') {
        pendingFocus.current = { index, action };
        select((old) => {
            const next = new Set(old);
            next.delete(entry.id);
            return next;
        });
        // Keep earlier pages and the current scroll position after a change.
        results(
            (current) => current && { ...current, items: current.items.filter((x) => x.id !== entry.id) },
        );
        refresh();
    }
    async function restore(entry: Record, index: number) {
        working(true);
        fail(undefined);
        notify('');
        try {
            const { path } = await api<{ path: string }>('/history/' + entry.id, { op: 'restore' });
            notify('Restored ' + path);
            removed(entry, index, 'restore');
        } catch (e) {
            fail({ message: message(e), restore: entry.id });
            pendingFocus.current = { index, action: 'restore' };
        } finally {
            working(false);
        }
    }
    const restorable = useMemo(() => page?.items.filter((x) => x.restore) ?? [], [page]);
    async function restoreSelection() {
        const ids = restorable
            .filter((x) => selected.has(x.id))
            .map(({ id, path }) => ({ id, depth: path.split('/').length }))
            .sort((a, b) => a.depth - b.depth)
            .map((x) => x.id);
        if (!ids.length) return;
        const current = request.current;
        working(true);
        fail(undefined);
        notify('');
        setProblems(new Map());
        try {
            const result = await api<{ id: string; path?: string; error?: string }[]>('/history/restore', {
                ids,
            });
            refresh();
            if (current?.signal.aborted) return;
            const done = new Set(result.filter((r) => r.path).map((r) => r.id));
            const issues = new Map(result.filter((r) => r.error).map((r) => [r.id, r.error!]));
            results((old) => old && { ...old, items: old.items.filter((x) => !done.has(x.id)) });
            select(new Set(issues.keys()));
            setProblems(issues);
            notify(
                'Restored ' +
                    done.size +
                    ' of ' +
                    ids.length +
                    ' items.' +
                    (issues.size ? ' Check the remaining items and try again.' : ''),
            );
        } catch (e) {
            if (!current?.signal.aborted) fail({ message: message(e) });
        } finally {
            working(false);
        }
    }
    const counts = new Map<string, number>();
    for (const item of page?.items ?? []) counts.set(copyKey(item), (counts.get(copyKey(item)) ?? 0) + 1);
    return (
        <div ref={fadeIn} className="admin-page" tabIndex={-1}>
            <div className="admin-content drive-history" ref={content}>
                <div className="titlebar">
                    <div className="heading">
                        {back}
                        <h1 tabIndex={-1} data-history-fallback={page?.items.length ? '' : undefined}>
                            {file ? 'File history' : 'Trash and versions'}
                        </h1>
                    </div>
                    <div className="history-tools flex gap-2 items-center min-w-0">
                        {file && volume ? (
                            <Button tone="secondary" onClick={() => choose(volume.ID)} disabled={busy}>
                                <History />
                                All history
                            </Button>
                        ) : volumes.length > 1 || (!volume && volumes.length > 0) ? (
                            <Select
                                aria-label="History drive"
                                value={volume?.ID ?? ''}
                                onChange={(e) => choose(e.target.value)}
                                disabled={busy}
                            >
                                {!volume && (
                                    <option value="" disabled>
                                        Choose a drive
                                    </option>
                                )}
                                {volumes.map((v) => (
                                    <option key={v.ID} value={v.ID}>
                                        {v.Name}
                                    </option>
                                ))}
                            </Select>
                        ) : null}
                        {volume && (
                            <Icon
                                label="Refresh history"
                                icon={RefreshCw}
                                disabled={loading || busy}
                                onClick={() => load()}
                            />
                        )}
                    </div>
                </div>
                {volume ? (
                    <>
                        <div className="between gap-3 flex-wrap my-4">
                            <p className="muted min-w-0 wrap-anywhere">
                                <bdi id="history-drive">{volume.Name}</bdi>
                                {file ? (
                                    <>
                                        {' '}
                                        / <bdi>{file}</bdi>
                                    </>
                                ) : volume.Retention ? (
                                    ' · Kept for ' + volume.Retention + ' days'
                                ) : (
                                    ' · Retention off'
                                )}
                            </p>
                            {!file && (
                                <div className="flex flex-wrap gap-1" role="group" aria-label="History type">
                                    {Object.entries({ '': 'All', trash: 'Trash', version: 'Versions' }).map(
                                        ([value, label]) => (
                                            <Button
                                                key={value}
                                                compact
                                                tone="quiet"
                                                aria-pressed={kind === value}
                                                disabled={busy}
                                                onClick={() => filter(value)}
                                            >
                                                {label}
                                            </Button>
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                        {error && !error.restore && !error.before && (
                            <LoadError retry={() => load()}>{error.message}</LoadError>
                        )}
                        {(restorable.length > 1 || selected.size > 0) && (
                            <div className="flex gap-2 items-center flex-wrap my-2">
                                <Button
                                    tone="quiet"
                                    disabled={busy || loading}
                                    onClick={() =>
                                        select(
                                            selected.size
                                                ? new Set()
                                                : new Set(restorable.slice(0, 500).map((x) => x.id)),
                                        )
                                    }
                                >
                                    {selected.size
                                        ? 'Clear selection'
                                        : restorable.length > 500
                                          ? 'Select first 500'
                                          : 'Select all'}
                                </Button>
                                {selected.size > 0 && (
                                    <Button
                                        tone="secondary"
                                        disabled={busy || loading}
                                        onClick={restoreSelection}
                                    >
                                        Restore selected ({selected.size})
                                    </Button>
                                )}
                            </div>
                        )}
                        {status && (
                            <p role="status" className="my-3 wrap-anywhere">
                                {status}
                            </p>
                        )}
                        {!page && !error && <small role="status">Loading…</small>}
                        {page && !page.items.length && !page.before && (
                            <h2 className="muted mt-4" tabIndex={-1} data-history-fallback="">
                                {query.trim()
                                    ? 'No matching items.'
                                    : file || kind === 'version'
                                      ? 'No previous versions.'
                                      : kind === 'trash'
                                        ? 'Trash is empty.'
                                        : 'No deleted items or previous versions.'}
                            </h2>
                        )}
                        {page?.items.map((entry, index) => {
                            const description = 'history-item-' + entry.id;
                            const actor = entry.guest ? 'Guest' : entry.name || 'Former user';
                            const when =
                                (entry.kind === 'trash' ? 'Deleted ' : 'Replaced ') +
                                date(entry.created, 'medium');
                            const size = (entry.dir ? 'Folder · ' : '') + bytes(entry.size);
                            const reference =
                                (counts.get(copyKey(entry)) ?? 0) > 1 ? ' · #' + entry.id.slice(0, 8) : '';
                            return (
                                <div
                                    className="line flex-wrap"
                                    key={entry.id}
                                    data-history-row=""
                                    tabIndex={-1}
                                >
                                    {entry.restore && (restorable.length > 1 || selected.size > 0) ? (
                                        <input
                                            type="checkbox"
                                            aria-label={'Select ' + entry.path + ' · ' + when + reference}
                                            checked={selected.has(entry.id)}
                                            disabled={
                                                busy ||
                                                loading ||
                                                (selected.size >= 500 && !selected.has(entry.id))
                                            }
                                            onChange={(e) => {
                                                const next = new Set(selected);
                                                if (e.target.checked) next.add(entry.id);
                                                else next.delete(entry.id);
                                                select(next);
                                            }}
                                        />
                                    ) : entry.dir ? (
                                        <Folder />
                                    ) : (
                                        <File />
                                    )}
                                    <div
                                        id={description}
                                        className="flex-1 min-w-[min(calc(100%-3rem),15rem)] wrap-anywhere"
                                    >
                                        <bdi className="wrap-anywhere">{entry.path}</bdi>
                                        {problems.has(entry.id) && (
                                            <p role="alert">{problems.get(entry.id)}</p>
                                        )}
                                        {reference && (
                                            <span className="muted whitespace-nowrap">{reference}</span>
                                        )}
                                        <small>
                                            {when} · <bdi>{actor}</bdi>
                                        </small>
                                        <small>
                                            {size} · Expires {date(entry.expires)}
                                        </small>
                                        {error?.restore === entry.id && (
                                            <small role="alert">
                                                Could not restore this item. {error.message}
                                            </small>
                                        )}
                                    </div>
                                    <div className="flex gap-2 items-center ml-auto">
                                        {entry.restore && (
                                            <Button
                                                disabled={busy || loading}
                                                data-action="restore"
                                                aria-describedby={'history-drive ' + description}
                                                compact
                                                tone="secondary"
                                                onClick={() => restore(entry, index)}
                                            >
                                                <RotateCcw />
                                                {error?.restore === entry.id ? 'Try again' : 'Restore'}
                                            </Button>
                                        )}
                                        {entry.purge && (
                                            <Icon
                                                icon={Trash2}
                                                label={'Delete permanently · ' + entry.path}
                                                disabled={busy || loading}
                                                data-action="purge"
                                                aria-describedby={'history-drive ' + description}
                                                onClick={() =>
                                                    ask({
                                                        title: 'Delete permanently?',
                                                        action: 'Delete permanently',
                                                        icon: Trash2,
                                                        children: (
                                                            <>
                                                                <p className="wrap-anywhere">
                                                                    <b>
                                                                        <bdi>{volume.Name}</bdi> /{' '}
                                                                        <bdi>{entry.path}</bdi>
                                                                    </b>
                                                                </p>
                                                                <p className="mt-2 wrap-anywhere">
                                                                    {when} by <bdi>{actor}</bdi> · {size}
                                                                    {reference}
                                                                </p>
                                                                <p className="mt-3">
                                                                    Only this copy will be removed. This
                                                                    cannot be undone.
                                                                </p>
                                                            </>
                                                        ),
                                                        confirm: async () => {
                                                            await api('/history/' + entry.id, {
                                                                op: 'purge',
                                                            });
                                                            notify('Permanently deleted ' + entry.path);
                                                            removed(entry, index, 'purge');
                                                        },
                                                    })
                                                }
                                            />
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                        {error?.before && (
                            <p id="history-more-error" className="mt-3" role="alert">
                                {error.message}
                            </p>
                        )}
                        {page?.before && (
                            <Button
                                tone="secondary"
                                className="mt-4"
                                data-history-fallback=""
                                data-load-more=""
                                aria-describedby={error?.before ? 'history-more-error' : undefined}
                                disabled={busy || loading}
                                onClick={() => load(page.before!)}
                            >
                                {error?.before ? 'Try again' : 'Load more'}
                            </Button>
                        )}
                        {!!page?.items.length && (
                            <small className="mt-4">
                                If a file exists, Restore keeps both copies. Restore folders to an empty
                                location with their original name.
                            </small>
                        )}
                    </>
                ) : (
                    <div role="status" className="my-4">
                        {requested ? (
                            <p className="muted">
                                History for this drive is unavailable.{' '}
                                {volumes.length
                                    ? 'Choose another drive above.'
                                    : 'Check the link or ask the drive administrator about access and retention.'}
                            </p>
                        ) : (
                            <>
                                <h2>No drives are keeping history</h2>
                                <p className="muted mt-2">
                                    To keep deleted files and previous versions in Private files, open
                                    Settings → My account and expand Drive rules.
                                </p>
                                <p className="muted mt-2">
                                    {admin
                                        ? 'For a shared drive, open Administration → Volumes, choose a drive and expand Drive rules.'
                                        : 'Ask an administrator to enable retention on a shared drive.'}
                                </p>
                            </>
                        )}
                    </div>
                )}
                {dialog}
            </div>
        </div>
    );
}
