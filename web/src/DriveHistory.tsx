import { fadeIn, useChangeMotion, useTabIndicator } from './motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { History, RotateCcw, Trash2, RefreshCw, Folder, File, X } from 'lucide-react';
import { api, bytes, message, params, type Volume } from './api';
import { Button, Icon, LoadError, loadingButton, Select } from './controls';
import { watchJob, type Job } from './Jobs';
import { useConfirmation } from './Confirmation';
import type { Workspace } from './navigation';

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
type HistoryAction = 'restore' | 'purge';
type Targets = {
    restore: string[];
    purge: string[];
    sample: Pick<Record, 'id' | 'path' | 'size' | 'kind' | 'created'>[];
    versions: number;
};
type Batch = { id: string; total: number; action: HistoryAction; ids?: Set<string> };
const canSelect = (item: Record) => item.restore || item.purge;
type HistoryProps = {
    back: ReactNode;
    link: Workspace['link'];
    volumes: Volume[];
    volume?: Volume;
    requested?: string;
    admin: boolean;
    file?: string;
    query: string;
    choose: (id: string) => void;
    refresh: () => void;
    jobs: Job[];
    openJob: (id: string) => void;
};
function date(t: number, timeStyle: 'medium' | 'short' = 'short') {
    return new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle });
}

function copyKey(entry: Pick<Record, 'kind' | 'created' | 'path'>) {
    return [entry.kind, entry.created, entry.path].join('/');
}

function PurgeReview({ review, drive, query }: { review: Targets; drive: string; query: string }) {
    const { sample: targets, versions } = review;
    const total = review.purge.length;
    const deleted = total - versions;
    const detail = [
        deleted && (deleted === 1 ? '1 deleted item' : deleted.toLocaleString() + ' deleted items'),
        versions &&
            (versions === 1 ? '1 previous version' : versions.toLocaleString() + ' previous versions'),
    ]
        .filter(Boolean)
        .join(' and ');
    return (
        <div className="wrap-anywhere">
            <p>
                {detail} from{' '}
                <b>
                    <bdi>{drive}</bdi>
                </b>
                {query && (
                    <>
                        {' '}
                        matching “<bdi>{query}</bdi>”
                    </>
                )}
                .
            </p>
            <ul className="history-review">
                {targets.map((item) => (
                    <li key={item.id}>
                        <bdi>{item.path}</bdi>
                        {targets.some((other) => item !== other && copyKey(item) === copyKey(other)) &&
                            ' · #' + item.id.slice(0, 8)}
                        <small>
                            {item.kind === 'trash' ? 'Deleted ' : 'Replaced '}
                            {date(item.created, 'medium')} · {bytes(item.size)}
                        </small>
                    </li>
                ))}
            </ul>
            {total > targets.length && (
                <small className="mb-3">And {(total - targets.length).toLocaleString()} more</small>
            )}
            <p>Current files will stay in place. This cannot be undone.</p>
        </div>
    );
}

type HistoryActions = { restore: boolean; purge: boolean };

export function DriveHistory(props: HistoryProps) {
    // Keep the toolbar steady across drives, but reset requests, rows and selections together.
    const [previousActions, rememberActions] = useState<HistoryActions | null>();
    return (
        <HistoryView
            key={JSON.stringify([props.requested || props.volume?.ID, props.file])}
            {...props}
            previousActions={previousActions}
            rememberActions={rememberActions}
        />
    );
}

function HistoryView({
    link,
    previousActions,
    rememberActions,
    back,
    volumes,
    volume,
    requested,
    admin,
    file,
    query,
    choose,
    refresh,
    jobs,
    openJob,
}: HistoryProps & {
    previousActions?: HistoryActions | null;
    rememberActions: (actions: HistoryActions | null) => void;
}) {
    const [page, results] = useState<HistoryPage>(),
        [kind, filter] = useState(''),
        [error, fail] = useState<{ message: string; before?: number; restore?: string }>(),
        [status, notify] = useState(''),
        [loading, fetching] = useState(!!volume),
        [submitting, working] = useState(false);
    const [batch, track] = useState<Batch>();
    const job = batch && jobs.find((j) => j.id === batch.id);
    const lastRunning = useRef(new Set<string>());
    const busy = submitting || !!batch;
    const [snapshot, remember] = useState<Targets>();
    const [selected, select] = useState(() => new Set<string>());
    const [problems, setProblems] = useState(() => new Map<string, string>());
    const { ask, dialog, reviewing } = useConfirmation();
    const request = useRef<AbortController | undefined>(undefined);
    const content = useRef<HTMLDivElement>(null);
    const pendingFocus = useRef<{ index: number; action: HistoryAction | 'more' } | null>(null);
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
    function readPage(id: string, signal: AbortSignal, before?: number) {
        return api<HistoryPage>(
            '/history' +
                params({
                    volume: id,
                    path: file ?? '',
                    q: query.trim(),
                    kind,
                    before: before ? String(before) : '',
                }),
            undefined,
            'GET',
            signal,
        );
    }
    async function load(before?: number) {
        if (!volume) return;
        request.current?.abort();
        const c = (request.current = new AbortController());
        fail(undefined);
        if (before) pendingFocus.current = { index: page?.items.length ?? 0, action: 'more' };
        fetching(true);
        try {
            const next = await readPage(volume.ID, c.signal, before);
            if (c.signal.aborted) return;
            if (!before) {
                select(new Set());
                remember(undefined);
                setProblems(new Map());
                notify('');
            }
            results((prev) =>
                before && prev ? { items: [...prev.items, ...next.items], before: next.before } : next,
            );
        } catch (e) {
            if (!c.signal.aborted) fail({ message: message(e), before });
        } finally {
            if (!c.signal.aborted) fetching(false);
        }
    }
    useLayoutEffect(() => {
        fetching(!!volume);
        results(undefined);
        track(undefined);
        remember(undefined);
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
    // An accepted job may still be running when this tab reopens. Refresh
    // on completion unless a review or an explicit selection is in progress.
    useEffect(() => {
        const previous = lastRunning.current;
        const running = new Set(
            jobs
                .filter(
                    (j) =>
                        j.historyVolume &&
                        j.historyVolume === volume?.ID &&
                        (j.state === 'queued' || j.state === 'running'),
                )
                .map((j) => j.id),
        );
        lastRunning.current = running;
        if (
            !batch &&
            !submitting &&
            !loading &&
            !reviewing &&
            !selected.size &&
            [...previous].some((id) => !running.has(id))
        )
            void load();
    }, [jobs, volume?.ID]);
    function removed(entry: Record, index: number, action: HistoryAction) {
        pendingFocus.current = { index, action };
        remember(
            (old) =>
                old && {
                    ...old,
                    restore: old.restore.filter((id) => id !== entry.id),
                    purge: old.purge.filter((id) => id !== entry.id),
                },
        );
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
    const visible = page?.items ?? [];
    const actionable = useMemo(() => page?.items.filter(canSelect) ?? [], [page]);
    const hasActions = actionable.length > 0 || !!page?.before;
    const allIDs = useMemo(() => snapshot && new Set([...snapshot.restore, ...snapshot.purge]), [snapshot]);
    const allChecked =
        !!selected.size &&
        (allIDs ? selected.size === allIDs.size : !page?.before && selected.size === actionable.length);
    const partial = selected.size > 0 && !allChecked;
    // A cancellation or partial failure may leave selected IDs on pages
    // we never fetched. Resolve their rights again before a new action.
    const missingSelection =
        !snapshot && selected.size > 0 && selected.size > actionable.filter((x) => selected.has(x.id)).length;
    function canApply(action: HistoryAction) {
        if (!selected.size) return !!page?.before || actionable.some((item) => item[action]);
        return (
            missingSelection ||
            !!snapshot?.[action].some((id) => selected.has(id)) ||
            actionable.some((item) => item[action] && selected.has(item.id))
        );
    }
    const restoreAllowed = canApply('restore');
    const purgeAllowed = canApply('purge');
    const currentActions = useMemo(
        () => (hasActions ? { restore: restoreAllowed, purge: purgeAllowed } : null),
        [hasActions, restoreAllowed, purgeAllowed],
    );
    const waitingForPage = !page && loading;
    useLayoutEffect(() => {
        if (!waitingForPage) rememberActions(currentActions);
    }, [waitingForPage, currentActions, rememberActions]);
    const actions = waitingForPage ? previousActions : currentActions;
    const rowButton = loadingButton(loading, busy);
    const filters = useTabIndicator(kind);
    const count = useChangeMotion<HTMLSpanElement>(selected.size);
    const allBox = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        if (allBox.current) allBox.current.indeterminate = partial;
    }, [partial, page, loading]);

    // All is resolved in one server snapshot. Only the IDs for offscreen
    // copies come back, so Load more never has to render a whole drive.
    async function prepare(action: 'select' | HistoryAction) {
        const signal = request.current?.signal;
        if (!volume || !page || !signal || signal.aborted || loading || busy) return;
        const filter = { volume: volume.ID, all: true, path: file ?? '', q: query.trim(), kind };
        fail(undefined);
        notify('');
        if (action === 'select' && allChecked) {
            select(new Set());
            remember(undefined);
            return;
        }
        if (action === 'select' && !page.before) {
            select(new Set(actionable.map((x) => x.id)));
            remember(undefined);
            return;
        }
        fetching(true);
        try {
            if (action === 'restore' && !missingSelection) {
                const ids = selected.size
                    ? (snapshot?.restore ?? actionable.filter((x) => x.restore).map((x) => x.id)).filter(
                          (id) => selected.has(id),
                      )
                    : undefined;
                await submit(action, ids ? { volume: volume.ID, ids } : filter, signal);
                return;
            }
            const selection =
                action === 'select' || !selected.size ? filter : { volume: volume.ID, ids: [...selected] };
            const review = await api<Targets>('/history/selection', selection, 'POST', signal);
            if (signal.aborted) return;
            if (action === 'select') {
                remember(review);
                select(new Set([...review.restore, ...review.purge]));
                return;
            }
            if (action === 'restore') {
                if (!review.restore.length) notify('No items can be restored.');
                else await submit(action, { volume: volume.ID, ids: review.restore }, signal);
                return;
            }
            const total = review.purge.length;
            if (!total) {
                notify('No items can be permanently deleted.');
                return;
            }
            ask({
                title:
                    'Permanently delete ' +
                    total.toLocaleString() +
                    (total === 1 ? ' item?' : '\u00a0items?'),
                icon: Trash2,
                action: 'Delete permanently',
                children: <PurgeReview review={review} drive={volume.Name} query={query.trim()} />,
                confirm: () => submit(action, { volume: volume.ID, ids: review.purge }, signal),
            });
        } catch (e) {
            if (!signal.aborted) fail({ message: message(e) });
        } finally {
            if (!signal.aborted) fetching(false);
        }
    }

    async function submit(
        action: HistoryAction,
        selection: { volume: string; ids?: string[] },
        signal: AbortSignal,
    ) {
        if (signal.aborted) return;
        working(true);
        try {
            const result = await api<{ id: string; total: number }>('/history/jobs', {
                ...selection,
                op: action,
            });
            watchJob(result.id);
            if (signal.aborted) return;
            setProblems(new Map());
            track({ ...result, action, ids: selection.ids && new Set(selection.ids) });
        } finally {
            working(false);
        }
    }

    // The worker owns execution even if this page disappears. Reconcile
    // only this view, preserving the user's position and failed selections.
    useEffect(() => {
        const signal = request.current?.signal;
        if (!job || !batch || !signal || signal.aborted || job.state === 'queued' || job.state === 'running')
            return;
        track(undefined);
        working(true);
        refresh();
        async function finish(current: Job, submitted: Batch, signal: AbortSignal) {
            const { action, ids } = submitted;
            const outstanding =
                current.state === 'done'
                    ? []
                    : await api<{ id: string; error: string }[]>(
                          '/jobs/' + current.id + '/history',
                          undefined,
                          'GET',
                          signal,
                      );
            if (signal.aborted) return;
            const remaining = new Set(outstanding.map((x) => x.id));
            const issues = new Map(outstanding.filter((x) => x.error).map((x) => [x.id, x.error]));
            const keep = (entry: Record) =>
                remaining.has(entry.id) || !(ids ? ids.has(entry.id) : entry[action]);
            const items = visible.filter(keep);
            for (const id of selected) if (ids && !ids.has(id)) remaining.add(id);
            if (page?.before && !items.length && volume) {
                const next = await readPage(volume.ID, signal);
                if (signal.aborted) return;
                results(next);
            } else {
                results((old) => old && { ...old, items });
            }
            remember(undefined);
            select(remaining);
            setProblems(issues);
            pendingFocus.current = { index: 0, action };
            const verb = action === 'restore' ? 'Restored ' : 'Permanently deleted ';
            notify(
                verb +
                    current.done +
                    ' of ' +
                    current.total +
                    (current.total === 1 ? ' item.' : ' items.') +
                    (current.state === 'cancelled'
                        ? ' Job cancelled.'
                        : current.state === 'failed'
                          ? ' ' + current.error
                          : ''),
            );
        }
        void finish(job, batch, signal)
            .catch((e) => {
                if (!signal.aborted)
                    fail({ message: message(e) + ' Refresh history to see the latest results.' });
            })
            .finally(() => working(false));
    }, [job, batch]);

    const counts = new Map<string, number>();
    for (const item of visible) counts.set(copyKey(item), (counts.get(copyKey(item)) ?? 0) + 1);
    return (
        <div ref={previousActions === undefined ? fadeIn : undefined} className="admin-page" tabIndex={-1}>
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
                            <Button tone="secondary" onClick={() => choose(volume.ID)} disabled={submitting}>
                                <History />
                                All history
                            </Button>
                        ) : volumes.length > 1 || (!volume && volumes.length > 0) ? (
                            <Select
                                aria-label="History drive"
                                value={volume?.ID ?? ''}
                                onChange={(e) => choose(e.target.value)}
                                disabled={submitting}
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
                                {...loadingButton(loading, submitting)}
                                onClick={() => {
                                    track(undefined);
                                    void load();
                                }}
                            />
                        )}
                    </div>
                </div>
                {volume ? (
                    <>
                        <p className="history-context muted wrap-anywhere">
                            <bdi id="history-drive">{volume.Name}</bdi>
                            {file ? (
                                <>
                                    {' '}
                                    / <bdi>{file}</bdi>
                                </>
                            ) : volume.Retention ? (
                                ' · Kept for ' +
                                volume.Retention +
                                (volume.Retention === 1 ? ' day' : ' days')
                            ) : (
                                ' · Retention off'
                            )}
                        </p>
                        <div className="history-bar">
                            {!file && (
                                <div
                                    className="transfer-views history-filters"
                                    role="group"
                                    aria-label="History type"
                                    ref={filters}
                                >
                                    {Object.entries({ '': 'All', trash: 'Trash', version: 'Versions' }).map(
                                        ([value, label]) => (
                                            <button
                                                key={value}
                                                type="button"
                                                aria-pressed={kind === value}
                                                disabled={submitting}
                                                onClick={() => filter(value)}
                                            >
                                                {label}
                                            </button>
                                        ),
                                    )}
                                </div>
                            )}
                            {actions && (
                                <div className="history-actions" role="group" aria-label="History actions">
                                    <Button
                                        compact
                                        tone="secondary"
                                        {...loadingButton(loading, busy || !actions.restore)}
                                        onClick={() => prepare('restore')}
                                    >
                                        <RotateCcw />
                                        {partial ? 'Restore' : 'Restore all'}
                                    </Button>
                                    <Button
                                        compact
                                        tone="secondary"
                                        className="destructive"
                                        {...loadingButton(loading, busy || !actions.purge)}
                                        onClick={() => prepare('purge')}
                                    >
                                        <Trash2 />
                                        {partial ? 'Delete' : 'Delete all'}
                                    </Button>
                                </div>
                            )}
                            {!!page?.items.length && (
                                <div className="history-columns">
                                    <div className="history-check">
                                        {hasActions && (
                                            <input
                                                type="checkbox"
                                                id="history-select-all"
                                                ref={allBox}
                                                aria-label={allChecked ? 'Clear selection' : 'Select all'}
                                                title={allChecked ? 'Clear selection' : 'Select all'}
                                                checked={allChecked}
                                                disabled={busy || loading}
                                                onChange={() => prepare('select')}
                                            />
                                        )}
                                    </div>
                                    <div className="history-data">
                                        {selected.size ? (
                                            <button
                                                type="button"
                                                className="history-count"
                                                aria-label="Clear selection"
                                                {...rowButton}
                                                onClick={() => select(new Set())}
                                            >
                                                <span ref={count} aria-live="polite">
                                                    {selected.size} selected
                                                </span>
                                                <X />
                                            </button>
                                        ) : (
                                            <>
                                                <span>Name</span>
                                                {hasActions && (
                                                    <label htmlFor="history-select-all">Select all</label>
                                                )}
                                            </>
                                        )}
                                        <span>Activity</span>
                                        <span>Size</span>
                                        <span>Expires</span>
                                    </div>
                                </div>
                            )}
                        </div>
                        {error && !error.restore && !error.before && (
                            <LoadError retry={() => load()}>{error.message}</LoadError>
                        )}
                        {batch && (
                            <div className="flex flex-wrap items-center gap-2 my-3">
                                <span role="status" className="tabular-nums">
                                    {job?.state === 'running'
                                        ? batch.action === 'restore'
                                            ? 'Restoring'
                                            : 'Deleting'
                                        : 'Queued'}{' '}
                                    · {(job?.done ?? 0).toLocaleString()} of {batch.total.toLocaleString()}
                                </span>
                                <Button tone="secondary" compact onClick={() => openJob(batch.id)}>
                                    View in Transfers
                                </Button>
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
                        {visible.map((entry, index) => {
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
                                    className="history-row"
                                    data-selected={selected.has(entry.id) || undefined}
                                    key={entry.id}
                                    data-history-row=""
                                    tabIndex={-1}
                                >
                                    <div className="history-check">
                                        {canSelect(entry) ? (
                                            <input
                                                type="checkbox"
                                                aria-label={'Select ' + entry.path + ' · ' + when + reference}
                                                checked={selected.has(entry.id)}
                                                disabled={busy || loading}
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
                                    </div>
                                    <div id={description} className="history-data">
                                        <div className="history-path">
                                            <bdi>{entry.path}</bdi>
                                            {reference && (
                                                <span className="muted whitespace-nowrap">{reference}</span>
                                            )}
                                        </div>
                                        <div className="history-activity">
                                            <span>{when}</span>
                                            <small>
                                                <bdi>{actor}</bdi>
                                            </small>
                                        </div>
                                        <span className="history-size">{size}</span>
                                        <span className="history-expiry">
                                            <span>Expires </span>
                                            {date(entry.expires)}
                                        </span>
                                        {problems.has(entry.id) && (
                                            <p role="alert">{problems.get(entry.id)}</p>
                                        )}
                                        {error?.restore === entry.id && (
                                            <small role="alert">
                                                Could not restore this item. {error.message}
                                            </small>
                                        )}
                                    </div>
                                    <div className="history-row-actions">
                                        {entry.restore && (
                                            <Icon
                                                icon={RotateCcw}
                                                label={error?.restore === entry.id ? 'Try again' : 'Restore'}
                                                {...rowButton}
                                                data-action="restore"
                                                aria-describedby={'history-drive ' + description}
                                                onClick={() => restore(entry, index)}
                                            />
                                        )}
                                        {entry.purge && (
                                            <Icon
                                                icon={Trash2}
                                                label={'Delete permanently · ' + entry.path}
                                                {...rowButton}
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
                        {!!page?.before && (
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
                                Restore keeps both files. Folders need their original name and an empty
                                location.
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
                                    <a className="text-link underline" {...link('private-files')}>
                                        Set retention for Private files
                                    </a>
                                </p>
                                <p className="muted mt-2">
                                    {admin
                                        ? 'Shared drives use Administration → Volumes → Drive rules.'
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
