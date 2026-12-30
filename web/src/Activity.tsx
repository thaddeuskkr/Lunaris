import { TransferPath } from './TransferPath';
import { useState, useEffect, useMemo } from 'react';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { api, pollResource, params, bytes, message, base, download, type Profile } from './api';
import { Progress, Button, Icon, LoadError } from './controls';

type Incoming = {
    id: string;
    vid: string;
    path: string;
    size: number;
    received: number;
    ready: number;
    created: number;
    touched: number;
};
type Published = { id: string; target: string; size: number; finished: number; guest: number; name: string };

export function useIncoming(profile: Profile) {
    const [data, set] = useState<Incoming[]>([]),
        [error, fail] = useState('');
    const readable = useMemo(() => {
        const ids = new Set<string>();
        for (const v of profile.volumes ?? []) if (v.Live && (v.Rights & 3) === 3) ids.add(v.ID);
        return ids;
    }, [profile.volumes]);
    const enabled = readable.size > 0;
    useEffect(() => {
        if (!enabled) {
            set([]);
            fail('');
            return;
        }
        return pollResource<Incoming[]>(
            '/incoming',
            4000,
            (rows) => {
                set(rows);
                fail('');
            },
            (error) => {
                set([]);
                fail(message(error));
            },
            false,
        );
    }, [enabled]);
    const visible = useMemo(() => data.filter((row) => readable.has(row.vid)), [data, readable]);
    return { data: visible, error };
}

function estimate(x: Incoming) {
    if (Date.now() / 1000 - x.touched > 30) return 'Waiting for uploader';
    if (x.received === x.size) return 'Verifying';
    if (x.received === 0 || x.touched <= x.created) return 'Calculating time left';
    const seconds = ((x.size - x.received) * (x.touched - x.created)) / x.received;
    return 'About ' + (seconds < 60 ? Math.ceil(seconds) + 's' : Math.ceil(seconds / 60) + 'm') + ' left';
}

export function IncomingTransfers({
    rows,
    location,
    error,
}: {
    rows: Incoming[];
    location: (id: string) => string;
    error: string;
}) {
    if (!rows.length && !error) return null;
    return (
        <section className="my-5" aria-labelledby="incoming-title">
            <h2 id="incoming-title">Incoming transfers</h2>
            {error && (
                <p role="alert">Could not load incoming transfers. {error} Trying again automatically.</p>
            )}
            {rows.map((x) => (
                <div key={x.id} className="transfer-row transfer-entry">
                    <Upload aria-label="Incoming upload" />
                    <TransferPath volume={location(x.vid)} path={x.path} size={x.size} />
                    <div className="transfer-status">
                        <small>
                            {x.received < x.size && bytes(x.received) === bytes(x.size)
                                ? bytes(x.size - x.received) + ' remaining'
                                : bytes(x.received) + ' of ' + bytes(x.size)}{' '}
                            · {estimate(x)}
                        </small>
                        <Progress
                            aria-label={'Received ' + x.path}
                            className="w-full mt-1"
                            value={x.received}
                            max={x.size}
                        />
                    </div>
                    <div className="transfer-controls">
                        <Button
                            compact
                            tone="secondary"
                            disabled={!x.ready}
                            onClick={() => download(base + '/incoming/' + x.id)}
                        >
                            <Download />
                            Download live
                        </Button>
                    </div>
                </div>
            ))}
            <small className="mt-2">
                The download follows verified blocks as they arrive. It stops if the uploader cancels or
                stalls for two minutes.
            </small>
        </section>
    );
}

export function RecentUploads({ id }: { id: string }) {
    const [rows, set] = useState<Published[]>(),
        [error, fail] = useState(''),
        [busy, working] = useState(false);
    async function load() {
        if (busy) return;
        working(true);
        try {
            set(await api<Published[]>('/activity' + params({ volume: id })));
            fail('');
        } catch (e) {
            set(undefined);
            fail(message(e));
        } finally {
            working(false);
        }
    }
    return (
        <details
            className="review drive-rules my-5"
            onToggle={(e) => {
                if (e.currentTarget.open) void load();
            }}
        >
            <summary className="font-semibold">Recent uploads</summary>
            <div className="between mt-2">
                <small>Last 100 uploads in the past 30 days, including guest submissions.</small>
                <Icon label="Refresh activity" icon={RefreshCw} disabled={busy} onClick={load} />
            </div>
            {error && <LoadError retry={load}>{error}</LoadError>}
            {busy && !rows && <p role="status">Loading uploads…</p>}
            {rows && !rows.length && <p className="muted mt-3">No recent uploads.</p>}
            {rows?.map((x) => (
                <div className="line" key={x.id}>
                    <div className="min-w-0 flex-1 wrap-anywhere">
                        <bdi>{x.target}</bdi>
                        <small>
                            {x.guest ? 'Guest' : x.name || 'Former user'} ·{' '}
                            {new Date(x.finished * 1000).toLocaleString()}
                        </small>
                    </div>
                    <span className="muted">{bytes(x.size)}</span>
                </div>
            ))}
        </details>
    );
}
