import { useState, useEffect, useRef, useMemo } from 'react';
import { api, pollResource, bytes, message, base } from './api';
import { Progress, Button, ActionLink, Icon } from './controls';
import { Download, RotateCw, X } from 'lucide-react';
import { TransferIssue } from './TransferIssue';

type Job = {
    id: string;
    label?: string;
    owner?: string;
    kind: string;
    state: string;
    total: number;
    done: number;
    bytes: number;
    error?: string;
    failure?: string;
    stoppedAt?: string;
    phase?: string;
    size?: number;
    verified?: number;
    created: number;
    updated: number;
};
const reference = (job: Job) => '#' + job.id.slice(0, 8);
const submitted = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const active = (j: Job) => j.state === 'running' || j.state === 'queued';
export function filterJobs(jobs: Job[], term: string) {
    const ongoing: Job[] = [],
        finished: Job[] = [];
    for (const j of jobs) {
        if (
            term &&
            ![j.label, j.kind, j.state, reference(j), j.stoppedAt].join(' ').toLowerCase().includes(term)
        )
            continue;
        if (active(j) || j.state === 'failed') ongoing.push(j);
        else finished.push(j);
    }
    return { ongoing, finished };
}

export async function queueJob(spec: object) {
    await api('/jobs', spec);
    window.dispatchEvent(new Event('lunaris-jobs'));
}
export function useJobs(admin = false, changed?: () => void, visible = true) {
    const [jobs, set] = useState<Job[]>([]);
    const [error, fail] = useState('');
    const [version, refresh] = useState(0);
    const previous = useRef(new Set<string>());
    useEffect(() => {
        const reload = () => refresh((n) => n + 1);
        const stop = pollResource<Job[]>(
            '/jobs' + (admin ? '?admin=1' : ''),
            () => (previous.current.size ? 1500 : visible ? 5000 : 60000),
            (list) => {
                const running = new Set<string>();
                for (const job of list) if (active(job)) running.add(job.id);
                for (const id of previous.current) {
                    if (!running.has(id)) {
                        changed?.();
                        break;
                    }
                }
                previous.current = running;
                set(list);
                fail('');
            },
            (e) => fail(message(e)),
        );
        window.addEventListener('lunaris-jobs', reload);
        return () => {
            stop();
            window.removeEventListener('lunaris-jobs', reload);
        };
    }, [admin, changed, version, visible]);
    const running = useMemo(() => jobs.filter(active).length, [jobs]);
    return { jobs, error, admin, running, reload: () => refresh((n) => n + 1) };
}

function JobTime({ job }: { job: Job }) {
    const created = new Date(job.created * 1000);
    return (
        <small className="block muted tabular-nums">
            <bdi>{reference(job)}</bdi> · Submitted{' '}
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
            {list.map((j) => {
                if (j.kind === 'private-storage')
                    return <PrivateMoveJob key={j.id} job={j} busy={!!busy} change={change} />;
                const archive = j.kind === 'archive' && j.state === 'done';
                const who = admin ? j.owner : j.label;
                const ref = reference(j);
                return (
                    <div key={j.id} className="line job-row">
                        <div className="min-w-0 wrap-anywhere">
                            <strong>
                                {j.kind.charAt(0).toUpperCase() + j.kind.slice(1)} · <bdi>{who}</bdi>
                                {!admin && j.total > 1 && ' + ' + (j.total - 1) + ' more'}
                            </strong>
                            <JobTime job={j} />
                        </div>
                        <div className="transfer-status">
                            <b data-failed={j.state === 'failed' || undefined}>
                                {j.state === 'done'
                                    ? 'Completed'
                                    : j.state.charAt(0).toUpperCase() + j.state.slice(1)}
                            </b>
                            {j.total > 1 ? ' · ' + j.done + ' of ' + j.total + ' completed' : ''}
                            {j.bytes ? ' · ' + bytes(j.bytes) : ''}
                            {archive
                                ? ' · Available until ' + submitted.format((j.updated + 86400) * 1000)
                                : ''}
                            {active(j) && j.total > 1 && (
                                <Progress
                                    aria-label={'Items completed for job ' + ref}
                                    max={j.total}
                                    value={j.done}
                                />
                            )}
                        </div>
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
                    </div>
                );
            })}
            {!list.length && !source.error && <small>No recent server jobs.</small>}
        </section>
    );
}
