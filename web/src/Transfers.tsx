import { ServerJobs, type useJobs } from './Jobs';
import { IncomingTransfers, useIncoming } from './Activity';
import {
    memo,
    useEffect,
    useMemo,
    useLayoutEffect,
    useState,
    useRef,
    type ReactNode,
    type RefObject,
} from 'react';
import {
    ArrowDownUp,
    CircleAlert,
    Download,
    Ellipsis,
    Pause,
    Play,
    RotateCw,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { api, base, bytes, download, message, type Profile, type Volume } from './api';
import { ActionLink, Button, Icon, LoadError, ProgressRing } from './controls';
import { Confirmation, useConfirmation } from './Confirmation';
import { canPause, canRetry, downloadSource, engine, type Task, type History } from './engine';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import type { Workspace } from './navigation';

export type UploadCheck = {
    id: string;
    batch: { file: File; path: string }[];
    dest: string;
    drive: Volume;
    dirs: string[];
    name: string;
    failure?: string;
};

export function TransferIndicator({
    checks,
    active,
    link,
    unfinished,
}: {
    checks: UploadCheck[];
    unfinished: number;
    active: Task[];
    link: Workspace['link'];
}) {
    const transfers = { ...link('queue'), 'aria-label': 'Transfers' };
    const failures = checks.filter((c) => c.failure).length;
    const pending = [
        failures && failures + ' not started',
        checks.length > failures && 'Checking',
        unfinished && unfinished + ' unfinished',
    ]
        .filter(Boolean)
        .join(' · ');
    const badge = pending && <b>{pending}</b>;
    if (!active.length) {
        return (
            <ActionLink
                {...transfers}
                tone="secondary"
                className="transfer-indicator"
                title={pending || 'Transfers'}
                aria-description={pending}
            >
                <ArrowDownUp />
                <span>Transfers</span>
                {badge}
            </ActionLink>
        );
    }
    let failed = 0,
        paused = 0,
        total = 0,
        done = 0,
        downloads = 0;
    let unknown = false;
    for (const task of active) {
        if (task.state === 'Failed') failed++;
        if (task.state === 'Paused') paused++;
        if (task.source) downloads++;
        if (task.archive) unknown = true;
        total += task.size;
        done += task.source ? task.progress : (task.uploaded ?? 0);
    }
    const percent = total ? Math.min(99, Math.floor((done * 100) / total)) : 0;
    const label =
        failed || paused
            ? [failed && failed + ' failed', paused && paused + ' paused'].filter(Boolean).join(' · ')
            : active.every((t) => t.state === 'Hashing')
              ? 'Hashing'
              : active.every((t) => t.state === 'Verifying')
                ? 'Verifying'
                : unknown
                  ? 'In progress'
                  : percent + '%';
    const Glyph = failed
        ? CircleAlert
        : paused
          ? Pause
          : downloads === active.length
            ? Download
            : !downloads
              ? Upload
              : ArrowDownUp;
    const status = active.length + ' ' + (active.length === 1 ? 'file' : 'files') + ' · ' + label;
    return (
        <ActionLink
            {...transfers}
            tone="quiet"
            className={'transfer-indicator' + (failed ? ' failed' : '')}
            aria-description={status + ' ' + pending}
            title={status + ' ' + pending}
        >
            <Glyph />
            <span>{status}</span>
            {(pending || failed > 0 || paused > 0) && (
                <strong className="transfer-compact">
                    {failed ? failed + ' failed' : paused ? paused + ' paused' : label}
                </strong>
            )}
            {badge}
            <progress aria-label="Transfer progress" max={100} value={unknown ? undefined : percent} />
            <ProgressRing percent={percent} />
        </ActionLink>
    );
}

const left = (seconds: number) => (seconds < 60 ? Math.ceil(seconds) + 's' : Math.ceil(seconds / 60) + 'm');
function useReview() {
    const [cancel, ask] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    function close() {
        ask(false);
        requestAnimationFrame(() => trigger.current?.focus());
    }
    return { cancel, trigger, close, open: () => ask(true) };
}

function SourcePicker({
    destination,
    choose,
    label,
}: {
    destination: string;
    choose: (file: File) => void;
    label: string;
}) {
    return (
        <label className="pick">
            {label}
            <input
                type="file"
                className="sr-only"
                aria-description={destination}
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) choose(file);
                }}
            />
        </label>
    );
}

function TransferPath({ volume, path }: { volume: string; path: string }) {
    const parts = path.split('/');
    const name = parts.pop();
    return (
        <>
            <strong>
                <bdi>{name}</bdi>
            </strong>
            <small>
                <bdi>{[volume, ...parts].join(' / ')}</bdi>
            </small>
        </>
    );
}

type Ask = ReturnType<typeof useConfirmation>['ask'];

function archiveLabel(t: Task) {
    return (t.format || 'zip').toUpperCase();
}

function pause(tasks: Task[], ask: Ask) {
    const archives = tasks.filter((t) => t.archive).length;
    if (!archives) return engine.pause(tasks);
    const single = tasks.length === 1;
    const downloads = archives === 1 ? '1 archive download' : `${archives} archive downloads`;
    const format = single ? archiveLabel(tasks[0]) : 'archive';
    ask({
        title: single ? `Pause ${format} download?` : `Pause ${tasks.length} transfers?`,
        icon: Pause,
        action: single ? `Pause ${format}` : 'Pause transfers',
        cancel: single ? 'Keep downloading' : 'Keep transferring',
        confirm: async () => engine.pause(tasks),
        children: (
            <>
                Pausing discards {format} progress.{' '}
                <b>{single ? <bdi>{tasks[0].localName}</bdi> : downloads}</b> will restart from the beginning.
                {tasks.length > archives && ' Other transfers can resume.'}
            </>
        ),
    });
}

function confirmed(received: number, size: number) {
    if (received === size) return bytes(size) + ' received · Final verification pending';
    const progress = bytes(received) + ' confirmed by server';
    return bytes(received) === bytes(size)
        ? progress + ' · ' + bytes(size - received) + ' remaining'
        : bytes(received) + ' of ' + bytes(size) + ' confirmed by server';
}

function taskProgress(t: Task, received: number) {
    if (!t.source && !t.id) return (t.state === 'Hashing' ? '' : bytes(t.size) + ' · ') + 'Only in this tab';
    if (!t.source)
        return t.state === 'Verifying'
            ? bytes(received) + ' confirmed by server'
            : confirmed(received, t.size);
    const total = t.size && t.state !== 'Completed' ? ' / ' + bytes(t.size) : '';
    return bytes(received) + total;
}

function TaskRow({ t, volume, refresh, ask }: { refresh: () => void; t: Task; volume: string; ask: Ask }) {
    const { cancel, trigger, close, open } = useReview();
    const source = t.source ? downloadSource(t, volume) : volume + '/' + t.path;
    const renamed = t.localName && !t.archive && t.localName !== t.path.split('/').pop();
    const destination = renamed || t.archive ? t.localName + ' · ' + source : source;
    const received = t.source ? t.progress : (t.uploaded ?? 0);
    const completed = t.state === 'Completed',
        retry = t.state === 'Failed',
        restart = t.archive && (retry || t.state === 'Paused'),
        running = ['Uploading', 'Downloading', 'Hashing'].includes(t.state);
    return (
        <div
            className="transfer-row"
            id={'transfer-' + t.key}
            tabIndex={-1}
            role="group"
            aria-label={destination}
        >
            <div className="line">
                {t.source ? <Download /> : <Upload />}
                <div className="flex-1 min-w-0">
                    {t.archive ? (
                        <>
                            <strong>
                                <bdi>{t.localName}</bdi>
                            </strong>
                            <small>
                                {archiveLabel(t)} from <bdi>{source}</bdi>
                            </small>
                        </>
                    ) : (
                        <TransferPath volume={volume} path={t.path} />
                    )}
                    {renamed && (
                        <small>
                            {completed ? 'Saved as ' : 'Saving as '}
                            <bdi>{t.localName}</bdi>
                        </small>
                    )}
                    <small>
                        {t.state === 'Hashing'
                            ? 'Checking ' + bytes(t.progress) + ' of ' + bytes(t.size)
                            : t.state}
                        {' · ' + (restart ? 'Restarts from the beginning' : taskProgress(t, received))}
                        {t.speed > 0 && running
                            ? ' · ' +
                              bytes(t.speed) +
                              '/s' +
                              (t.size ? ' · ' + left((t.size - t.progress) / t.speed) + ' left' : '')
                            : ''}
                    </small>
                    {t.error && <small role="alert">{t.error}</small>}
                    {t.error === 'Storage limit exceeded' && (
                        <small>
                            Free up account storage or cancel unused uploads to release reserved space. Then
                            retry.
                        </small>
                    )}
                    {t.error === 'Volume quota exceeded' && (
                        <small>
                            Free up space on this drive or ask an administrator to raise its limit. Then
                            retry.
                        </small>
                    )}
                    {!completed && !restart && (
                        <progress
                            aria-label={destination}
                            max={t.size || 1}
                            value={t.archive ? undefined : received}
                        />
                    )}
                </div>
                {completed ? (
                    <Icon
                        aria-description={destination}
                        label="Dismiss completed transfer"
                        icon={X}
                        onClick={() => engine.dismiss(t)}
                    />
                ) : (
                    <div className="transfer-controls">
                        {t.needsSource ? (
                            <>
                                <SourcePicker
                                    destination={destination}
                                    label="Choose original file"
                                    choose={(file) => engine.chooseSource(t, file)}
                                />
                                <Icon
                                    label="Refresh upload history"
                                    icon={RotateCw}
                                    onClick={() => {
                                        engine.dismiss(t);
                                        refresh();
                                    }}
                                />
                            </>
                        ) : restart ? (
                            <Button
                                compact
                                tone="secondary"
                                aria-description={destination}
                                onClick={() => engine.resume([t])}
                            >
                                <RotateCw /> Restart {archiveLabel(t)}
                            </Button>
                        ) : retry || t.state === 'Paused' ? (
                            <Icon
                                aria-description={destination}
                                label={retry ? 'Retry' : 'Resume'}
                                icon={retry ? RotateCw : Play}
                                onClick={() => engine.resume([t])}
                            />
                        ) : (
                            <Icon
                                aria-description={destination}
                                label="Pause"
                                icon={Pause}
                                onClick={() => pause([t], ask)}
                            />
                        )}
                        <Icon
                            ref={trigger}
                            aria-description={destination}
                            label="Cancel transfer"
                            icon={X}
                            onClick={open}
                        />
                    </div>
                )}
            </div>
            {cancel && !completed && (
                <Confirmation
                    title={t.source ? 'Cancel download?' : 'Cancel upload?'}
                    icon={X}
                    action="Discard"
                    cancel="Keep transfer"
                    onCancel={close}
                    confirm={() => engine.cancel([t])}
                >
                    Cancel <bdi>{destination}</bdi> and discard{' '}
                    {t.source ? 'the partial download' : 'any uploaded chunks'}?
                </Confirmation>
            )}
        </div>
    );
}

function UploadMenu({
    ref,
    destination,
    options,
}: {
    ref?: RefObject<HTMLButtonElement | null>;
    destination?: string;
    options: FileAction[];
}) {
    const { menu, trigger, close } = useFileMenu();
    const panel = useRef<HTMLDivElement>(null);
    return (
        <>
            <Icon
                ref={ref}
                icon={Ellipsis}
                label={destination ? 'Upload actions' : 'Unfinished upload actions'}
                aria-description={destination}
                {...trigger('upload')}
            />
            {menu && <FileMenu ref={panel} inert={false} menu={menu} options={options} close={close} />}
        </>
    );
}

const HistoryRow = memo(function HistoryRow({
    h,
    volume,
    rights,
    retained,
    showInFolder,
    refresh,
}: {
    h: History;
    volume: string;
    rights: number;
    retained?: boolean;
    showInFolder?: (path: string, volume: string) => void;
    refresh: () => void;
}) {
    const { cancel, trigger, open, close } = useReview();
    const [error, fail] = useState('');
    const done = h.state === 'done',
        name = h.target || h.path,
        destination = volume + '/' + name;
    return (
        <div className="transfer-row">
            <div className="line">
                <Upload />
                <div className="flex-1 min-w-0">
                    <TransferPath volume={volume} path={name} />
                    <small>
                        {done
                            ? new Date(h.finished * 1000).toLocaleString() + ' · ' + bytes(h.size)
                            : confirmed(h.received, h.size)}
                        {done && h.ttl
                            ? ' · Expires ' + new Date((h.finished + h.ttl) * 1000).toLocaleString()
                            : ''}
                    </small>
                    {error && <small role="alert">{error}</small>}
                </div>

                {done && (
                    <div className="upload-actions">
                        {showInFolder && !!(rights & 1) && (
                            <Button
                                compact
                                tone="secondary"
                                aria-description={destination}
                                onClick={() => showInFolder(name, h.vid)}
                            >
                                Show in folder
                            </Button>
                        )}
                        {!!(rights & 8) && Date.now() / 1000 - h.finished < 86400 && (
                            <Button
                                compact
                                tone="quiet"
                                className="destructive"
                                ref={trigger}
                                aria-description={destination}
                                onClick={open}
                            >
                                <Trash2 /> Delete file
                            </Button>
                        )}
                    </div>
                )}
                {!done && (
                    <>
                        <SourcePicker
                            destination={destination}
                            label="Resume"
                            choose={(f) => {
                                if (f.size !== h.size)
                                    return fail('The size differs. Choose the original file.');
                                engine.add(h.vid, [{ file: f, path: h.path, saved: h }]);
                            }}
                        />
                        <UploadMenu
                            ref={trigger}
                            destination={destination}
                            options={[
                                [
                                    'Download partial file',
                                    Download,
                                    () => download(base + '/uploads/' + h.id + '/content'),
                                    !!(rights & 2) && h.received > 0,
                                    undefined,
                                    'Only the verified beginning of ' + destination,
                                ],
                                ['Cancel upload', X, open, true, 'danger', destination],
                            ]}
                        />
                    </>
                )}
            </div>
            {cancel && (
                <Confirmation
                    title={done ? 'Delete uploaded file?' : 'Cancel upload?'}
                    icon={done ? Trash2 : X}
                    action={done ? 'Delete' : 'Discard'}
                    cancel={done ? 'Cancel' : 'Keep transfer'}
                    onCancel={close}
                    confirm={async () => {
                        try {
                            await api('/uploads/' + h.id + (done ? '' : '?cancel'), undefined, 'DELETE');
                        } finally {
                            refresh();
                        }
                    }}
                >
                    {done
                        ? (retained ? 'Move to Trash · ' : 'Permanently delete ') +
                          destination +
                          '? This action is available for 24 hours after upload. It cannot restore overwritten contents.'
                        : 'Discard the uploaded chunks for ' +
                          destination +
                          '? This may interrupt an upload in another tab or on another device.'}
                </Confirmation>
            )}
        </div>
    );
});

function cancelWaiting(waiting: History[], filtered: boolean, ask: Ask) {
    ask({
        title: 'Cancel waiting uploads?',
        icon: X,
        action: 'Cancel uploads',
        cancel: 'Keep uploads',
        confirm: () => engine.cancel(waiting),
        children: (
            <>
                Discard the saved chunks for{' '}
                <b>
                    {waiting.length} {filtered ? 'matching ' : ''}uploads
                </b>
                ? This can interrupt uploads in other tabs or devices. Completed files will be kept.
            </>
        ),
    });
}

function BulkActions({ tasks, filtered, ask }: { tasks: Task[]; filtered: boolean; ask: Ask }) {
    const pausable = tasks.filter(canPause);
    const paused = tasks.filter((t) => !t.archive && t.state === 'Paused');
    const failed = tasks.filter((t) => !t.archive && canRetry(t));
    const archives = tasks.filter((t) => t.archive && (t.state === 'Paused' || canRetry(t)));
    const showCounts = filtered || archives.length > 0;
    return (
        <div className="transfer-actions" role="group" aria-label="Active transfer actions">
            {!!pausable.length && (
                <Button tone="secondary" onClick={() => pause(pausable, ask)}>
                    <Pause /> Pause {filtered ? pausable.length : 'all'}
                </Button>
            )}
            {!!paused.length && (
                <Button tone="secondary" onClick={() => engine.resume(paused)}>
                    <Play /> Resume {showCounts ? paused.length : 'all'}
                </Button>
            )}
            {!!failed.length && (
                <Button tone="secondary" onClick={() => engine.resume(failed)}>
                    <RotateCw /> Retry {showCounts ? failed.length : 'all'}
                </Button>
            )}
            {!!archives.length && (
                <Button tone="secondary" onClick={() => engine.resume(archives)}>
                    <RotateCw /> Restart {archives.length} {archives.length === 1 ? 'archive' : 'archives'}
                </Button>
            )}
            <Button
                tone="quiet"
                className="destructive"
                onClick={() =>
                    ask({
                        title: filtered ? 'Cancel matching transfers?' : 'Cancel all active transfers?',
                        icon: X,
                        action: 'Cancel transfers',
                        cancel: 'Keep transfers',
                        confirm: () => engine.cancel(tasks),
                        children: (
                            <>
                                Cancel{' '}
                                <b>
                                    {tasks.length} {tasks.length === 1 ? 'transfer' : 'transfers'}
                                </b>{' '}
                                and discard partial downloads and uploaded chunks? Completed files will be
                                kept.
                            </>
                        ),
                    })
                }
            >
                <X /> Cancel {filtered ? tasks.length : 'all'}
            </Button>
        </div>
    );
}

export function activeUploadIDs(tasks: Task[]) {
    const ids = new Set<string>();
    for (const task of tasks) if (task.id !== undefined) ids.add(task.id);
    return ids;
}

export function useUploadHistory(version: number, queue: boolean) {
    const [history, set] = useState<History[]>(),
        [error, fail] = useState('');
    useEffect(() => {
        fail('');
        const c = new AbortController();
        api<History[]>('/uploads', undefined, 'GET', c.signal)
            .then((rows) => {
                if (!c.signal.aborted) {
                    set(rows.sort((a, b) => b.created - a.created));
                    fail('');
                }
            })
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [version, queue]);
    return { history, error };
}

type Totals = {
    sent: number;
    received: number;
    verified: number;
    reused: number;
    sendMS: number;
    receiveMS: number;
};
function TransferStatistics({ profile, version }: { profile: Profile; version: number }) {
    const [open, toggle] = useState(false),
        [stats, set] = useState<Totals>(),
        [error, fail] = useState('');
    useEffect(() => {
        if (!open) return;
        const c = new AbortController();
        let timer: number;
        async function load() {
            try {
                const data = await api<Totals>('/transfers/stats', undefined, 'GET', c.signal);
                if (c.signal.aborted) return;
                set(data);
                fail('');
            } catch (e) {
                if (c.signal.aborted) return;
                fail(message(e));
            }
            timer = window.setTimeout(load, 15000);
        }
        void load();
        return () => {
            c.abort();
            clearTimeout(timer);
        };
    }, [open, version]);
    const { uploadLimit, downloadLimit } = profile.preferences.transfers;
    const rate = (n: number, ms: number) => (ms ? bytes(Math.round((n * 1000) / ms)) + '/s average' : '');
    return (
        <details className="transfer-statistics" onToggle={(e) => toggle(e.currentTarget.open)}>
            <summary>
                Transfer statistics
                {(!!uploadLimit || !!downloadLimit) && (
                    <small>
                        {[
                            uploadLimit && uploadLimit.toLocaleString() + ' KiB/s up',
                            downloadLimit && downloadLimit.toLocaleString() + ' KiB/s down',
                        ]
                            .filter(Boolean)
                            .join(' · ')}
                    </small>
                )}
            </summary>
            {error ? (
                <p role="alert">{error}</p>
            ) : stats ? (
                <>
                    <dl>
                        {[
                            ['Sent', bytes(stats.sent), rate(stats.sent, stats.sendMS)],
                            ['Downloaded', bytes(stats.received), rate(stats.received, stats.receiveMS)],
                            ['Completed uploads', bytes(stats.verified), 'After final verification'],
                            [
                                'Reused',
                                bytes(stats.reused),
                                stats.sent && stats.reused
                                    ? 'About ' +
                                      left(((stats.reused / stats.sent) * stats.sendMS) / 1000) +
                                      ' saved'
                                    : 'Server copies and repeated chunks',
                            ],
                        ].map(([label, value, help]) => (
                            <div key={label}>
                                <dt>{label}</dt>
                                <dd>
                                    {value}
                                    <small>{help}</small>
                                </dd>
                            </div>
                        ))}
                    </dl>
                    <small>
                        Last 30 days across your signed-in web transfers. Averages use time per request. Sent
                        bytes include retries. Downloads exclude previews.
                    </small>
                </>
            ) : (
                <small>Loading statistics…</small>
            )}
        </details>
    );
}
export function Transfers({
    jobs,
    checks,
    forgetCheck,
    retryCheck,
    back,
    profile,
    active,
    query,
    focusKey,
    uploads,
    showInFolder,
    refresh,
}: {
    checks: UploadCheck[];
    forgetCheck: (id: string) => void;
    retryCheck: (id: string) => void;
    back: ReactNode;
    profile: Profile;
    active: Task[];
    query: string;
    focusKey?: number | string;
    jobs: ReturnType<typeof useJobs>;
    uploads: ReturnType<typeof useUploadHistory>;
    showInFolder: (path: string, volume: string) => void;
    refresh: () => void;
}) {
    const { history, error } = uploads;
    const page = useRef<HTMLDivElement>(null);
    const { ask, dialog } = useConfirmation();
    const term = query.trim().toLowerCase();
    useLayoutEffect(() => {
        if (page.current) page.current.scrollTop = 0;
    }, [term]);
    useEffect(() => {
        if (focusKey === undefined) return;
        const row = document.getElementById('transfer-' + focusKey);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: 'center' });
    }, [focusKey]);
    const volumes = useMemo(() => new Map(profile.volumes?.map((v) => [v.ID, v])), [profile.volumes]);
    const location = (id: string) => volumes.get(id)?.Name ?? 'Unavailable volume';
    const rights = (id: string) => volumes.get(id)?.Rights ?? 0;
    const matches = (id: string, path: string) =>
        !term || (location(id) + '/' + path).toLowerCase().includes(term);
    const matchesTask = (t: Task) =>
        !term ||
        t.localName?.toLowerCase().includes(term) ||
        (t.archive ? t.archive.some((path) => matches(t.volume, path)) : matches(t.volume, t.path));
    const incoming = useIncoming(profile);
    const shared = term ? incoming.data.filter((x) => matches(x.vid, x.path)) : incoming.data;
    const planning = term ? checks.filter((c) => matches(c.drive.ID, c.dest + '/' + c.name)) : checks;
    const current = term ? active.filter(matchesTask) : active;
    const recorded = current.some((t) => t.id);
    const downloads: Task[] = [];
    let skipped = 0,
        uploaded = 0,
        resumed = 0,
        avoided = 0;
    for (const task of engine.tasks) {
        if (task.state !== 'Completed' || !matchesTask(task)) continue;
        if (task.source) {
            downloads.push(task);
            continue;
        }
        if (task.skipped) skipped++;
        else uploaded++;
        if (task.resumed) resumed++;
        avoided += Math.max(0, task.size - (task.sent ?? 0));
    }
    const completed = skipped + uploaded;
    // A filtered-out task still owns its server row until the transfer finishes.
    const activeIds = activeUploadIDs(active);
    const waiting: History[] = [];
    const past: History[] | undefined = history && [];
    for (const row of history ?? []) {
        if (activeIds.has(row.id) || !matches(row.vid, row.target || row.path)) continue;
        if (row.state === 'done') past?.push(row);
        else waiting.push(row);
    }
    const empty =
        term &&
        !error &&
        history &&
        !jobs.jobs.some((j) => [j.kind, j.state, j.label].join(' ').toLowerCase().includes(term)) &&
        !waiting.length &&
        !past?.length &&
        !shared.length &&
        !planning.length &&
        !current.length &&
        !downloads.length &&
        !completed;
    return (
        <div className="admin-page" tabIndex={-1} ref={page}>
            <div className="admin-content transfers">
                <div className="titlebar">
                    <div className="heading transfer-heading">
                        {back}
                        <h1>Transfers</h1>
                    </div>
                </div>
                {dialog}
                {planning.map(({ id, name, drive, dest, failure }) => (
                    <div
                        key={id}
                        className="transfer-row"
                        id={'transfer-' + id}
                        tabIndex={-1}
                        role="group"
                        aria-label={name}
                    >
                        <div className="line">
                            {failure ? <CircleAlert /> : <Upload />}
                            <div className="flex-1 min-w-0" role="status">
                                <TransferPath volume={drive.Name} path={dest ? dest + '/' + name : name} />
                                <small>
                                    {failure ? 'Upload not started · ' + failure : 'Checking files…'} · Only
                                    in this tab
                                </small>
                            </div>
                            {failure && (
                                <>
                                    <Button compact onClick={() => retryCheck(id)}>
                                        <RotateCw /> Retry
                                    </Button>
                                    <Icon label="Dismiss upload" icon={X} onClick={() => forgetCheck(id)} />
                                </>
                            )}
                        </div>
                    </div>
                ))}
                <TransferStatistics
                    profile={profile}
                    version={active.length * 2 + completed + downloads.length + (history?.length ?? 0)}
                />
                {completed > 0 && (
                    <div className="line mb-4" role="status">
                        <div>
                            <strong>
                                {uploaded
                                    ? uploaded + (uploaded === 1 ? ' upload completed' : ' uploads completed')
                                    : skipped + ' skipped'}
                            </strong>
                            <small>
                                {[
                                    uploaded && skipped && skipped + ' skipped',
                                    resumed && resumed + ' resumed',
                                    avoided && bytes(avoided) + ' saved in transfers',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </small>
                        </div>
                    </div>
                )}
                <ServerJobs source={jobs} filter={term} />
                <IncomingTransfers rows={shared} error={incoming.error} location={location} />
                {empty && (
                    <p className="muted my-4" role="status">
                        No matching transfers
                    </p>
                )}
                {!!current.length && (
                    <div className="between flex-wrap">
                        <div>
                            <h2>
                                Transfer queue ·{' '}
                                {current.length === active.length
                                    ? active.length
                                    : current.length + ' of ' + active.length}
                            </h2>
                            <small className="transfer-help">
                                Keep this tab open.
                                {recorded &&
                                    ' To resume saved uploads later, select the original files under Unfinished uploads.'}
                                {current.some((t) => !t.id) &&
                                    (recorded
                                        ? ' Other transfers must restart.'
                                        : ' Closing it clears these transfers.')}
                                {term && active.length > 1 && ' Actions apply to matching transfers only.'}
                            </small>
                        </div>
                        {active.length > 1 && <BulkActions tasks={current} filtered={!!term} ask={ask} />}
                    </div>
                )}
                {!current.length && !!active.length && (
                    <small>
                        Search hides {active.length} {active.length === 1 ? 'transfer' : 'transfers'}.
                        {active.some(canPause) && ' Keep this tab open while files transfer.'}
                    </small>
                )}
                {current.map((t) => (
                    <TaskRow refresh={refresh} key={t.key} t={t} volume={location(t.volume)} ask={ask} />
                ))}
                {!!waiting.length && (
                    <section className="mt-5">
                        <div className="between">
                            <h2>Unfinished uploads · {waiting.length}</h2>
                            {waiting.length > 1 && (
                                <UploadMenu
                                    options={[
                                        [
                                            term
                                                ? `Cancel ${waiting.length} waiting uploads`
                                                : 'Cancel waiting uploads',
                                            X,
                                            () => cancelWaiting(waiting, !!term, ask),
                                            true,
                                            'danger',
                                        ],
                                    ]}
                                />
                            )}
                        </div>
                        <small>
                            Choose Resume and select the original file. The server keeps verified chunks.
                        </small>
                        {waiting.map((h) => (
                            <HistoryRow
                                key={h.id}
                                h={h}
                                volume={location(h.vid)}
                                rights={rights(h.vid)}
                                refresh={refresh}
                            />
                        ))}
                        <small className="mt-3">
                            Uploads may still be running in another tab or on another device.
                            {waiting.some((h) => h.received && rights(h.vid) & 2) &&
                                ' Partial downloads contain only the verified beginning of the file.'}
                        </small>
                    </section>
                )}
                {!!downloads.length && <h2 className="mt-6">Completed downloads</h2>}
                {downloads.map((t) => (
                    <TaskRow refresh={refresh} key={t.key} t={t} volume={location(t.volume)} ask={ask} />
                ))}
                {(!term || error || !past || past.length > 0) && <h2 className="mt-6">Upload history</h2>}
                {error ? (
                    <LoadError retry={refresh}>{error}</LoadError>
                ) : !past ? (
                    <p className="muted my-4" role="status">
                        Loading upload history…
                    </p>
                ) : (
                    !term &&
                    !past.length && <p className="muted my-4">Your recent uploads will appear here.</p>
                )}
                {past?.map((h) => (
                    <HistoryRow
                        key={h.id + h.state}
                        retained={!!volumes.get(h.vid)?.Retention}
                        showInFolder={showInFolder}
                        h={h}
                        volume={location(h.vid)}
                        rights={rights(h.vid)}
                        refresh={refresh}
                    />
                ))}
            </div>
        </div>
    );
}
