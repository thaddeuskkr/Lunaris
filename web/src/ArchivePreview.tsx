import { useChangeMotion } from './motion';
import { queueJob } from './Jobs';
import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowUp, ArchiveRestore, Folder, File, TriangleAlert } from 'lucide-react';
import { fileURL, api, parentPath, bytes, message, type Item } from './api';
import { Button, Icon } from './controls';
import { FileLabel } from './FileLabel';
import './archive.css';

type Entry = { path: string; dir: boolean; size: number };
type Manifest = { entries: Entry[] | null; version: string; shared: boolean; writable: boolean };
type Row = { path: string; dir: boolean; size: number; indices: number[] };
export const archiveType = /\.(zip|tar|tar\.gz|tgz|tar\.xz|txz)$/i;
function rows(entries: Entry[], directory: string, query: string) {
    const prefix = directory ? directory + '/' : '';
    const grouped = new Map<string, Row>();
    entries.forEach((entry, i) => {
        if (!entry.path.startsWith(prefix)) return;
        const relative = entry.path.slice(prefix.length);
        if (!relative.toLowerCase().includes(query.toLowerCase())) return;
        const path = query ? relative : relative.split('/')[0];
        const row = grouped.get(path) ?? { path, dir: entry.dir || relative !== path, size: 0, indices: [] };
        row.size += entry.size;
        row.indices.push(i);
        grouped.set(path, row);
    });
    return [...grouped.values()].sort(
        (a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path, undefined, { numeric: true }),
    );
}
export function ArchivePreview({
    file,
    opened,
    changed,
    download,
}: {
    file: Item;
    opened: (p: string) => void;
    changed: () => void;
    download: () => void;
}) {
    const [background, runLater] = useState(false);
    const [queued, submitted] = useState(false);
    const [info, setInfo] = useState<Manifest>(),
        [error, fail] = useState(''),
        [directory, enter] = useState(''),
        [query, search] = useState(''),
        [limit, show] = useState(150);
    const [selected, select] = useState(new Set<number>()),
        [confirm, review] = useState(false),
        [reviewLimit, setReviewLimit] = useState(100),
        [name, rename] = useState(file.Name.replace(archiveType, '') || 'Extracted'),
        [busy, wait] = useState(false),
        [result, finish] = useState('');
    const base = '/files/' + file.ID;
    const prefix = useId();
    useEffect(() => {
        const c = new AbortController();
        api<Manifest>(fileURL(file, '/entries'), undefined, 'GET', c.signal)
            .then(setInfo)
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [base]);
    const entries = info?.entries;
    const items = useMemo(() => rows(entries ?? [], directory, query.trim()), [entries, directory, query]);
    const all = items.flatMap((row) => row.indices);
    const selectionLabel =
        'Select all ' +
        all.length.toLocaleString() +
        (query ? ' matching' : '') +
        (all.length === 1 ? ' entry' : ' entries') +
        (all.length > items.length ? ' including folder contents' : '');
    const size = [...selected].reduce((n, i) => n + (entries?.[i].size ?? 0), 0);
    function checkbox(indices: number[], label: string, id?: string) {
        const count = indices.reduce((n, i) => n + Number(selected.has(i)), 0);
        return (
            <input
                type="checkbox"
                id={id}
                aria-label={label}
                ref={(el) => {
                    if (el) el.indeterminate = !!count && count < indices.length;
                }}
                checked={!!count && count === indices.length}
                onChange={(e) => {
                    const next = new Set(selected);
                    for (const i of indices)
                        if (e.target.checked) next.add(i);
                        else next.delete(i);
                    select(next);
                }}
            />
        );
    }
    function navigate(p: string) {
        enter(p);
        search('');
        show(150);
    }
    async function extract() {
        if (!info || busy) return;
        wait(true);
        fail('');
        try {
            const extract = {
                name,
                version: info.version,
                entries: [...selected],
                shared: info.shared,
            };
            if (background) {
                await queueJob({ file: file.ID, extract });
                submitted(true);
                return;
            }
            const { path } = await api<{ path: string }>(base + '/extract', extract);
            finish(path);
            changed();
        } catch (e) {
            fail(message(e));
        } finally {
            wait(false);
        }
    }
    const screen = useChangeMotion<HTMLDivElement>(
        queued || result || (confirm ? 'confirm' : (info ?? error)),
    );
    if (queued)
        return (
            <div className="preview" ref={screen}>
                <p role="status">Extraction queued. Check Transfers for progress.</p>
            </div>
        );
    if (!info || !entries?.length || result)
        return (
            <div className="preview" ref={screen}>
                <div className="media-info">
                    {result ? (
                        <>
                            <p role="status">Extracted to {result}</p>
                            <Button onClick={() => opened(result)}>Open folder</Button>
                        </>
                    ) : error ? (
                        <>
                            <p role="alert">{error}</p>
                            <Button onClick={download}>Download archive</Button>
                        </>
                    ) : (
                        <p>{info ? 'Empty archive' : 'Reading archive…'}</p>
                    )}
                </div>
            </div>
        );
    return (
        <div className="preview archive-view" ref={screen}>
            {confirm ? (
                <form
                    className="extract-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void extract();
                    }}
                >
                    <h2>
                        Extract {selected.size.toLocaleString()} {selected.size === 1 ? 'item' : 'items'}
                    </h2>
                    <p>
                        {bytes(size)} in a new folder alongside {file.Name}. Folder structure is preserved.
                    </p>
                    <details className="extract-selection" open={selected.size <= 3}>
                        <summary>Selected files and folders ({selected.size.toLocaleString()})</summary>
                        <ul>
                            {[...selected].slice(0, reviewLimit).map((index) => {
                                const entry = entries[index];
                                return (
                                    <li key={index}>
                                        <bdi>
                                            {entry.path}
                                            {entry.dir && '/'}
                                        </bdi>
                                    </li>
                                );
                            })}
                        </ul>
                        {selected.size > reviewLimit && (
                            <Button tone="quiet" compact onClick={() => setReviewLimit(reviewLimit + 100)}>
                                Show more
                            </Button>
                        )}
                    </details>
                    <label>
                        New folder name
                        <input
                            autoFocus
                            required
                            maxLength={255}
                            value={name}
                            disabled={busy}
                            onChange={(e) => rename(e.target.value)}
                        />
                    </label>
                    <label className="flex items-center gap-2">
                        <input
                            type="checkbox"
                            checked={background}
                            onChange={(e) => runLater(e.target.checked)}
                        />
                        Run in background
                    </label>
                    {info.shared && (
                        <p className="review-warning">
                            <TriangleAlert />
                            People with access to this shared folder may see the extracted files.
                        </p>
                    )}
                    {error && <p role="alert">{error}</p>}
                    <div className="flex justify-end gap-2">
                        <Button
                            tone="secondary"
                            disabled={busy}
                            onClick={() => {
                                review(false);
                                fail('');
                            }}
                        >
                            Back
                        </Button>
                        <Button type="submit" disabled={busy || !name}>
                            {busy ? 'Extracting…' : 'Extract'}
                        </Button>
                    </div>
                </form>
            ) : (
                <>
                    <div className="archive-tools">
                        {directory && (
                            <Icon
                                label="Up in archive"
                                icon={ArrowUp}
                                onClick={() => navigate(parentPath(directory))}
                            />
                        )}
                        <strong className="truncate" title={directory}>
                            {directory || 'Archive contents'}
                        </strong>
                        <input
                            type="search"
                            placeholder="Search"
                            aria-label="Search archive"
                            value={query}
                            onChange={(e) => {
                                search(e.target.value);
                                show(150);
                            }}
                        />
                    </div>
                    <div className="archive-caption">
                        {info.writable && !!all.length && checkbox(all, selectionLabel)}
                        <span>
                            {info.writable && (items.length > limit || all.length > items.length)
                                ? selectionLabel
                                : items.length.toLocaleString() + (items.length === 1 ? ' item' : ' items')}
                        </span>
                        Size
                    </div>
                    <div className="archive-rows" key={directory + '\n' + query}>
                        {items.slice(0, limit).map((row, i) => (
                            <div className="archive-row" key={row.path}>
                                {info.writable && checkbox(row.indices, 'Select ' + row.path, prefix + i)}
                                {row.dir ? (
                                    <button
                                        onClick={() =>
                                            navigate((directory ? directory + '/' : '') + row.path)
                                        }
                                    >
                                        <Folder />
                                        <span className="truncate">{row.path}</span>
                                    </button>
                                ) : (
                                    <label htmlFor={info.writable ? prefix + i : undefined} title={row.path}>
                                        <File />
                                        <FileLabel item={{ Name: row.path, Dir: false }} compact />
                                    </label>
                                )}
                                <small>{bytes(row.size)}</small>
                            </div>
                        ))}
                        {!items.length && (
                            <p className="p-5">{query ? 'No matching entries' : 'Empty folder'}</p>
                        )}
                        {items.length > limit && (
                            <Button tone="quiet" onClick={() => show(limit + 150)}>
                                Show more
                            </Button>
                        )}
                    </div>
                    {info.writable && (
                        <div className="archive-actions">
                            <span aria-live="polite">
                                {selected.size
                                    ? selected.size.toLocaleString() + ' selected · ' + bytes(size)
                                    : 'Select items to extract'}
                            </span>
                            {!!selected.size && (
                                <Button compact tone="quiet" onClick={() => select(new Set())}>
                                    Clear
                                </Button>
                            )}
                            <Button
                                disabled={!selected.size}
                                onClick={() => {
                                    setReviewLimit(100);
                                    review(true);
                                }}
                            >
                                <ArchiveRestore /> Extract…
                            </Button>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
