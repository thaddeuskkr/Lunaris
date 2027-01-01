// A prepared upload can be paused or cancelled before a slot opens.
export function waitForTransfer(signal: AbortSignal, enqueue: (start: () => void) => void) {
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        enqueue(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        });
    });
}

type Stage = 'transfer' | 'verify';
type Job = {
    destination?: string;
    stage: Stage | 'register' | 'backoff';
    waiting?: () => void;
};

// The regular pool covers transfers, verification and repairs. The separate
// registration queue reserves server space but cannot send chunks.
export class TransferSlots {
    // Each attempt gets a fresh signal, including after pause and resume.
    private jobs = new Map<AbortSignal, Job>();
    // A start callback means registration has returned an upload ID.
    private ahead = new Map<AbortSignal, { destination: string; start?: () => void }>();
    constructor(
        private limits: () => { parallel: number; verifying: number; ahead: number },
        private available: () => void,
    ) {}

    get busy() {
        return this.jobs.size > 0 || this.ahead.size > 0;
    }

    private get capacity() {
        const { parallel, verifying } = this.limits();
        return parallel + verifying;
    }

    private free(stage: Stage) {
        const { parallel, verifying } = this.limits();
        let slots = stage === 'transfer' ? parallel : verifying;
        for (const job of this.jobs.values()) {
            if (job.waiting) continue;
            if (job.stage === stage || (stage === 'transfer' && job.stage === 'register')) slots--;
        }
        return slots > 0;
    }

    private canStart() {
        return this.jobs.size < this.capacity && this.free('transfer');
    }

    admit(signal: AbortSignal, destination?: string) {
        if (signal.aborted) return false;
        // A second registration for the same path can resume the first job.
        if (destination !== undefined) {
            for (const job of this.jobs.values()) if (job.destination === destination) return false;
            for (const job of this.ahead.values()) if (job.destination === destination) return false;
        }
        if (!this.ahead.size && this.canStart()) {
            this.jobs.set(signal, {
                destination,
                stage: destination === undefined ? 'transfer' : 'register',
            });
            return true;
        }
        // Avoid speculative reservations during startup, or when the only
        // work in progress is downloads, verification or retry delays.
        if (
            destination === undefined ||
            this.ahead.size >= this.limits().ahead ||
            this.jobs.size > this.capacity
        )
            return false;
        let sending = false;
        for (const [owner, job] of this.jobs) {
            if (job.stage === 'register') return false;
            if (job.destination !== undefined && job.stage === 'transfer' && !job.waiting && !owner.aborted)
                sending = true;
        }
        if (!sending) return false;
        this.ahead.set(signal, { destination });
        return true;
    }

    registered(signal: AbortSignal) {
        signal.throwIfAborted();
        const pending = this.ahead.get(signal);
        if (pending) {
            return waitForTransfer(signal, (start) => (pending.start = start));
        }
        // A regular registration (including one promoted before its reply)
        // already owns a slot. The next file may now register.
        this.jobs.get(signal)!.stage = 'transfer';
        this.available();
    }

    move(signal: AbortSignal, stage: Stage) {
        return waitForTransfer(signal, (start) => {
            // Give up the old slot before waiting. A repair and the next
            // upload may need to swap slots when both stages are full.
            const job = this.jobs.get(signal)!;
            job.stage = stage;
            job.waiting = start;
            this.dispatch();
        });
    }

    async repair(signal: AbortSignal, backoff: Promise<void>) {
        // Retain the job and its destination, but let the next file verify
        // during the retry delay. Only ready repairs compete for a slot.
        this.jobs.get(signal)!.stage = 'backoff';
        this.dispatch();
        await backoff;
        await this.move(signal, 'transfer');
    }

    release(signal: AbortSignal) {
        this.ahead.delete(signal);
        this.jobs.delete(signal);
        this.dispatch();
    }

    dispatch() {
        // Already admitted files, including repairs, precede new work.
        for (const [signal, job] of this.jobs) {
            if (!job.waiting || signal.aborted) continue;
            if (job.stage === 'backoff' || job.stage === 'register' || !this.free(job.stage)) continue;
            const start = job.waiting;
            job.waiting = undefined;
            start();
        }
        // Promote in queue order, even when a reply is still in flight.
        // A smaller limit drains existing reservations without discarding IDs.
        for (const [signal, { destination, start }] of this.ahead) {
            if (!this.canStart()) break;
            if (signal.aborted) continue;
            this.ahead.delete(signal);
            this.jobs.set(signal, { destination, stage: start ? 'transfer' : 'register' });
            start?.();
        }
        this.available();
    }
}
