import { ApiError } from './api';

export class LocalSaveError extends Error {}

function transient(error: unknown, chunk: boolean) {
    if (error instanceof LocalSaveError) return false;
    if (!(error instanceof ApiError)) return true;
    const { status } = error;
    if (status === 429)
        return !['Hourly upload limit reached', 'This link has too many unfinished uploads'].includes(
            error.message,
        );
    return (
        status === 408 || (chunk && status === 422) || (status >= 500 && ![501, 505, 507].includes(status))
    );
}

// Share one budget across a file's registration, finish and repair passes.
// Each chunk has its own budget. Do not wrap the chunk workers in a second
// retry loop that could multiply attempts or resend already confirmed data.
export function retries(
    signal: AbortSignal,
    limit = 6,
    stage: 'file' | 'download' | { index: number; attempts: Uint8Array } = 'file',
    report?: (text: string) => void,
) {
    // Keep the per-offset count across verification passes. A repair
    // consumes another send even if the previous PUT succeeded.
    const chunk = typeof stage === 'object' ? stage : undefined;
    if (chunk && !Number.isInteger(chunk.attempts[chunk.index])) throw new Error('Invalid upload chunk');
    let used = chunk ? chunk.attempts[chunk.index] : 0;
    async function wait(error: unknown) {
        signal.throwIfAborted();
        if (used >= limit || !transient(error, !!chunk)) throw error;
        const delay = Math.min(8000, 400 * 2 ** used++);
        const label = chunk ? 'chunk ' + (chunk.index + 1) : stage;
        report?.('Retrying ' + label + ' · ' + used + ' of ' + limit);
        await new Promise<void>((resolve) => {
            function finish() {
                clearTimeout(timer);
                signal.removeEventListener('abort', finish);
                resolve();
            }
            const timer = setTimeout(finish, delay);
            signal.addEventListener('abort', finish);
        });
        signal.throwIfAborted();
    }
    async function run<T>(fn: () => Promise<T>): Promise<T> {
        for (;;) {
            signal.throwIfAborted();
            if (chunk) {
                if (used > limit) throw new Error('Chunk ' + (chunk.index + 1) + ' failed verification');
                chunk.attempts[chunk.index]++;
            }
            try {
                return await fn();
            } catch (error) {
                await wait(error);
            }
        }
    }
    return {
        run,
        wait,
        get exhausted() {
            return used >= limit;
        },
    };
}

// Bound an unresponsive request, including its response body. Streaming
// callers move the deadline on progress without creating a timer per read.
export async function withDeadline<T>(
    parent: AbortSignal,
    timeout: number,
    action: (signal: AbortSignal, progress: () => void) => Promise<T>,
): Promise<T> {
    parent.throwIfAborted();
    const controller = new AbortController();
    const stop = () => controller.abort();
    parent.addEventListener('abort', stop);
    let last = performance.now();
    function check() {
        const remaining = timeout - (performance.now() - last);
        if (remaining > 0) timer = window.setTimeout(check, remaining);
        else stop();
    }
    let timer = window.setTimeout(check, timeout);
    try {
        return await action(controller.signal, () => {
            last = performance.now();
        });
    } catch (error) {
        parent.throwIfAborted();
        if (error instanceof LocalSaveError) throw error;
        if (controller.signal.aborted) throw new Error('The server stopped responding.');
        throw error;
    } finally {
        clearTimeout(timer);
        parent.removeEventListener('abort', stop);
    }
}

// Starting and finishing can require a full disk verification. Give large
// files extra time, even when there are no request bytes left to send.
export function fileDeadline(size: number) {
    return Math.min(2_147_483_647, 90_000 + Math.ceil(size / 1048576) * 1000);
}
