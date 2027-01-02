import {
    memo,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from 'react';
import { motion, Reorder, useDragControls, useInView } from 'motion/react';
import { ChevronDown, ChevronUp, CircleMinus, GripVertical, ListMusic, Volume2, X } from 'lucide-react';
import { base, fileURL, kind, type Item } from './api';
import { removeTrack, reorder, selectTrack, type Queue, type QueueTrack } from './audioQueue';
import { Icon, useFilePopover } from './controls';
import { WindowedRows } from './Listing';
import { useMedia, useMetadata } from './Media';
import { fadeIn, ReducedMotion } from './motion';

type Props = {
    queue: Queue;
    change: Dispatch<SetStateAction<Queue | undefined>>;
    position: number;
    running: boolean;
    audio: RefObject<HTMLAudioElement | null>;
    file: Item;
};

export const PlaybackQueue = memo(function PlaybackQueue({
    queue,
    change,
    position,
    running,
    audio,
    file,
}: Props) {
    const { id, trigger, panel, open, show, close } = useFilePopover('.media-dock');
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    const list = useMemo(() => ({ current: container }), [container]);
    const [retained, retain] = useState(false);
    const sequence = queue.order ?? queue.tracks;
    const shuffled = !!queue.order;
    const count = sequence.length;
    const next =
        queue.repeat === 'one' ? -1 : position + 1 === count && queue.repeat === 'all' ? 0 : position + 1;
    useLayoutEffect(() => {
        if (open) {
            retain(true);
        } else if (retained) {
            const el = panel.current!;
            void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
                if (!el.matches(':popover-open')) retain(false);
            });
        }
    }, [open, retained, panel]);
    useLayoutEffect(() => {
        if (!container || !open) return;
        const row = container.querySelector<HTMLElement>('[data-file-index]');
        if (row) container.scrollTop = Math.max(0, position - 1) * parseFloat(getComputedStyle(row).height);
    }, [open, container, queue.current, shuffled]);

    function update(items: QueueTrack[]) {
        change((active) =>
            active && (active.order ?? active.tracks) === sequence ? reorder(active, items) : active,
        );
    }
    function move(from: number, by: number) {
        const items = [...sequence];
        items.splice(from + by, 0, ...items.splice(from, 1));
        update(items);
    }
    function remove(entry: QueueTrack, index: number) {
        const paused = audio.current?.paused ?? true;
        if (count === 1) close();
        change(removeTrack(queue, entry, paused));
        requestAnimationFrame(() => {
            container
                ?.querySelector<HTMLButtonElement>(
                    '[data-file-index="' + Math.min(index, count - 2) + '"] .queue-song',
                )
                ?.focus();
        });
    }
    return (
        <>
            <Icon
                ref={trigger}
                icon={ListMusic}
                label="Queue"
                aria-keyshortcuts="Q"
                title="Queue (Q)"
                active={open}
                popoverTarget={id}
                aria-expanded={open}
                aria-haspopup="dialog"
                aria-controls={id}
            />
            <div
                id={id}
                ref={panel}
                role="dialog"
                aria-label="Playback queue"
                popover="auto"
                className="file-popover queue-panel"
                data-above=""
                onToggle={(e) => show(e.newState === 'open')}
            >
                <div className="between">
                    <div>
                        <h2>Queue</h2>
                        <small className="muted" aria-live="polite">
                            {[
                                position + 1 + ' of ' + count,
                                shuffled && 'Shuffled',
                                queue.repeat === 'one'
                                    ? 'Repeat one'
                                    : queue.repeat === 'all' && 'Repeat all',
                                queue.more && 'Loading…',
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </small>
                    </div>
                    <Icon label="Close queue" icon={X} onClick={close} />
                </div>
                {(open || retained) && (
                    <motion.div className="queue-scroll" ref={setContainer} layoutScroll>
                        {/* Keep the scroll range stable while Motion measures a new window of rows in WebKit. */}
                        <Reorder.Group
                            axis="y"
                            values={sequence}
                            onReorder={update}
                            as="div"
                            role="list"
                            aria-label="Tracks"
                            style={{ minHeight: 'calc(var(--queue-row-height) * ' + count + ')' }}
                        >
                            <WindowedRows
                                root={list}
                                items={sequence}
                                windowed={count > 60}
                                freeze={false}
                                hidden={!open}
                            >
                                {(entry, i) => (
                                    <QueueRow
                                        key={entry.ID}
                                        entry={entry}
                                        index={i}
                                        count={count}
                                        current={entry === queue.current ? file : undefined}
                                        status={
                                            i === position
                                                ? running
                                                    ? 'Now playing'
                                                    : 'Paused'
                                                : i === next
                                                  ? 'Up next'
                                                  : ''
                                        }
                                        start={() => change(selectTrack(queue, entry))}
                                        move={(by) => move(i, by)}
                                        remove={() => remove(entry, i)}
                                    />
                                )}
                            </WindowedRows>
                        </Reorder.Group>
                    </motion.div>
                )}
            </div>
        </>
    );
});

function QueueRow({
    entry,
    index,
    count,
    current,
    status,
    start,
    move,
    remove,
}: {
    entry: QueueTrack;
    index: number;
    count: number;
    current?: Item;
    status: string;
    start: () => void;
    move: (by: number) => void;
    remove: () => void;
}) {
    const reduced = useContext(ReducedMotion);
    const controls = useDragControls();
    const row = useRef<HTMLDivElement>(null);
    const visible = useInView(row, { once: true });
    const restored = !current && typeof entry.file === 'string';
    const { data, error } = useMedia<{ item: Item; volume: string }>(
        restored && visible ? '/items/' + entry.file : '',
    );
    const file = current ?? (typeof entry.file === 'string' ? data?.item : entry.file);
    const unavailable =
        !!error ||
        !!(data && (data.volume !== entry.volume || data.item.Dir || kind(data.item.Name, true) !== 'audio'));
    const { data: meta } = useMetadata(visible && !unavailable ? file : undefined);
    const [failed, fail] = useState(false);
    const name = unavailable ? 'Unavailable track' : file?.Name || 'Track ' + (index + 1);
    const subtitle = [status, meta?.artist || (meta?.title && name)].filter(Boolean).join(' · ');
    return (
        <Reorder.Item
            as="div"
            role="listitem"
            ref={row}
            value={entry}
            className="queue-row"
            data-file-index={index}
            aria-current={current ? 'true' : undefined}
            aria-posinset={index + 1}
            aria-setsize={count}
            aria-keyshortcuts="Enter Delete Space ArrowUp ArrowDown"
            dragListener={false}
            dragControls={controls}
            dragMomentum={false}
            layout="position"
            transition={reduced ? { duration: 0 } : { type: 'spring', visualDuration: 0.18, bounce: 0 }}
            whileDrag={{ backgroundColor: 'var(--raised)' }}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' && file && !unavailable) {
                    event.preventDefault();
                    start();
                }
                if (event.key === 'Delete') {
                    event.preventDefault();
                    remove();
                }
            }}
        >
            <span
                className="queue-grip"
                aria-hidden="true"
                title="Drag to reorder"
                onPointerDown={(event) => {
                    if (count > 1 && event.button === 0) controls.start(event);
                }}
            >
                {count > 1 && <GripVertical />}
            </span>
            <button
                type="button"
                className="queue-song"
                disabled={!file || unavailable}
                aria-label={'Play ' + name}
                title={name}
                onClick={start}
            >
                <span className="queue-number" aria-hidden="true">
                    {file && meta?.cover && !failed ? (
                        <img
                            src={base + fileURL(file, '/thumbnail?v=' + file.Modified)}
                            alt=""
                            onLoad={(e) => fadeIn(e.currentTarget)}
                            onError={() => fail(true)}
                        />
                    ) : current ? (
                        <Volume2 />
                    ) : (
                        index + 1
                    )}
                </span>
                <span className="min-w-0">
                    <bdi className="truncate">{meta?.title || name}</bdi>
                    {subtitle && <small className="truncate">{subtitle}</small>}
                </span>
            </button>
            <Icon
                label={'Move ' + name + ' up'}
                icon={ChevronUp}
                disabled={!index}
                onClick={() => move(-1)}
            />
            <Icon
                label={'Move ' + name + ' down'}
                icon={ChevronDown}
                disabled={index === count - 1}
                onClick={() => move(1)}
            />
            <Icon label={'Remove ' + name + ' from queue'} icon={CircleMinus} onClick={remove} />
        </Reorder.Item>
    );
}
