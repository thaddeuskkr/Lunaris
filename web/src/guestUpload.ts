import { api, bytes, params } from './api';
import { digest, hexBytes, retry, uploadChunk, uploadParts } from './engine';

type Status = { id: string; state: string; missing: number[] };
const memory = new Map<string, string>();

export async function submitGuest(
    base: string,
    path: string,
    file: File,
    signal: AbortSignal,
    progress: (s: string) => void,
) {
    const query = params({ path, name: file.name });
    const chunk = uploadChunk(file.size);
    if (file.size <= chunk) {
        await api(base + '/file' + query, file, 'PUT', signal);
        return;
    }
    const parts = uploadParts(file, chunk);
    const hashes = await parts.hashes(signal, (_, end) =>
        progress('Checking ' + bytes(end) + ' of ' + bytes(file.size)),
    );
    const key = 'guest-upload:' + (await digest(JSON.stringify([base, query, file.size, hashes])));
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
    // A cancelled creation can already have reserved space. Let the in-flight
    // response return its ID so we can release it, but do not retry or send parts.
    const begin = () =>
        api<Status>(url + query, { size: file.size, chunk, hashes }, 'POST', undefined, headers);
    let job = await retry(begin, signal, 'guest');
    const upload = url + '/' + job.id;
    function forget() {
        memory.delete(key);
        try {
            localStorage.removeItem(key);
        } catch {
            /* The server also expires receipts. */
        }
    }
    try {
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
        if (!signal.aborted) throw error;
        await api(upload + query, undefined, 'DELETE', undefined, headers);
        forget();
        throw error;
    }
    forget();
}
