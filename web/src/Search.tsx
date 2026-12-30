import { play, reducedMotion, stop, useTabIndicator } from './motion';
import { DriveSearch } from './DriveSearch';
import { SaveBar, useSaveNotice } from './SaveBar';
import { useUnsavedChanges } from './navigation';
import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type DragEvent,
    type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { FileSearch, FolderOpen, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { flagOptions, colourOptions } from './Browsing';
import { api, bytes, message, params, type Page, type Volume } from './api';
import { Progress, Button, Icon, LoadError, Select } from './controls';
import { digest, uploadChunk, uploadParts } from './engine';
import './Search.css';

export type Filters = Partial<
    Record<
        | 'kind'
        | 'within'
        | 'exclude'
        | 'ext'
        | 'min'
        | 'max'
        | 'unit'
        | 'from'
        | 'until'
        | 'days'
        | 'tag'
        | 'flag'
        | 'colour'
        | 'tags'
        | 'taken'
        | 'duplicates'
        | 'integrity',
        string
    >
>;
const units = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

export function contentFilter(f?: Filters) {
    return !!(f?.tag || f?.flag || f?.colour || f?.tags || f?.taken || f?.duplicates || f?.integrity);
}

export function filterParams(filters: Filters = {}) {
    const { unit, days, ...values } = filters;
    const factor = units[unit as keyof typeof units] ?? units.MB;
    if (values.min) values.min = String(Math.ceil(Number(values.min) * factor));
    if (values.max) values.max = String(Math.floor(Number(values.max) * factor));
    if (values.from) values.from = String(new Date(values.from + 'T00:00:00').getTime());
    if (days) values.from = String(Date.now() - Number(days) * 86400000);
    if (values.until) {
        // The last selected day is inclusive, even when local clocks change.
        const end = new Date(values.until + 'T00:00:00');
        values.until = String(end.setDate(end.getDate() + 1));
    }
    return values;
}

export function filterSummary(f: Filters) {
    const unit = f.unit ?? 'MB';
    return [
        f.duplicates
            ? 'Duplicate files'
            : f.integrity
              ? 'Integrity issues'
              : f.kind === 'folder'
                ? 'Folders'
                : f.kind && 'Files',
        f.ext,
        f.within && 'Path includes ' + f.within,
        f.exclude && 'Excluding ' + f.exclude,
        f.min && 'At least ' + f.min + ' ' + unit,
        f.max && 'Up to ' + f.max + ' ' + unit,
        f.days && 'Modified in the last ' + (f.days === '1' ? '24 hours' : f.days + ' days'),
        f.from && 'Modified from ' + f.from,
        f.until && 'Through ' + f.until,
        f.tag && 'Tag contains ' + f.tag,
        f.flag && (f.flag === 'pick' ? 'Picked' : f.flag === 'reject' ? 'Rejected' : 'Unflagged'),
        f.colour && 'Colour · ' + f.colour,
        f.tags && 'Metadata contains ' + f.tags,
        f.taken && 'Captured on ' + f.taken,
    ]
        .filter(Boolean)
        .join(' · ');
}
export function ActiveFilters({ filters, clear }: { filters: Filters; clear: () => void }) {
    const summary = filterSummary(filters);
    return (
        <div className="applied-filters">
            <Button tone="quiet" compact title={summary} popoverTarget="search-options">
                <SlidersHorizontal />
                <span className="truncate">{summary}</span>
            </Button>
            <Icon label="Clear filters" icon={X} onClick={clear} />
        </div>
    );
}

type Apply = (filters?: Filters) => void;
function FilterForm({
    read,
    filters,
    apply,
    location,
}: {
    read: boolean;
    filters?: Filters;
    apply: Apply;
    location: string;
}) {
    const [draft, set] = useState<Filters>(filters ?? {});
    const [error, warn] = useState<{ field: keyof Filters; message: string }>();
    const errorId = useId();
    const form = useRef<HTMLFormElement>(null);
    useLayoutEffect(() => {
        if (!error) return;
        const field = form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
        field?.focus({ preventScroll: true });
        field?.closest('[role="group"]')?.scrollIntoView({ block: 'nearest' });
    }, [error]);
    function field(name: keyof Filters) {
        return {
            'aria-invalid': error?.field === name || undefined,
            'aria-describedby': error?.field === name ? errorId : undefined,
            value: draft[name] ?? '',
            onChange: (e: { target: { value: string } }) => {
                set({ ...draft, [name]: e.target.value });
                warn(undefined);
            },
        };
    }
    const folder = draft.kind === 'folder';
    const markingCount = folder
        ? 0
        : [draft.tags, draft.taken, draft.flag, draft.colour, draft.tag].filter(Boolean).length;
    return (
        <form
            className="search-form"
            ref={form}
            onSubmit={(e) => {
                e.preventDefault();
                const filters: Filters = {};
                for (const key of Object.keys(draft) as (keyof Filters)[]) {
                    const value = draft[key]?.trim();
                    if (
                        value &&
                        (!folder || ['within', 'exclude', 'kind', 'from', 'until', 'days'].includes(key))
                    )
                        filters[key] = value;
                }
                if (!filters.min && !filters.max) delete filters.unit;
                const actual = filterParams(filters);
                for (const field of ['min', 'max'] as const) {
                    const n = actual[field];
                    if (n && !Number.isSafeInteger(+n))
                        return warn({ field, message: 'Choose a smaller file size.' });
                }
                if (actual.min && actual.max && +actual.min > +actual.max)
                    return warn({ field: 'min', message: 'The minimum size must be at most the maximum.' });
                if (actual.from && actual.until && +actual.from >= +actual.until)
                    return warn({
                        field: 'from',
                        message: 'The end date must be on or after the start date.',
                    });
                apply(Object.keys(filters).length ? filters : undefined);
            }}
        >
            <div
                className="search-fields"
                onFocus={({ target }) => {
                    // WebKit may calculate keyboard scrolling against the
                    // collapsed disclosure before it lays out the new rows.
                    const row = target.closest('.search-photos label, .search-duplicates');
                    if (row)
                        requestAnimationFrame(() => {
                            if (target === document.activeElement) row.scrollIntoView({ block: 'nearest' });
                        });
                }}
            >
                <small className="search-location col-span-full" title={location}>
                    In <bdi>{location}</bdi> and subfolders
                </small>
                <label>
                    Show
                    <Select {...field('kind')}>
                        <option value="">All items</option>
                        <option value="file">Files</option>
                        <option value="folder">Folders</option>
                    </Select>
                </label>
                <label>
                    Extensions
                    <input
                        {...field('ext')}
                        disabled={folder}
                        placeholder="jpg, png, webp"
                        autoCapitalize="none"
                    />
                </label>
                <label>
                    Path includes
                    <input {...field('within')} placeholder="e.g. Projects" />
                </label>
                <label>
                    Path excludes
                    <input {...field('exclude')} placeholder="e.g. Archive" />
                </label>
                <div className="search-size" role="group" aria-label="File size">
                    <label>
                        Min. size
                        <input
                            {...field('min')}
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            disabled={folder}
                        />
                    </label>
                    <label>
                        Max. size
                        <input
                            {...field('max')}
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            disabled={folder}
                        />
                    </label>
                    <label>
                        Unit
                        <Select {...field('unit')} value={draft.unit || 'MB'} disabled={folder}>
                            {Object.keys(units).map((key) => (
                                <option key={key}>{key}</option>
                            ))}
                        </Select>
                    </label>
                    {error && (error.field === 'min' || error.field === 'max') && (
                        <p id={errorId} className="col-span-full" role="alert">
                            {error.message}
                        </p>
                    )}
                </div>
                <label className="col-span-full search-section">
                    Modified within
                    <Select
                        {...field('days')}
                        onChange={(e) => {
                            set({ ...draft, days: e.target.value, from: '', until: '' });
                            warn(undefined);
                        }}
                    >
                        <option value="">Date range</option>
                        <option value="1">Last 24 hours</option>
                        <option value="7">Last 7 days</option>
                        <option value="30">Last 30 days</option>
                        <option value="90">Last 90 days</option>
                    </Select>
                </label>
                <div className="search-dates col-span-full" role="group" aria-label="Modification date">
                    <label>
                        Modified from
                        <input {...field('from')} disabled={!!draft.days} type="date" />
                    </label>
                    <label>
                        Modified through
                        <input {...field('until')} disabled={!!draft.days} type="date" />
                    </label>
                    {error?.field === 'from' && (
                        <p id={errorId} className="col-span-full" role="alert">
                            {error.message}
                        </p>
                    )}
                </div>
                {read && (
                    <>
                        <details className="col-span-full search-photos" open={markingCount > 0}>
                            <summary>
                                Markings and metadata{markingCount > 0 && ' · ' + markingCount + ' active'}
                            </summary>
                            <div>
                                <label>
                                    Metadata
                                    <input
                                        {...field('tags')}
                                        placeholder="Camera or artist"
                                        disabled={folder}
                                    />
                                </label>
                                <label>
                                    Captured on
                                    <input {...field('taken')} type="date" disabled={folder} />
                                </label>
                                <label>
                                    Photo flag
                                    <Select {...field('flag')} disabled={folder}>
                                        {flagOptions}
                                    </Select>
                                </label>
                                <label>
                                    Colour label
                                    <Select {...field('colour')} disabled={folder}>
                                        {colourOptions}
                                    </Select>
                                </label>
                                <label className="col-span-full">
                                    Tags
                                    <input
                                        {...field('tag')}
                                        placeholder="Custom or embedded tag"
                                        disabled={folder}
                                        maxLength={80}
                                    />
                                </label>
                            </div>
                        </details>
                        <label className="search-duplicates">
                            <input
                                type="checkbox"
                                disabled={folder}
                                checked={!!draft.duplicates}
                                onChange={(e) =>
                                    set({
                                        ...draft,
                                        duplicates: e.target.checked ? '1' : '',
                                        integrity: '',
                                    })
                                }
                            />
                            Duplicate files only
                        </label>
                        {draft.integrity && (
                            <label className="search-duplicates">
                                <input
                                    type="checkbox"
                                    disabled={folder}
                                    checked
                                    onChange={() => set({ ...draft, integrity: '' })}
                                />
                                Integrity issues only
                            </label>
                        )}
                    </>
                )}
            </div>
            <div className="search-submit">
                <Button tone="quiet" onClick={() => apply()}>
                    Clear filters
                </Button>
                <Button type="submit">Apply filters</Button>
            </div>
        </form>
    );
}

type IndexStatus = {
    scanning: boolean;
    processing: boolean;
    failed: boolean;
    verify: boolean;
    manage: boolean;
    total: number;
    files: number;
    hashed: number;
    suspect: number;
    scanned: number;
};
function indexStatus(volume: string, signal?: AbortSignal) {
    return api<IndexStatus>('/index' + params({ volume }), undefined, 'GET', signal);
}
function incomplete(s: IndexStatus, content = true) {
    return s.scanning || !s.scanned || (content && s.hashed < s.files) || s.failed;
}

function useIndexStatus(id: string, content: boolean, refresh: () => void, version = 0) {
    const [status, set] = useState<IndexStatus>();
    const [error, warn] = useState('');
    useEffect(() => {
        const c = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        let pending = !!version;
        async function load() {
            try {
                const s = await indexStatus(id, c.signal);
                if (c.signal.aborted) return;
                set(s);
                if (s.scanning || (content && s.processing) || (!s.failed && incomplete(s, content))) {
                    pending = true;
                    timer = setTimeout(load, 2500);
                } else if (pending) refresh();
            } catch (err) {
                if (!c.signal.aborted) warn(message(err));
            }
        }
        load();
        return () => {
            c.abort();
            clearTimeout(timer);
        };
    }, [id, version, content, refresh]);
    return { status, error, warn };
}

function IndexPane({
    volume,
    issues,
    refresh,
    onReady,
}: {
    volume: Volume;
    issues: () => void;
    refresh: () => void;
    onReady: () => void;
}) {
    const [busy, saving] = useState(false);
    const [version, reload] = useState(0);
    const [draft, edit] = useState<boolean>();
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [notice, saved] = useSaveNotice();
    const [saveError, saveFailed] = useState('');
    const read = !!(volume.Rights & 2);
    const { status: s, error, warn } = useIndexStatus(volume.ID, read, refresh, version);
    const ready = !!s || !!error;
    useLayoutEffect(() => {
        if (ready) onReady();
    }, [ready, onReady]);
    const dirty = draft !== undefined && draft !== s?.verify;
    const unsaved = useUnsavedChanges(dirty);
    function change(value?: boolean) {
        edit(value);
        saveFailed('');
        saved('');
    }
    async function update(options: { check?: boolean; verify?: boolean }) {
        saving(true);
        warn('');
        try {
            await api('/index', { volume: volume.ID, ...options });
            if (options.verify !== undefined) {
                edit(undefined);
                saved('Settings saved');
            }
            reload((v) => v + 1);
        } catch (e) {
            if (options.verify !== undefined) saveFailed(message(e));
            else warn(message(e));
        } finally {
            saving(false);
        }
    }
    return (
        <form
            className="stack search-details"
            id="index-settings-form"
            {...unsaved}
            onSubmit={(e) => {
                e.preventDefault();
                if (!busy && dirty) void update({ verify: draft });
            }}
        >
            {error && (
                <LoadError
                    retry={() => {
                        warn('');
                        reload((v) => v + 1);
                    }}
                >
                    {error}
                </LoadError>
            )}
            {s ? (
                <>
                    <div role="status">
                        <h2>
                            {s.scanning
                                ? 'Scanning folders…'
                                : s.processing
                                  ? 'Checking files…'
                                  : s.failed
                                    ? 'Scan incomplete'
                                    : !s.scanned
                                      ? 'Waiting to scan'
                                      : 'Search index'}
                        </h2>
                        <p>
                            {s.total.toLocaleString()} items in <bdi>{volume.Name}</bdi>
                        </p>
                        {read && (
                            <p>
                                {s.hashed.toLocaleString()} of {s.files.toLocaleString()} files fingerprinted
                            </p>
                        )}
                        {!!s.scanned && (
                            <small>Last scan {new Date(s.scanned * 1000).toLocaleString()}</small>
                        )}
                        {s.failed && (
                            <p role="alert">
                                The server couldn’t index everything. Results may be incomplete.
                            </p>
                        )}
                    </div>
                    {s.suspect > 0 && (
                        <div>
                            <p role="alert">
                                {s.suspect.toLocaleString()}{' '}
                                {s.suspect === 1 ? 'file differs' : 'files differ'} from the recorded
                                contents.
                            </p>
                            <Button tone="secondary" compact onClick={issues}>
                                Show integrity issues
                            </Button>
                        </div>
                    )}
                    {s.manage && read && (
                        <>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={draft ?? s.verify}
                                    disabled={busy}
                                    onChange={(e) =>
                                        change(e.target.checked === s.verify ? undefined : e.target.checked)
                                    }
                                />
                                <span>
                                    Check integrity weekly
                                    <small>
                                        Reads the files on this drive again to detect unexpected changes.
                                        Large drives can take a while.
                                    </small>
                                </span>
                            </label>
                            <div className="search-actions">
                                <Button
                                    tone="secondary"
                                    disabled={busy || s.scanning}
                                    onClick={() => update({})}
                                >
                                    <RefreshCw /> Rescan drive
                                </Button>
                                <Button
                                    tone="secondary"
                                    disabled={busy || s.processing || s.scanning}
                                    onClick={() => update({ check: true })}
                                >
                                    Check integrity now
                                </Button>
                            </div>
                        </>
                    )}
                </>
            ) : (
                !error && <p role="status">Checking index…</p>
            )}
            <div ref={setFooter} className="admin-save index-save" />
            <SaveBar
                target={footer}
                count={dirty ? 1 : 0}
                busy={busy}
                discard={() => change()}
                form="index-settings-form"
                error={saveError}
                notice={notice}
            />
        </form>
    );
}

export function IndexHint({
    volume,
    content,
    refresh,
}: {
    volume: string;
    content: boolean;
    refresh: () => void;
}) {
    const { status } = useIndexStatus(volume, content, refresh);
    if (!status || !incomplete(status, content)) return null;
    return (
        <small role="status" className="index-hint">
            {status.failed ? 'Scan incomplete.' : 'Indexing…'} Some results may be missing.
        </small>
    );
}

type Locate = (path: string, volume: string) => void;
async function fingerprint(file: File, signal: AbortSignal, progress: (n: number) => void) {
    const chunk = uploadChunk(file.size);
    const hashes = await uploadParts(file, chunk).hashes(signal, (_, end) => {
        if (!signal.aborted) progress(end);
    });
    signal.throwIfAborted();
    return digest(file.size + ':' + chunk + ':' + hashes.join(''));
}

type Match = { volume: Volume; page?: Page; partial?: boolean; error?: string };
function FileMatches({
    file,
    volumes,
    locate,
    reset,
}: {
    file: File;
    volumes: Volume[];
    locate: Locate;
    reset: () => void;
}) {
    const [result, set] = useState<Match[]>([]);
    const [progress, done] = useState(0);
    const [error, warn] = useState('');
    const [version, reload] = useState(0);
    const [more, loading] = useState(false);
    const key = useRef<{ file: File; value: string }>(undefined);
    const work = useRef<AbortController | null>(null);
    // Profile polling can replace volume objects while the file is being checked.
    const drives = JSON.stringify(volumes.map((v) => [v.ID, v.Name]));
    const page = (volume: string, signal: AbortSignal, cursor = '') =>
        api<Page>('/files' + params({ volume, match: key.current!.value, cursor }), undefined, 'GET', signal);
    useEffect(() => {
        const c = new AbortController();
        work.current = c;
        set([]);
        warn('');
        async function run() {
            if (key.current?.file !== file) {
                done(0);
                const value = await fingerprint(file, c.signal, done);
                if (c.signal.aborted) return;
                key.current = { file, value };
            }
            for (const volume of volumes) {
                if (c.signal.aborted) return;
                try {
                    const [p, status] = await Promise.all([
                        page(volume.ID, c.signal),
                        indexStatus(volume.ID, c.signal),
                    ]);
                    if (!c.signal.aborted)
                        set((old) => [...old, { volume, page: p, partial: incomplete(status) }]);
                } catch (e) {
                    if (!c.signal.aborted) set((old) => [...old, { volume, error: message(e) }]);
                }
            }
        }
        run().catch((e) => {
            if (!c.signal.aborted) warn(message(e));
        });
        return () => c.abort();
    }, [file, drives, version]);
    async function next(m: Match) {
        const signal = work.current!.signal;
        loading(true);
        try {
            const p = await page(m.volume.ID, signal, m.page!.cursor);
            if (!signal.aborted)
                set((old) =>
                    old.map((x) =>
                        x === m ? { ...x, page: { ...p, items: [...x.page!.items, ...p.items] } } : x,
                    ),
                );
        } catch (e) {
            if (!signal.aborted) warn(message(e));
        } finally {
            loading(false);
        }
    }
    const pending = progress < file.size;
    const complete = result.length === volumes.length;
    const matches = result.reduce((sum, m) => sum + (m.page?.total ?? 0), 0);
    return (
        <div className="stack search-details">
            <div role="status">
                <strong>{file.name}</strong>
                {pending ? (
                    <>
                        <Progress value={progress} max={file.size} />
                        <small>
                            Checking {bytes(progress)} of {bytes(file.size)}…
                        </small>
                    </>
                ) : !complete ? (
                    <small>
                        Searching {result.length} of {volumes.length} drives…
                    </small>
                ) : (
                    <p>
                        {matches
                            ? matches + (matches === 1 ? ' match' : ' matches')
                            : 'No matches in the files checked'}
                    </p>
                )}
            </div>
            {error && <p role="alert">{error}</p>}
            {result.map((m) =>
                !m.page?.items.length && !m.error && !m.partial ? null : (
                    <section key={m.volume.ID} className="match-drive">
                        <h3>{m.volume.Name}</h3>
                        {m.error && <p role="alert">{m.error}</p>}
                        {m.partial && <small>Some files haven’t been indexed yet.</small>}
                        {m.page?.items.map((f) => (
                            <button
                                key={f.ID}
                                aria-label={'Show in folder · ' + m.volume.Name + '/' + f.Path}
                                title="Show in folder"
                                className="match-row"
                                onClick={() => locate(f.Path, m.volume.ID)}
                            >
                                <FolderOpen />
                                <bdi>{f.Path}</bdi>
                            </button>
                        ))}
                        {m.page?.cursor && (
                            <Button tone="secondary" compact disabled={more} onClick={() => next(m)}>
                                Load more
                            </Button>
                        )}
                    </section>
                ),
            )}
            <div className="search-actions">
                <Button tone="secondary" onClick={reset}>
                    {complete ? 'Choose another file' : 'Cancel'}
                </Button>
                {(complete || error) && (
                    <Button tone="quiet" disabled={more} onClick={() => reload((v) => v + 1)}>
                        Try again
                    </Button>
                )}
            </div>
        </div>
    );
}

type Props = {
    term: string;
    volume: Volume;
    volumes: Volume[];
    filters?: Filters;
    location: string;
    apply: Apply;
    locate: Locate;
    issues: () => void;
    refresh: () => void;
};
const modes = ['Filters', 'All drives', 'Match file', 'Index'] as const;
type Mode = (typeof modes)[number];
export function Finder({ tools, children }: { tools?: Props; children: ReactNode }) {
    const bar = useRef<HTMLDivElement>(null);
    const popover = useRef<HTMLDivElement>(null);
    const [mode, choose] = useState<Mode>();
    const tabs = useTabIndicator(mode || '');
    function switchMode(name: Mode) {
        if (name === mode) return;
        const panel = popover.current;
        if (panel && mode) {
            const height = panel.getBoundingClientRect().height;
            stop(panel, 'height');
            panel.style.height = height + 'px';
        }
        choose(name);
    }
    const fitPanel = useCallback(() => {
        const panel = popover.current;
        if (!panel?.style.height || !panel.matches(':popover-open')) return;
        const from = panel.getBoundingClientRect().height;
        panel.style.removeProperty('height');
        if (reducedMotion()) return;
        const to = panel.getBoundingClientRect().height;
        if (from !== to)
            void play(panel, { height: [from + 'px', to + 'px'], overflow: ['hidden', 'hidden'] }, 0.24, {
                nextFrame: true,
            });
    }, []);
    const [drag, hover] = useState(false);
    const [file, pick] = useState<File>();
    const [error, warn] = useState('');
    const readable = tools?.volumes.filter((v) => (v.Rights & 3) === 3) ?? [];
    const read = !!tools && !!(tools.volume.Rights & 2);
    const close = () => popover.current?.hidePopover();
    useLayoutEffect(() => {
        if (!mode) return;
        const panel = popover.current!;
        const position = () => {
            const rect = bar.current!.getBoundingClientRect();
            panel.style.setProperty('--search-left', rect.left + 'px');
            panel.style.setProperty('--search-top', rect.bottom + 6 + 'px');
        };
        position();
        if (panel.style.height) {
            if (mode !== 'Index') fitPanel();
            const body = panel.children[1];
            if (body instanceof HTMLElement && !reducedMotion())
                void play(body, { opacity: ['0', '1'], transform: ['translateY(4px)', 'none'] }, 0.17, {
                    nextFrame: true,
                });
        }
        panel.scrollTop = 0;
        panel.querySelector<HTMLElement>('button[aria-pressed=true]')?.focus({ preventScroll: true });
        window.addEventListener('resize', position);
        return () => window.removeEventListener('resize', position);
    }, [mode, fitPanel]);
    function drop(e: DragEvent) {
        if (!tools || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        hover(false);
        if (!readable.length) return;
        if (!popover.current!.matches(':popover-open')) popover.current!.showPopover();
        switchMode('Match file');
        const valid =
            e.dataTransfer.files.length === 1 && !e.dataTransfer.items[0]?.webkitGetAsEntry?.()?.isDirectory;
        pick(valid ? e.dataTransfer.files[0] : undefined);
        warn(valid ? '' : 'Drop one file at a time.');
    }
    return (
        <div
            ref={bar}
            className="finder"
            data-match={drag || undefined}
            onDragOver={(e) => {
                if (!tools || !e.dataTransfer.types.includes('Files')) return;
                e.preventDefault();
                hover(!!readable.length);
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) hover(false);
            }}
            onDrop={drop}
        >
            {children}
            {tools && (
                <>
                    <Icon
                        icon={SlidersHorizontal}
                        active={!!tools.filters || !!mode}
                        label="Search options"
                        popoverTarget="search-options"
                    />
                    {drag && (
                        <span className="match-prompt">
                            <FileSearch />
                            Drop to find matches
                        </span>
                    )}
                    {createPortal(
                        <div
                            id="search-options"
                            ref={popover}
                            popover="auto"
                            className="search-panel"
                            role="dialog"
                            aria-label="Search options"
                            onBeforeToggle={(e) => {
                                const panel = e.currentTarget;
                                if (e.newState === 'open') {
                                    stop(panel, 'height');
                                    panel.style.removeProperty('height');
                                    choose('Filters');
                                    pick(undefined);
                                    warn('');
                                } else {
                                    void Promise.allSettled(
                                        panel.getAnimations().map((a) => a.finished),
                                    ).then(() => {
                                        if (panel.matches(':popover-open')) return;
                                        choose(undefined);
                                        pick(undefined);
                                        warn('');
                                    });
                                }
                            }}
                            onDragOver={(e) => {
                                if (e.dataTransfer.types.includes('Files')) e.preventDefault();
                            }}
                            onDrop={drop}
                        >
                            <div ref={tabs} className="search-modes">
                                {modes.map((name) =>
                                    name === 'Match file' && !readable.length ? null : (
                                        <Button
                                            key={name}
                                            compact
                                            tone="quiet"
                                            aria-pressed={mode === name}
                                            onClick={() => switchMode(name)}
                                        >
                                            {name}
                                        </Button>
                                    ),
                                )}
                                <Icon label="Close search options" icon={X} onClick={close} />
                            </div>
                            {mode === 'All drives' && (
                                <DriveSearch
                                    volumes={tools.volumes}
                                    initial={tools.term}
                                    locate={(p, id) => {
                                        close();
                                        tools.locate(p, id);
                                    }}
                                />
                            )}
                            {mode === 'Filters' && (
                                <>
                                    <FilterForm
                                        location={tools.location}
                                        read={read}
                                        filters={tools.filters}
                                        apply={(f) => {
                                            tools.apply(f);
                                            close();
                                        }}
                                    />
                                </>
                            )}
                            {mode === 'Match file' &&
                                (file ? (
                                    <FileMatches
                                        key={file.name + file.lastModified + file.size}
                                        file={file}
                                        volumes={readable}
                                        reset={() => pick(undefined)}
                                        locate={(p, id) => {
                                            close();
                                            tools.locate(p, id);
                                        }}
                                    />
                                ) : (
                                    <div className="stack search-details">
                                        <p>
                                            Find identical files across your readable drives. Only a
                                            fingerprint is sent to the server.
                                        </p>
                                        <label className="match-picker">
                                            <FileSearch /> Choose a file or drop it here
                                            <input
                                                type="file"
                                                className="sr-only"
                                                onChange={(e) => {
                                                    pick(e.target.files?.[0]);
                                                    warn('');
                                                }}
                                            />
                                        </label>
                                        {error && <p role="alert">{error}</p>}
                                    </div>
                                ))}
                            {mode === 'Index' && (
                                <IndexPane
                                    volume={tools.volume}
                                    refresh={tools.refresh}
                                    onReady={fitPanel}
                                    issues={() => {
                                        close();
                                        tools.issues();
                                    }}
                                />
                            )}
                        </div>,
                        document.body,
                    )}
                </>
            )}
        </div>
    );
}
