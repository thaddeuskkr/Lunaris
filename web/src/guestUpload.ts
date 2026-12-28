import { api, ApiError, bytes, params } from './api';
import {
    cancellationKeys,
    clearCancellation,
    readCancellation,
    saveCancellation,
} from './cancellationStorage';
import { digest, hexBytes, retry, uploadChunk, uploadParts } from './engine';

type Status = { id: string; state: string; missing: number[] };
const memory = new Map<string, string>();

type Cancellation = { key: string; query: string; secret: string; expires: number };
const cancellationPrefix = async (base: string) => 'guest-cancel:' + (await digest(base)) + ':';

function forget(key: string, secret: string) {
    if (memory.get(key) === secret) memory.delete(key);
    try {
        if (localStorage.getItem(key) === secret) localStorage.removeItem(key);
    } catch {
        /* The server also expires receipts. */
    }
}

async function cancelGuest(base: string, entry: string, saved: Cancellation) {
    const { key, query, secret } = saved;
    const result = await retry(
        () =>
            api<{ state: 'cancelled' | 'done' }>(base + '/uploads' + query, undefined, 'DELETE', undefined, {
                'X-Lunaris-Resume': secret,
            }),
        new AbortController().signal,
        'cancel',
    );
    // Keep a completed receipt on reload, so reselecting the file still
    // confirms publication if the previous page never showed the outcome.
    if (result.state === 'cancelled') forget(key, secret);
    clearCancellation(entry, JSON.stringify(saved));
    return result.state;
}

// Reselecting the same file during recovery must wait for the old
// decision, without blocking uploads to other destinations.
const recovering = new Map<string, Promise<Cancellation | undefined>>();
function recoverGuestCancellation(base: string, prefix: string, entry: string) {
    const pending = recovering.get(entry);
    if (pending) return pending;
    let saved: Cancellation;
    try {
        const raw = readCancellation(entry);
        if (!raw) return;
        saved = JSON.parse(raw);
        if (
            !(saved.expires > Date.now()) ||
            entry !== prefix + saved.key ||
            !saved.key.startsWith('guest-upload:') ||
            !saved.query.startsWith('?') ||
            !/^[a-f0-9]{48}$/.test(saved.secret)
        ) {
            clearCancellation(entry, raw);
            return;
        }
    } catch {
        return;
    }
    const result = cancelGuest(base, entry, saved)
        .then((state) => (state === 'done' ? saved : undefined))
        .finally(() => recovering.delete(entry));
    recovering.set(entry, result);
    return result;
}

export async function recoverGuestCancellations(base: string) {
    const prefix = await cancellationPrefix(base);
    const entries = cancellationKeys(prefix);
    await Promise.all(entries.map((entry) => recoverGuestCancellation(base, prefix, entry)));
}

export async function submitGuest(
    base: string,
    path: string,
    file: File,
    signal: AbortSignal,
    progress: (s: string) => void,
) {
    const query = params({ path, name: file.name });
    const chunk = uploadChunk(file.size);
    const parts = uploadParts(file, chunk);
    const hashes = await parts.hashes(signal, (_, end) =>
        progress('Checking ' + bytes(end) + ' of ' + bytes(file.size)),
    );
    const key = 'guest-upload:' + (await digest(JSON.stringify([base, query, file.size, hashes])));
    const prefix = await cancellationPrefix(base);
    const entry = prefix + key;
    const published = await recoverGuestCancellation(base, prefix, entry);
    if (published) {
        forget(key, published.secret);
        return;
    }
    signal.throwIfAborted();
    let secret = memory.get(key);
    try {
        secret ??= localStorage.getItem(key) ?? undefined;
    } catch {
        /* Storage may be unavailable. */
    }
    secret ??= hexBytes(crypto.getRandomValues(new Uint8Array(24)));
    memory.set(key, secret);
    try {
        localStorage.setItem(key, secret);
    } catch {
        /* In-tab retries remain possible. */
    }
    const headers = { 'X-Lunaris-Resume': secret };
    const url = base + '/uploads';
    // Record the intent synchronously, even if the tab leaves while
    // registration or a chunk request is still unwinding.
    let cancellation: Cancellation | undefined;
    const cancel = () => {
        cancellation = {
            key,
            secret: headers['X-Lunaris-Resume'],
            query,
            expires: Date.now() + 24 * 60 * 60_000,
        };
        saveCancellation(entry, JSON.stringify(cancellation));
    };
    signal.addEventListener('abort', cancel);
    try {
        let job = await retry(
            () => api<Status>(url + query, { size: file.size, chunk, hashes }, 'POST', signal, headers),
            signal,
            'guest',
        );
        const upload = url + '/' + job.id;
        for (let attempt = 0; job.state !== 'done'; attempt++) {
            signal.throwIfAborted();
            if (attempt >= 4) throw new Error('Unable to verify the upload.');
            let received = parts.received(job.missing);
            const report = () => progress(bytes(received) + ' of ' + bytes(file.size) + ' saved');
            report();
            let next = 0;
            const worker = async () => {
                while (next < job.missing.length) {
                    const n = job.missing[next++],
                        blob = parts.part(n);
                    await retry(
                        () => api(upload + '/' + n + query, blob, 'PUT', signal, headers),
                        signal,
                        'guest',
                    );
                    received += blob.size;
                    report();
                }
            };
            const results = await Promise.allSettled([worker(), worker()]);
            for (const result of results) if (result.status === 'rejected') throw result.reason;
            progress('Verifying file…');
            job = await retry(
                () => api<Status>(upload + '/finish' + query, {}, 'POST', signal, headers),
                signal,
                'guest',
            );
        }
    } catch (error) {
        if (!cancellation) {
            if (error instanceof ApiError && error.status === 409 && error.message === 'Upload cancelled')
                forget(key, secret);
            throw error;
        }
    } finally {
        signal.removeEventListener('abort', cancel);
    }
    if (cancellation && (await cancelGuest(base, entry, cancellation)) === 'cancelled') throw signal.reason;
    forget(key, secret);
}
