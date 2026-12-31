import { useState, useEffect, useLayoutEffect, useId, useRef } from 'react';
import { ArrowLeft, ChevronRight, Folder as FolderIcon, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { api, parentPath, join, message, params, type BrowseDefaults, type Page } from './api';
import { BrowseFields } from './Browsing';
import { Button, Icon, LoadError, Select } from './controls';
import { FieldReveal, FoldingBar } from './Reveal';
import { finishMotion, useChangeMotion } from './motion';

type Principal = { id: string; name: string; admin?: number };
export type FolderRule = { Principal: string; Path: string; Rights: number };
type Rules = {
    Browsing: BrowseDefaults | null;
    Revision: number;
    Retention: number;
    Deduplication: 'automatic' | 'hardlink' | 'disabled';
    HideHidden: boolean;
    Live: boolean;
    SharePhotoFlags: boolean;
    SharePhotoTags: boolean;
    Organize: string;
    MaxFiles: number;
    HourFiles: number;
    MinSize: number;
    MaxSize: number;
    HourBytes: number;
    Free: number;
    Folders: FolderRule[] | null;
};
const sizes = [
    ['MinSize', 'Minimum file size'],
    ['MaxSize', 'Maximum file size'],
    ['Free', 'Keep free on disk'],
    ['HourBytes', 'Per person per hour'],
] as const;
const counts = [
    ['MaxFiles', 'Files on drive'],
    ['HourFiles', 'Files per person per hour'],
] as const;

function differences(a: Rules, b: Rules) {
    const fields = Object.keys(a) as (keyof Rules)[];
    let count = fields.filter(
        (k) => k !== 'Revision' && k !== 'Folders' && k !== 'Browsing' && a[k] !== b[k],
    ).length;
    const before = a.Browsing,
        after = b.Browsing;
    if (before && after) {
        count += (Object.keys(before) as (keyof BrowseDefaults)[]).filter(
            (k) => before[k] !== after[k],
        ).length;
    } else if (before !== after) count++;
    const from = a.Folders ?? [],
        to = b.Folders ?? [];
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
        const left = from[i],
            right = to[i];
        if (!left || !right) {
            count++;
            continue;
        }
        count += Number(left.Principal !== right.Principal) + Number(left.Path !== right.Path);
        const changed = left.Rights ^ right.Rights;
        for (let bit = 1; bit <= 32; bit *= 2) if (changed & bit) count++;
    }
    return count;
}

export function useDriveRules(id: string | undefined, edited: () => void) {
    const [state, set] = useState<{ id: string; saved: Rules; draft: Rules }>();
    const [reset, resetInputs] = useState(0),
        [error, fail] = useState(''),
        [retry, reload] = useState(0);
    const endpoint = '/rules' + params({ volume: id ?? '' });
    useEffect(() => {
        const c = new AbortController();
        set(undefined);
        fail('');
        if (id)
            api<Rules>(endpoint, undefined, 'GET', c.signal)
                .then((next) => {
                    if (!c.signal.aborted) set({ id, saved: next, draft: next });
                })
                .catch((e) => {
                    if (!c.signal.aborted) fail(message(e));
                });
        return () => c.abort();
    }, [id, retry]);
    const active = state?.id === id ? state : undefined;
    function patch(changes: Partial<Rules>) {
        if (!active) return;
        set({ ...active, draft: { ...active.draft, ...changes } });
        edited();
    }
    function discard() {
        if (active) set({ ...active, draft: active.saved });
        resetInputs((n) => n + 1);
    }
    async function save() {
        if (!active) return;
        const next = await api<Rules>(endpoint, active.draft, 'PUT');
        set({ id: active.id, saved: next, draft: next });
        resetInputs((n) => n + 1);
    }
    const count = active ? differences(active.saved, active.draft) : 0;
    return {
        draft: active?.draft,
        saved: active?.saved,
        count,
        save,
        discard,
        patch,
        reset,
        error,
        retry: () => reload((n) => n + 1),
    };
}

export function pathProblem(path: string) {
    if (!path) return 'Choose a folder or enter its path within this drive.';
    if (path.startsWith('/')) return 'Start with the folder name. Remove the leading slash.';
    if (path.endsWith('/')) return 'Remove the trailing slash.';
    if (path.includes('//')) return 'Use a single slash between folders.';
    if (path.includes('\\')) return 'Separate folders with a forward slash (/).';
    const parts = path.split('/');
    if (parts.some((part) => part === '.' || part === '..'))
        return 'Use folder names without . or .. segments.';
    if (parts.some((part) => part.toLowerCase().startsWith('.lunaris')))
        return 'Names starting with .lunaris are reserved.';
    const utf8 = new TextEncoder();
    if (utf8.encode(path).length > 4096) return 'Keep the full path within 4,096 bytes.';
    if (parts.some((part) => utf8.encode(part).length > 255))
        return 'Keep each folder name within 255 bytes.';
    return '';
}

type Drive = { id: string; name: string };

function FolderPicker({ drive, choose }: { drive: Drive; choose: (path: string) => void }) {
    const [path, open] = useState('');
    const [page, set] = useState<Page>();
    const [error, fail] = useState('');
    const [cursor, more] = useState('');
    const [attempt, retry] = useState(0);
    const [loading, load] = useState(false);
    const heading = useRef<HTMLDivElement>(null);
    const picker = useChangeMotion<HTMLDivElement>(page && !cursor ? path : undefined);
    useEffect(() => {
        const c = new AbortController();
        load(true);
        fail('');
        api<Page>(
            '/files' + params({ volume: drive.id, path, cursor, dirs: '1', hidden: '1' }),
            undefined,
            'GET',
            c.signal,
        )
            .then((next) => {
                if (!c.signal.aborted)
                    set((prev) =>
                        cursor && prev ? { ...next, items: [...prev.items, ...next.items] } : next,
                    );
            })
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            })
            .finally(() => {
                if (!c.signal.aborted) load(false);
            });
        return () => c.abort();
    }, [drive.id, path, cursor, attempt]);
    function browse(next: string) {
        more('');
        set(undefined);
        open(next);
        heading.current?.focus();
    }
    return (
        <div ref={picker} className="rule-picker">
            <div className="flex items-center gap-2" tabIndex={-1} ref={heading}>
                {path && (
                    <Icon label="Up one level" icon={ArrowLeft} onClick={() => browse(parentPath(path))} />
                )}
                <bdi className="wrap-anywhere">{join(drive.name, path)}</bdi>
            </div>
            {page?.items.map((item) => (
                <div key={item.Path} className="flex items-center">
                    <button
                        type="button"
                        className="flex-1 min-w-0 text-left"
                        onClick={() => choose(item.Path)}
                    >
                        <FolderIcon />
                        <bdi className="wrap-anywhere">{item.Name}</bdi>
                    </button>
                    {item.HasSubfolders && (
                        <Icon
                            label={'Open ' + item.Name}
                            icon={ChevronRight}
                            onClick={() => browse(item.Path)}
                        />
                    )}
                </div>
            ))}
            {loading ? (
                <small className="page-loading" role="status">
                    Loading folders…
                </small>
            ) : error ? (
                <LoadError retry={() => retry((n) => n + 1)}>{error}</LoadError>
            ) : page?.cursor ? (
                <Button compact tone="quiet" onClick={() => more(page.cursor)}>
                    More folders
                </Button>
            ) : (
                page &&
                !page.items.length && <small>No folders here. You can enter a future path above.</small>
            )}
        </div>
    );
}

function FolderPath({ drive, path, change }: { drive: Drive; path: string; change: (path: string) => void }) {
    const [browsing, browse] = useState(false);
    const [touched, touch] = useState(false);
    const [target, set] = useState<{ path: string; kind: string }>();
    const hint = useId();
    const input = useRef<HTMLInputElement>(null);
    const problem = pathProblem(path);
    const repeated = path.startsWith(drive.name + '/');
    useLayoutEffect(() => input.current?.setCustomValidity(problem), [problem]);
    useEffect(() => {
        if (!touched || problem) return;
        const c = new AbortController();
        const timer = setTimeout(() => {
            api<{ kind: string }>(
                '/rules/target' + params({ volume: drive.id, path }),
                undefined,
                'GET',
                c.signal,
            )
                .then(({ kind }) => {
                    if (!c.signal.aborted) set({ path, kind });
                })
                .catch(() => {
                    if (!c.signal.aborted) set({ path, kind: 'unknown' });
                });
        }, 220);
        return () => {
            clearTimeout(timer);
            c.abort();
        };
    }, [drive.id, path, touched, problem]);
    const kind = target?.path === path ? target.kind : undefined;
    function choose(value: string) {
        touch(true);
        change(value);
        browse(false);
        input.current?.focus();
    }
    return (
        <div className="rule-folder min-w-0">
            <label htmlFor={hint + '-path'}>Folder path</label>
            <div className="flex gap-2 items-center">
                <span className="rule-prefix" title={drive.name}>
                    <bdi>{drive.name}</bdi> /
                </span>
                <input
                    ref={input}
                    id={hint + '-path'}
                    className="min-w-0 flex-1"
                    value={path}
                    placeholder="Accounts/Invoices"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby={hint}
                    aria-invalid={!!problem && touched}
                    onFocus={() => touch(true)}
                    onChange={(e) => {
                        touch(true);
                        change(e.target.value);
                    }}
                    onInvalid={(e) => {
                        touch(true);
                        const details = e.currentTarget.closest('details');
                        if (details) details.open = true;
                    }}
                />
                <Icon
                    icon={FolderOpen}
                    label="Browse folders"
                    aria-expanded={browsing}
                    onClick={() => browse(!browsing)}
                />
            </div>
            <small id={hint} className="wrap-anywhere" role="status">
                {problem ? (
                    <span className={touched ? 'destructive' : ''}>{problem}</span>
                ) : (
                    <>
                        Applies to{' '}
                        <bdi>
                            {drive.name} / {path}
                        </bdi>
                        .
                        {kind === 'missing' &&
                            ' This path does not exist yet. The rule will apply if it is created.'}
                        {kind === 'file' && ' This path points to a file.'}
                        {kind === 'unknown' && ' Could not check whether this path exists.'}
                        {repeated && (
                            <>
                                {' '}
                                The drive name is already included.{' '}
                                <button
                                    type="button"
                                    className="text-link"
                                    onClick={() => choose(path.slice(drive.name.length + 1))}
                                >
                                    Remove repeated name
                                </button>
                            </>
                        )}
                    </>
                )}
            </small>
            <FieldReveal>{browsing && <FolderPicker drive={drive} choose={choose} />}</FieldReveal>
        </div>
    );
}

export function DriveRules({
    drive,
    defaults,
    rules,
    users,
    groups,
    busy,
}: {
    drive?: Drive;
    defaults: BrowseDefaults;
    rules: ReturnType<typeof useDriveRules>;
    users?: Principal[];
    groups?: Principal[];
    busy: boolean;
}) {
    const { draft, patch, reset, error } = rules;
    const deduplicationHint = useId();
    const hint = useChangeMotion<HTMLElement>(draft?.Deduplication);
    const deduplication = useRef<HTMLSelectElement>(null);
    useLayoutEffect(() => {
        const field = deduplication.current;
        if (draft?.Deduplication !== 'hardlink' || !field || document.activeElement !== field) return;
        // Keyboard input can reach the select before the expanding panel has room to scroll.
        const panel = field.closest('details');
        if (panel) finishMotion(panel);
        document.getElementById(deduplicationHint)?.scrollIntoView({ block: 'nearest' });
    }, [draft?.Deduplication, deduplicationHint]);
    const folders = draft?.Folders ?? [];
    function update(index: number, changes: Partial<FolderRule>) {
        patch({ Folders: folders.map((f, i) => (i === index ? { ...f, ...changes } : f)) });
    }
    const accounts = users?.filter((u) => !u.admin) ?? [];
    return (
        <details className="review drive-rules my-5">
            <summary className="font-semibold">
                {users ? 'Drive rules' : 'Private files · Drive rules'}
                {rules.count > 0 ? ' · ' + rules.count : ''}
            </summary>
            {!draft && !error && <p role="status">Loading rules…</p>}
            {draft && (
                <fieldset className="stack mt-4" disabled={busy}>
                    <h2>Trash and versions</h2>
                    <label>
                        Keep deleted files and previous versions
                        <Select
                            value={draft.Retention}
                            onChange={(e) => patch({ Retention: +e.target.value })}
                        >
                            <option value="0">Off · Delete permanently</option>
                            {[...new Set([7, 30, 90, 365, draft.Retention])].filter(Boolean).map((days) => (
                                <option value={days} key={days}>
                                    {days} days
                                </option>
                            ))}
                        </Select>
                    </label>
                    <small>
                        History takes space on this drive. Changing this period affects future changes only.
                        {users
                            ? ' Only the person who made a change and administrators with access can see it.'
                            : ''}
                    </small>
                    {users && (
                        <>
                            <h2>File markings</h2>
                            <label className="check">
                                <input
                                    type="checkbox"
                                    checked={draft.SharePhotoFlags}
                                    onChange={(e) => patch({ SharePhotoFlags: e.target.checked })}
                                />
                                Share flags and colour labels
                            </label>
                            <label className="check">
                                <input
                                    type="checkbox"
                                    checked={draft.SharePhotoTags}
                                    onChange={(e) => patch({ SharePhotoTags: e.target.checked })}
                                />
                                Share custom tags
                            </label>
                            <small>
                                Readers can see shared markings. Writers can edit them. Switching keeps
                                personal and shared markings separate. Tags embedded in a photo are always
                                visible to readers.
                            </small>
                        </>
                    )}
                    <h2>File browsing defaults</h2>
                    <label className="check">
                        <input
                            type="checkbox"
                            checked={!!draft.Browsing}
                            onChange={(e) =>
                                patch({
                                    Browsing: e.target.checked ? (rules.saved?.Browsing ?? defaults) : null,
                                })
                            }
                        />
                        Override server defaults for this drive
                    </label>
                    <FieldReveal>
                        {draft.Browsing && (
                            <BrowseFields value={draft.Browsing} change={(Browsing) => patch({ Browsing })} />
                        )}
                    </FieldReveal>
                    <h2>Uploads</h2>
                    <label>
                        Deduplication
                        <Select
                            ref={deduplication}
                            aria-describedby={deduplicationHint}
                            value={draft.Deduplication}
                            onChange={(e) =>
                                patch({ Deduplication: e.target.value as Rules['Deduplication'] })
                            }
                        >
                            <option value="automatic">Automatic</option>
                            <option value="hardlink">Hard links</option>
                            <option value="disabled">Disabled</option>
                        </Select>
                    </label>
                    <small ref={hint} id={deduplicationHint} className="scroll-mb-24" aria-live="polite">
                        {draft.Deduplication === 'hardlink' ? (
                            <>
                                <b>
                                    Editing a linked file in place outside Lunaris changes every linked copy.
                                </b>{' '}
                                Use only on drives managed by Lunaris. If cloning is unavailable, matching
                                uploads by the same owner can share a hard link.
                            </>
                        ) : draft.Deduplication === 'disabled' ? (
                            'Store a full copy of each duplicate. Lunaris can still skip uploading matching bytes.'
                        ) : (
                            'Clone matching files when the filesystem supports it. Otherwise, make a full copy. Each file can be edited independently.'
                        )}
                        {rules.saved?.Deduplication === 'hardlink' && draft.Deduplication !== 'hardlink'
                            ? ' Existing hard links stay linked.'
                            : ''}
                    </small>
                    <label>
                        Organize browser and guest uploads
                        <Select value={draft.Organize} onChange={(e) => patch({ Organize: e.target.value })}>
                            <option value="">Keep the chosen folder</option>
                            <option value="month">Add year / month</option>
                            <option value="day">Add year / month / day</option>
                        </Select>
                    </label>
                    <FoldingBar>
                        {draft.Organize && <small>Dates use UTC when an upload starts.</small>}
                    </FoldingBar>
                    {users && (
                        <label className="check">
                            <input
                                type="checkbox"
                                checked={draft.Live}
                                onChange={(e) => patch({ Live: e.target.checked })}
                            />{' '}
                            Let readers see and download incoming transfers
                        </label>
                    )}
                    <details>
                        <summary>Upload limits</summary>
                        <small className="mt-2">
                            Leave fields empty for no limit. Guest uploads count toward the link owner’s
                            limits.
                        </small>
                        <div className="field-pair mt-3">
                            {counts.map(([key, title]) => (
                                <label key={key}>
                                    {title}
                                    <input
                                        type="number"
                                        placeholder="Unlimited"
                                        min="0"
                                        max={Number.MAX_SAFE_INTEGER}
                                        value={draft[key] || ''}
                                        onChange={(e) => patch({ [key]: Number(e.target.value) })}
                                    />
                                </label>
                            ))}
                            {sizes.map(([key, title]) => (
                                <label key={key}>
                                    {title} (MB)
                                    <input
                                        type="number"
                                        placeholder="No limit"
                                        min="0"
                                        step="any"
                                        max={Number.MAX_SAFE_INTEGER / 1048576}
                                        key={draft.Revision + '-' + reset}
                                        defaultValue={draft[key] ? draft[key] / 1048576 : ''}
                                        onChange={(e) =>
                                            patch({ [key]: Math.round(Number(e.target.value) * 1048576) })
                                        }
                                    />
                                </label>
                            ))}
                        </div>
                    </details>
                    {users && drive && (
                        <>
                            <h2>Folder access</h2>
                            <label className="check">
                                <input
                                    type="checkbox"
                                    checked={draft.HideHidden}
                                    onChange={(e) => patch({ HideHidden: e.target.checked })}
                                />{' '}
                                Hide dotfiles and dot folders from non-administrators
                            </label>
                            <small>
                                Choose a folder or enter its path without the drive name. Rules can only
                                narrow drive access. Each applies to the path and all its contents. If several
                                rules match, only permissions allowed by all of them remain.
                            </small>
                            {folders.map((rule, i) => (
                                <div className="stack border-t border-[var(--edge)] pt-3" key={i}>
                                    <div className="field-pair">
                                        <FolderPath
                                            drive={drive}
                                            path={rule.Path}
                                            change={(Path) => update(i, { Path })}
                                        />
                                        <label>
                                            Restrict access for
                                            <Select
                                                required
                                                value={rule.Principal}
                                                onChange={(e) => update(i, { Principal: e.target.value })}
                                            >
                                                <option value="">Choose user or group</option>
                                                {accounts.map((u) => (
                                                    <option value={u.id} key={u.id}>
                                                        {u.name}
                                                    </option>
                                                ))}
                                                {groups?.map((g) => (
                                                    <option value={g.id} key={g.id}>
                                                        Group · {g.name}
                                                    </option>
                                                ))}
                                            </Select>
                                        </label>
                                    </div>
                                    <div className="flex gap-x-4 gap-y-1 flex-wrap items-center">
                                        {['List', 'Read', 'Write', 'Delete', 'Share', 'Move'].map((k, n) => (
                                            <label className="check" key={k}>
                                                <input
                                                    type="checkbox"
                                                    checked={!!(rule.Rights & (1 << n))}
                                                    onChange={() =>
                                                        update(i, { Rights: rule.Rights ^ (1 << n) })
                                                    }
                                                />
                                                {k}
                                            </label>
                                        ))}
                                        <Button
                                            compact
                                            tone="quiet"
                                            aria-label="Remove restriction"
                                            onClick={() =>
                                                patch({ Folders: folders.filter((_, j) => i !== j) })
                                            }
                                        >
                                            <Trash2 />
                                            Remove
                                        </Button>
                                    </div>
                                    {!rule.Rights && <small>All access to this path is blocked.</small>}
                                </div>
                            ))}
                            <div>
                                <Button
                                    compact
                                    tone="secondary"
                                    onClick={() =>
                                        patch({
                                            Folders: [...folders, { Path: '', Principal: '', Rights: 3 }],
                                        })
                                    }
                                >
                                    <Plus />
                                    Restrict a folder
                                </Button>
                            </div>
                        </>
                    )}
                </fieldset>
            )}
            {error && <LoadError retry={rules.retry}>{error}</LoadError>}
        </details>
    );
}
