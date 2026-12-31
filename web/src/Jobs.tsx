import { useState, useEffect, useRef, useMemo } from 'react';
import { api, pollResource, bytes, message, base } from './api';
import { Progress, Button, ActionLink, Icon } from './controls';
import { Download, RotateCw, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useChangeMotion } from './motion';
import { TransferPath } from './TransferPath';
import { TransferIssue } from './TransferIssue';

export type Job = {
    id: string;
    label?: string;
    owner?: string;
    kind: string;
    state: string;
    total: number;
    done: number;
    bytes: number;
    reused?: number;
    error?: string;
    failure?: string;
    stoppedAt?: string;
    historyVolume?: string;
    phase?: string;
    size?: number;
    verified?: number;
    verifying?: 'original' | 'copy';
    waiting?: 'path' | 'capacity';
    work?: number;
    processed?: number;
    rate?: number;
    undo?: string;
    target?: string;
    skipped?: number;
    created: number;
    updated: number;
};
const reference = (job: Job) => '#' + job.id.slice(0, 8);
const submitted = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const active = (j: Job) => j.state === 'running' || j.state === 'queued';
export function jobName(kind: string) {
    if (kind === 'purge') return 'Permanent deletion';
    if (kind === 'restore') return 'Restore from history';
    return kind.charAt(0).toUpperCase() + kind.slice(1);
}
export function filterJobs(jobs: Job[], term: string) {
    const ongoing: Job[] = [],
        finished: Job[] = [];
    for (const j of jobs) {
        if (
            term &&
            ![j.label, j.kind, jobName(j.kind), j.state, reference(j), j.stoppedAt]
                .join(' ')
                .toLowerCase()
                .includes(term)
        )
            continue;
        if (active(j) || j.state === 'failed') ongoing.push(j);
        else finished.push(j);
    }
    return { ongoing, finished };
}

type Watch = { finished?: (job: Job) => void; pending?: (id: string) => void };
export function watchJob(id: string, watch: Watch = {}) {
    window.dispatchEvent(new CustomEvent('lunaris-jobs', { detail: { id, watch } }));
}
export async function queueJob(spec: object, watch?: Watch) {
    const { id } = await api<{ id: string }>('/jobs', spec);
    watchJob(id, watch);
}

export function useJobs(
    admin = false,
    changed?: () => void,
    visible = true,
    finished?: (job: Job) => void,
    undo?: (id: string) => void,
) {
    const [jobs, set] = useState<Job[]>([]);
    const [error, fail] = useState('');
    const [version, refresh] = useState(0);
    const previous = useRef(new Set<string>());
    const tracking = useRef(new Map<string, Watch & { timer: number }>());
    const onFinish = useRef(finished);
    onFinish.current = finished;
    const reload = () => refresh((n) => n + 1);
    useEffect(() => {
        const pending = tracking.current;
        function register(event: Event) {
            if (!admin) {
                const { id, watch } = (event as CustomEvent<{ id: string; watch: Watch }>).detail;
                clearTimeout(pending.get(id)?.timer);
                pending.set(id, { ...watch, timer: window.setTimeout(() => watch.pending?.(id), 350) });
            }
            reload();
        }
        window.addEventListener('lunaris-jobs', register);
        return () => {
            window.removeEventListener('lunaris-jobs', register);
            for (const item of pending.values()) clearTimeout(item.timer);
            pending.clear();
        };
    }, [admin]);
    useEffect(() => {
        let first = true;
        // An older, in-flight response cannot tell us anything about a
        // submission registered after this polling cycle started.
        const watched = new Map(tracking.current);
        return pollResource<Job[]>(
            '/jobs' + (admin ? '?admin=1' : ''),
            () => {
                if (first && tracking.current.size) {
                    first = false;
                    return 120;
                }
                return previous.current.size ? 1000 : visible ? 5000 : 60000;
            },
            (list) => {
                const running = new Set<string>();
                const pending = tracking.current;
                let updated = false;
                for (const job of list) {
                    if (active(job)) {
                        running.add(job.id);
                        continue;
                    }
                    const watch = pending.get(job.id);
                    if (watch && watch !== watched.get(job.id)) continue;
                    if (!watch && !previous.current.has(job.id)) continue;
                    updated = true;
                    clearTimeout(watch?.timer);
                    pending.delete(job.id);
                    watched.delete(job.id);
                    watch?.finished?.(job);
                    if (!watch?.finished || job.kind === 'extract') onFinish.current?.(job);
                }
                for (const id of previous.current) if (!running.has(id)) updated = true;
                for (const [id, watch] of pending)
                    if (!running.has(id) && watch === watched.get(id)) {
                        clearTimeout(watch.timer);
                        pending.delete(id);
                        watched.delete(id);
                        updated = true;
                    }
                if (updated) changed?.();
                previous.current = running;
                set(list);
                fail('');
            },
            (e) => fail(message(e)),
        );
    }, [admin, changed, version, visible]);
    const running = useMemo(() => jobs.filter(active).length, [jobs]);
    return { jobs, error, admin, running, reload, undo };
}

const phases: Record<string, string> = {
    preparing: 'Preparing',
    snapshot: 'Saving a snapshot',
    checking: 'Checking partial copy',
    copying: 'Copying',
    verifying: 'Verifying',
    finalizing: 'Finalising',
    archiving: 'Creating archive',
    extracting: 'Extracting',
    restoring: 'Restoring',
    purging: 'Deleting permanently',
};
function estimate(seconds: number) {
    if (seconds < 60) return Math.max(1, Math.ceil(seconds)) + 's';
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return minutes + 'm';
    return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
}
function jobBytes({ size = 0, verified = 0, phase, verifying, processed, bytes: copied }: Job) {
    if (phase === 'verifying') {
        if (!verifying) return bytes(verified) + ' of ' + bytes(2 * size) + ' verified';
        const read = verifying === 'copy' ? verified - size : verified;
        return bytes(read) + ' of ' + bytes(size);
    }
    const read = phase === 'archiving' ? (processed ?? 0) : copied;
    return bytes(Math.min(size, read)) + ' of ' + bytes(size);
}
function JobStatus({ job: j }: { job: Job }) {
    const { state, phase, work = 0, processed = 0, rate = 0, size = 0 } = j;
    const change = useChangeMotion<HTMLSpanElement>(phase ?? state);
    const running = state === 'running';
    const verifying = phase === 'verifying' && j.verifying;
    const title = running
        ? verifying
            ? 'Verifying ' + verifying
            : (phases[phase ?? ''] ?? 'Running')
        : state === 'done'
          ? 'Completed'
          : state.charAt(0).toUpperCase() + state.slice(1);
    const history = j.kind === 'restore' || j.kind === 'purge';
    const fraction = history ? j.done / j.total : work > 0 ? processed / work : undefined;
    const percent = running && fraction !== undefined ? Math.min(99, Math.floor(fraction * 100)) : undefined;
    // Wait for a second of throughput. The first buffer alone can give a wildly inaccurate ETA.
    const timing =
        rate > 0 &&
        processed / rate >= 1 &&
        work > processed &&
        phase !== 'checking' &&
        phase !== 'finalizing' &&
        phase !== 'snapshot';
    return (
        <div className="transfer-status">
            <div className="transfer-metrics">
                <span>
                    <b ref={change} data-failed={state === 'failed' || undefined}>
                        {title}
                    </b>
                    {j.total > 1 && state !== 'done' && (
                        <>
                            {' '}
                            · {(j.done - (j.skipped ?? 0)).toLocaleString()} of {j.total.toLocaleString()}{' '}
                            completed
                        </>
                    )}
                    {history && state === 'done' && (
                        <>
                            {' '}
                            · {j.total.toLocaleString()} {j.total === 1 ? 'item' : 'items'}
                        </>
                    )}
                    {!!j.skipped && ' · ' + j.skipped + ' skipped'}
                    {!active(j) && !!j.bytes && ' · ' + bytes(j.bytes)}
                    {!!j.reused && phase !== 'checking' && ' · ' + bytes(j.reused) + ' reused'}
                </span>
                {percent !== undefined && <b>{percent}%</b>}
            </div>
            {state === 'queued' && (
                <small>
                    {j.waiting === 'path'
                        ? 'Waiting for another job using this location'
                        : 'Waiting for a transfer slot'}
                </small>
            )}
            {running && (
                <>
                    <Progress aria-label={'Progress for job ' + reference(j)} max={100} value={percent} />
                    <div className="transfer-metrics">
                        {size > 0 && <span>{jobBytes(j)}</span>}
                        {timing && (
                            <span>
                                {bytes(rate)}/s · {estimate((work - processed) / rate)} left
                            </span>
                        )}
                    </div>
                </>
            )}
            {j.kind === 'archive' && state === 'done' && (
                <small>Available until {submitted.format((j.updated + 86400) * 1000)}</small>
            )}
        </div>
    );
}

function JobTime({ job }: { job: Job }) {
    const created = new Date(job.created * 1000);
    return (
        <small className="block muted tabular-nums">
            <bdi>{reference(job)}</bdi> ·{' '}
            <time dateTime={created.toISOString()} title={created.toLocaleString()}>
                {submitted.format(created)}
            </time>
            {job.kind === 'private-storage' && (
                <>
                    {' '}
                    by <bdi>{job.owner}</bdi>
                </>
            )}
        </small>
    );
}

function PrivateMoveJob({
    job,
    busy,
    change,
}: {
    job: Job;
    busy: boolean;
    change: (id: string, action: string) => void;
}) {
    const { done, total, phase, size = 0, verified = 0, state } = job;
    const phases: Record<string, string> = {
        scanning: 'Checking files',
        copying: 'Copying',
        verifying: 'Verifying',
        finalizing: 'Saving changes',
        cleanup: 'Removing originals',
    };
    const running = active(job);
    const finishing = phase === 'finalizing' || phase === 'cleanup';
    // The copy and two verification reads each cover the complete tree.
    const fraction = size ? (job.bytes + verified) / (3 * size) : done / total;
    const percent = phase === 'scanning' ? undefined : Math.min(99, Math.floor(fraction * 100));
    const count = total + (total === 1 ? ' drive' : ' drives');
    const ref = reference(job);
    return (
        <div className="line flex-wrap private-job">
            <div className="min-w-0 flex-1">
                <strong>
                    Private storage move · <bdi>{job.label}</bdi>
                </strong>
                <JobTime job={job} />
                {!running && (
                    <small>
                        {state === 'done'
                            ? 'Completed · ' + count + ' moved · ' + bytes(job.bytes)
                            : (state === 'cancelled' ? 'Cancelled' : 'Failed') + ' · Original locations kept'}
                    </small>
                )}
                {job.state === 'failed' && (
                    <TransferIssue
                        reason={job.error || 'The server could not complete the move.'}
                        operation="move storage"
                    />
                )}
            </div>
            {running ? (
                !finishing && (
                    <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        aria-label={'Cancel job ' + ref}
                        onClick={() => change(job.id, 'cancel')}
                    >
                        Cancel job
                    </Button>
                )
            ) : (
                <Icon
                    icon={X}
                    label={'Dismiss job ' + ref + ' · ' + job.label}
                    disabled={busy}
                    onClick={() => change(job.id, 'dismiss')}
                />
            )}
            {running && (
                <div className="basis-full">
                    <div className="flex items-baseline justify-between gap-2">
                        <small>
                            {phases[phase ?? ''] ?? 'Starting'}
                            {!!size && ' · ' + bytes(job.bytes) + ' of ' + bytes(size) + ' copied'}
                            {total > 1 && ' · ' + done + ' of ' + count + ' verified'}
                        </small>
                        {percent !== undefined && !finishing && <b>{percent}%</b>}
                    </div>
                    <Progress
                        className="mt-2"
                        aria-label={'Private storage move ' + ref}
                        max={100}
                        value={finishing ? undefined : percent}
                    />
                </div>
            )}
        </div>
    );
}

export function ServerJobs({
    source,
    list = source.jobs,
}: {
    source: ReturnType<typeof useJobs>;
    list?: Job[];
}) {
    const { admin } = source;
    const [busy, wait] = useState('');
    const [error, fail] = useState('');
    async function change(id: string, action: string) {
        wait(id);
        fail('');
        try {
            await api('/jobs/' + id, { action });
            if (action === 'retry') watchJob(id);
        } catch (e) {
            const reason = message(e).replace(/[.]$/, '');
            fail(
                `Could not ${action} job #${id.slice(0, 8)}. ${reason}. Check the latest status before trying again.`,
            );
        } finally {
            source.reload();
            wait('');
        }
    }
    if (!list.length && !error && !source.error && !admin) return null;
    return (
        <section className="server-jobs">
            {!admin && <h2>Server jobs</h2>}
            {error && (
                <p role="alert">
                    {error} <Icon icon={X} label="Dismiss job action error" onClick={() => fail('')} />
                </p>
            )}
            {source.error && (
                <p role="alert">
                    Could not refresh server jobs. {source.error}{' '}
                    {list.length ? 'Showing the last known status.' : 'Trying again automatically.'}
                </p>
            )}
            <AnimatePresence initial={false}>
                {list.map((j) => {
                    if (j.kind === 'private-storage')
                        return <PrivateMoveJob key={j.id} job={j} busy={!!busy} change={change} />;
                    const archive = j.kind === 'archive' && j.state === 'done';
                    const who = admin ? j.owner : j.label;
                    const ref = reference(j);
                    return (
                        <motion.div
                            key={j.id}
                            className="line job-row"
                            id={'transfer-' + j.id}
                            tabIndex={-1}
                            layout="position"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.16, ease: 'easeOut' }}
                        >
                            <div className="min-w-0 wrap-anywhere">
                                {admin || j.kind === 'restore' || j.kind === 'purge' ? (
                                    <strong>
                                        {jobName(j.kind)} · <bdi>{who}</bdi>
                                    </strong>
                                ) : (
                                    <TransferPath
                                        volume={
                                            jobName(j.kind) + (j.total > 1 ? ' · ' + j.total + ' items' : '')
                                        }
                                        path={who ?? ''}
                                        size={j.size || undefined}
                                    />
                                )}
                                <JobTime job={j} />
                            </div>
                            <JobStatus job={j} />
                            <div className="transfer-controls">
                                {active(j) ? (
                                    <Button
                                        compact
                                        tone="secondary"
                                        disabled={!!busy}
                                        aria-label={'Cancel job ' + ref}
                                        onClick={() => change(j.id, 'cancel')}
                                    >
                                        Cancel job
                                    </Button>
                                ) : (
                                    !admin && (
                                        <>
                                            {j.undo && source.undo && (
                                                <Button
                                                    compact
                                                    tone="secondary"
                                                    disabled={!!busy}
                                                    onClick={() => source.undo?.(j.undo!)}
                                                    aria-label={'Undo job ' + ref}
                                                >
                                                    Undo
                                                </Button>
                                            )}
                                            {archive && (
                                                <ActionLink
                                                    compact
                                                    tone="secondary"
                                                    aria-label={'Download archive ' + ref}
                                                    href={base + '/jobs/' + j.id + '/archive'}
                                                    download
                                                >
                                                    <Download />
                                                    Download
                                                </ActionLink>
                                            )}
                                            {['failed', 'cancelled'].includes(j.state) && (
                                                <Button
                                                    compact
                                                    tone="secondary"
                                                    disabled={!!busy}
                                                    aria-label={'Retry job ' + ref}
                                                    onClick={() => change(j.id, 'retry')}
                                                >
                                                    <RotateCw /> Retry
                                                </Button>
                                            )}
                                            <Icon
                                                icon={X}
                                                label={
                                                    (archive ? 'Remove prepared archive' : 'Dismiss job') +
                                                    ' ' +
                                                    ref +
                                                    ' · ' +
                                                    who
                                                }
                                                disabled={!!busy}
                                                onClick={() => change(j.id, 'dismiss')}
                                            />
                                        </>
                                    )
                                )}
                            </div>
                            {j.state === 'failed' && (
                                <TransferIssue
                                    reason={
                                        admin
                                            ? j.failure || 'Ask the owner to check the error in Transfers.'
                                            : j.error || 'Operation failed'
                                    }
                                    operation={admin ? undefined : 'job'}
                                >
                                    {!admin && j.stoppedAt && (
                                        <>
                                            Stopped at <bdi>{j.stoppedAt}</bdi>.{' '}
                                        </>
                                    )}
                                </TransferIssue>
                            )}
                        </motion.div>
                    );
                })}
            </AnimatePresence>
            {!list.length && !source.error && <small>No recent server jobs.</small>}
        </section>
    );
}
