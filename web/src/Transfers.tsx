import { DialogLayer } from './DialogLayer';
import { Reveal, usePresence } from './Reveal';
import { fadeIn, useTurn, useTabIndicator, useChangeMotion } from './motion';
import { ServerJobs, filterJobs, type useJobs } from './Jobs';
import { TransferIssue } from './TransferIssue';
import { TransferPath } from './TransferPath';
import './transfers.css';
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
    ChartNoAxesColumn,
    CircleAlert,
    ChevronDown,
    FolderOpen,
    Download,
    Ellipsis,
    Pause,
    Play,
    RotateCw,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { api, localTime, bytes, message, type Profile, type Volume } from './api';
import { Progress, ActionLink, Button, Icon, LoadError, ProgressRing } from './controls';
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

function useTransferProgress() {
    const [, redraw] = useState(0);
    useLayoutEffect(() => engine.onProgress(() => redraw((tick) => tick + 1)), []);
}

// Byte updates only affect the visible active rows, not history or the folder behind them.
function ActiveRows({ tasks, row }: { tasks: Task[]; row: (task: Task) => ReactNode }) {
    useTransferProgress();
    return tasks.map(row);
}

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
    useTransferProgress();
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
    const indicator = useChangeMotion<HTMLAnchorElement>(active.length > 0);
    if (!active.length) {
        return (
            <ActionLink
                {...transfers}
                ref={indicator}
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
    // Completed uploads leave the active list. Keep their bytes in this
    // batch's percentage, just as the tab title does.
    if (downloads < active.length) {
        for (const task of engine.tasks) {
            if (task.source || task.state !== 'Completed') continue;
            total += task.size;
            done += task.size;
        }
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
            ref={indicator}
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
            <Progress aria-label="Transfer progress" max={100} value={unknown ? undefined : percent} />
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
    if (received === size) return bytes(size) + ' received · Verification pending';
    if (bytes(received) === bytes(size))
        return bytes(received) + ' confirmed · ' + bytes(size - received) + ' remaining';
    return bytes(received) + ' of ' + bytes(size) + ' confirmed';
}

function taskProgress(t: Task, received: number) {
    if (!t.source && !t.id) {
        if (t.state === 'Hashing') return '';
        return t.state === 'Paused' ? 'Only in this tab' : bytes(t.size);
    }
    if (!t.source && t.state === 'Failed' && received === t.size)
        return bytes(received) + ' received · Completion unconfirmed';
    if (!t.source)
        return t.state === 'Verifying' ? bytes(received) + ' confirmed' : confirmed(received, t.size);
    return bytes(received) + (t.size && t.state !== 'Completed' ? ' of ' + bytes(t.size) : '');
}

const TaskRow = memo(function TaskRow({
    task,
    drive,
    refresh,
    ask,
    ...status
}: Omit<Task, 'key'> & { task: Task; refresh: () => void; drive: string; ask: Ask }) {
    const t = { key: task.key, ...status };
    const { cancel, trigger, close, open } = useReview();
    const source = t.source ? downloadSource(t, drive) : drive + '/' + t.path;
    const renamed = t.localName && !t.archive && t.localName !== t.path.split('/').pop();
    const destination = renamed || t.archive ? t.localName + ' · ' + source : source;
    const received = t.source ? t.progress : (t.uploaded ?? 0);
    const completed = t.state === 'Completed',
        retry = t.state === 'Failed',
        restart = t.archive && (retry || t.state === 'Paused'),
        running = ['Uploading', 'Downloading', 'Hashing'].includes(t.state);
    const stage =
        t.state === 'Hashing'
            ? 'Checking ' + bytes(t.progress) + ' of ' + bytes(t.size)
            : t.state === 'Waiting'
              ? 'Waiting for earlier upload'
              : t.failedStep
                ? t.failedStep + ' failed'
                : t.state;
    const progress = restart ? 'Restarts from the beginning' : taskProgress(t, received);
    const phase = useChangeMotion<HTMLElement>(t.state);
    return (
        <div
            className="transfer-row"
            id={'transfer-' + task.key}
            tabIndex={-1}
            role="group"
            aria-label={destination}
        >
            <div className="transfer-entry">
                {t.source ? <Download aria-label="Download" /> : <Upload aria-label="Upload" />}
                <div className="transfer-file">
                    {t.archive ? (
                        <TransferPath
                            volume={archiveLabel(t) + ' from ' + source}
                            path={t.localName!}
                            size={completed ? t.size : undefined}
                        />
                    ) : (
                        <TransferPath volume={drive} path={t.path} size={t.size} />
                    )}
                    {renamed && (
                        <small>
                            {completed ? 'Saved as ' : 'Saving as '}
                            <bdi>{t.localName}</bdi>
                        </small>
                    )}
                </div>
                <div className="transfer-status">
                    <div className="transfer-metrics">
                        <span>
                            <b ref={phase} data-failed={retry || undefined}>
                                {stage}
                            </b>
                            {progress && ' · ' + progress}
                        </span>
                        {t.speed > 0 && running && (
                            <span>
                                {bytes(t.speed)}/s
                                {t.size ? ' · ' + left((t.size - t.progress) / t.speed) + ' left' : ''}
                            </span>
                        )}
                    </div>
                    {!completed && !restart && (t.id || t.source) && (
                        <Progress
                            aria-label={destination}
                            aria-valuetext={progress}
                            max={t.size || 1}
                            value={t.archive ? undefined : received}
                        />
                    )}
                </div>
                <div className="transfer-controls">
                    {completed || t.missingUpload ? (
                        <Icon
                            aria-description={destination}
                            label={completed ? 'Dismiss completed transfer' : 'Dismiss upload'}
                            icon={X}
                            onClick={() => engine.dismiss(task)}
                        />
                    ) : (
                        <>
                            {t.needsSource ? (
                                <>
                                    <SourcePicker
                                        destination={destination}
                                        label="Choose original file"
                                        choose={(file) => engine.chooseSource(task, file)}
                                    />
                                    <Icon
                                        label="Refresh upload history"
                                        icon={RotateCw}
                                        onClick={() => {
                                            engine.dismiss(task);
                                            refresh();
                                        }}
                                    />
                                </>
                            ) : restart ? (
                                <Button
                                    compact
                                    tone="secondary"
                                    aria-description={destination}
                                    onClick={() => engine.resume([task])}
                                >
                                    <RotateCw /> Restart {archiveLabel(t)}
                                </Button>
                            ) : retry || t.state === 'Paused' ? (
                                <Icon
                                    aria-description={destination}
                                    label={retry ? 'Retry' : 'Resume'}
                                    icon={retry ? RotateCw : Play}
                                    onClick={() => engine.resume([task])}
                                />
                            ) : (
                                <Icon
                                    aria-description={destination}
                                    label="Pause"
                                    icon={Pause}
                                    onClick={() => pause([task], ask)}
                                />
                            )}
                            <Icon
                                ref={trigger}
                                aria-description={destination}
                                label="Cancel transfer"
                                icon={X}
                                onClick={open}
                            />
                        </>
                    )}
                </div>
                {t.retrying && (
                    <small className="transfer-retry" role="status">
                        {t.retrying}
                    </small>
                )}
                {t.error && (
                    <TransferIssue
                        reason={t.error}
                        operation={t.failedStep === 'Local save' ? 'save' : t.source ? 'download' : 'upload'}
                    />
                )}
            </div>
            <DialogLayer>
                {cancel && !completed && (
                    <Confirmation
                        title={t.source ? 'Cancel download?' : 'Cancel upload?'}
                        icon={X}
                        action="Discard"
                        cancel="Keep transfer"
                        onCancel={close}
                        confirm={() => engine.cancel([task])}
                    >
                        Cancel <bdi>{destination}</bdi> and discard{' '}
                        {t.source ? 'the partial download' : 'any uploaded chunks'}?
                    </Confirmation>
                )}
            </DialogLayer>
        </div>
    );
});

function UploadMenu({ options }: { options: FileAction[] }) {
    const { menu, trigger, close } = useFileMenu();
    const popup = usePresence(menu);
    return (
        <>
            <Icon icon={Ellipsis} label="Unfinished upload actions" {...trigger('upload')} />
            {popup.value && <FileMenu {...popup.props} menu={popup.value} options={options} close={close} />}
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
    showInFolder?: RefObject<(path: string, volume: string) => void>;
    refresh: () => void;
}) {
    const { cancel, trigger, open, close } = useReview();
    const [error, fail] = useState('');
    const done = h.state === 'done',
        name = h.target || h.path,
        destination = volume + '/' + name;
    return (
        <div className="transfer-row">
            <div className={'transfer-entry' + (done ? ' transfer-finished' : '')}>
                <Upload aria-label="Upload" />
                <TransferPath volume={volume} path={name} size={h.size} />
                {done ? (
                    <>
                        <div className="transfer-record">
                            <span>{bytes(h.size)}</span>
                            <div>
                                <time
                                    dateTime={new Date(h.finished * 1000).toISOString()}
                                    title={new Date(h.finished * 1000).toLocaleString()}
                                >
                                    {localTime.format(h.finished * 1000)}
                                </time>
                                {!!h.ttl && (
                                    <small>Expires {localTime.format((h.finished + h.ttl) * 1000)}</small>
                                )}
                            </div>
                        </div>
                        <div className="transfer-controls">
                            {showInFolder && !!(rights & 1) && (
                                <Icon
                                    icon={FolderOpen}
                                    label="Show in folder"
                                    aria-description={destination}
                                    onClick={() => showInFolder.current(name, h.vid)}
                                />
                            )}
                            {!!(rights & 8) && Date.now() / 1000 - h.finished < 86400 && (
                                <Icon
                                    icon={Trash2}
                                    label="Delete file"
                                    className="icon-btn transfer-delete"
                                    ref={trigger}
                                    aria-description={destination}
                                    onClick={open}
                                />
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        <div className="transfer-status">
                            {confirmed(h.received, h.size)}
                            <Progress aria-label={destination} value={h.received} max={h.size || 1} />
                        </div>
                        <div className="transfer-controls">
                            <SourcePicker
                                destination={destination}
                                label="Resume"
                                choose={(f) => {
                                    if (f.size !== h.size)
                                        return fail('The size differs. Choose the original file.');
                                    fail('');
                                    engine.add(h.vid, [{ file: f, path: h.path, saved: h }]);
                                }}
                            />
                            <Icon
                                ref={trigger}
                                aria-description={destination}
                                label="Cancel upload"
                                icon={X}
                                onClick={open}
                            />
                        </div>
                    </>
                )}
                {error && <TransferIssue reason={error} />}
            </div>
            <DialogLayer>
                {cancel && (
                    <Confirmation
                        title={done ? 'Delete uploaded file?' : 'Cancel upload?'}
                        icon={done ? Trash2 : X}
                        action={done ? 'Delete' : 'Discard'}
                        cancel={done ? 'Cancel' : 'Keep transfer'}
                        onCancel={close}
                        confirm={async () => {
                            if (!done) return engine.cancel([h]);
                            try {
                                await api('/uploads/' + h.id, undefined, 'DELETE');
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
            </DialogLayer>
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
                <Button compact tone="secondary" onClick={() => pause(pausable, ask)}>
                    <Pause /> Pause {filtered ? pausable.length : 'all'}
                </Button>
            )}
            {!!paused.length && (
                <Button compact tone="secondary" onClick={() => engine.resume(paused)}>
                    <Play /> Resume {showCounts ? paused.length : 'all'}
                </Button>
            )}
            {!!failed.length && (
                <Button compact tone="secondary" onClick={() => engine.resume(failed)}>
                    <RotateCw /> Retry {showCounts ? failed.length : 'all'}
                </Button>
            )}
            {!!archives.length && (
                <Button compact tone="secondary" onClick={() => engine.resume(archives)}>
                    <RotateCw /> Restart {archives.length} {archives.length === 1 ? 'archive' : 'archives'}
                </Button>
            )}
            <Button
                compact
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
function TransferStatistics({ profile, busy }: { profile: Profile; busy: boolean }) {
    const [stats, set] = useState<Totals>(),
        [error, fail] = useState('');
    useEffect(() => {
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
    }, [busy]);
    const { uploadLimit, downloadLimit } = profile.preferences.transfers;
    const rate = (n: number, ms: number) => (ms ? bytes(Math.round((n * 1000) / ms)) + '/s average' : '');
    return (
        <section className="transfer-statistics" aria-label="Transfer statistics">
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
            {error ? (
                <p role="alert">Could not load transfer statistics. {error}</p>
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
                        30 days of web transfers. Averages use request time. Includes retries, excludes
                        previews.
                    </small>
                </>
            ) : (
                <small>Loading statistics…</small>
            )}
        </section>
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
    const locate = useRef(showInFolder);
    useLayoutEffect(() => {
        locate.current = showInFolder;
    }, [showInFolder]);
    const { ask, dialog } = useConfirmation();
    const term = query.trim().toLowerCase();
    const [statistics, showStatistics] = useState(false);
    const [selection, select] = useState<{ view: 'Active' | 'History'; term: string }>();
    const volumes = useMemo(() => new Map(profile.volumes?.map((v) => [v.ID, v])), [profile.volumes]);
    const location = (id: string) => volumes.get(id)?.Name ?? 'Unavailable volume';
    // Snapshot the mutable task fields for memoization. Actions still need
    // the original engine object to pause, resume or cancel the right file.
    function taskRow(task: Task) {
        const { key, ...status } = task;
        return (
            <TaskRow
                key={key}
                task={task}
                {...status}
                refresh={refresh}
                drive={location(task.volume)}
                ask={ask}
            />
        );
    }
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
    let uploadCount = 0,
        resumable = 0;
    for (const t of current) {
        if (t.source) continue;
        uploadCount++;
        if (t.id) resumable++;
    }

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
    const { ongoing, finished } = filterJobs(jobs.jobs, term);
    const activeCount = planning.length + current.length + waiting.length + shared.length + ongoing.length;
    const historyCount = (past?.length ?? 0) + downloads.length + finished.length;
    // Open on work that needs attention. A manual choice stays put during polling.
    // A new search can reveal matches in either view, and a failure link always opens Active.
    const view =
        focusKey !== undefined
            ? 'Active'
            : selection?.term === term
              ? selection.view
              : activeCount || (!historyCount && !completed)
                ? 'Active'
                : 'History';
    const indicator = useTabIndicator(view);
    const content = useChangeMotion<HTMLDivElement>(view);
    const statsArrow = useTurn(statistics ? 180 : 0);
    const inHistory = view === 'History';
    const empty = inHistory ? !historyCount && !completed : !activeCount;
    useLayoutEffect(() => {
        if (page.current) page.current.scrollTop = 0;
    }, [term, view]);
    // Let the workspace focus the pane first when following a failure notice.
    useEffect(() => {
        if (focusKey === undefined) return;
        select(undefined);
        const row = document.getElementById('transfer-' + focusKey);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: 'center' });
    }, [focusKey]);
    return (
        <div className="admin-page" tabIndex={-1} ref={page}>
            <div ref={fadeIn} className="admin-content transfers">
                <div className="titlebar transfer-heading">
                    <div className="heading">
                        {back}
                        <h1>Transfers</h1>
                    </div>
                    <Button
                        tone="quiet"
                        compact
                        aria-expanded={statistics}
                        className="statistics-toggle"
                        aria-label="Transfer statistics"
                        onClick={() => showStatistics(!statistics)}
                    >
                        <ChartNoAxesColumn />
                        <span>
                            <span>Transfer </span>statistics
                        </span>
                        <ChevronDown ref={statsArrow} />
                    </Button>
                </div>
                <Reveal open={statistics} className="disclosure">
                    <TransferStatistics profile={profile} busy={active.some(canPause)} />
                </Reveal>
                <div ref={indicator} role="group" className="transfer-views" aria-label="Transfer view">
                    {(['Active', 'History'] as const).map((name) => (
                        <button
                            key={name}
                            aria-pressed={view === name}
                            onClick={() => select({ view: name, term })}
                        >
                            {name} <span>{name === 'Active' ? activeCount : historyCount}</span>
                        </button>
                    ))}
                </div>
                {dialog}
                <div ref={content}>
                    {error ? (
                        <LoadError retry={refresh}>
                            Could not refresh unfinished uploads or upload history. {error}
                        </LoadError>
                    ) : !past ? (
                        <p className="muted my-4" role="status">
                            Loading uploads…
                        </p>
                    ) : (
                        empty &&
                        !jobs.error &&
                        (inHistory || !incoming.error) && (
                            <p className="muted my-4" role="status">
                                {term
                                    ? 'No matching transfers'
                                    : inHistory
                                      ? 'No transfer history.'
                                      : 'No active transfers.'}
                            </p>
                        )
                    )}
                    {inHistory && !!active.length && (
                        <small className="mt-3">Keep this tab open while files transfer.</small>
                    )}
                    {!inHistory && (
                        <>
                            {planning.map(({ id, name, drive, dest, failure }) => (
                                <div
                                    key={id}
                                    className="transfer-row"
                                    id={'transfer-' + id}
                                    tabIndex={-1}
                                    role="group"
                                    aria-label={name}
                                >
                                    <div className="transfer-entry">
                                        <Upload aria-label="Upload" />
                                        <TransferPath
                                            volume={drive.Name}
                                            path={dest ? dest + '/' + name : name}
                                        />
                                        <div className="transfer-status" role="status">
                                            <b data-failed={!!failure || undefined}>
                                                {failure ? 'Upload not started' : 'Checking files…'}
                                            </b>
                                        </div>
                                        {failure && (
                                            <>
                                                <div className="transfer-controls">
                                                    <Icon
                                                        icon={RotateCw}
                                                        label="Retry"
                                                        onClick={() => retryCheck(id)}
                                                    />
                                                    <Icon
                                                        label="Dismiss upload"
                                                        icon={X}
                                                        onClick={() => forgetCheck(id)}
                                                    />
                                                </div>
                                                <TransferIssue reason={failure} operation="upload" />
                                            </>
                                        )}
                                    </div>
                                </div>
                            ))}
                            {!!current.length && (
                                <div className="queue-heading">
                                    <div>
                                        <h2>
                                            Transfer queue ·{' '}
                                            {current.length === active.length
                                                ? active.length
                                                : current.length + ' of ' + active.length}
                                        </h2>
                                        <small>
                                            {uploadCount > 1
                                                ? `${resumable} of ${uploadCount} uploads can resume after closing this tab.`
                                                : resumable
                                                  ? 'Upload can resume after closing this tab.'
                                                  : 'Keep this tab open.'}
                                            {term && active.length > 1 && ' Actions apply to matches only.'}
                                        </small>
                                    </div>
                                    {active.length > 1 && (
                                        <BulkActions tasks={current} filtered={!!term} ask={ask} />
                                    )}
                                </div>
                            )}
                            {!current.length && !!active.length && (
                                <small>
                                    Search hides {active.length}{' '}
                                    {active.length === 1 ? 'transfer' : 'transfers'}.
                                    {active.some(canPause) && ' Keep this tab open while files transfer.'}
                                </small>
                            )}
                            <ActiveRows tasks={current} row={taskRow} />
                        </>
                    )}
                    <ServerJobs source={jobs} list={inHistory ? finished : ongoing} />
                    {!inHistory ? (
                        <>
                            <IncomingTransfers rows={shared} error={incoming.error} location={location} />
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
                                        Uploads may still be running elsewhere. Resume with the original file.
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
                                </section>
                            )}
                        </>
                    ) : (
                        <>
                            {completed > 0 && (
                                <div className="transfer-summary" role="status">
                                    <strong>
                                        {uploaded
                                            ? uploaded +
                                              (uploaded === 1 ? ' upload completed' : ' uploads completed')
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
                            )}
                            {!!downloads.length && <h2 className="mt-5">Completed downloads</h2>}
                            {downloads.map(taskRow)}
                            {!!past?.length && <h2 className="mt-5">Upload history</h2>}
                            {past?.map((h) => (
                                <HistoryRow
                                    key={h.id + h.state}
                                    retained={!!volumes.get(h.vid)?.Retention}
                                    showInFolder={locate}
                                    h={h}
                                    volume={location(h.vid)}
                                    rights={rights(h.vid)}
                                    refresh={refresh}
                                />
                            ))}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
