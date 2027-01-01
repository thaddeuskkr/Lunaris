import { AnimatePresence, motion } from 'motion/react';
import { ReducedMotion } from './motion';
import { FoldingBar } from './Reveal';
import { useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Download, Flag, FlagOff, Lock, Plus, Tags, Users, X } from 'lucide-react';
import { colours, bytes, hasMarkings, markings, type Item, type FileMarks } from './api';
import { Button, Icon, useFilePopover } from './controls';
import './photos.css';

type MarkingPatch = {
    flag?: FileMarks['Flag'];
    colour?: FileMarks['Colour'];
    addTags?: string[];
    removeTags?: string[];
};
export type EditMarkings = (
    items: Item[],
    change: MarkingPatch,
    onFailure?: (message: string) => void,
) => Promise<boolean>;

export function pairType(file: Item) {
    return /\.jpe?g$/i.test(file.Name) ? 'JPEG' : 'RAW';
}

export function markingKey(key: string): MarkingPatch | undefined {
    if (key === 'p') return { flag: 'pick' };
    if (key === 'x') return { flag: 'reject' };
    if (key === 'u') return { flag: '' };
    if (key === '5') return { colour: '' };
    const index = '67890'.indexOf(key);
    if (index >= 0) return { colour: colours[index] };
}

function title(value: string) {
    return value[0].toUpperCase() + value.slice(1);
}

export function markSummary(info?: FileMarks) {
    if (!info || !hasMarkings(info)) return '';
    return [
        info.Flag === 'pick' ? 'Picked' : info.Flag === 'reject' ? 'Rejected' : '',
        info.Colour && title(info.Colour) + ' label',
        info.Pair && 'Paired with ' + info.Pair.Name,
        ...(info.Tags ?? []),
        ...(info.Embedded ?? []),
    ]
        .filter(Boolean)
        .join(' · ');
}

export function MarkIcons({ marks }: { marks: FileMarks }) {
    const label = markSummary(marks);
    if (!label) return null;
    const tagged = marks.Tags?.length || marks.Embedded?.length;
    return (
        <span className="photo-marks" aria-hidden="true" title={label}>
            {marks.Flag === 'pick' && <Flag fill="currentColor" />}
            {marks.Flag === 'reject' && <FlagOff className="rejected" />}
            {marks.Colour && <span className="colour-dot" data-colour={marks.Colour} />}
            {marks.Pair && <span>+ {pairType(marks.Pair)}</span>}
            {!!tagged && <Tags />}
        </span>
    );
}

function FileTags({ items, edit, guest }: { items: Item[]; edit: EditMarkings; guest?: boolean }) {
    const first = markings(items[0])!;
    const canTag = items.every((it) => markings(it)?.CanTag);
    const common = (field: 'Tags' | 'Embedded') => {
        const all = items.map((it) => new Set(markings(it)?.[field]?.map((t) => t.toLowerCase())));
        return (first[field] ?? []).filter((t) => all.every((tags) => tags.has(t.toLowerCase())));
    };
    const tags = common('Tags');
    const embedded = common('Embedded');
    const reduced = useContext(ReducedMotion);
    const tagMotion = reduced
        ? {}
        : {
              layout: 'position' as const,
              layoutDependency: tags.length,
              initial: { opacity: 0, y: 3 },
              animate: { opacity: 1, y: 0 },
              exit: { opacity: 0, y: -3 },
              transition: { duration: 0.175, ease: 'easeOut' as const },
          };
    const [draft, set] = useState('');
    const [busy, saving] = useState(false);
    const field = useId();
    const input = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        const el = input.current;
        if (el && document.activeElement === el) el.scrollIntoView({ block: 'nearest' });
    }, [tags.length, busy]);
    return (
        <div className="photo-tags">
            <div className="between">
                {canTag ? <label htmlFor={field}>Custom tags</label> : <h3>Custom tags</h3>}
                <small>{guest || first.SharedTags ? 'Shared' : 'Personal'}</small>
            </div>
            {items.length > 1 && <small>Showing tags common to all selected files.</small>}
            <FoldingBar>
                {!!tags.length && (
                    <div className="custom-tags">
                        <AnimatePresence initial={false} mode="popLayout">
                            {tags.map((tag) =>
                                canTag ? (
                                    <motion.button
                                        key={tag}
                                        {...tagMotion}
                                        type="button"
                                        aria-label={'Remove tag ' + tag}
                                        onClick={() => edit(items, { removeTags: [tag] })}
                                    >
                                        <bdi>{tag}</bdi>
                                        <X />
                                    </motion.button>
                                ) : (
                                    <motion.span {...tagMotion} key={tag}>
                                        {tag}
                                    </motion.span>
                                ),
                            )}
                        </AnimatePresence>
                    </div>
                )}
            </FoldingBar>
            {canTag ? (
                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        const addTags = draft
                            .split(',')
                            .map((t) => t.trim())
                            .filter(Boolean);
                        if (!addTags.length || busy) return;
                        saving(true);
                        if (await edit(items, { addTags })) set('');
                        saving(false);
                    }}
                >
                    <input
                        id={field}
                        ref={input}
                        type="text"
                        placeholder="Add tags"
                        value={draft}
                        autoComplete="off"
                        readOnly={busy}
                        onChange={(e) => set(e.target.value)}
                        maxLength={4096}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                                e.stopPropagation();
                                set('');
                                e.currentTarget.blur();
                            }
                        }}
                    />
                    <Icon type="submit" label="Add tags" icon={Plus} disabled={busy || !draft.trim()} />
                </form>
            ) : (
                <small>
                    {guest
                        ? 'The sender has read-only access to these tags.'
                        : items[0].shared
                          ? 'Shared tags are read-only.'
                          : 'Write access required to edit shared tags.'}
                </small>
            )}
            {canTag && <small>Separate tags with commas.</small>}
            {!!embedded.length && (
                <div className="embedded-tags">
                    <small>From file · Visible to readers</small>
                    <p>{embedded.join(' · ')}</p>
                </div>
            )}
        </div>
    );
}

// Keep room for playback, text editing and archive tools in non-photo viewers.
export function ViewerMarkings({ file, edit }: { file: Item; edit: EditMarkings }) {
    const { id, trigger, panel, open, show, close } = useFilePopover();
    const marks = file.Marks!;
    const label = 'Colour and tags';
    return (
        <div className="viewer-markings">
            <Button
                ref={trigger}
                compact
                tone="quiet"
                popoverTarget={id}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-label={label}
                aria-description={markSummary(marks) || undefined}
                title={label}
            >
                {marks.Colour ? <span className="colour-dot" data-colour={marks.Colour} /> : <Tags />}
                <span className="marking-label">{label}</span>
            </Button>
            <div
                ref={panel}
                id={id}
                popover="auto"
                role="dialog"
                aria-label={label}
                className="file-popover marking-popover"
                onBeforeToggle={(e) => show(e.newState === 'open')}
            >
                <div className="between">
                    <h2>{label}</h2>
                    <Icon icon={X} label="Close markings" onClick={close} />
                </div>
                <MarkingEditor items={[file]} edit={edit} guest={file.shared?.review} />
            </div>
        </div>
    );
}

function SharedMarkingsHint({ label, readOnly }: { label: string; readOnly: boolean }) {
    const { id, trigger, panel, open, show, close } = useFilePopover();
    const timer = useRef<number>(undefined);
    const cancel = () => clearTimeout(timer.current);
    useLayoutEffect(() => cancel, []);
    useLayoutEffect(() => {
        if (!open) return;
        // Consume Escape before the signed-in or guest viewer navigates away.
        function escape(event: KeyboardEvent) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            close();
        }
        window.addEventListener('keydown', escape, true);
        window.addEventListener('scroll', close, true);
        return () => {
            window.removeEventListener('keydown', escape, true);
            window.removeEventListener('scroll', close, true);
        };
    }, [open]);
    return (
        <div
            className="review-sharing"
            onPointerEnter={(e) => {
                if (e.pointerType !== 'mouse') return;
                cancel();
                if (!open) timer.current = window.setTimeout(() => panel.current?.showPopover(), 300);
            }}
            onPointerLeave={(e) => {
                if (e.pointerType !== 'mouse') return;
                cancel();
                // Allow the pointer to cross the gap to the tooltip.
                if (open) timer.current = window.setTimeout(close, 150);
            }}
        >
            <Button
                ref={trigger}
                className="icon-btn"
                tone="quiet"
                aria-label="Shared markings"
                aria-describedby={id}
                popoverTarget={id}
                onPointerDown={cancel}
                onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) panel.current?.showPopover();
                }}
                onBlur={close}
            >
                <Users />
                {readOnly && <Lock className="review-lock" />}
            </Button>
            <div
                ref={panel}
                id={id}
                popover="auto"
                role="tooltip"
                className="review-tooltip"
                onBeforeToggle={(e) => {
                    cancel();
                    show(e.newState === 'open');
                }}
            >
                {label}
                {readOnly && ' · Read only'}
            </div>
        </div>
    );
}

export function MarkingEditor({
    items,
    edit,
    viewer = false,
    guest = false,
    download,
}: {
    items: Item[];
    edit: EditMarkings;
    viewer?: boolean;
    guest?: boolean;
    download?: (file: Item) => void;
}) {
    const [showTags, toggle] = useState(false);
    const tagsID = useId();
    const first = markings(items[0])!;
    const photos = items.every((it) => it.Photo);
    const canColour = items.every((it) => markings(it)?.CanColour);
    const canFlag = items.every((it) => it.Photo?.CanFlag);
    const active = (field: 'Colour' | 'Flag', value: string) =>
        items.every((it) => markings(it)?.[field] === value);
    const pair = items.length === 1 && first.Pair;
    const labels = [
        ['pick', Flag, 'P'],
        ['reject', FlagOff, 'X'],
    ] as const;
    const shared = guest ? 'Shared with the sender' : first.SharedFlags ? 'Shared' : 'Personal';
    return (
        <section
            aria-label={photos ? 'Photo review' : 'File markings'}
            className={'photo-review ' + (viewer ? 'viewer-review' : 'details-review')}
        >
            {pair && download && (
                <button
                    type="button"
                    className="pair-download"
                    onClick={() => download(pair)}
                    aria-label={'Download ' + pair.Name}
                    aria-description={'Paired ' + pairType(pair) + ' · ' + bytes(pair.Size)}
                >
                    <span>
                        <small>
                            Paired {pairType(pair)} · {bytes(pair.Size)}
                        </small>
                        <bdi>{pair.Name}</bdi>
                    </span>
                    <Download />
                </button>
            )}
            {!viewer && (
                <div className="between">
                    <h3>{photos ? 'Flags and colour' : 'Colour label'}</h3>
                    <small>{shared}</small>
                </div>
            )}
            <div className="photo-actions">
                {viewer && (guest || first.SharedFlags) && (
                    <SharedMarkingsHint
                        key={items[0].ID || items[0].Path}
                        label={
                            (photos ? 'Flags and colour labels' : 'Colour labels') +
                            (guest ? ' are shared with the sender' : ' are shared')
                        }
                        readOnly={!canColour}
                    />
                )}
                {photos && (
                    <div className="photo-flags" role="group" aria-label={'Photo flag · ' + shared}>
                        {labels.map(([flag, Glyph, key]) => {
                            const selected = active('Flag', flag);
                            return (
                                <Button
                                    key={flag}
                                    compact
                                    tone="quiet"
                                    aria-pressed={selected}
                                    aria-label={title(flag)}
                                    data-flag={flag}
                                    title={title(flag) + ' (' + key + ') · ' + shared + ' · Unflag (U)'}
                                    aria-keyshortcuts={key}
                                    disabled={!canFlag}
                                    onClick={() => edit(items, { flag: selected ? '' : flag })}
                                >
                                    <Glyph />
                                    <span>{title(flag)}</span>
                                </Button>
                            );
                        })}
                    </div>
                )}
                <div className="photo-colours" role="group" aria-label={'Colour label · ' + shared}>
                    {colours.map((colour, i) => {
                        const selected = active('Colour', colour);
                        return (
                            <button
                                key={colour}
                                type="button"
                                aria-label={title(colour) + ' label'}
                                aria-pressed={selected}
                                title={title(colour) + ' (' + '67890'[i] + ') · ' + shared + ' · Clear (5)'}
                                aria-keyshortcuts={'67890'[i]}
                                disabled={!canColour}
                                onClick={() => edit(items, { colour: selected ? '' : colour })}
                            >
                                <span data-colour={colour} className="colour-dot">
                                    <Check aria-hidden="true" />
                                </span>
                            </button>
                        );
                    })}
                </div>
                {viewer && (
                    <Button
                        compact
                        tone="quiet"
                        aria-label="Tags"
                        aria-controls={tagsID}
                        aria-expanded={showTags}
                        onClick={() => toggle(!showTags)}
                        title="Tags"
                    >
                        <Tags />
                        <span>Tags</span>
                    </Button>
                )}
            </div>
            {!viewer && !canColour && (
                <small>
                    {items[0].shared
                        ? 'Shared ' +
                          (photos ? 'flags and colour labels' : 'colour labels') +
                          ' are read-only.'
                        : 'Write access required to edit shared ' +
                          (photos ? 'flags and colour labels' : 'colour labels') +
                          '.'}
                </small>
            )}
            <div
                id={tagsID}
                className={viewer ? 'tag-editor' : undefined}
                inert={viewer && !showTags}
                aria-hidden={(viewer && !showTags) || undefined}
            >
                <div>
                    <FileTags
                        guest={guest}
                        key={String(first.SharedTags) + items.map((it) => it.ID).join('/')}
                        items={items}
                        edit={edit}
                    />
                </div>
            </div>
        </section>
    );
}
