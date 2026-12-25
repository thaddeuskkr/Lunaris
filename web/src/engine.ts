import {
    api,
    ApiError,
    base,
    download,
    join,
    message,
    request,
    type TransferPreferences,
    type Item,
} from './api';

export type History = {
    id: string;
    vid: string;
    path: string;
    target: string;
    size: number;
    mtime: number;
    received: number;
    state: string;
    ttl: number;
    finished: number;
    created: number;
};
type Status = { id: string; state: string; missing: number[]; target: string };
type Handle = { name: string; createWritable: () => Promise<FileSystemWritableFileStream> };
export type Task = {
    key: number;
    path: string;
    volume: string;
    size: number;
    file?: File;
    id?: string;
    save?: Handle;
    source?: string;
    archive?: string[];
    localName?: string;
    state: string;
    progress: number;
    uploaded?: number;
    needsSource?: boolean;
    speed: number;
    error?: string;
    controller?: AbortController;
    settled?: Promise<void>;
    output?: FileSystemWritableFileStream;
    etag?: string;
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
    return t.state === 'Failed' && !t.needsSource;
}

const MiB = 1024 * 1024;
async function hash(buffer: ArrayBuffer) {
    const bytes = crypto.subtle
        ? new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
        : (await import('@noble/hashes/sha2.js')).sha256(new Uint8Array(buffer));
    return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
}
async function retry<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let i = 0; ; i++) {
        signal.throwIfAborted();
        try {
            return await fn();
        } catch (e) {
            if (
                signal.aborted ||
                i >= 6 ||
                (e instanceof ApiError && e.status < 500 && ![408, 422, 429].includes(e.status))
            )
                throw e;
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, Math.min(8000, 400 * 2 ** i));
                signal.addEventListener(
                    'abort',
                    () => {
                        clearTimeout(timer);
                        resolve();
                    },
                    { once: true },
                );
            });
        }
    }
}
export class Engine {
    tasks: Task[] = [];
    private settings: TransferPreferences = { parallel: 2, chunks: 3, policy: 'rename', ttl: 0 };
    update = () => {};
    changed = () => {};
    completed = (_task: Task) => {};
    uploadFailed = (_name: string, _reason: string, _key: number) => {};
    private sequence = 0;
    private running = 0;
    private tick = 0;
    private pendingUpdate?: number;
    private notify(force = false) {
        const delay = 100 - (Date.now() - this.tick);
        if (force || delay <= 0) {
            window.clearTimeout(this.pendingUpdate);
            this.pendingUpdate = undefined;
            this.tick = Date.now();
            this.update();
        } else {
            // Publish the last confirmed chunk even if the next request stalls.
            this.pendingUpdate ??= window.setTimeout(() => this.notify(true), delay);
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
        if (states.has('Queued')) return 'Upload queued';
        if (states.has('Failed')) return 'Upload failed';
        if (states.has('Paused')) return 'Upload paused';
        return '';
    }
    configure(next: TransferPreferences) {
        const before = this.settings.parallel;
        this.settings = next;
        if (next.parallel > before) this.pump();
    }
    add(file: File, volume: string, path: string, id?: string, uploaded = 0) {
        this.tasks = this.tasks.filter((t) => t.state !== 'Completed' || !!t.source);
        this.tasks.push({
            key: ++this.sequence,
            file,
            volume,
            path,
            id,
            uploaded,
            size: file.size,
            state: 'Queued',
            progress: 0,
            speed: 0,
            policy: this.settings.policy,
            ttl: this.settings.ttl,
        });
        this.pump();
    }
    async save(volume: string, items: Item[], archiveName = 'Archive.zip', format: 'auto' | 'zip' = 'auto') {
        const archive = format === 'zip' || items.length > 1 || items[0].Dir;
        const name = archive ? archiveName : items[0].Name;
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
            t.state = 'Queued';
            t.error = undefined;
        }
        this.pump();
    }
    dismiss(t: Task) {
        if (t.state !== 'Completed' && !t.needsSource) return;
        this.tasks = this.tasks.filter((x) => x !== t);
        this.notify(true);
    }
    async cancel(targets: (Task | History)[]) {
        // Stop the whole selection before freeing any slots for queued jobs.
        const live = new Set(this.tasks);
        const tasks = targets.filter((t): t is Task => 'key' in t && live.has(t) && t.state !== 'Completed');
        this.pause(tasks);
        await Promise.all(tasks.map((t) => t.settled));

        const ids = new Set<string>();
        for (const t of targets) {
            if (!('key' in t) && t.state !== 'done') ids.add(t.id);
        }
        for (const t of tasks) {
            if (t.state === 'Completed') continue;
            if (t.output) await t.output.abort().catch(() => {});
            if (t.id) ids.add(t.id);
        }

        // Bound concurrent requests even when cancelling a large folder.
        const pending = Array.from(ids);
        const errors = new Map<string, string>();
        const worker = async () => {
            while (pending.length) {
                const id = pending.pop()!;
                try {
                    await api('/uploads/' + id + '?cancel', undefined, 'DELETE');
                } catch (e) {
                    if (e instanceof ApiError && e.status === 404) continue;
                    // A completed upload must never be retried as an undo.
                    const status = await api<Status>('/uploads/' + id).catch(() => undefined);
                    if (status?.state !== 'done') errors.set(id, message(e));
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, ids.size) }, worker));
        const removed = new Set(tasks.filter((t) => !t.id || !errors.has(t.id)));
        this.tasks = this.tasks.filter((t) => !removed.has(t));
        this.changed();
        this.notify(true);
        if (errors.size) {
            const reason = errors.values().next().value;
            throw new Error(
                targets.length === 1
                    ? reason
                    : `Could not cancel ${errors.size} of ${targets.length}. ${reason}`,
            );
        }
    }
    pump() {
        while (this.running < this.settings.parallel) {
            const t = this.tasks.find((t) => t.state === 'Queued' && !t.controller);
            if (!t) break;
            this.running++;
            t.settled = this.run(t).finally(() => {
                this.running--;
                t.controller = undefined;
                t.settled = undefined;
                this.pump();
                this.changed();
            });
        }
        this.notify(true);
    }
    private async run(t: Task) {
        const c = (t.controller = new AbortController());
        const signal = c.signal;
        let last = performance.now(),
            sent = 0;
        t.speed = 0;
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
            this.notify();
        };
        try {
            if (t.save) {
                t.state = 'Downloading';
                t.output ??= await t.save.createWritable();
                await retry(async () => {
                    if (t.archive) {
                        await t.output!.truncate(0);
                        await t.output!.seek(0);
                        t.progress = 0;
                    }
                    const res = await request(
                        t.source!,
                        t.archive ? { volume: t.volume, paths: t.archive } : undefined,
                        undefined,
                        signal,
                        t.progress ? { Range: 'bytes=' + t.progress + '-', 'If-Range': t.etag! } : {},
                    );
                    if (t.progress && res.status !== 206) {
                        await t.output!.truncate(0);
                        await t.output!.seek(0);
                        t.progress = 0;
                    }
                    t.etag = res.headers.get('ETag') || undefined;
                    if (!t.archive) t.size = t.progress + Number(res.headers.get('Content-Length'));
                    const reader = res.body!.getReader();
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        await t.output!.write(value);
                        meter(value.length);
                    }
                    if (!t.archive && t.size !== t.progress) throw new Error('Incomplete download');
                }, signal);
                await t.output.close();
                t.output = undefined;
                if (t.archive) t.size = t.progress;
            } else {
                t.state = 'Hashing';
                t.progress = 0;
                const file = t.file!;
                const chunk = Math.min(32, Math.max(2, Math.ceil(file.size / (4096 * MiB)))) * MiB;
                const hashes: string[] = [];
                const part = (n: number) => file.slice(n * chunk, (n + 1) * chunk);
                for (let n = 0; n * chunk < file.size; n++) {
                    signal.throwIfAborted();
                    const blob = part(n);
                    hashes.push(await hash(await blob.arrayBuffer()));
                    meter(blob.size);
                }
                const manifest = {
                    volume: t.volume,
                    path: t.path,
                    size: file.size,
                    mtime: file.lastModified,
                    policy: t.policy,
                    ttl: t.ttl,
                    chunk,
                    hashes,
                };
                // Let an in-flight creation return its ID so cancellation can release its reservation.
                let status = await retry(
                    () =>
                        api<Status>(
                            '/uploads' + (t.id ? '?resume=' + t.id : ''),
                            manifest,
                            'POST',
                            t.id ? signal : undefined,
                        ),
                    signal,
                );
                if (!t.id) this.changed();
                t.id = status.id;
                signal.throwIfAborted();
                for (let attempt = 0; status.state !== 'done'; attempt++) {
                    if (attempt >= 4) throw new Error('File verification failed');
                    const missing = status.missing;
                    t.uploaded = t.progress = file.size - missing.reduce((sum, i) => sum + part(i).size, 0);
                    t.state = 'Uploading';
                    t.speed = 0;
                    sent = 0;
                    last = performance.now();
                    this.notify(true);
                    let next = 0;
                    const worker = async () => {
                        while (next < missing.length) {
                            const n = missing[next++],
                                blob = part(n);
                            await retry(() => api('/uploads/' + t.id + '/' + n, blob, 'PUT', signal), signal);
                            meter(blob.size);
                        }
                    };
                    await Promise.all(
                        Array.from({ length: Math.min(this.settings.chunks, missing.length) }, worker),
                    );
                    signal.throwIfAborted();
                    t.state = 'Verifying';
                    this.notify(true);
                    status = await retry(
                        () => api<Status>('/uploads/' + t.id + '/finish', {}, 'POST', signal),
                        signal,
                    );
                }
                t.path = status.target;
                t.uploaded = t.size;
            }
            t.progress = t.size;
            t.state = 'Completed';
            t.file = undefined;
            t.save = undefined;
            this.completed(t);
        } catch (e) {
            if (!signal.aborted) {
                c.abort();
                t.state = 'Failed';
                t.error = message(e);
                if (
                    t.id &&
                    t.file &&
                    e instanceof ApiError &&
                    e.status === 409 &&
                    t.error === 'Choose the same file to resume this upload'
                ) {
                    t.needsSource = true;
                    t.error =
                        'Could not match this file to the saved upload. Your verified chunks are safe. Choose the original file.';
                }
                if (t.file && !t.needsSource) this.uploadFailed(t.file.name, t.error, t.key);
            }
        }
    }
}
export const engine = new Engine();
export async function dropEntries(entries: FileSystemEntry[], volume: string, dest: string) {
    async function walk(entry: FileSystemEntry, dir: string) {
        const path = join(dir, entry.name);
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) =>
                (entry as FileSystemFileEntry).file(resolve, reject),
            );
            engine.add(file, volume, path);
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
            if (empty) await api('/files', { op: 'mkdir', volume, paths: [path] });
        }
    }
    for (const e of entries) await walk(e, dest);
}
