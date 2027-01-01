import { LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError, localTime, params, type Item } from './api';

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

// The lease can change without a content write. Refresh only the visible
// preview's deadline, independently of its contents and any unsaved draft.
function lockURL(file: Item, guest?: string) {
    if (guest) return guest + '/lock' + params({ path: file.Path });
    if (file.shared) return file.shared.apiPath + '/browser/lock' + params({ path: file.Path });
    return '/files/' + file.ID + '/lock';
}

export function useLockDeadline(file: Item | undefined, watch: boolean, guest?: string) {
    const url = watch && file ? lockURL(file, guest) : '';
    const [status, setStatus] = useState<{ url: string; expires: number }>();
    useEffect(() => {
        if (!url) return;
        const controller = new AbortController();
        let timer = 0;
        let pending = false;
        async function check() {
            if (pending || document.hidden || controller.signal.aborted) return;
            window.clearTimeout(timer);
            pending = true;
            let delay = 5000;
            try {
                const { expires } = await api<{ expires: number }>(url, undefined, 'GET', controller.signal);
                if (controller.signal.aborted) return;
                setStatus((old) => (old?.url === url && old.expires === expires ? old : { url, expires }));
                const remaining = expires - Date.now();
                if (remaining > 0) delay = Math.max(1000, Math.min(delay, remaining));
            } catch (e) {
                if (e instanceof ApiError && [403, 404].includes(e.status)) controller.abort();
                // An interrupted connection cannot confirm an unlock.
                delay = 10000;
            } finally {
                pending = false;
                if (!controller.signal.aborted) timer = window.setTimeout(check, delay);
            }
        }
        void check();
        document.addEventListener('visibilitychange', check);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', check);
        };
    }, [url]);
    return status?.url === url ? status.expires : file?.WebDAVLockExpires;
}

export function LockDeadline({ expires }: { expires: number }) {
    return (
        <small className="lock-deadline" role="status">
            <span>
                <LockKeyhole aria-hidden="true" />
                Locked by WebDAV
            </span>
            <span>
                Expires at{' '}
                <time dateTime={new Date(expires).toISOString()} title={localTime.format(expires)}>
                    {time.format(expires)}
                </time>
            </span>
        </small>
    );
}
