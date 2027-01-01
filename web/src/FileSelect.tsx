import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Check, Flag, FlagOff, ListChecks, X } from 'lucide-react';
import { api, colours, message, params, type Item, type SharedSource } from './api';
import { Button, Icon, loadingButton, useFilePopover } from './controls';
import { collectSelection, listingEndpoint } from './fileSelection';
import './photos.css';

type Choices = {
    flags: Record<string, number>;
    colours: Record<string, number>;
    tags: Record<string, number>;
    moreTags: boolean;
};

type Props = {
    query: Record<string, string>;
    shared?: SharedSource;
    searching: boolean;
    loading: boolean;
    disabled: boolean;
    total: number;
    read: boolean;
    secondary?: boolean;
    pending: RefObject<Promise<boolean>>;
    replacing: boolean;
    select: (items: Item[], criterion: string) => void;
};

const flags = [
    ['pick', 'Picked', Flag],
    ['reject', 'Rejected', FlagOff],
    ['unflagged', 'Unflagged', Flag],
] as const;

function describe(count: number, unit = 'file') {
    return count + ' ' + unit + (count === 1 ? '' : 's');
}

export function FileSelect({
    query,
    shared,
    total,
    read,
    searching,
    loading,
    disabled,
    pending,
    replacing,
    select,
    secondary,
}: Props) {
    const { id, trigger, panel, open, show, close } = useFilePopover();
    const label = secondary ? 'Select all in second pane' : 'Select all';
    const button = loadingButton(loading, disabled);
    const request = useRef<AbortController | null>(null);
    const [choices, setChoices] = useState<Choices>();
    const [tag, setTag] = useState('');
    const [error, warn] = useState('');
    const [progress, report] = useState('');
    useLayoutEffect(() => {
        if (!open) return;
        if (button.disabled) close();
        return () => request.current?.abort();
    }, [open, button.disabled]);

    function start() {
        request.current?.abort();
        request.current = new AbortController();
        warn('');
        report('');
        return request.current.signal;
    }

    async function load() {
        const signal = start();
        setChoices(undefined);
        setTag('');
        if (!read || !total) return;
        try {
            await pending.current;
            const data = await api<Choices>(
                listingEndpoint(shared) + params({ ...query, photoSelect: 'options' }),
                undefined,
                'GET',
                signal,
            );
            if (!signal.aborted) setChoices(data);
        } catch (e) {
            if (!signal.aborted) warn(message(e));
        }
    }

    async function choose(criterion: string, expected?: number, filter?: Record<string, string>) {
        if (progress) return;
        const signal = start();
        panel.current!.scrollTop = 0;
        report('Selecting items…');
        try {
            await pending.current;
            const matches = await collectSelection(
                { ...query, ...filter },
                signal,
                (count, total) => report('Selecting ' + count + ' of ' + total + '…'),
                expected,
                shared,
            );
            if (signal.aborted) return;
            if (!matches.length) throw new Error('No files have that tag.');
            select(matches, criterion);
            close();
            trigger.current?.focus({ preventScroll: true });
        } catch (e) {
            if (!signal.aborted) {
                report('');
                warn(message(e));
            }
        }
    }

    const tags = useMemo(
        () => Object.entries(choices?.tags ?? {}).sort(([a], [b]) => a.localeCompare(b)),
        [choices],
    );
    const markedColours = colours.filter((colour) => choices?.colours[colour]);
    const text = tag.trim();
    const term = text.toLowerCase();
    const shown = term ? tags.filter(([name]) => name.toLowerCase().includes(term)) : tags;
    return (
        <>
            <button
                ref={trigger}
                type="button"
                className={secondary ? 'btn quiet icon-btn' : 'sort'}
                popoverTarget={id}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-label={label}
                title={label}
                {...button}
            >
                <ListChecks />
                {!secondary && <span>Select all</span>}
            </button>
            <div
                ref={panel}
                id={id}
                popover="auto"
                role="dialog"
                aria-label={label}
                className="file-popover file-select"
                onBeforeToggle={(e) => {
                    const opening = e.newState === 'open';
                    show(opening);
                    if (opening) load();
                    else request.current?.abort();
                }}
            >
                <div className="between">
                    <h2>Select all</h2>
                    <Icon icon={X} label="Close selection menu" onClick={close} />
                </div>
                <small role="status">
                    {progress ||
                        (!total
                            ? searching
                                ? 'No matching items.'
                                : 'This folder is empty.'
                            : searching
                              ? 'Across all search results'
                              : 'All pages in this folder')}
                </small>
                {replacing && !progress && <small>Replaces your selection.</small>}
                <div className="mark-choices all-items">
                    <button
                        disabled={!!progress || !total}
                        aria-label="All items"
                        aria-description={describe(total, 'item')}
                        onClick={() => choose('', total)}
                    >
                        <ListChecks />
                        All items<span>{total}</span>
                    </button>
                </div>
                {error && (
                    <div role="alert">
                        {error}
                        <Button compact tone="secondary" onClick={load}>
                            Refresh choices
                        </Button>
                    </div>
                )}
                {read && total > 0 && !choices && !error && !progress && (
                    <p role="status">Loading markings…</p>
                )}
                {choices && (
                    <fieldset disabled={!!progress}>
                        {Object.keys(choices.flags).length > 0 && (
                            <>
                                <h3>Photo flag</h3>
                                <div className="mark-choices" role="group" aria-label="Photo flag">
                                    {flags.map(([value, label, Glyph]) => {
                                        const count = choices.flags[value] ?? 0;
                                        return (
                                            <button
                                                key={value}
                                                disabled={!count}
                                                aria-label={label}
                                                aria-description={describe(count, 'photo')}
                                                onClick={() =>
                                                    choose(label, count, { photoSelect: 'flag', value })
                                                }
                                            >
                                                <Glyph fill={value === 'pick' ? 'currentColor' : 'none'} />
                                                {label}
                                                <span>{count}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                        {markedColours.length > 0 && (
                            <>
                                <h3>Colour</h3>
                                <div className="mark-choices" role="group" aria-label="Colour">
                                    {markedColours.map((value) => {
                                        const count = choices.colours[value];
                                        const label = value[0].toUpperCase() + value.slice(1);
                                        return (
                                            <button
                                                key={value}
                                                aria-label={label}
                                                aria-description={describe(count)}
                                                onClick={() =>
                                                    choose(label, count, { photoSelect: 'colour', value })
                                                }
                                            >
                                                <span className="colour-dot" data-colour={value} />
                                                {label}
                                                <span>{count}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                        {tags.length > 0 && (
                            <>
                                <h3>Tags</h3>
                                {tags.length > 6 && (
                                    <form
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            if (text)
                                                choose('Tag · ' + text, undefined, {
                                                    photoSelect: 'tag',
                                                    value: text,
                                                });
                                        }}
                                    >
                                        <input
                                            type="search"
                                            value={tag}
                                            onChange={(e) => setTag(e.target.value)}
                                            aria-label="Find a tag"
                                            placeholder="Find a tag"
                                        />
                                        <Icon
                                            type="submit"
                                            icon={Check}
                                            label="Select exact tag"
                                            disabled={!text}
                                        />
                                    </form>
                                )}
                                {choices.moreTags && (
                                    <small>First 200 tags. Enter a full name for others.</small>
                                )}
                                <div className="mark-choices" role="group" aria-label="Tags">
                                    {shown.map(([name, count]) => (
                                        <button
                                            key={name}
                                            aria-label={name}
                                            aria-description={describe(count)}
                                            onClick={() =>
                                                choose('Tag · ' + name, count, {
                                                    photoSelect: 'tag',
                                                    value: name,
                                                })
                                            }
                                        >
                                            <bdi>{name}</bdi>
                                            <span>{count}</span>
                                        </button>
                                    ))}
                                </div>
                                {!shown.length && !choices.moreTags && <small>No matching tags.</small>}
                            </>
                        )}
                        {!markedColours.length && !tags.length && (
                            <small className="mt-3">No colours or tags.</small>
                        )}
                    </fieldset>
                )}
            </div>
        </>
    );
}
