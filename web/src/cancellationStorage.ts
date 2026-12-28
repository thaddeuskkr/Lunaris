// Keep unconfirmed requests across visits in this browser. Fall back to
// tab storage if persistent storage is unavailable or full. Older versions
// also left short-lived confirmations there.
const stores = ['localStorage', 'sessionStorage'] as const;

export function cancellationKeys(prefix: string) {
    const keys = new Set<string>();
    for (const name of stores) {
        try {
            for (const key of Object.keys(window[name])) {
                if (key.startsWith(prefix)) keys.add(key);
            }
        } catch {
            /* Storage can be blocked independently. */
        }
    }
    return [...keys];
}

export function readCancellation(key: string) {
    for (const name of stores) {
        try {
            const raw = window[name].getItem(key);
            if (raw) return raw;
        } catch {
            /* Try the next store. */
        }
    }
    return null;
}

export function saveCancellation(key: string, raw: string) {
    for (const name of stores) {
        try {
            window[name].setItem(key, raw);
            return;
        } catch {
            /* Keepalive delivery still works if both stores are unavailable. */
        }
    }
}

export function clearCancellation(key: string, raw: string) {
    for (const name of stores) {
        try {
            if (window[name].getItem(key) === raw) window[name].removeItem(key);
        } catch {
            /* A repeated delivery is safe. */
        }
    }
}
