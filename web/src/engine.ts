import {
    api,
    ApiError,
    base,
    download,
    join,
    message,
    request,
    type TransferPreferences,
    type UploadConcurrency,
    type Item,
} from './api';
import {
    cancellationKeys,
    clearCancellation,
    readCancellation,
    saveCancellation,
} from './cancellationStorage';
import { retries, withDeadline, fileDeadline, LocalSaveError } from './transferRetry';
import { TransferSlots, waitForTransfer } from './transferSlots';

export type History = {
    version: number;
    id: string;
    vid: string;
    path: string;
    target: string;
    size: number;
    mtime: number;
    chunk: number;
    received: number;
    state: string;
    ttl: number;
    finished: number;
    created: number;
};
type Status = {
    version?: number;
    id: string;
    state: string;
    missing: number[];
    target: string;
    skipped?: boolean;
    identical?: boolean;
};
type Handle = { name: string; createWritable: () => Promise<FileSystemWritableFileStream> };
export type ArchiveFormat = 'zip' | 'tar' | 'tar.gz' | 'tar.xz';
export type Task = {
    key: number;
    path: string;
    volume: string;
    size: number;
    file?: File;
    id?: string;
    version?: number;
    start?: string;
    registering?: AbortController;
    save?: Handle;
    source?: string;
    archive?: string[];
    format?: ArchiveFormat;
    localName?: string;
    state: string;
    progress: number;
    chunk?: number;
    uploaded?: number;
    sent?: number;
    skipped?: 'identical' | 'newer';
    resumed?: boolean;
    needsSource?: boolean;
    missingUpload?: boolean;
    speed: number;
    error?: string;
    failedStep?: 'File check' | 'Upload setup' | 'Upload' | 'Verification' | 'Download' | 'Local save';
    retrying?: string;
    controller?: AbortController;
    settled?: Promise<void>;
    output?: FileSystemWritableFileStream;
    etag?: string;
    review?: string;
    policy: string;
    ttl: number;
};
export function downloadSource(t: Task, volume: string) {
    return t.archive && t.archive.length > 1 ? `${volume} · ${t.archive.length} items` : join(volume, t.path);
}
export function canPause(t: Task) {
    return !['Completed', 'Paused', 'Failed'].includes(t.state);
}
export function canRetry(t: Task) {
    return t.state === 'Failed' && !t.needsSource && !t.missingUpload;
}

const MiB = 1024 * 1024;
export function uploadChunk(size: number) {
    return Math.min(32, Math.max(2, Math.ceil(size / (4096 * MiB)))) * MiB;
}
export function hexBytes(bytes: Uint8Array): string {
    if ('toHex' in bytes && typeof bytes.toHex === 'function') return bytes.toHex();
    return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function hash(buffer: ArrayBuffer) {
    const bytes = crypto.subtle
        ? new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
        : (await import('@noble/hashes/sha2.js')).sha256(new Uint8Array(buffer));
    return hexBytes(bytes);
}

export const digest = (s: string) => hash(new TextEncoder().encode(s).buffer);

// Uploads and file searches use the same ordered chunk hashes.
// Progress includes every missing offset, even when sending one copy of a
// repeated chunk. A previously acknowledged copy can also supply it.
export function uploadParts(file: File, chunk: number) {
    const part = (n: number) => file.slice(n * chunk, (n + 1) * chunk);
    const length = (n: number) =>
        Number.isSafeInteger(n) && n >= 0
            ? Math.max(0, Math.min(chunk, file.size - n * chunk))
            : part(n).size;
    return {
        part,
        async hashes(signal: AbortSignal, progress: (size: number, end: number) => void) {
            const hashes: string[] = [];
            for (let n = 0; n * chunk < file.size; n++) {
                signal.throwIfAborted();
                const blob = part(n);
                hashes.push(await hash(await blob.arrayBuffer()));
                progress(blob.size, n * chunk + blob.size);
            }
            return hashes;
        },
        received: (missing: number[]) => file.size - missing.reduce((sum, n) => sum + length(n), 0),
        unique(missing: number[], hashes: string[]) {
            if (!missing.length) return missing;
            const seen = new Set<string>();
            const key = (n: number) => (length(n) === chunk ? hashes[n] : hashes[n] + '/' + length(n));
            if (missing.length < hashes.length) {
                const absent = new Set(missing);
                for (let n = 0; n < hashes.length; n++) if (!absent.has(n)) seen.add(key(n));
            }
            return missing.filter((n) => {
                const value = key(n);
                if (seen.has(value)) return false;
                seen.add(value);
                return true;
            });
        },
    };
}

type ChunkStatus = Pick<Status, 'id' | 'state'> & { confirmed: boolean; writing: boolean; version: number };

// A lost PUT reply can occupy a worker indefinitely. Check only delayed
// chunks and let a slow writer finish, including the server's disk sync.
export async function putChunk(
    id: string,
    n: number,
    blob: Blob,
    signal: AbortSignal,
    guest?: { url: string; query: string; headers: HeadersInit },
) {
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort);
    const path = (guest?.url ?? '/uploads') + '/' + id;
    const part = path + '/' + n + (guest?.query ?? '');
    const checkPath = guest ? part : path + '?chunk=' + n;
    const interval = 20_000;
    let timer = 0;
    const probe = new Promise<number>((resolve, reject) => {
        let missing = false;
        let failures = 0;
        async function checkChunk() {
            const check = new AbortController();
            const stop = () => check.abort();
            controller.signal.addEventListener('abort', stop);
            const deadline = window.setTimeout(stop, interval);
            try {
                const status = await api<ChunkStatus>(
                    checkPath,
                    undefined,
                    'GET',
                    check.signal,
                    guest?.headers,
                );
                failures = 0;
                if (status.id === id && status.confirmed === true) return resolve(status.version);
                if (status.state === 'abandoned') return reject(new ApiError('Upload cancelled', 409));
                const idle =
                    status.id === id &&
                    status.state === 'active' &&
                    status.confirmed === false &&
                    status.writing === false;
                // Allow a request still waiting for a browser connection to start.
                if (idle && missing) return reject(new Error('Upload stalled before reaching the server'));
                missing = idle;
            } catch (e) {
                if (e instanceof ApiError && [401, 403, 404, 409, 410].includes(e.status)) return reject(e);
                // Tolerate transient probe failures. If both the PUT and
                // repeated checks go silent, use the bounded retry loop.
                if (++failures >= 3) return reject(new Error('Upload and status checks stopped responding'));
                missing = false;
            } finally {
                clearTimeout(deadline);
                controller.signal.removeEventListener('abort', stop);
            }
            if (!controller.signal.aborted) timer = window.setTimeout(checkChunk, interval);
        }
        timer = window.setTimeout(checkChunk, interval);
    });
    const send = async () => {
        const response = await request(part, blob, 'PUT', controller.signal, guest?.headers);
        if ((await response.json()) !== true) throw new Error('Server did not confirm chunk');
        return Number(response.headers.get('X-Lunaris-Upload-Version'));
    };
    try {
        return await Promise.race([send(), probe]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        abort();
    }
}

export type Upload = {
    file: File;
    path: string;
    saved?: Pick<History, 'id' | 'received' | 'chunk' | 'version'>;
    policy?: string;
    ttl?: number;
    review?: string;
};

type Cancellation = { ids: string[]; starts: string[]; versions: Record<string, number>; expires?: number };

function uploadDestination(t: Task | History) {
    return ('volume' in t ? t.volume : t.vid) + '\0' + t.path;
}

// Keep a connection available for status checks, finish and cancellation
// when PUTs share an HTTP/1 connection pool. Multiplexed connections can
// use the full configured file and chunk concurrency.
function uploadSlots() {
    const navigation = performance.getEntriesByType('navigation')[0] as
        PerformanceNavigationTiming | undefined;
    return navigation?.nextHopProtocol === 'h2' || navigation?.nextHopProtocol === 'h3' ? Infinity : 5;
}

class Engine {
    private cancellationKey = '';
    tasks: Task[] = [];
    private settings = { parallel: 4, chunks: 3, hashing: 2, ahead: 2, verifying: 2, policy: 'skip', ttl: 0 };
    idle = (_failed: boolean) => {};
    update = () => {};
    changed = () => {};
    completed = (_task: Task) => {};
    uploadFailed = (_name: string, _reason: string, _key: number) => {};
    private sequence = 0;
    private transfers = new TransferSlots(
        () => this.settings,
        () => this.pump(false),
    );
    // In queue order. A file is either hashing or has a wake-up callback
    // and its finished manifest in run(). Neither takes a transfer slot.
    private preparing = new Map<Task, (() => void) | undefined>();
    // A paused or failed attempt releases its slot but still owns its server
    // job. Defer duplicates before hashing so they can't fill the ready queue.
    private destinations = new Map<string, { owner: Task; waiting: boolean }>();
    private cancelling = new Set<string>();
    private uploadRetries = 6;
    private slots = uploadSlots();
    private waiting = new Set<() => void>();
    private async sendChunk(id: string, n: number, blob: Blob, signal: AbortSignal) {
        signal.throwIfAborted();
        if (this.slots > 0) this.slots--;
        else {
            await new Promise<void>((resolve, reject) => {
                const start = () => {
                    this.waiting.delete(start);
                    signal.removeEventListener('abort', cancel);
                    resolve();
                };
                const cancel = () => {
                    this.waiting.delete(start);
                    reject(signal.reason);
                };
                this.waiting.add(start);
                signal.addEventListener('abort', cancel, { once: true });
            });
        }
        try {
            return await putChunk(id, n, blob, signal);
        } finally {
            const next = this.waiting.values().next().value;
            if (next) next();
            else this.slots++;
        }
    }
    // Skip the already dispatched prefix. Filtering tasks or resuming a
    // paused task can put queued work before this cursor.
    private nextQueued = 0;
    private retain(keep: (task: Task) => boolean) {
        this.tasks = this.tasks.filter(keep);
        for (const [path, { owner }] of this.destinations) {
            if (!keep(owner)) this.destinations.delete(path);
        }
        this.nextQueued = 0;
    }
    private tick = 0;
    private pendingUpdate?: number;
    private tasksChanged = false;
    private meters = new Set<() => void>();
    onProgress(refresh: () => void) {
        this.meters.add(refresh);
        return () => {
            this.meters.delete(refresh);
        };
    }
    private notify(force = false) {
        this.tasksChanged = true;
        this.publish(force);
    }
    // Share one throttle. A later byte count must never displace a queued state change.
    private publish(force = false) {
        const delay = 100 - (Date.now() - this.tick);
        if (force || delay <= 0) {
            window.clearTimeout(this.pendingUpdate);
            this.pendingUpdate = undefined;
            this.tick = Date.now();
            if (this.tasksChanged) {
                this.tasksChanged = false;
                this.update();
            } else {
                for (const refresh of this.meters) refresh();
            }
        } else {
            // Publish the last confirmed chunk even if the next request stalls.
            this.pendingUpdate ??= window.setTimeout(() => this.publish(true), delay);
        }
    }
    uploadStatus() {
        let total = 0,
            uploaded = 0;
        const states = new Set<string>();
        for (const task of this.tasks) {
            if (task.source) continue;
            states.add(task.state);
            total += task.size;
            // Local source checks never count towards uploaded bytes.
            uploaded += task.state === 'Completed' ? task.size : (task.uploaded ?? 0);
        }
        if (states.has('Uploading')) {
            const percent = total ? Math.min(99, Math.floor((100 * uploaded) / total)) : 0;
            return '↑ ' + percent + '%';
        }
        if (states.has('Hashing')) return 'Hashing';
        if (states.has('Verifying')) return 'Verifying';
        if (states.has('Starting')) return 'Starting upload';
        if (states.has('Queued') || states.has('Ready')) return 'Upload queued';
        if (states.has('Failed')) return 'Upload failed';
        if (states.has('Paused')) return 'Upload paused';
        if (states.has('Waiting')) return 'Upload queued';
        return '';
    }
    configure(next: TransferPreferences, uploadRetries: number, limits: UploadConcurrency) {
        this.uploadRetries = uploadRetries;
        const before = this.settings;
        this.settings = {
            ...next,
            hashing: limits.Hashing,
            ahead: limits.RegisterAhead,
            verifying: limits.Verifying,
        };
        if (
            this.settings.parallel > before.parallel ||
            this.settings.hashing > before.hashing ||
            this.settings.ahead > before.ahead ||
            this.settings.verifying > before.verifying
        )
            this.transfers.dispatch();
    }
    add(volume: string, uploads: Upload[]) {
        if (!uploads.length) return;
        this.retain((t) => t.state !== 'Completed' || !!t.source);
        for (const { file, path, saved, policy, ttl, review } of uploads) {
            this.tasks.push({
                key: ++this.sequence,
                file,
                volume,
                path,
                id: saved?.id,
                version: saved?.version,
                uploaded: saved?.received ?? 0,
                // A saved upload may use boundaries from another client.
                chunk: saved?.chunk ?? uploadChunk(file.size),
                size: file.size,
                state: 'Queued',
                progress: 0,
                speed: 0,
                review,
                policy: policy ?? (this.settings.policy === 'ask' ? 'rename' : this.settings.policy),
                ttl: ttl ?? this.settings.ttl,
            });
        }
        this.pump();
    }
    async save(
        volume: string,
        items: Item[],
        archiveName = 'Archive.zip',
        format: 'auto' | ArchiveFormat = 'auto',
    ) {
        const archive = format !== 'auto' ? format : items.length > 1 || items[0].Dir ? 'zip' : undefined;
        const name = archive ? archiveName.replace(/\.zip$/i, '') + '.' + archive : items[0].Name;
        const source = archive ? '/archive' : '/files/' + items[0].ID;
        const picker = (
            window as Window & { showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<Handle> }
        ).showSaveFilePicker;
        if (!picker) {
            if (!archive) {
                download(base + source, name);
                return;
            }
            const { id } = await api<{ id: string }>('/archives', {
                volume,
                paths: items.map((x) => x.Path),
                format: archive,
            });
            download(base + '/archives/' + id, name);
            return;
        }
        const save = await picker({ suggestedName: name });
        this.tasks.push({
            key: ++this.sequence,
            volume,
            save,
            source,
            archive: archive ? items.map((x) => x.Path) : undefined,
            format: archive,
            path: items[0].Path,
            localName: save.name || name,
            size: archive ? 0 : items[0].Size,
            state: 'Queued',
            progress: 0,
            speed: 0,
            policy: '',
            ttl: 0,
        });
        this.pump();
        return true;
    }
    pause(tasks: Task[]) {
        for (const t of tasks) {
            if (!canPause(t)) continue;
            t.state = 'Paused';
            t.retrying = undefined;
            t.controller?.abort();
        }
        this.notify(true);
    }
    chooseSource(t: Task, file: File) {
        if (file.size !== t.size) {
            t.error = 'The size differs. Choose the original file.';
            this.notify(true);
            return;
        }
        t.file = file;
        t.needsSource = false;
        this.resume([t]);
    }
    resume(tasks: Task[]) {
        for (const t of tasks) {
            if (t.state !== 'Paused' && !canRetry(t)) continue;
            this.nextQueued = 0;
            t.state = 'Queued';
            t.error = undefined;
            t.failedStep = undefined;
        }
        this.pump();
    }
    dismiss(t: Task) {
        if (t.state !== 'Completed' && !t.needsSource && !t.missingUpload) return;
        this.retain((x) => x !== t);
        this.pump();
    }
    // Recover only this account's explicit selections. Never infer an
    // intention to cancel from the list of unfinished uploads.
    async recoverCancellation(uid: string) {
        this.cancellationKey = 'lunaris-cancel:' + uid + ':';
        let failed = false;
        for (const key of cancellationKeys(this.cancellationKey)) {
            const raw = readCancellation(key);
            if (!raw) continue;
            let saved: Cancellation;
            try {
                saved = JSON.parse(raw);
                if (
                    (saved.expires !== undefined && !(saved.expires > Date.now())) ||
                    ![saved.ids, saved.starts].every(
                        (a) => Array.isArray(a) && a.every((id) => typeof id === 'string'),
                    )
                ) {
                    clearCancellation(key, raw);
                    continue;
                }
            } catch {
                clearCancellation(key, raw);
                continue;
            }
            const errors = await this.cancelUploads(saved, { key, raw });
            this.changed();
            failed ||= errors.size > 0;
        }
        if (failed) throw new Error('Could not finish cancelling uploads. Check Unfinished uploads.');
    }
    private async cancelUploads(selection: Cancellation, saved?: { key: string; raw: string }) {
        const errors = new Map<string, string>();
        const { ids, starts, versions } = selection;
        if (!ids.length && !starts.length) return errors;
        const key = saved?.key ?? this.cancellationKey + hexBytes(crypto.getRandomValues(new Uint8Array(12)));
        const snapshot = saved?.raw ?? JSON.stringify(selection);
        if (!saved) saveCancellation(key, snapshot);

        // Sending one batch at a time keeps large selections within the
        // browser's shared keepalive limit. Replays include a version per ID.
        const limit = saved ? 450 : 1000;
        const leaving = new AbortController();
        const stop = (event: PageTransitionEvent) => {
            if (!event.persisted) leaving.abort();
        };
        window.addEventListener('pagehide', stop);
        let unconfirmed = false;
        try {
            while (!leaving.signal.aborted && (ids.length || starts.length)) {
                const registering = starts.splice(0, limit);
                const batch = { starts: registering, ids: ids.splice(0, limit - registering.length) };
                const keys = [...batch.ids, ...batch.starts];
                const body = saved
                    ? {
                          ...batch,
                          versions: Object.fromEntries(batch.ids.map((id) => [id, versions?.[id] ?? 0])),
                      }
                    : batch;
                try {
                    const { failed } = await retries(leaving.signal, 2).run(() =>
                        api<{ failed: Record<string, string> }>('/uploads/cancel', body),
                    );
                    for (const id of keys) if (failed[id]) errors.set(id, failed[id]);
                } catch (e) {
                    // No acknowledgement means the next visit should retry.
                    // A definite rejection needs a new user confirmation.
                    if (!(e instanceof ApiError) || e.status >= 500 || [401, 408, 429].includes(e.status))
                        unconfirmed = true;
                    for (const id of keys) errors.set(id, message(e));
                }
            }
        } finally {
            window.removeEventListener('pagehide', stop);
        }
        if (!unconfirmed && !leaving.signal.aborted) clearCancellation(key, snapshot);
        return errors;
    }
    async cancel(targets: (Task | History)[]) {
        // Stop the whole selection before freeing any slots for queued jobs.
        const live = new Set(this.tasks);
        const tasks = targets.filter((t): t is Task => 'key' in t && live.has(t) && t.state !== 'Completed');
        this.pause(tasks);
        const ids = new Set<string>();
        const starts = new Set<string>();
        for (const t of targets) {
            if (!('key' in t) && t.state !== 'done') ids.add(t.id);
        }
        const requested = new Map<Task, string>();
        for (const t of tasks) {
            requested.set(t, t.id || t.start || '');
            if (t.id) ids.add(t.id);
            else if (t.start) starts.add(t.start);
            t.registering?.abort();
        }
        // Aborting releases the local slot before the server sees the
        // cancellation. A new start for that path could resume the doomed ID.
        const paths = targets.filter((t) => t.id || ('key' in t && t.start)).map(uploadDestination);
        for (const path of paths) this.cancelling.add(path);
        // Save and submit before awaiting local downloads or in-flight requests.
        const pending = this.cancelUploads({
            ids: [...ids],
            starts: [...starts],
            versions: Object.fromEntries(
                targets.filter((t) => t.id && ids.has(t.id)).map((t) => [t.id!, t.version ?? 0]),
            ),
        });
        await Promise.all(tasks.map((t) => t.settled));
        for (const t of tasks) {
            if (t.output) await t.output.abort().catch(() => {});
        }
        const errors = await pending;
        for (const path of paths) this.cancelling.delete(path);
        const removed = new Set(tasks.filter((t) => !errors.has(requested.get(t)!)));
        this.retain((t) => !removed.has(t));
        this.changed();
        this.pump();
        if (errors.size) {
            const reason = errors.values().next().value;
            throw new Error(
                targets.length === 1
                    ? reason
                    : `Could not cancel ${errors.size} of ${targets.length}. ${reason}`,
            );
        }
    }
    private pump(immediate = true) {
        const { parallel } = this.settings;
        let hashing = 0,
            chunks = 0;
        for (const [t, ready] of this.preparing) {
            const destination = uploadDestination(t);
            if (
                ready &&
                !this.cancelling.has(destination) &&
                this.transfers.admit(t.controller!.signal, destination)
            ) {
                this.preparing.delete(t);
                t.state = 'Starting';
                ready();
                continue;
            }
            if (!ready) hashing++;
            chunks += Math.ceil(t.size / t.chunk!);
        }
        while (this.nextQueued < this.tasks.length) {
            const t = this.tasks[this.nextQueued];
            if ((t.state !== 'Queued' && t.state !== 'Waiting') || t.controller) {
                this.nextQueued++;
                continue;
            }
            // run() can change t.path to the final, renamed destination.
            const destination = uploadDestination(t);
            const controller = new AbortController();
            if (t.source) {
                if (!this.transfers.admit(controller.signal)) break;
            } else {
                const claim = this.destinations.get(destination);
                if (claim && claim.owner !== t) {
                    claim.waiting = true;
                    t.state = 'Waiting';
                    this.nextQueued++;
                    continue;
                }
                t.state = 'Queued';
                // Bound simultaneous reads separately from sending. Buffer one batch
                // (at least four small files), or 1 MiB of hex hashes. A
                // larger manifest can still proceed on its own.
                if (hashing >= this.settings.hashing || this.preparing.size >= Math.max(4, parallel)) break;
                chunks += Math.ceil(t.size / t.chunk!);
                if (this.preparing.size && chunks > MiB / 64) break;
                hashing++;
                if (!claim) this.destinations.set(destination, { owner: t, waiting: false });
                this.preparing.set(t, undefined);
            }
            this.nextQueued++;
            t.controller = controller;
            t.settled = this.run(t, controller).finally(() => {
                this.preparing.delete(t);
                t.controller = undefined;
                t.registering = undefined;
                t.settled = undefined;
                // Resume may have raced with this attempt's abort.
                if (t.state === 'Queued') this.nextQueued = 0;
                if (!t.source && (t.state === 'Completed' || (!t.id && !t.start))) {
                    if (this.destinations.get(destination)?.waiting) this.nextQueued = 0;
                    this.destinations.delete(destination);
                }
                this.transfers.release(controller.signal);
                if (!t.source) this.changed();
                if (
                    !this.transfers.busy &&
                    !this.preparing.size &&
                    this.tasks.every((x) => x.state === 'Completed' || x.state === 'Failed')
                ) {
                    this.idle(this.tasks.some((x) => x.state === 'Failed'));
                }
            });
        }
        this.notify(immediate || (!this.transfers.busy && !this.preparing.size));
    }
    private async run(t: Task, c: AbortController) {
        const signal = c.signal;
        let last = performance.now(),
            sent = 0;
        t.speed = 0;
        let step: Task['failedStep'] = 'File check';
        const report = (text: string) => {
            t.retrying = text;
            t.speed = 0;
            this.notify();
        };
        const meter = (n: number) => {
            if (t.file) signal.throwIfAborted();
            t.progress += n;
            if (t.state === 'Uploading') t.uploaded = t.progress;
            sent += n;
            const ms = performance.now() - last;
            if (ms > 300) {
                t.speed = (sent * 1000) / ms;
                sent = 0;
                last = performance.now();
            }
            this.publish();
        };
        try {
            if (t.save) {
                t.state = 'Downloading';
                step = 'Local save';
                const output = (t.output ??= await t.save.createWritable());
                step = 'Download';
                // A failed writable cannot be resumed. A manual retry opens
                // a new stream, while network retries keep the saved prefix.
                const failedWrite = async (error: unknown): Promise<never> => {
                    t.output = undefined;
                    t.progress = 0;
                    t.etag = undefined;
                    await output.abort().catch(() => {});
                    throw new LocalSaveError(message(error));
                };
                const reset = async () => {
                    await output.truncate(0).catch(failedWrite);
                    await output.seek(0).catch(failedWrite);
                    t.progress = 0;
                };
                await retries(signal, 6, 'download', report).run(() =>
                    withDeadline(signal, 60_000, async (attempt, progress) => {
                        if (t.archive) await reset();
                        // A prefix is resumable only against the same representation.
                        const offset = t.progress && t.progress < t.size && t.etag ? t.progress : 0;
                        const res = await request(
                            t.source!,
                            t.archive ? { volume: t.volume, paths: t.archive, format: t.format } : undefined,
                            undefined,
                            attempt,
                            offset ? { Range: 'bytes=' + offset + '-', 'If-Range': t.etag! } : {},
                        ).catch((error) => {
                            // A shorter replacement can invalidate the entire prefix.
                            if (offset && error instanceof ApiError && error.status === 416) {
                                t.etag = undefined;
                                throw new Error('Download range no longer available');
                            }
                            throw error;
                        });
                        progress();
                        const tag = res.headers.get('ETag');
                        const range = res.headers.get('Content-Range');
                        const length = res.headers.get('Content-Length');
                        const encoded = res.headers.has('Content-Encoding');
                        const validLength =
                            length === null || (/^\d+$/.test(length) && Number.isSafeInteger(Number(length)));
                        const valid =
                            validLength &&
                            (res.status === 206
                                ? offset > 0 &&
                                  !encoded &&
                                  t.etag === tag &&
                                  range === `bytes ${offset}-${t.size - 1}/${t.size}` &&
                                  (length === null || Number(length) === t.size - offset)
                                : res.status === 200 && range === null);
                        if (!valid || !res.body) {
                            t.etag = undefined;
                            await res.body?.cancel().catch(() => {});
                            throw new Error('Invalid download response');
                        }
                        const reader = res.body.getReader();
                        try {
                            if (t.progress && res.status === 200) await reset();
                            t.etag = !encoded && tag && /^"[^"\s]*"$/.test(tag) ? tag : undefined;
                            if (!t.archive && length !== null && !encoded)
                                t.size = t.progress + Number(length);
                            for (;;) {
                                const { value, done } = await reader.read();
                                attempt.throwIfAborted();
                                if (done) break;
                                if (!t.archive && value.length > t.size - t.progress) {
                                    t.etag = undefined;
                                    throw new Error('Download exceeded the expected size');
                                }
                                progress();
                                t.retrying = undefined;
                                await output.write(value).catch(failedWrite);
                                progress();
                                meter(value.length);
                            }
                        } finally {
                            await reader.cancel().catch(() => {});
                        }
                        if (!t.archive && t.size !== t.progress) throw new Error('Incomplete download');
                    }),
                );
                signal.throwIfAborted();
                await output.close().catch(failedWrite);
                t.output = undefined;
                if (t.archive) t.size = t.progress;
            } else {
                t.state = 'Hashing';
                t.progress = 0;
                const file = t.file!;
                const limit = this.uploadRetries;
                const fileRetry = retries(signal, limit, 'file', report);
                const timeout = fileDeadline(file.size);
                const chunk = t.chunk!;
                const parts = uploadParts(file, chunk);
                // Keep a saved job alive while hashing and a registered job
                // alive while it waits for a long transfer to finish.
                const touch = async () => {
                    const result = await withDeadline(signal, 20_000, (attempt) =>
                        api<{ version: number }>('/uploads/' + t.id + '/touch', {}, 'POST', attempt),
                    );
                    t.version = Math.max(t.version ?? 0, result.version);
                };
                const renew = () => window.setInterval(() => void touch().catch(() => {}), 5 * 60_000);
                if (t.id) await touch().catch(() => signal.throwIfAborted());
                const renewal = t.id ? renew() : undefined;
                let hashes: string[];
                try {
                    hashes = await parts.hashes(signal, meter);
                    await waitForTransfer(signal, (start) => {
                        t.state = 'Queued';
                        t.speed = 0;
                        this.preparing.set(t, start);
                        this.pump(false);
                    });
                } finally {
                    window.clearInterval(renewal);
                }
                step = 'Upload setup';
                const manifest = {
                    volume: t.volume,
                    path: t.path,
                    size: file.size,
                    mtime: file.lastModified,
                    policy: t.policy,
                    review: t.review,
                    ttl: t.ttl,
                    chunk,
                    hashes,
                };
                // Pause lets creation return its ID. Cancellation can also
                // address a registration whose response has not arrived.
                signal.throwIfAborted();
                if (!t.id) {
                    t.start ??= hexBytes(crypto.getRandomValues(new Uint8Array(24)));
                    t.registering = new AbortController();
                }
                let status = await fileRetry.run(() =>
                    withDeadline(t.registering?.signal ?? signal, timeout, (attempt) =>
                        api<Status>(
                            '/uploads' + (t.id ? '?resume=' + t.id : ''),
                            manifest,
                            'POST',
                            attempt,
                            t.start ? { 'X-Lunaris-Start': t.start } : undefined,
                        ),
                    ),
                );
                t.retrying = undefined;
                if (!t.id && !status.skipped) this.changed();
                if (status.skipped) t.skipped = status.identical ? 'identical' : 'newer';
                if (
                    status.state === 'active' &&
                    (t.id || (status.missing.length > 0 && status.missing.length < hashes.length))
                )
                    t.resumed = true;
                t.id = status.id;
                t.version = status.version;
                t.start = undefined;
                t.registering = undefined;
                signal.throwIfAborted();
                const attempts = new Uint8Array(hashes.length);
                for (let attempt = 0; status.state !== 'done'; attempt++) {
                    signal.throwIfAborted();
                    t.uploaded = t.progress = parts.received(status.missing);
                    if (!attempt) {
                        const waiting = this.transfers.registered(signal);
                        if (waiting) {
                            t.state = 'Ready';
                            this.notify();
                            const timer = renew();
                            try {
                                await waiting;
                            } finally {
                                window.clearInterval(timer);
                            }
                        }
                    } else {
                        t.state = 'Queued';
                        await this.transfers.repair(
                            signal,
                            fileRetry.wait(new Error('File verification failed')),
                        );
                    }
                    signal.throwIfAborted();
                    t.retrying = undefined;
                    // A bad source may prevent the server from materializing
                    // repeated chunks. Send every missing offset on the final repair.
                    const missing =
                        attempt && fileRetry.exhausted
                            ? status.missing
                            : parts.unique(status.missing, hashes);
                    step = 'Upload';
                    t.state = 'Uploading';
                    t.speed = 0;
                    sent = 0;
                    last = performance.now();
                    this.notify();
                    let next = 0;
                    const worker = async () => {
                        while (next < missing.length) {
                            const n = missing[next++],
                                blob = parts.part(n);
                            let notice: string | undefined;
                            const version = await retries(signal, limit, { index: n, attempts }, (text) => {
                                notice = text;
                                report(text);
                            }).run(() => this.sendChunk(t.id!, n, blob, signal));
                            if (notice && t.retrying === notice) t.retrying = undefined;
                            signal.throwIfAborted();
                            t.version = Math.max(t.version ?? 0, version);
                            t.sent = (t.sent ?? 0) + blob.size;
                            meter(blob.size);
                        }
                    };
                    await Promise.all(
                        Array.from({ length: Math.min(this.settings.chunks, missing.length) }, worker),
                    );
                    signal.throwIfAborted();
                    step = 'Verification';
                    t.state = 'Queued';
                    await this.transfers.move(signal, 'verify');
                    signal.throwIfAborted();
                    t.state = 'Verifying';
                    this.notify();
                    status = await fileRetry.run(() =>
                        withDeadline(signal, timeout, (attempt) =>
                            api<Status>('/uploads/' + t.id + '/finish', {}, 'POST', attempt),
                        ),
                    );
                    if (status.version) t.version = status.version;
                }
                t.path = status.target;
                t.uploaded = t.size;
            }
            t.progress = t.size;
            t.retrying = undefined;
            t.state = 'Completed';
            t.file = undefined;
            t.save = undefined;
            this.completed(t);
        } catch (e) {
            if (!signal.aborted) {
                c.abort();
                t.retrying = undefined;
                t.failedStep = e instanceof LocalSaveError ? 'Local save' : step;
                t.state = 'Failed';
                t.error = message(e) || 'Operation failed';
                if (t.file && e instanceof ApiError && e.status === 409) {
                    if (t.id && t.error === 'Choose the same file to resume this upload') {
                        t.needsSource = true;
                        t.error = 'Could not match this file. Choose the original file.';
                    } else if (t.error === 'Saved upload no longer available') {
                        t.id = t.start = undefined;
                        t.uploaded = t.progress = 0;
                        t.missingUpload = true;
                        t.error = 'Saved upload unavailable. Select the file again to start over.';
                    }
                }
                if (t.file && !t.needsSource) this.uploadFailed(t.file.name, t.error, t.key);
            }
        }
    }
}
export const engine = new Engine();
export async function dropEntries(entries: FileSystemEntry[], dest: string) {
    const files: { file: File; path: string }[] = [];
    const dirs: string[] = [];
    async function walk(entry: FileSystemEntry, dir: string) {
        const path = join(dir, entry.name);
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) =>
                (entry as FileSystemFileEntry).file(resolve, reject),
            );
            files.push({ file, path });
        } else {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            let empty = true;
            for (;;) {
                const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
                    reader.readEntries(resolve, reject),
                );
                if (!batch.length) break;
                empty = false;
                for (const child of batch) await walk(child, path);
            }
            if (empty) dirs.push(path);
        }
    }
    for (const e of entries) await walk(e, dest);
    return { files, dirs };
}
