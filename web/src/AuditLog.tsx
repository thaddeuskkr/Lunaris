import { fadeIn } from './motion';
import { useEffect, useState } from 'react';
import { ScrollText, RefreshCw } from 'lucide-react';
import { api, params, message } from './api';
import { Button, Icon, LoadError } from './controls';
import './audit.css';

type Event = { id: number; at: number; action: string; target: string; account: string };
type Page = { items: Event[]; before: string };

export function AuditLog() {
    const [query, search] = useState(''),
        [results, set] = useState<Page>(),
        [cursor, more] = useState(''),
        [version, refresh] = useState(0),
        [busy, wait] = useState(true),
        [error, fail] = useState('');
    function reset() {
        more('');
        set(undefined);
        refresh((n) => n + 1);
    }
    useEffect(() => {
        const c = new AbortController();
        wait(true);
        fail('');
        const timer = setTimeout(
            () => {
                api<Page>('/admin/audit' + params({ q: query, before: cursor }), undefined, 'GET', c.signal)
                    .then((page) => {
                        if (!c.signal.aborted)
                            set((old) =>
                                cursor
                                    ? { items: [...(old?.items ?? []), ...page.items], before: page.before }
                                    : page,
                            );
                    })
                    .catch((e) => {
                        if (!c.signal.aborted) fail(message(e));
                    })
                    .finally(() => {
                        if (!c.signal.aborted) wait(false);
                    });
            },
            query && !cursor ? 200 : 0,
        );
        return () => {
            clearTimeout(timer);
            c.abort();
        };
    }, [query, version, cursor]);
    return (
        <div className="admin-page" tabIndex={-1}>
            <div ref={fadeIn} className="admin-content audit-log">
                <div className="admin-heading">
                    <div className="admin-icon">
                        <ScrollText />
                    </div>
                    <h1>Audit log</h1>
                    <Icon label="Refresh log" icon={RefreshCw} onClick={reset} />
                </div>
                <p className="muted">
                    Account activity and server changes from the last 90 days, up to 100,000 events. Private
                    file activity hides names and paths.
                </p>
                <input
                    type="search"
                    aria-label="Search audit log"
                    placeholder="Search accounts, actions or paths"
                    maxLength={200}
                    value={query}
                    onChange={(e) => {
                        search(e.target.value);
                        reset();
                    }}
                />
                {!!results?.items.length && (
                    <ol ref={fadeIn} aria-label="Audit events">
                        {results.items.map((row) => (
                            <li key={row.id}>
                                <time dateTime={new Date(row.at * 1000).toISOString()}>
                                    {new Date(row.at * 1000).toLocaleString()}
                                </time>
                                <span>{row.account}</span>
                                <div>
                                    <strong>{row.action[0].toUpperCase() + row.action.slice(1)}</strong>
                                    {row.target && <small>{row.target}</small>}
                                </div>
                            </li>
                        ))}
                    </ol>
                )}
                {busy ? (
                    <p className="page-loading" role="status">
                        Loading events…
                    </p>
                ) : error ? (
                    <LoadError retry={() => refresh((v) => v + 1)}>{error}</LoadError>
                ) : results?.before ? (
                    <Button tone="secondary" onClick={() => more(results.before)}>
                        Load older events
                    </Button>
                ) : (
                    !results?.items.length && (
                        <p role="status">{query ? 'No matching activity.' : 'No activity recorded yet.'}</p>
                    )
                )}
            </div>
        </div>
    );
}
