import { Reveal } from './Reveal';
import { useDialog } from './DialogLayer';
import { fadeIn } from './motion';
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChartNoAxesColumn, Link2, Maximize, Minus, Plus, X, Flag } from 'lucide-react';
import { fileURL, api, base, kind, message, type Item } from './api';
import { Icon } from './controls';
import type { EditMarkings } from './Photos';
import { FileLabel } from './FileLabel';
import './compare.css';

type Distribution = {
    Luma: number[];
    Red: number[];
    Green: number[];
    Blue: number[];
    Pixels: number;
    Preview: boolean;
};
const channels = ['Red', 'Green', 'Blue', 'Luma'] as const;
export function Histogram({ file, open }: { file: Item; open: boolean }) {
    return (
        <Reveal open={open} className="histogram disclosure">
            <div>
                <HistogramData key={file.ID} file={file} />
            </div>
        </Reveal>
    );
}

function HistogramData({ file }: { file: Item }) {
    const [data, set] = useState<Distribution>(),
        [error, fail] = useState('');
    useEffect(() => {
        const c = new AbortController();
        api<Distribution>(fileURL(file, '/histogram'), undefined, 'GET', c.signal)
            .then((info) => {
                if (!c.signal.aborted) set(info);
            })
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [file.ID]);
    if (!data)
        return (
            <div className="loading" role="status">
                {error ? 'Histogram unavailable · ' + error : 'Reading tones…'}
            </div>
        );
    const peak = Math.max(...channels.flatMap((channel) => data[channel]));
    const percent = (n: number) => Number(((n * 100) / data.Pixels).toFixed(2)) + '%';
    const caption = 'Black ' + percent(data.Luma[0]) + ' · White ' + percent(data.Luma[255]);
    return (
        <figure ref={fadeIn} aria-label={'Histogram for ' + file.Name}>
            <svg
                viewBox="0 0 256 64"
                preserveAspectRatio="none"
                role="img"
                aria-label={'Brightness and RGB levels, shadows to highlights. ' + caption}
            >
                <path className="guide" d="M64,0V64 M128,0V64 M192,0V64" />
                {channels.map((k) => (
                    <path
                        key={k}
                        className={k}
                        vectorEffect="non-scaling-stroke"
                        d={
                            'M0 64 ' +
                            data[k]
                                .map(
                                    (v, i) =>
                                        'L' + (i + 0.5) + ' ' + (63 - 62 * Math.sqrt(v / peak)).toFixed(2),
                                )
                                .join(' ') +
                            ' L256 64'
                        }
                    />
                ))}
            </svg>
            <figcaption>
                <span>{data.Preview ? 'Preview RGB' : 'RGB'} + luma</span>
                <span>{caption}</span>
            </figcaption>
        </figure>
    );
}
const initial = { zoom: 1, x: 0, y: 0 };
// Even short names like Frame 1.jpg can truncate beside a histogram.
function frameNumber(name: string) {
    const number = name.match(/\d{1,4}(?=\.[^.]+$)/);
    if (number?.index !== undefined) return { start: number.index, end: number.index + number[0].length };
}
type Point = { x: number; y: number };
function distance(points: Map<number, Point>) {
    const [a, b] = points.values();
    return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
}
function bounded(zoom: number, x: number, y: number) {
    const z = Math.min(12, Math.max(1, zoom)),
        limit = (1 - 1 / z) / 2;
    const bound = (n: number) => Math.min(limit, Math.max(-limit, n));
    return { zoom: z, x: bound(x), y: bound(y) };
}
type Fit = { width: number; height: number; frameWidth: number; frameHeight: number };
const emptyFit = { width: 0, height: 0, frameWidth: 0, frameHeight: 0 };

function Frame({
    file,
    fit,
    view,
    update,
}: {
    file: Item;
    fit: Fit;
    view: typeof initial;
    update: (fn: (v: typeof initial) => typeof initial) => void;
}) {
    const pointers = useRef(new Map<number, Point>());
    const [failed, fail] = useState(false);
    function offset(fraction: number, length: number, frame: number) {
        const extent = length * view.zoom;
        const edge = Math.max(0, (extent - frame) / 2);
        return Math.min(edge, Math.max(-edge, fraction * extent));
    }
    const x = offset(view.x, fit.width, fit.frameWidth),
        y = offset(view.y, fit.height, fit.frameHeight);
    const large = kind(file.Name) !== 'image';
    function move(e: PointerEvent<HTMLDivElement>) {
        const points = pointers.current,
            prev = points.get(e.pointerId);
        if (!prev) return;
        const before = distance(points);
        points.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const after = distance(points);
        if (!fit.width || !fit.height) return;
        const dx = (x + e.clientX - prev.x) / fit.width,
            dy = (y + e.clientY - prev.y) / fit.height;
        update((v) =>
            before ? bounded((v.zoom * after) / before, v.x, v.y) : bounded(v.zoom, dx / v.zoom, dy / v.zoom),
        );
    }
    return (
        <div
            className="compare-frame"
            data-zoomed={view.zoom > 1 || undefined}
            onPointerDown={(e) => {
                if (e.button === 0) {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                }
            }}
            onLostPointerCapture={(e) => pointers.current.delete(e.pointerId)}
            onPointerMove={move}
            onWheel={(e) => {
                if (!e.ctrlKey && e.deltaY !== 0)
                    update((v) => bounded(v.zoom * Math.exp(-e.deltaY * 0.002), v.x, v.y));
            }}
            onDoubleClick={() => update((v) => (v.zoom === 1 ? { ...initial, zoom: 2 } : initial))}
        >
            {failed ? (
                <p>Preview unavailable</p>
            ) : (
                <img
                    draggable={false}
                    alt={file.Name}
                    src={base + fileURL(file, large ? '/thumbnail?large=1' : '?preview')}
                    data-id={file.ID}
                    onLoad={(e) => fadeIn(e.currentTarget)}
                    onError={() => fail(true)}
                    style={{ transform: 'translate(' + x + 'px,' + y + 'px) scale(' + view.zoom + ')' }}
                />
            )}
        </div>
    );
}

export function canCompare(selected: Item[], canRead: boolean) {
    return (
        canRead &&
        selected.length >= 2 &&
        selected.length <= 4 &&
        selected.every((it) => !it.Dir && kind(it.Name, true) === 'image')
    );
}

export function Compare({ files, edit, close }: { files: Item[]; edit?: EditMarkings; close: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    const prefix = useId();
    const [view, update] = useState(initial),
        [show, toggle] = useState(false),
        [error, fail] = useState<{ file: Item; reason: string }>();
    useDialog(ref);
    const [fits, setFits] = useState<Record<string, Fit>>({});
    useLayoutEffect(() => {
        const dialog = ref.current!;
        function measure() {
            const all: Record<string, Fit> = {};
            for (const el of dialog.querySelectorAll<HTMLImageElement>('.compare-frame img')) {
                if (!el.naturalWidth || !el.naturalHeight) continue;
                const frameWidth = el.clientWidth,
                    frameHeight = el.clientHeight;
                // object-fit leaves bars inside the image element. Only count painted pixels.
                const scale = Math.min(frameWidth / el.naturalWidth, frameHeight / el.naturalHeight);
                all[el.dataset.id!] = {
                    width: el.naturalWidth * scale,
                    height: el.naturalHeight * scale,
                    frameWidth,
                    frameHeight,
                };
            }
            setFits(all);
        }
        const observer = new ResizeObserver(measure);
        for (const frame of dialog.querySelectorAll('.compare-frame')) observer.observe(frame);
        dialog.addEventListener('load', measure, true);
        measure();
        return () => {
            observer.disconnect();
            dialog.removeEventListener('load', measure, true);
        };
    }, []);
    useLayoutEffect(() => {
        // Clamp the shared focal point to the tightest panning range so
        // differently sized frames cannot drift apart at the edge.
        function clamp(value: number, axis: 'width' | 'height') {
            const limits = Object.values(fits)
                .map((f) => {
                    const frame = axis === 'width' ? f.frameWidth : f.frameHeight;
                    return (1 - frame / (view.zoom * f[axis])) / 2;
                })
                .filter((n) => n > 0);
            const limit = limits.length ? Math.min(...limits) : 0;
            return Math.min(limit, Math.max(-limit, value));
        }
        const x = clamp(view.x, 'width'),
            y = clamp(view.y, 'height');
        if (view.x !== x || view.y !== y) update({ ...view, x, y });
    }, [fits, view]);
    function zoom(factor: number) {
        update((v) => bounded(v.zoom * factor, v.x, v.y));
    }
    return createPortal(
        <dialog
            className="compare"
            ref={ref}
            aria-labelledby="compare-heading"
            onCancel={(e) => {
                e.preventDefault();
                close();
            }}
            onKeyDown={(e) => {
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === '+' || e.key === '=') zoom(1.5);
                else if (e.key === '-') zoom(1 / 1.5);
                else if (e.key === '0') update(initial);
                else if (e.key.toLowerCase() === 'h') toggle(!show);
                else if (e.key.startsWith('Arrow')) {
                    const dx = e.key === 'ArrowRight' ? -1 : e.key === 'ArrowLeft' ? 1 : 0;
                    const dy = e.key === 'ArrowDown' ? -1 : e.key === 'ArrowUp' ? 1 : 0;
                    update((v) => bounded(v.zoom, v.x + (dx * 0.1) / v.zoom, v.y + (dy * 0.1) / v.zoom));
                } else return;
                e.preventDefault();
            }}
        >
            <header>
                <h2 id="compare-heading">
                    Compare<span> photos</span>
                </h2>
                <div className="compare-tools">
                    <Icon
                        label="Zoom out"
                        icon={Minus}
                        disabled={view.zoom <= 1}
                        onClick={() => zoom(1 / 1.5)}
                    />
                    <button
                        type="button"
                        className="compare-zoom"
                        popoverTarget={prefix + '-help'}
                        aria-label={
                            'Linked magnification ' +
                            Number(view.zoom.toFixed(1)) +
                            '×. How zoom and fit work'
                        }
                    >
                        <Link2 />
                        {Number(view.zoom.toFixed(1))}×
                    </button>
                    <div id={prefix + '-help'} popover="auto" className="compare-path compare-guide">
                        <div>
                            <strong>Linked zoom</strong>
                            <p>Pinch to zoom or drag to pan all photos together.</p>
                            <p>
                                <Maximize /> Choose Fit photos to see each whole image again.
                            </p>
                        </div>
                        <Icon
                            label="Close zoom help"
                            icon={X}
                            popoverTarget={prefix + '-help'}
                            popoverTargetAction="hide"
                        />
                    </div>
                    <Icon label="Zoom in" icon={Plus} disabled={view.zoom >= 12} onClick={() => zoom(1.5)} />
                    <Icon label="Fit photos" icon={Maximize} onClick={() => update(initial)} />
                    {files.every((file) => file.shared?.download !== false) && (
                        <Icon
                            label="Histograms"
                            icon={ChartNoAxesColumn}
                            aria-pressed={show}
                            active={show}
                            onClick={() => toggle(!show)}
                        />
                    )}
                </div>
                <Icon label="Close comparison" icon={X} onClick={close} />
            </header>
            <div className="compare-grid" data-count={files.length}>
                {files.map((file) => (
                    <section key={file.ID}>
                        <Frame file={file} fit={fits[file.ID] ?? emptyFit} view={view} update={update} />
                        <div className="compare-name">
                            <button
                                type="button"
                                className="compare-filename"
                                popoverTarget={prefix + file.ID}
                                aria-label={'Show full name of ' + file.Name}
                                title={file.Path}
                            >
                                <FileLabel item={file} compact hint={frameNumber(file.Name)} />
                            </button>
                            <div id={prefix + file.ID} popover="auto" className="compare-path">
                                <bdi>{file.Path}</bdi>
                                <Icon
                                    label="Close filename"
                                    icon={X}
                                    popoverTarget={prefix + file.ID}
                                    popoverTargetAction="hide"
                                />
                            </div>
                            {file.Photo?.CanFlag && edit && (
                                <Icon
                                    label={(file.Photo.Flag === 'pick' ? 'Unpick ' : 'Pick ') + file.Name}
                                    active={file.Photo.Flag === 'pick'}
                                    aria-pressed={file.Photo.Flag === 'pick'}
                                    icon={Flag}
                                    onClick={async () => {
                                        const ok = await edit(
                                            [file],
                                            {
                                                flag: file.Photo?.Flag === 'pick' ? '' : 'pick',
                                            },
                                            (reason) => fail({ file, reason }),
                                        );
                                        if (ok) fail(undefined);
                                    }}
                                />
                            )}
                        </div>
                        <Histogram open={show} file={file} />
                    </section>
                ))}
            </div>
            {error ? (
                <div className="compare-error" role="alert">
                    <span>{error.reason}</span>
                    <button type="button" popoverTarget={prefix + error.file.ID} title={error.file.Path}>
                        <FileLabel item={error.file} compact />
                    </button>
                </div>
            ) : (
                <small className="compare-help">
                    Zoom and pan are linked. Drag to pan or use the arrow keys. Press 0 to fit.
                </small>
            )}
        </dialog>,
        document.body,
    );
}
