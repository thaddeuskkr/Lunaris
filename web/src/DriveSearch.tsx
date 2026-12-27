import { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { api, params, message, type Page, type Volume } from './api';
import { Button } from './controls';
type Result = { page?: Page; error?: string; busy?: boolean };

// Keep paging independent. A drive that is disconnected or still indexing
// must not hide results from other drives.
export function DriveSearch({
    volumes,
    initial,
    locate,
}: {
    volumes: Volume[];
    initial: string;
    locate: (p: string, id: string) => void;
}) {
    const [text, search] = useState(initial);
    const query = text.trim();
    const [results, set] = useState<Record<string, Result>>({});
    const active = useRef<AbortController | null>(null);
    const drives = volumes.filter((v) => v.Rights & 1);
    const scope = JSON.stringify(drives.map((v) => [v.ID, v.Rights, v.RulesRevision]));
    async function load(volume: string, signal: AbortSignal, previous?: Page) {
        set((old) => ({ ...old, [volume]: { page: previous, busy: true } }));
        try {
            const page = await api<Page>(
                '/files' +
                    params({
                        volume,
                        path: '',
                        q: query,
                        cursor: previous?.cursor ?? '',
                        hidden: '0',
                        sort: 'name',
                        hideRaw: '0',
                    }),
                undefined,
                'GET',
                signal,
            );
            if (signal.aborted) return;
            if (previous)
                page.items = [
                    ...new Map([...previous.items, ...page.items].map((item) => [item.ID, item])).values(),
                ];
            set((old) => ({ ...old, [volume]: { page } }));
        } catch (e) {
            if (!signal.aborted) set((old) => ({ ...old, [volume]: { page: previous, error: message(e) } }));
        }
    }
    useEffect(() => {
        set({});
        if (!query) return;
        const c = new AbortController();
        active.current = c;
        const delay = setTimeout(() => {
            let next = 0;
            async function worker() {
                while (!c.signal.aborted && next < drives.length) await load(drives[next++].ID, c.signal);
            }
            for (let i = 0; i < Math.min(4, drives.length); i++) void worker();
        }, 200);
        return () => {
            c.abort();
            clearTimeout(delay);
        };
    }, [query, scope]);
    const pending = drives.some((v) => !results[v.ID] || results[v.ID].busy);
    const count = Object.values(results).reduce((sum, r) => sum + (r.page?.total ?? 0), 0);
    return (
        <div className="stack search-details">
            <label>
                Search all drives
                <input
                    type="search"
                    autoFocus
                    autoComplete="off"
                    value={text}
                    onChange={(e) => search(e.target.value)}
                    placeholder="File or folder name"
                />
            </label>
            {query && (
                <small role="status">
                    {pending
                        ? 'Searching ' + drives.length + ' drives…'
                        : count
                          ? count.toLocaleString() + (count === 1 ? ' result' : ' results')
                          : 'No matches'}
                </small>
            )}
            {query &&
                drives.map((v) => {
                    const r = results[v.ID];
                    if (!r || (!r.error && !r.page?.items.length)) return null;
                    return (
                        <section className="match-drive" key={v.ID}>
                            <h3>
                                {v.Name} {r.page ? '· ' + r.page.total.toLocaleString() : ''}
                            </h3>
                            {r.page?.items.map((f) => (
                                <button
                                    key={f.ID}
                                    title="Show in folder"
                                    className="match-row"
                                    aria-label={'Show in folder · ' + v.Name + '/' + f.Path}
                                    onClick={() => locate(f.Path, v.ID)}
                                >
                                    <FolderOpen />
                                    <bdi>{f.Path}</bdi>
                                </button>
                            ))}
                            {r.error && <p role="alert">{r.error}</p>}
                            {(r.error || r.page?.cursor) && (
                                <Button
                                    compact
                                    tone="secondary"
                                    disabled={r.busy}
                                    onClick={() => {
                                        if (active.current) void load(v.ID, active.current.signal, r.page);
                                    }}
                                >
                                    {r.error ? 'Try again' : 'Load more'}
                                </Button>
                            )}
                        </section>
                    );
                })}
        </div>
    );
}
