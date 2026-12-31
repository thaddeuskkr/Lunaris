import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Folder, FolderInput, X } from 'lucide-react';
import { Button, Icon, Slider } from './controls';
import { api, ApiError, message, params, type Item, type Page } from './api';
import type { Choices } from './Browsing';
import { usePresence } from './Reveal';
import './folder-tools.css';

export function PathEditor({
    volume,
    name,
    path,
    hidden,
    secondary = false,
    open,
}: {
    volume: string;
    name: string;
    path: string;
    hidden: boolean;
    secondary?: boolean;
    open: (path: string) => void;
}) {
    const [value, setValue] = useState<string>();
    const [matches, setMatches] = useState<Item[]>([]);
    const [active, highlight] = useState(-1);
    const [failure, warn] = useState('');
    const [checking, check] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const field = useRef<HTMLInputElement>(null);
    const id = useId();
    const editing = value !== undefined;
    const content = useMemo(
        () => (value === undefined ? undefined : { value, matches, failure }),
        [value, matches, failure],
    );
    const editor = usePresence(content);
    const panel = editor.props.ref;
    const target = value?.replace(/^\/+|\/+$/g, '') ?? '';
    const request = useRef<AbortController | null>(null);
    function begin() {
        setValue('/' + path + (path ? '/' : ''));
    }
    function stop() {
        request.current?.abort();
        check(false);
        setValue(undefined);
        root.current?.querySelector('button')?.focus({ preventScroll: true });
    }
    useLayoutEffect(() => {
        if (!editing) return;
        field.current?.focus();
        field.current?.select();
        const el = panel.current!;
        // Suggestions can arrive after focus or move below the keyboard after rotation.
        const reveal = () => {
            const available = window.visualViewport?.height ?? innerHeight;
            el.style.setProperty('--path-height', Math.floor(available) + 'px');
            el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        };
        const observer = new ResizeObserver(reveal);
        observer.observe(el);
        window.visualViewport?.addEventListener('resize', reveal);
        return () => {
            observer.disconnect();
            window.visualViewport?.removeEventListener('resize', reveal);
        };
    }, [editing]);
    useEffect(() => {
        function shortcut(e: KeyboardEvent) {
            if (
                e.defaultPrevented ||
                !!(e.target as Element).closest?.('.second-pane') !== secondary ||
                e.isComposing ||
                !(e.metaKey || e.ctrlKey) ||
                !e.shiftKey ||
                e.key.toLowerCase() !== 'l' ||
                !root.current?.getClientRects().length ||
                document.querySelector('dialog[open]')
            )
                return;
            e.preventDefault();
            begin();
        }
        window.addEventListener('keydown', shortcut);
        return () => window.removeEventListener('keydown', shortcut);
    }, [path]);
    useEffect(() => {
        request.current?.abort();
        check(false);
        setMatches([]);
        highlight(-1);
        warn('');
        if (value === undefined) return;
        const parts = value.replace(/^\/+/, '').split('/');
        const prefix = parts.pop()!;
        const parent = parts.join('/');
        const c = new AbortController();
        request.current = c;
        const timer = setTimeout(async () => {
            try {
                const page = await api<Page>(
                    '/files' +
                        params({ volume, path: parent, dirs: '1', prefix, hidden: hidden ? '1' : '0' }),
                    undefined,
                    'GET',
                    c.signal,
                );
                if (!c.signal.aborted) setMatches(page.items.slice(0, 8));
            } catch (e) {
                if (!c.signal.aborted) warn(pathError(e));
            }
        }, 120);
        return () => {
            clearTimeout(timer);
            c.abort();
        };
    }, [volume, value, hidden]);
    useEffect(() => () => request.current?.abort(), []);
    function visit(p: string) {
        stop();
        open(p);
    }
    function pathError(e: unknown) {
        if (e instanceof ApiError && [400, 403, 404].includes(e.status))
            return 'Can’t open /' + target + ' in ' + name + '. Check the path or choose a parent folder.';
        return message(e);
    }
    async function submit() {
        const selected = matches[active];
        if (selected) return visit(selected.Path);
        request.current?.abort();
        const c = new AbortController();
        request.current = c;
        check(true);
        warn('');
        try {
            await api(
                '/files' + params({ volume, path: target, dirs: '1', hidden: hidden ? '1' : '0' }),
                undefined,
                'GET',
                c.signal,
            );
            if (!c.signal.aborted) visit(target);
        } catch (e) {
            if (!c.signal.aborted) {
                warn(pathError(e));
                check(false);
            }
        }
    }
    return (
        <div
            ref={root}
            className="path-editor"
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                    request.current?.abort();
                    setValue(undefined);
                }
            }}
        >
            <Icon
                icon={FolderInput}
                label={secondary ? 'Go to folder in second pane' : 'Go to folder'}
                aria-expanded={editing}
                onClick={() => (editing ? stop() : begin())}
            />
            {editor.value && (
                <div className="path-entry" {...editor.props}>
                    <form
                        onMouseDown={(e) => {
                            // WebKit blurs the field before a button click and would close the editor.
                            if ((e.target as Element).closest('button')) e.preventDefault();
                        }}
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submit();
                        }}
                    >
                        <input
                            ref={field}
                            aria-label={'Folder path in ' + name}
                            role="combobox"
                            aria-autocomplete="list"
                            aria-expanded={!!matches.length}
                            aria-controls={id}
                            aria-activedescendant={active < 0 ? undefined : id + '-' + active}
                            autoCapitalize="none"
                            spellCheck={false}
                            value={editor.value.value}
                            onChange={(e) => setValue(e.target.value)}
                            onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    stop();
                                }
                                if (!matches.length) return;
                                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    const next =
                                        e.key === 'ArrowDown'
                                            ? (active + 1) % matches.length
                                            : active <= 0
                                              ? matches.length - 1
                                              : active - 1;
                                    highlight(next);
                                    document
                                        .getElementById(id + '-' + next)
                                        ?.scrollIntoView({ block: 'nearest' });
                                }
                                if (e.key === 'Tab' && !e.shiftKey && active !== -1) {
                                    e.preventDefault();
                                    setValue('/' + matches[active].Path + '/');
                                }
                            }}
                        />
                        <Icon icon={ArrowRight} label="Open path" type="submit" disabled={checking} />
                        <Icon icon={X} label="Close path editor" onClick={stop} />
                    </form>
                    <div className="path-options" id={id} role="listbox" aria-label="Matching folders">
                        {editor.value.matches.map((item, i) => (
                            <button
                                type="button"
                                tabIndex={-1}
                                role="option"
                                key={item.ID}
                                id={id + '-' + i}
                                aria-selected={active === i}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => visit(item.Path)}
                            >
                                <Folder />
                                <bdi className="truncate">{item.Name}</bdi>
                            </button>
                        ))}
                    </div>
                    {editor.value.failure && <small role="alert">{editor.value.failure}</small>}
                </div>
            )}
        </div>
    );
}

export function FolderOptions({
    columns,
    grid,
    density,
    save,
    close,
}: {
    columns: number;
    grid: boolean;
    density: number;
    save: (changes: Choices) => void;
    close: () => void;
}) {
    return (
        <div className="folder-options">
            {grid ? (
                <Slider
                    label="Thumbnail size"
                    unit="%"
                    min={75}
                    max={200}
                    value={density}
                    onChange={(density) => save({ density })}
                />
            ) : (
                <>
                    <strong>Show columns</strong>
                    <small className="column-help">
                        <span className="wide-help">Date and Type appear when there’s room.</span>
                        <span className="compact-help">
                            Date and Type are hidden at this width. Size appears below filenames in folders.
                        </span>
                    </small>
                    {['Date', 'Size', 'Type'].map((label, i) => (
                        <label key={label}>
                            <input
                                type="checkbox"
                                checked={!!(columns & (1 << i))}
                                onChange={() => save({ columns: columns ^ (1 << i) })}
                            />
                            {label}
                        </label>
                    ))}
                </>
            )}
            <Button tone="quiet" compact onClick={() => save(grid ? { density: 100 } : { columns: 7 })}>
                Reset
            </Button>
            <Icon label="Close view options" icon={X} onClick={close} />
        </div>
    );
}

// Replace a selection only after all its pages agree. A cancelled request,
// changed total or overlapping page must leave the previous selection intact.
export async function collectSelection(
    query: Record<string, string>,
    signal: AbortSignal,
    report: (count: number, total: number) => void,
    total?: number,
) {
    const rows = new Map<string, Item>();
    let cursor = '';
    do {
        const page = await api<Page>('/files' + params({ ...query, cursor }), undefined, 'GET', signal);
        signal.throwIfAborted();
        total ??= page.total;
        const before = rows.size;
        for (const item of page.items) rows.set(item.ID, item);
        if (
            page.total !== total ||
            rows.size !== before + page.items.length ||
            (page.cursor ? !page.items.length || rows.size >= total : rows.size !== total)
        )
            throw new Error('The folder changed. Refresh and select again.');
        report(rows.size, total);
        cursor = page.cursor;
    } while (cursor);
    return [...rows.values()];
}

export function SelectResults({
    query,
    total,
    select,
    error,
}: {
    query: Record<string, string>;
    total: number;
    select: (items: Item[]) => void;
    error: (e: unknown) => void;
}) {
    const [progress, report] = useState<number>();
    const controller = useRef<AbortController | null>(null);
    useLayoutEffect(() => () => controller.current?.abort(), []);
    async function choose() {
        const current = new AbortController();
        controller.current = current;
        report(0);
        try {
            const rows = await collectSelection(query, current.signal, report, total);
            if (!current.signal.aborted) select(rows);
        } catch (e) {
            if (!current.signal.aborted) error(e);
        } finally {
            if (!current.signal.aborted) report(undefined);
        }
    }
    const count = progress === undefined ? '' : progress + ' of ' + total;
    const label = progress === undefined ? 'Select all ' + total + ' items' : 'Cancel selection · ' + count;
    return (
        <>
            <button
                type="button"
                className="all-results"
                aria-label={label}
                onClick={() => {
                    if (progress === undefined) void choose();
                    else {
                        controller.current?.abort();
                        report(undefined);
                    }
                }}
            >
                <span className="selection-detail">{label}</span>
                <span className="selection-short">{progress === undefined ? 'Select all' : 'Cancel'}</span>
            </button>
            {progress !== undefined && (
                <span className="selection-progress" aria-hidden="true">
                    Selecting {count}…
                </span>
            )}
        </>
    );
}
