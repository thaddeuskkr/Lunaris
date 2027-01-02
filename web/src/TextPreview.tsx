import { Reveal } from './Reveal';
import { fadeIn } from './motion';
import { useIsPresent } from 'motion/react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Code, Eye, FileText, Pencil, RefreshCw, WrapText } from 'lucide-react';
import { ApiError, fileURL, api, bytes, message, params, type Item } from './api';
import { Button, Icon, LoadError } from './controls';
import { confirmDiscard, useUnsavedChanges } from './navigation';
import { TextContent } from './TextContent';
import './text.css';

type Document = {
    webdavLocked?: boolean;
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
    locked,
    unknownFallback,
    file,
    changed,
    measure,
}: {
    file: Item;
    locked?: boolean;
    unknownFallback?: ReactNode;
    changed: () => void;
    measure?: (value: { id: string; size: number }) => void;
}) {
    const detect = unknownFallback !== undefined;
    const url = fileURL(file, detect ? '/text?detect=1' : '/text');
    const [binary, setBinary] = useState(false);
    const [doc, set] = useState<Document>();
    const [error, fail] = useState('');
    const [saved, status] = useState('');
    const [full, expand] = useState(false);
    const [version, reload] = useState(0);
    const [busy, saving] = useState(false);
    const [draft, edit] = useState<string>();
    const [preview, show] = useState(markdown(file.Name));
    const [wrap, softWrap] = useState(true);
    const initial = lines(doc?.text || '');
    const dirty = draft !== undefined && draft !== initial;
    const present = useIsPresent();
    const guard = useUnsavedChanges(dirty && present);
    useEffect(() => {
        if (doc) measure?.({ id: file.ID, size: doc.size });
    }, [file.ID, doc?.size, measure]);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        set(undefined);
        fail('');
        status('');
        const previewURL = fileURL(file, '/text?preview=1' + (detect ? '&detect=1' : ''));
        api<Document>(full ? url : previewURL, undefined, 'GET', signal).then(
            (next) => {
                if (!signal.aborted) set(next);
            },
            (e) => {
                if (signal.aborted) return;
                if (detect && e instanceof ApiError && e.status === 415) setBinary(true);
                else fail(message(e));
            },
        );
        return () => controller.abort();
    }, [url, version, full]);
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
            const destination = file.shared
                ? file.shared.apiPath + '/content' + params({ path: file.Path, document: '1' })
                : url;
            const result = await api<Saved>(destination, body, 'PUT', undefined, {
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
    if (binary) return unknownFallback;
    if (!doc)
        return error ? (
            <LoadError retry={() => reload((n) => n + 1)}>{error}</LoadError>
        ) : (
            <p role="status">Loading text…</p>
        );
    const editing = draft !== undefined;
    const text = draft ?? initial;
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
                {markdown(file.Name) && (
                    <Button compact tone="secondary" onClick={() => show(!preview)}>
                        {preview ? <Code /> : <Eye />}
                        {preview ? 'Source' : 'Preview'}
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
                            <Icon icon={RefreshCw} label="Reload text" onClick={() => reload((n) => n + 1)} />
                            {doc.editable && !locked && (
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
            {doc.webdavLocked && (
                <small className="review-warning" role="status">
                    {locked
                        ? 'Reload the text after the lock is released to edit it.'
                        : 'The lock was released. Reload the text to edit it.'}
                </small>
            )}
            {editing && doc.warning && (
                <small className="review-warning" role="note">
                    {doc.warning}
                </small>
            )}
            {doc.truncated && !full && (
                <div className="text-tools">
                    <small className="muted">Preview limited to 256 KB</small>
                    <Button compact tone="secondary" onClick={() => expand(true)}>
                        {doc.size <= 1048576 ? 'Load full text' : 'Show first 1 MiB'}
                    </Button>
                </div>
            )}
            {doc.truncated && full && (
                <small className="muted">Showing the first 1 MiB of {bytes(doc.size)}.</small>
            )}
            {editing && /\r\n/.test(doc.text) && /(?:^|[^\r])\n/.test(doc.text) && (
                <small>Saving will use the first line ending throughout this file.</small>
            )}
            {editing && !preview ? (
                <textarea
                    ref={fadeIn}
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
                <div ref={fadeIn} className={'text-screen' + (wrap ? ' wrap-lines' : '')}>
                    {text ? (
                        <TextContent name={file.Name} text={text} render={preview} />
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
    url,
    version,
    stacked,
    open,
}: {
    url: string;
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
        api<Description>(url, undefined, 'GET', c.signal).then(
            (data) => {
                if (!c.signal.aborted) set(data);
            },
            () => {
                if (!c.signal.aborted) set(undefined);
            },
        );
        return () => c.abort();
    }, [url, version]);
    if (!doc?.name || !doc.text) return null;
    const item = doc.item;
    return (
        <section ref={fadeIn} className="folder-readme" aria-label="Folder description">
            <Button compact tone="quiet" aria-expanded={expanded} onClick={() => expand(!expanded)}>
                <ChevronRight />
                <FileText />
                {doc.name}
            </Button>
            <Reveal open={expanded} className="disclosure">
                <div>
                    <div className="readme-excerpt" tabIndex={0} ref={excerpt}>
                        <TextContent text={lines(doc.text)} name={doc.name} render={markdown(doc.name)} />
                    </div>
                    {(overflow || doc.truncated) && item && (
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
                </div>
            </Reveal>
        </section>
    );
}
