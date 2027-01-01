import { api, ApiError, bytes, params } from './api';
import {
    cancellationKeys,
    clearCancellation,
    readCancellation,
    saveCancellation,
} from './cancellationStorage';
import { digest, hexBytes, putChunk, uploadChunk, uploadParts } from './engine';
import { fileDeadline, retries, withDeadline } from './transferRetry';
import type { TransferSlots } from './transferSlots';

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
    const result = await retries(new AbortController().signal, 2).run(() =>
        api<{ state: 'cancelled' | 'done' }>(base + '/uploads' + query, undefined, 'DELETE', undefined, {
            'X-Lunaris-Resume': secret,
        }),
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

// Only read the source here. A previous submission may still own the
// receipt for this same file, so wait for it before recovering or registering.
export async function prepareGuest(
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
    return { base, query, file, chunk, parts, hashes, key, prefix };
}

export async function submitGuest(
    prepared: Awaited<ReturnType<typeof prepareGuest>>,
    slots: TransferSlots,
    signal: AbortSignal,
    progress: (s: string, status?: 'Ready' | 'Uploading') => void,
    limit: number,
    chunks: number,
) {
    signal.throwIfAborted();
    const { base, query, file, chunk, parts, hashes, key, prefix } = prepared;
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
        const fileRetry = retries(signal, limit, 'file', progress);
        const timeout = fileDeadline(file.size);
        let job = await fileRetry.run(() =>
            withDeadline(signal, timeout, (attempt) =>
                api<Status>(url + query, { size: file.size, chunk, hashes }, 'POST', attempt, headers),
            ),
        );
        const upload = url + '/' + job.id;
        const attempts = new Uint8Array(hashes.length);
        for (let pass = 0; job.state !== 'done'; pass++) {
            signal.throwIfAborted();
            if (!pass) {
                const waiting = slots.registered(signal);
                if (waiting) {
                    progress('', 'Ready');
                    await waiting;
                }
            } else {
                await slots.repair(signal, fileRetry.wait(new Error('Unable to verify the upload.')));
            }
            signal.throwIfAborted();
            let received = parts.received(job.missing);
            const report = () =>
                progress(bytes(received) + ' of ' + bytes(file.size) + ' saved', 'Uploading');
            report();
            // Stop assigning work after the first failure. A sibling PUT
            // may still commit, so let it finish and preserve its offset.
            // Explicit cancellation still aborts both workers immediately.
            let next = 0;
            let failure: { error: unknown } | undefined;
            const worker = async () => {
                while (!failure && next < job.missing.length) {
                    const n = job.missing[next++],
                        blob = parts.part(n);
                    await retries(signal, limit, { index: n, attempts }, progress).run(() =>
                        putChunk(job.id, n, blob, signal, { url, query, headers }),
                    );
                    signal.throwIfAborted();
                    received += blob.size;
                    report();
                }
            };
            const stop = (error: unknown) => {
                failure ??= { error };
            };
            await Promise.all(Array.from({ length: chunks }, () => worker().catch(stop)));
            if (failure) throw failure.error;
            await slots.move(signal, 'verify');
            signal.throwIfAborted();
            progress('Verifying file…');
            job = await fileRetry.run(() =>
                withDeadline(signal, timeout, (attempt) =>
                    api<Status>(upload + '/finish' + query, {}, 'POST', attempt, headers),
                ),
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
