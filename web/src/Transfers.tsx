import { memo, useEffect, useLayoutEffect, useState, useRef } from 'react';
import {
    ArrowDownUp,
    CircleAlert,
    Download,
    Pause,
    Play,
    RotateCw,
    Settings2,
    Undo2,
    Upload,
    X,
} from 'lucide-react';
import { api, base, bytes, message, type Profile } from './api';
import { ActionLink, Button, Icon, LoadError, ProgressRing } from './controls';
import { Confirmation, useConfirmation } from './Confirmation';
import { canPause, canRetry, engine, type Task, type History } from './engine';
import type { Workspace } from './navigation';

export function TransferIndicator({ active, link }: { active: Task[]; link: Workspace['link'] }) {
    const transfers = { ...link('queue'), 'aria-label': 'Transfers' };
    if (!active.length) {
        return (
            <ActionLink {...transfers} tone="secondary" className="transfer-indicator" title="Transfers">
                <ArrowDownUp />
                <span>Transfers</span>
            </ActionLink>
        );
    }
    const failed = active.some((t) => t.state === 'Failed'),
        paused = active.some((t) => t.state === 'Paused');
    const total = active.reduce((n, t) => n + t.size, 0);
    const done = active.reduce((n, t) => n + (t.source ? t.progress : (t.uploaded ?? 0)), 0);
    const percent = total ? Math.min(99, Math.floor((done * 100) / total)) : 0;
    const unknown = active.some((t) => t.archive);
    const label = failed
        ? 'Failed'
        : paused
          ? 'Paused'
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
            aria-description={status}
            title={status}
        >
            <Glyph />
            <span>{status}</span>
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

function Destination({ volume, path }: { volume: string; path: string }) {
    const parts = path.split('/');
    const name = parts.pop();
    return (
        <>
            <strong>{name}</strong>
            <small>{[volume, ...parts].join(' / ')}</small>
        </>
    );
}

function TaskRow({ t, volume }: { t: Task; volume: string }) {
    const { cancel, trigger, close, open } = useReview();
    const destination = volume + '/' + t.path;
    const received = t.source ? t.progress : (t.uploaded ?? 0);
    const completed = t.state === 'Completed',
        retry = t.state === 'Failed',
        running = ['Uploading', 'Downloading', 'Hashing'].includes(t.state);
    return (
        <div className="transfer-row">
            <div className="line">
                {t.source ? <Download /> : <Upload />}
                <div className="flex-1 min-w-0">
                    <Destination volume={volume} path={t.path} />
                    <small>
                        {t.state === 'Hashing'
                            ? 'Checking ' + bytes(t.progress) + ' of ' + bytes(t.size)
                            : t.state}
                        {' · ' + bytes(received)}
                        {t.size ? ' / ' + bytes(t.size) : ''}
                        {!t.source && ' received'}
                        {t.speed > 0 && running
                            ? ' · ' +
                              bytes(t.speed) +
                              '/s' +
                              (t.size ? ' · ' + left((t.size - t.progress) / t.speed) + ' left' : '')
                            : ''}
                    </small>
                    {t.error && <small role="alert">{t.error}</small>}
                    {!completed && (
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
                    <>
                        {t.needsSource ? (
                            <SourcePicker
                                destination={destination}
                                label="Choose original file"
                                choose={(file) => engine.chooseSource(t, file)}
                            />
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
                                onClick={() => engine.pause([t])}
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
            {cancel && !completed && (
                <Confirmation
                    title={t.source ? 'Cancel download?' : 'Cancel upload?'}
                    icon={X}
                    action="Discard"
                    cancel="Keep transfer"
                    onCancel={close}
                    confirm={() => engine.cancel([t])}
                >
                    Cancel {destination} and discard{' '}
                    {t.source ? 'the partial download' : 'any uploaded chunks'}?
                </Confirmation>
            )}
        </div>
    );
}

const HistoryRow = memo(function HistoryRow({
    h,
    volume,
    rights,
    refresh,
}: {
    h: History;
    volume: string;
    rights: number;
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
                    <Destination volume={volume} path={name} />
                    <small>
                        {done
                            ? new Date(h.finished * 1000).toLocaleString()
                            : bytes(h.received) + ' received'}{' '}
                        · {bytes(h.size)}
                        {done && h.ttl
                            ? ' · Expires ' + new Date((h.finished + h.ttl) * 1000).toLocaleString()
                            : ''}
                    </small>
                    {error && <small role="alert">{error}</small>}
                </div>

                {!done && (
                    <>
                        {!!(rights & 2) && h.received > 0 && (
                            <a
                                title="Download partial file"
                                aria-description={destination}
                                aria-label="Download partial file"
                                href={base + '/uploads/' + h.id + '/content'}
                            >
                                <Download />
                            </a>
                        )}
                        <SourcePicker
                            destination={destination}
                            label="Resume"
                            choose={(f) => {
                                if (f.size !== h.size) return fail('Choose the original file.');
                                engine.add(f, h.vid, h.path, h.id, h.received);
                            }}
                        />
                    </>
                )}
                {(!done || (!!(rights & 8) && Date.now() / 1000 - h.finished < 86400)) && (
                    <Icon
                        ref={trigger}
                        aria-description={destination}
                        label={done ? 'Undo upload' : 'Cancel upload'}
                        icon={done ? Undo2 : X}
                        onClick={open}
                    />
                )}
            </div>
            {cancel && (
                <Confirmation
                    title={done ? 'Undo upload?' : 'Cancel upload?'}
                    icon={done ? Undo2 : X}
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
                        ? 'Permanently delete ' + destination + '? This cannot be undone.'
                        : 'Discard the uploaded chunks for ' + destination + '?'}
                </Confirmation>
            )}
        </div>
    );
});

function BulkActions({
    tasks,
    filtered,
    ask,
}: {
    tasks: Task[];
    filtered: boolean;
    ask: ReturnType<typeof useConfirmation>['ask'];
}) {
    const paused = tasks.filter((t) => t.state === 'Paused');
    const failed = tasks.filter(canRetry);
    return (
        <div className="transfer-actions" role="group" aria-label="Active transfer actions">
            {tasks.some(canPause) && (
                <Button tone="secondary" onClick={() => engine.pause(tasks)}>
                    <Pause /> Pause all
                </Button>
            )}
            {!!paused.length && (
                <Button tone="secondary" onClick={() => engine.resume(paused)}>
                    <Play /> Resume all
                </Button>
            )}
            {!!failed.length && (
                <Button tone="secondary" onClick={() => engine.resume(failed)}>
                    <RotateCw /> Retry all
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
                <X /> Cancel all
            </Button>
        </div>
    );
}

export function Transfers({
    profile,
    active,
    query,
    version,
    refresh,
    link,
}: {
    profile: Profile;
    active: Task[];
    query: string;
    version: number;
    refresh: () => void;
    link: Workspace['link'];
}) {
    const [history, set] = useState<History[]>(),
        [error, fail] = useState('');
    const page = useRef<HTMLDivElement>(null);
    const { ask, dialog } = useConfirmation();
    const term = query.trim().toLowerCase();
    useLayoutEffect(() => {
        if (page.current) page.current.scrollTop = 0;
    }, [term]);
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
    }, [version]);
    const volumes = new Map(profile.volumes?.map((v) => [v.ID, v]));
    const location = (id: string) => volumes.get(id)?.Name ?? 'Unavailable volume';
    const rights = (id: string) => volumes.get(id)?.Rights ?? 0;
    const matches = (id: string, path: string) =>
        !term || (location(id) + '/' + path).toLowerCase().includes(term);
    const current = active.filter((t) => matches(t.volume, t.path));
    const downloads = engine.tasks.filter(
        (t) => t.source && t.state === 'Completed' && matches(t.volume, t.path),
    );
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
                                Active ·{' '}
                                {current.length === active.length
                                    ? active.length
                                    : current.length + ' of ' + active.length}
                            </h2>
                            <small>
                                {term && active.length > 1
                                    ? 'Actions apply to matching transfers only.'
                                    : 'Keep this tab open while files transfer.'}
                            </small>
                        </div>
                        {active.length > 1 && <BulkActions tasks={current} filtered={!!term} ask={ask} />}
                    </div>
                )}
                {!current.length && !!active.length && (
                    <small>
                        Search hides {active.length} active {active.length === 1 ? 'transfer' : 'transfers'}.
                        Keep this tab open.
                    </small>
                )}
                {current.map((t) => (
                    <TaskRow key={t.key} t={t} volume={location(t.volume)} />
                ))}
                {!!waiting.length && (
                    <section className="mt-5">
                        <div className="between flex-wrap">
                            <h2>Waiting for the original file · {waiting.length}</h2>
                            {waiting.length > 1 && (
                                <Button
                                    tone="quiet"
                                    className="destructive"
                                    onClick={() =>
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
                                                        {waiting.length} {term ? 'matching ' : ''}uploads
                                                    </b>
                                                    ? This can interrupt uploads in other tabs or devices.
                                                    Completed files will be kept.
                                                </>
                                            ),
                                        })
                                    }
                                >
                                    <X /> Cancel waiting uploads
                                </Button>
                            )}
                        </div>
                        <small>
                            Choose the original file to resume. Lunaris checks it again and skips saved
                            chunks.
                        </small>
                        {waiting.some((h) => h.received && rights(h.vid) & 2) && (
                            <small>Partial downloads contain only the verified beginning of the file.</small>
                        )}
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
                {!!downloads.length && <h2 className="mt-6">Completed downloads</h2>}
                {downloads.map((t) => (
                    <TaskRow key={t.key} t={t} volume={location(t.volume)} />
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
