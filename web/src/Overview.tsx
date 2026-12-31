import { fadeIn, useTabIndicator, useChangeMotion } from './motion';
import { useJobs, ServerJobs } from './Jobs';
import { useEffect, useMemo, useState } from 'react';
import { Activity, CheckCircle2, ChevronRight, CircleAlert, RefreshCw, ArrowUpLeft } from 'lucide-react';
import { api, pollResource, parentPath, bytes, join, message, params, type Profile } from './api';
import { Progress, Button, Icon, Select } from './controls';
import type { Workspace } from './navigation';
import './overview.css';

type Traffic = { sent: number; received: number };
type Sample = Traffic & {
    sample: number;
    cpu: number;
    memory: number;
    requests: number;
    connections: number;
    healthy: boolean;
    disks: { name: string; total: number; free: number; unavailable?: boolean }[];
    streams: (Traffic & { id: string; name: string; uploads: number; downloads: number })[];
    indexes: {
        id: string;
        name: string;
        failed: number;
        scanning: boolean;
        processing: boolean;
        verify: number;
        requested: number;
        suspect: number;
        scanned: number;
    }[];
    private: { total: number; failed: number };
    thumbnails: {
        available: boolean;
        limit: number;
        paused: boolean;
        queued: number;
        job?: { state: string; checked: number; total: number; failed: number };
    };
};
type Amount = { bytes: number; files: number };
type Row = Amount & { name: string };
type Analysis = {
    totals: Amount & { hashed: number; suspect: number };
    types: Row[];
    folders: Row[];
    duplicates: { bytes: number; copies: number };
    retained: (Amount & { kind: string })[];
    index: { scanned: number; failed: number }[];
};
function date(seconds?: number) {
    return seconds
        ? new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : 'Awaiting first scan';
}
function uptime(ms: number) {
    const min = Math.floor(ms / 60000);
    return min < 1
        ? '<1 min'
        : min < 60
          ? min + ' min'
          : min < 1440
            ? Math.floor(min / 60) + ' h ' + (min % 60) + ' min'
            : Math.floor(min / 1440) + ' d ' + (Math.floor(min / 60) % 24) + ' h';
}
function Storage() {
    const [drives, list] = useState<Profile['volumes']>();
    const [volume, select] = useState('');
    const [path, open] = useState('');
    const [data, display] = useState<Analysis>();
    const [error, fail] = useState('');
    const [version, reload] = useState(0);
    useEffect(() => {
        const c = new AbortController();
        fail('');
        api<Profile>('/me', undefined, 'GET', c.signal)
            .then(({ volumes }) => {
                if (!c.signal.aborted) {
                    list(volumes ?? []);
                    select((current) => volumes?.find((v) => v.ID === current)?.ID ?? volumes?.[0]?.ID ?? '');
                }
            })
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [version]);
    useEffect(() => {
        if (!volume) return;
        const c = new AbortController();
        display(undefined);
        fail('');
        api<Analysis>('/admin/storage' + params({ volume, path }), undefined, 'GET', c.signal)
            .then((v) => {
                if (!c.signal.aborted) display(v);
            })
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [volume, path, version]);
    return (
        <section className="usage-breakdown">
            <div className="monitor-row">
                <h2>Storage analysis</h2>
                <Icon icon={RefreshCw} label="Refresh analysis" onClick={() => reload((v) => v + 1)} />
            </div>
            {drives?.length === 0 ? (
                <p>No drives are available.</p>
            ) : (
                <div className="monitor-row">
                    <Select
                        aria-label="Analyze drive"
                        value={volume}
                        onChange={(e) => {
                            open('');
                            select(e.target.value);
                        }}
                    >
                        {drives?.map((v) => (
                            <option value={v.ID} key={v.ID}>
                                {v.Name}
                            </option>
                        ))}
                    </Select>
                    {path && (
                        <Button tone="quiet" onClick={() => open(parentPath(path))}>
                            <ArrowUpLeft />
                            Parent folder
                        </Button>
                    )}
                </div>
            )}
            {path && <p dir="auto">/{path}</p>}
            {error ? (
                <p role="alert">{error}</p>
            ) : data ? (
                <>
                    <div className="monitor-row">
                        <strong>
                            {bytes(data.totals.bytes)} · {data.totals.files.toLocaleString()}{' '}
                            {data.totals.files === 1 ? 'file' : 'files'}
                        </strong>
                        <small>
                            {data.index[0]?.failed ? 'Last scan failed · ' : ''}
                            {date(data.index[0]?.scanned)}
                        </small>
                    </div>
                    <div className="analysis-columns">
                        <div>
                            <h3>Largest folders</h3>
                            {data.folders.map((row) => (
                                <button
                                    className="monitor-row folder-total"
                                    key={row.name}
                                    onClick={() => open(join(path, row.name))}
                                >
                                    <span dir="auto">{row.name}</span>
                                    <span>
                                        {bytes(row.bytes)} <ChevronRight />
                                    </span>
                                </button>
                            ))}
                            {!data.folders.length && <small>No indexed files in subfolders.</small>}
                        </div>
                        <div>
                            <h3>File types</h3>
                            {data.types.map((row) => (
                                <div className="type-total" key={row.name}>
                                    <div className="monitor-row">
                                        <span>
                                            {row.name || 'No extension'} · {row.files.toLocaleString()}
                                        </span>
                                        <span>{bytes(row.bytes)}</span>
                                    </div>
                                    <Progress
                                        aria-label={row.name || 'No extension'}
                                        max={data.totals.bytes || 1}
                                        value={row.bytes}
                                    />
                                </div>
                            ))}
                            {!data.types.length && <small>No files indexed.</small>}
                        </div>
                    </div>
                    <h3>Duplicates</h3>
                    <div className="monitor-row">
                        <span>
                            {data.duplicates.copies.toLocaleString()} extra{' '}
                            {data.duplicates.copies === 1 ? 'copy' : 'copies'}
                        </span>
                        <strong>{bytes(data.duplicates.bytes)}</strong>
                    </div>
                    <small>
                        {data.totals.hashed.toLocaleString()} {data.totals.hashed === 1 ? 'file' : 'files'}{' '}
                        hashed. Sizes count each path, including hard links. Removing a copy may free less
                        space.
                    </small>
                    {!!data.totals.suspect && (
                        <p role="alert">{data.totals.suspect} files failed integrity checks.</p>
                    )}
                    <h3>Trash and versions</h3>
                    {data.retained.map((row) => (
                        <div key={row.kind} className="monitor-row">
                            <span>
                                {row.kind === 'version' ? 'Previous versions' : 'Trash'} · {row.files}
                            </span>
                            <strong>{bytes(row.bytes)}</strong>
                        </div>
                    ))}
                    {!data.retained.length && <small>No retained files.</small>}
                </>
            ) : (
                drives?.length !== 0 && <p role="status">Reading the index…</p>
            )}
        </section>
    );
}

function TrafficLine({ samples }: { samples: Sample[] }) {
    const rates = samples.slice(1).map((b, i) => {
        const a = samples[i];
        const seconds = Math.max(0.001, (b.sample - a.sample) / 1000);
        return [(b.received - a.received) / seconds, (b.sent - a.sent) / seconds];
    });
    const peak = Math.max(1024, ...rates.flat());
    return (
        <svg
            className="traffic-line"
            viewBox="0 0 300 44"
            preserveAspectRatio="none"
            role="img"
            aria-label="Upload and download speeds over the last minute"
        >
            {[0, 1].map((index) => (
                <polyline
                    key={index}
                    fill="none"
                    stroke={index ? 'var(--link)' : 'var(--muted)'}
                    strokeWidth="2"
                    strokeDasharray={index ? undefined : '4 3'}
                    vectorEffect="non-scaling-stroke"
                    points={rates
                        .map(
                            (rate, i) =>
                                300 - 10 * (rates.length - i - 1) + ',' + (42 - (40 * rate[index]) / peak),
                        )
                        .join(' ')}
                />
            ))}
        </svg>
    );
}

export function Overview({ workspace }: { workspace: Workspace }) {
    const jobs = useJobs(true);
    const [samples, sample] = useState<Sample[]>([]);
    const [tab, setTab] = useState(() => (history.state?.entity === 'jobs' ? 'Jobs' : 'Live'));
    function choose(next: string) {
        setTab(next);
        history.replaceState(next === 'Jobs' ? { entity: 'jobs' } : null, '');
    }
    const [error, fail] = useState('');
    const [action, report] = useState<{ text: string; failed?: boolean }>();
    const [busy, setBusy] = useState(false);
    const [version, reload] = useState(0);
    useEffect(
        () =>
            pollResource<Sample>(
                '/admin/overview',
                tab === 'Live' ? 2000 : 5000,
                (next) => {
                    sample((old) => {
                        const prev = old.at(-1);
                        return !prev || next.sample <= prev.sample || next.sample - prev.sample > 6000
                            ? [next]
                            : [...old.slice(-30), next];
                    });
                    fail('');
                },
                (e) => fail(message(e)),
            ),
        [version, tab],
    );
    async function rescan(volume: string, check: boolean) {
        setBusy(true);
        report(undefined);
        try {
            await api('/index', { volume, check });
            report({ text: check ? 'Integrity check queued.' : 'Index refresh queued.' });
            reload((x) => x + 1);
        } catch (e) {
            const name = current?.indexes.find((i) => i.id === volume)?.name ?? 'this drive';
            report({
                failed: true,
                text: `Could not queue ${check ? 'verification' : 'a rescan'} for ${name}. ${message(e).replace(/[.]$/, '')}. Check the drive and try again.`,
            });
        } finally {
            setBusy(false);
        }
    }
    const current = samples.at(-1),
        prev = samples.at(-2);
    const previousStreams = useMemo(
        () => new Map(prev?.streams.map((stream) => [stream.id, stream])),
        [prev],
    );
    const delta = current && prev ? (current.sample - prev.sample) / 1000 : 0;
    function speed(key: keyof Traffic, now?: Traffic, before?: Traffic) {
        return now && before && delta
            ? bytes(Math.max(0, Math.round((now[key] - before[key]) / delta))) + '/s'
            : '…';
    }
    const indicator = useTabIndicator(tab);
    const content = useChangeMotion<HTMLDivElement>(tab);
    const thumbs = current?.thumbnails;
    const job = thumbs?.job;
    const thumbnailIssue =
        !thumbs?.available || thumbs.paused
            ? 'Check free space and write access to the thumbnail cache on the server.'
            : job?.state === 'failed'
              ? 'Check the server logs, then use Manage cache to generate missing thumbnails.'
              : job?.failed
                ? 'Some previews could not be generated. Check that the source images are readable and supported.'
                : '';
    const warnings = current
        ? current.indexes.filter((i) => i.failed || i.suspect).length +
          current.private.failed +
          jobs.jobs.filter((j) => j.state === 'failed').length +
          Number(!!thumbs?.paused || !thumbs?.available || !!job?.failed || job?.state === 'failed')
        : 0;
    return (
        <div className="admin-page" tabIndex={-1}>
            <div ref={fadeIn} className="admin-content monitor">
                <div className="admin-heading">
                    <div className="admin-icon">
                        <Activity />
                    </div>
                    <h1>Overview</h1>
                    <Icon
                        icon={RefreshCw}
                        label="Refresh overview"
                        onClick={() => {
                            reload((x) => x + 1);
                            jobs.reload();
                        }}
                    />
                </div>
                <div ref={indicator} className="monitor-nav" role="group" aria-label="Server overview">
                    {['Live', 'Storage', 'Jobs'].map((t) => (
                        <button key={t} aria-pressed={tab === t} onClick={() => choose(t)}>
                            {t}
                            {t === 'Jobs' && warnings ? ' (' + warnings + ')' : ''}
                        </button>
                    ))}
                </div>
                {error && (
                    <p role="alert">
                        Could not refresh the server overview. {error} {current && 'Showing the last sample.'}
                    </p>
                )}
                <div ref={content}>
                    {tab === 'Storage' ? (
                        <Storage />
                    ) : !current ? (
                        !error && <p role="status">Checking server…</p>
                    ) : tab === 'Live' ? (
                        <>
                            <div className="monitor-row health">
                                {current.healthy ? (
                                    <strong>
                                        <CheckCircle2 />
                                        Server ready
                                    </strong>
                                ) : (
                                    <strong role="alert">
                                        <CircleAlert />
                                        Storage disconnected
                                    </strong>
                                )}
                                <small>Up {uptime(current.sample)}</small>
                            </div>
                            {!!warnings && (
                                <button className="monitor-row folder-total" onClick={() => choose('Jobs')}>
                                    <span>
                                        {warnings} {warnings === 1 ? 'job needs' : 'jobs need'} attention
                                    </span>
                                    <ChevronRight />
                                </button>
                            )}
                            <div className="traffic">
                                <dl>
                                    <dt>Upload</dt>
                                    <dd>{speed('received', current, prev)}</dd>
                                    <dt>Download</dt>
                                    <dd>{speed('sent', current, prev)}</dd>
                                </dl>
                                <TrafficLine samples={samples} />
                            </div>
                            <dl className="server-readings">
                                <div>
                                    <dt>Process CPU</dt>
                                    <dd>
                                        {prev && delta
                                            ? Math.round((current.cpu - prev.cpu) / (10 * delta)) + '%'
                                            : '…'}
                                    </dd>
                                </div>
                                <div>
                                    <dt>Go heap</dt>
                                    <dd>{bytes(current.memory)}</dd>
                                </div>
                                <div>
                                    <dt>Connections</dt>
                                    <dd>{current.connections}</dd>
                                </div>
                                <div>
                                    <dt>Requests</dt>
                                    <dd>{current.requests}</dd>
                                </div>
                            </dl>
                            <h2>Active transfers</h2>
                            {!current.streams.length && <p className="muted">No transfers in progress.</p>}
                            {current.streams.map((stream) => (
                                <div className="monitor-row" key={stream.id}>
                                    <strong dir="auto">{stream.name}</strong>
                                    {(['uploads', 'downloads'] as const).map(
                                        (dir) =>
                                            stream[dir] > 0 && (
                                                <span key={dir}>
                                                    {stream[dir]} {dir === 'uploads' ? 'up' : 'down'} ·{' '}
                                                    {speed(
                                                        dir === 'uploads' ? 'received' : 'sent',
                                                        stream,
                                                        previousStreams.get(stream.id),
                                                    )}
                                                </span>
                                            ),
                                    )}
                                </div>
                            ))}
                            <div className="monitor-row">
                                <h2>Disk capacity</h2>
                                <Button compact tone="quiet" onClick={() => choose('Storage')}>
                                    Analyze storage
                                </Button>
                            </div>
                            {current.disks.map((disk, i) => (
                                <div key={i} className="disk-total">
                                    <strong>{disk.name}</strong>
                                    {disk.unavailable ? (
                                        <span role="alert">Unavailable</span>
                                    ) : (
                                        <>
                                            <Progress
                                                aria-label={disk.name + ' disk used'}
                                                max={disk.total || 1}
                                                value={disk.total - disk.free}
                                            />
                                            <span>
                                                {bytes(disk.free)} free of {bytes(disk.total)}
                                            </span>
                                        </>
                                    )}
                                </div>
                            ))}
                            <small>Locations on the same disk share its free space.</small>
                        </>
                    ) : (
                        <>
                            <h2>Background jobs</h2>
                            <ServerJobs source={jobs} />
                            <div className="monitor-row">
                                <div>
                                    <strong>Thumbnails</strong>
                                    <small>
                                        {!thumbs?.available
                                            ? 'Cache unavailable'
                                            : !thumbs.limit
                                              ? 'Caching off'
                                              : thumbs.paused
                                                ? 'Writes paused'
                                                : (job?.state || 'Idle') +
                                                  ' · ' +
                                                  (job?.checked ?? 0) +
                                                  ' of ' +
                                                  (job?.total ?? 0) +
                                                  ' checked · ' +
                                                  thumbs.queued +
                                                  ' queued'}
                                        {!!job?.failed && ' · ' + job.failed + ' failed'}
                                    </small>
                                    {thumbnailIssue && <small role="alert">{thumbnailIssue}</small>}
                                </div>
                                <Button
                                    tone="secondary"
                                    onClick={() => workspace.go('server', 'thumbnail-cache')}
                                >
                                    Manage cache
                                </Button>
                            </div>
                            <h3>Indexing and integrity</h3>
                            {current.indexes.map((i) => (
                                <div className="monitor-row" key={i.id}>
                                    <div>
                                        <strong>{i.name}</strong>
                                        <small>
                                            {i.failed
                                                ? 'Scan failed'
                                                : i.requested
                                                  ? 'Verification requested'
                                                  : i.scanning
                                                    ? 'Scanning'
                                                    : i.processing
                                                      ? 'Checking files'
                                                      : date(i.scanned)}
                                            {i.verify ? ' · Weekly verification' : ''}
                                            {i.suspect
                                                ? ' · ' +
                                                  i.suspect +
                                                  ' integrity ' +
                                                  (i.suspect === 1 ? 'issue' : 'issues')
                                                : ''}
                                        </small>
                                        {!!i.failed && (
                                            <small role="alert">
                                                The index may be out of date. Check that the server can read
                                                this drive, then choose Rescan.
                                            </small>
                                        )}
                                        {!!i.suspect && (
                                            <small role="alert">
                                                File contents differ from the previous check. Compare with a
                                                backup before replacing files.
                                            </small>
                                        )}
                                    </div>
                                    <div className="flex gap-2 flex-wrap">
                                        <Button
                                            disabled={busy || i.scanning}
                                            compact
                                            tone="secondary"
                                            onClick={() => rescan(i.id, false)}
                                        >
                                            Rescan
                                        </Button>
                                        <Button
                                            disabled={busy || (!!i.requested && !i.failed)}
                                            compact
                                            tone="secondary"
                                            onClick={() => rescan(i.id, true)}
                                        >
                                            Verify files
                                        </Button>
                                    </div>
                                </div>
                            ))}
                            {!!current.private.total && (
                                <small>
                                    Private drives · {current.private.total} indexed or pending ·{' '}
                                    {current.private.failed} failed
                                    {!!current.private.failed &&
                                        '. Check the server logs and access to private storage.'}
                                </small>
                            )}
                            {action && <p role={action.failed ? 'alert' : 'status'}>{action.text}</p>}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
