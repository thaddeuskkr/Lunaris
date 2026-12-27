import { memo, useEffect, useRef, useState } from 'react';
import {
    ArrowDownToLine,
    Check,
    ChevronRight,
    Code,
    Eye,
    FileText,
    Pencil,
    RefreshCw,
    WrapText,
} from 'lucide-react';
import { api, bytes, message, params, type Item } from './api';
import { Button, Icon, LoadError } from './controls';
import { confirmDiscard, useUnsavedChanges } from './navigation';
import { TextContent } from './TextContent';
import './text.css';

type Document = {
    warning?: string;
    text: string;
    revision: string;
    truncated: boolean;
    editable: boolean;
    size: number;
};
type Saved = { revision: string; size: number; modified: number };
const markdown = (name: string) => /\.(md|markdown)$/i.test(name);
const lines = (text: string) => text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');

export const TextPreview = memo(function TextPreview({
    file,
    changed,
    measure,
}: {
    file: Item;
    changed: () => void;
    measure?: (value: { id: string; size: number }) => void;
}) {
    const url = '/files/' + file.ID + '/text';
    const [doc, set] = useState<Document>();
    const [error, fail] = useState('');
    const [saved, status] = useState('');
    const [tail, follow] = useState(false);
    const [full, expand] = useState(false);
    const [version, reload] = useState(0);
    const [busy, saving] = useState(false);
    const [draft, edit] = useState<string>();
    const [render, show] = useState(markdown(file.Name));
    const [wrap, softWrap] = useState(true);
    const screen = useRef<HTMLDivElement>(null);
    const initial = lines(doc?.text || '');
    const dirty = draft !== undefined && draft !== initial;
    const guard = useUnsavedChanges(dirty);
    useEffect(() => {
        if (doc) measure?.({ id: file.ID, size: doc.size });
    }, [file.ID, doc?.size, measure]);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let timer: number | undefined;
        let revision = '';
        set(undefined);
        fail('');
        status('');
        async function load() {
            if (signal.aborted) return;
            try {
                if (!revision || !document.hidden) {
                    const next = await api<Document & { unchanged?: boolean }>(
                        url + (tail ? '?tail=1&after=' + revision : full ? '' : '?preview=1'),
                        undefined,
                        'GET',
                        signal,
                    );
                    if (signal.aborted) return;
                    if (!next.unchanged) {
                        revision = next.revision;
                        set(next);
                    }
                }
                if (tail) timer = window.setTimeout(load, 2000);
            } catch (e) {
                if (!signal.aborted) {
                    set(undefined);
                    fail(message(e));
                }
            }
        }
        load();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [url, tail, version, full]);
    useEffect(() => {
        const area = screen.current;
        if (tail && area) area.scrollTop = area.scrollHeight;
    }, [tail, doc]);
    function reset() {
        if (busy || !confirmDiscard()) return;
        fail('');
        edit(undefined);
        show(markdown(file.Name));
    }
    async function save() {
        if (!doc || busy || draft === undefined || !dirty) return;
        fail('');
        saving(true);
        const newline = doc.text.match(/\r\n?|\n/)?.[0] || '\n';
        const text = (doc.text.startsWith('\ufeff') ? '\ufeff' : '') + draft.replaceAll('\n', newline);
        try {
            const body = new Blob([text]);
            if (body.size > 1048576) throw Error('Keep the edited file under 1 MiB.');
            const result = await api<Saved>(url, body, 'PUT', undefined, {
                'If-Match': '"' + doc.revision + '"',
            });
            set({ ...doc, ...result, text });
            status('Saved');
            edit(undefined);
            show(markdown(file.Name));
            changed();
        } catch (e) {
            fail(message(e));
        } finally {
            saving(false);
        }
    }
    if (!doc)
        return error ? (
            <LoadError retry={() => reload((n) => n + 1)}>{error}</LoadError>
        ) : (
            <p role="status">Loading text…</p>
        );
    const editing = draft !== undefined;
    const text = draft ?? initial;
    const preview = render && !tail;
    return (
        <form
            className="text-panel"
            {...guard}
            onSubmit={(e) => {
                e.preventDefault();
                save();
            }}
            onKeyDown={(e) => {
                if (editing && e.key === 'Escape') {
                    e.preventDefault();
                    reset();
                }
                if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    save();
                }
            }}
        >
            <div className="text-tools">
                {markdown(file.Name) && !tail && (
                    <Button compact tone="secondary" onClick={() => show(!render)}>
                        {render ? <Code /> : <Eye />}
                        {render ? 'Source' : 'Preview'}
                    </Button>
                )}
                {!preview && (
                    <Icon
                        icon={WrapText}
                        active={wrap}
                        aria-pressed={wrap}
                        label="Wrap lines"
                        onClick={() => softWrap(!wrap)}
                    />
                )}
                {!editing && !markdown(file.Name) && (
                    <Button
                        compact
                        tone={tail ? 'primary' : 'secondary'}
                        aria-pressed={tail}
                        onClick={() => follow(!tail)}
                    >
                        <ArrowDownToLine />
                        {tail ? 'Stop following' : 'Follow end'}
                    </Button>
                )}
                <div className="text-save">
                    {editing ? (
                        <>
                            <Button compact tone="quiet" disabled={busy} onClick={reset}>
                                Cancel
                            </Button>
                            <Button compact type="submit" disabled={busy || !dirty}>
                                <Check />
                                {busy ? 'Saving…' : 'Save'}
                            </Button>
                        </>
                    ) : (
                        <>
                            <small role="status">{saved}</small>
                            {!tail && (
                                <Icon
                                    icon={RefreshCw}
                                    label="Reload text"
                                    onClick={() => reload((n) => n + 1)}
                                />
                            )}
                            {!tail && doc.editable && (
                                <Button
                                    compact
                                    tone="secondary"
                                    onClick={() => {
                                        edit(initial);
                                        show(false);
                                        status('');
                                    }}
                                >
                                    <Pencil />
                                    Edit
                                </Button>
                            )}
                        </>
                    )}
                </div>
            </div>
            {error && <p role="alert">{error}</p>}
            {editing && doc.warning && (
                <small className="review-warning" role="note">
                    {doc.warning}
                </small>
            )}
            {doc.truncated && !tail && !full && (
                <div className="text-tools">
                    <small className="muted">Preview limited to 256 KB</small>
                    <Button compact tone="secondary" onClick={() => expand(true)}>
                        {doc.size <= 1048576 ? 'Load full text' : 'Show first 1 MiB'}
                    </Button>
                </div>
            )}
            {doc.truncated && (tail || full) && (
                <small className="muted">
                    Showing the {tail ? 'last 64 KiB' : 'first 1 MiB'} of {bytes(doc.size)}.
                </small>
            )}
            {editing && /\r\n/.test(doc.text) && /(?:^|[^\r])\n/.test(doc.text) && (
                <small>Saving will use the first line ending throughout this file.</small>
            )}
            {editing && !preview ? (
                <textarea
                    aria-label="File contents"
                    value={draft}
                    readOnly={busy}
                    autoFocus
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                    wrap={wrap ? 'soft' : 'off'}
                    onChange={(e) => edit(e.currentTarget.value)}
                />
            ) : (
                <div className={'text-screen' + (wrap ? ' wrap-lines' : '')} ref={screen}>
                    {text ? (
                        <TextContent name={tail ? 'tail.log' : file.Name} text={text} render={preview} />
                    ) : (
                        <p className="muted">This file is empty.</p>
                    )}
                </div>
            )}
        </form>
    );
});

type Description = { name?: string; item?: Item; text?: string; truncated?: boolean };
export function FolderDescription({
    volume,
    path,
    version,
    stacked,
    open,
}: {
    volume: string;
    path: string;
    version: number;
    stacked: boolean;
    open: (item: Item, origin: HTMLButtonElement) => void;
}) {
    const [doc, set] = useState<Description>();
    const [short, setShort] = useState(() => matchMedia('(max-height: 480px)').matches);
    const [singleOpen, openSingle] = useState<boolean>();
    const [splitOpen, openSplit] = useState(false);
    const expanded = stacked ? splitOpen : (singleOpen ?? !short);
    const expand = stacked ? openSplit : openSingle;
    const excerpt = useRef<HTMLDivElement>(null);
    const [overflow, setOverflow] = useState(false);
    useEffect(() => {
        const region = excerpt.current;
        if (!region) return;
        const measure = () => setOverflow(region.scrollHeight > region.clientHeight + 1);
        const observer = new ResizeObserver(measure);
        observer.observe(region);
        if (region.firstElementChild) observer.observe(region.firstElementChild);
        return () => observer.disconnect();
    }, [expanded, doc]);
    useEffect(() => {
        // Opening the README in stacked view only applies to this split session.
        if (!stacked) openSplit(false);
    }, [stacked]);
    useEffect(() => {
        const query = matchMedia('(max-height: 480px)');
        const resize = () => setShort(query.matches);
        query.addEventListener('change', resize);
        return () => query.removeEventListener('change', resize);
    }, []);
    useEffect(() => {
        const c = new AbortController();
        api<Description>('/description' + params({ volume, path }), undefined, 'GET', c.signal).then(
            (data) => {
                if (!c.signal.aborted) set(data);
            },
            () => {
                if (!c.signal.aborted) set(undefined);
            },
        );
        return () => c.abort();
    }, [volume, path, version]);
    if (!doc?.name || !doc.text) return null;
    const item = doc.item;
    return (
        <section className="folder-readme" aria-label="Folder description">
            <Button compact tone="quiet" aria-expanded={expanded} onClick={() => expand(!expanded)}>
                <ChevronRight />
                <FileText />
                {doc.name}
            </Button>
            {expanded && (
                <div tabIndex={0} ref={excerpt}>
                    <TextContent text={lines(doc.text)} name={doc.name} render={markdown(doc.name)} />
                </div>
            )}
            {expanded && (overflow || doc.truncated) && item && (
                <Button
                    compact
                    tone="quiet"
                    className="read-description"
                    onClick={(e) => open(item, e.currentTarget)}
                >
                    {doc.name.toLowerCase().startsWith('readme')
                        ? 'Read full README'
                        : 'Read full description'}
                    <ChevronRight />
                </Button>
            )}
        </section>
    );
}
