import { memo, useEffect, useLayoutEffect, useState, useRef, type RefObject } from 'react';
import {
    ArrowDownUp,
    CircleAlert,
    Download,
    Ellipsis,
    Pause,
    Play,
    RotateCw,
    Settings2,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { api, base, bytes, download, message, type Profile } from './api';
import { ActionLink, Button, Icon, LoadError, ProgressRing } from './controls';
import { Confirmation, useConfirmation } from './Confirmation';
import { canPause, canRetry, downloadSource, engine, type Task, type History } from './engine';
import { FileMenu, useFileMenu, type FileAction } from './FileMenu';
import type { Workspace } from './navigation';

export function TransferIndicator({
    active,
    link,
    unfinished,
}: {
    unfinished: number;
    active: Task[];
    link: Workspace['link'];
}) {
    const transfers = { ...link('queue'), 'aria-label': 'Transfers' };
    const pending = unfinished ? unfinished + ' unfinished' : '';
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
                {unfinished > 0 && <b>{pending}</b>}
            </ActionLink>
        );
    }
    const failed = active.filter((t) => t.state === 'Failed').length,
        paused = active.filter((t) => t.state === 'Paused').length;
    const total = active.reduce((n, t) => n + t.size, 0);
    const done = active.reduce((n, t) => n + (t.source ? t.progress : (t.uploaded ?? 0)), 0);
    const percent = total ? Math.min(99, Math.floor((done * 100) / total)) : 0;
    const unknown = active.some((t) => t.archive);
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
          : active.every((t) => t.source)
            ? Download
            : active.every((t) => !t.source)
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
            {failed > 0 && <b className="transfer-failures">{failed} failed</b>}
            {unfinished > 0 && <b>{pending}</b>}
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

function pause(tasks: Task[], ask: Ask) {
    const archives = tasks.filter((t) => t.archive).length;
    if (!archives) return engine.pause(tasks);
    const single = tasks.length === 1;
    const downloads = archives === 1 ? '1 ZIP download' : `${archives} ZIP downloads`;
    ask({
        title: single ? 'Pause ZIP download?' : `Pause ${tasks.length} transfers?`,
        icon: Pause,
        action: single ? 'Pause ZIP' : 'Pause transfers',
        cancel: single ? 'Keep downloading' : 'Keep transferring',
        confirm: async () => engine.pause(tasks),
        children: (
            <>
                Pausing discards ZIP progress. <b>{single ? <bdi>{tasks[0].localName}</bdi> : downloads}</b>{' '}
                will restart from the beginning.
                {tasks.length > archives && ' Other transfers can resume.'}
            </>
        ),
    });
}

function taskProgress(t: Task, received: number) {
    if (!t.source && !t.id) return (t.state === 'Hashing' ? '' : bytes(t.size) + ' · ') + 'Only in this tab';
    const total = t.size && t.state !== 'Completed' ? ' / ' + bytes(t.size) : '';
    return bytes(received) + total + (t.source ? '' : ' confirmed by server');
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
                                ZIP from <bdi>{source}</bdi>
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
                                <RotateCw /> Restart ZIP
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
    showInFolder,
    refresh,
}: {
    h: History;
    volume: string;
    rights: number;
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
                            : bytes(h.received) + ' of ' + bytes(h.size) + ' confirmed by server'}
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
                                aria-label="Delete uploaded file"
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
                                engine.add(f, h.vid, h.path, h.id, h.received);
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
                        ? 'Permanently delete ' +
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
                    <RotateCw /> Restart {archives.length} {archives.length === 1 ? 'ZIP' : 'ZIPs'}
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

export function Transfers({
    profile,
    active,
    query,
    focusKey,
    uploads,
    showInFolder,
    refresh,
    link,
}: {
    profile: Profile;
    active: Task[];
    query: string;
    focusKey?: number;
    uploads: ReturnType<typeof useUploadHistory>;
    showInFolder: (path: string, volume: string) => void;
    refresh: () => void;
    link: Workspace['link'];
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
    const volumes = new Map(profile.volumes?.map((v) => [v.ID, v]));
    const location = (id: string) => volumes.get(id)?.Name ?? 'Unavailable volume';
    const rights = (id: string) => volumes.get(id)?.Rights ?? 0;
    const matches = (id: string, path: string) =>
        !term || (location(id) + '/' + path).toLowerCase().includes(term);
    const matchesTask = (t: Task) =>
        !term ||
        t.localName?.toLowerCase().includes(term) ||
        (t.archive ? t.archive.some((path) => matches(t.volume, path)) : matches(t.volume, t.path));
    const current = active.filter(matchesTask);
    const recorded = current.some((t) => t.id);
    const downloads = engine.tasks.filter((t) => t.source && t.state === 'Completed' && matchesTask(t));
    // A filtered-out task still owns its server row until the transfer finishes.
    const activeIds = new Set(active.map((t) => t.id));
    const remaining = history?.filter((h) => !activeIds.has(h.id) && matches(h.vid, h.target || h.path));
    const waiting = remaining?.filter((h) => h.state !== 'done') ?? [];
    const past = remaining?.filter((h) => h.state === 'done');
    const empty = term && !error && remaining && !remaining.length && !current.length && !downloads.length;
    return (
        <div className="admin-page" tabIndex={-1} ref={page}>
            <div className="admin-content transfers">
                <div className="between transfer-heading">
                    <h1>Transfers</h1>
                    <ActionLink tone="secondary" {...link('transfers')}>
                        <Settings2 />
                        Transfer settings
                    </ActionLink>
                </div>
                {dialog}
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
