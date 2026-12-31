import { play, reducedMotion, stop } from './motion';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { Button, Icon } from './controls';

const minZoom = 50,
    maxZoom = 400,
    step = 25;

// Express the point under the cursor (or the centre for toolbar clicks) relative
// to the centre of the fitted photo. Only one axis may overflow the frame.
function focalPoint(image: HTMLElement, event?: WheelEvent) {
    const frame = image.parentElement!;
    const box = frame.getBoundingClientRect();
    const rect = image.getBoundingClientRect();
    const left = box.left + frame.clientLeft;
    const top = box.top + frame.clientTop;
    const x = event?.clientX ?? left + frame.clientWidth / 2;
    const y = event?.clientY ?? top + frame.clientHeight / 2;
    const scale = Math.max(rect.width / frame.clientWidth, rect.height / frame.clientHeight);
    return {
        x: x - left,
        y: y - top,
        dx: (x - rect.left - rect.width / 2) / scale,
        dy: (y - rect.top - rect.height / 2) / scale,
        wheel: !!event,
        scale,
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
    };
}

export function useImageZoom(id: string) {
    const area = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<{ id: string; percent: number; point?: ReturnType<typeof focalPoint> }>({
        id,
        percent: 100,
    });
    if (view.id !== id) setView({ id, percent: 100 });
    const change = useCallback(
        (delta: number, event?: WheelEvent) => {
            if (!area.current) return;
            const point = focalPoint(area.current, event);
            setView((previous) => {
                const percent = delta ? Math.min(maxZoom, Math.max(minZoom, previous.percent + delta)) : 100;
                return percent === previous.percent ? previous : { id, percent, point };
            });
        },
        [id],
    );
    return { percent: view.percent, point: view.point, area, change };
}

export type ImageZoom = ReturnType<typeof useImageZoom>;

export function ZoomControls({ zoom: { percent, change } }: { zoom: ImageZoom }) {
    return (
        <div className="image-zoom" role="group" aria-label="Image zoom">
            <Icon
                label="Zoom out"
                title="Zoom out (Ctrl + scroll down)"
                icon={Minus}
                disabled={percent <= minZoom}
                onClick={() => change(-(percent % step || step))}
            />
            <Button
                tone="quiet"
                className="zoom-fit"
                aria-label="Fit image"
                aria-description={percent + '% of fit'}
                title={percent === 100 ? 'Image fits the preview' : 'Fit image'}
                onClick={() => change(0)}
            >
                {percent === 100 ? (
                    <>
                        <Maximize /> Fit
                    </>
                ) : (
                    percent + '%'
                )}
            </Button>
            <Icon
                label="Zoom in"
                title="Zoom in (Ctrl + scroll up)"
                icon={Plus}
                disabled={percent >= maxZoom}
                onClick={() => change(step - (percent % step))}
            />
        </div>
    );
}

export function ImagePreview({
    src,
    name,
    zoom,
    onError,
}: {
    src: string;
    name: string;
    zoom: ImageZoom;
    onError: () => void;
}) {
    const [frame, setFrame] = useState({ src, aspect: 0, previous: '', restored: false });
    // Reuse the decoded image underneath its successor. Keep at most one
    // outgoing photo, even when stepping through files faster than they load.
    if (frame.src !== src) {
        const previous = frame.aspect ? frame.src : frame.previous;
        const restored = previous === src;
        setFrame({ src, aspect: 0, previous: reducedMotion() || restored ? '' : previous, restored });
    }
    const { aspect, previous, restored } = frame;
    const photo = useRef<HTMLImageElement>(null);
    const drag = useRef<{ id: number; x: number; y: number } | null>(null);
    const { area, percent, point, change } = zoom;
    const zoomed = percent > 100;

    useLayoutEffect(() => {
        stop(area.current!, 'transform');
        drag.current = null;
        const image = photo.current!;
        // WebKit can fire load before the image is ready to paint. A retained
        // image, on the other hand, won't fire another load when we go back.
        if (restored) {
            stop(image, 'opacity');
            image.style.removeProperty('opacity');
        }
        function ready() {
            if (image !== photo.current || !image.naturalWidth) return;
            setFrame((f) => (f.src === src ? { ...f, aspect: image.naturalWidth / image.naturalHeight } : f));
        }
        if (restored) ready();
        else void image.decode().then(ready, ready);
    }, [area, src, restored]);

    useLayoutEffect(() => {
        if (restored || (!aspect && !previous)) return;
        const image = photo.current!;
        const old = image.previousElementSibling;
        let current = true;
        function clear() {
            if (current) setFrame((f) => (f.src === src ? { ...f, previous: '' } : f));
        }
        // Keep the backing image opaque during a crossfade. Only start an
        // independent fade-out if the next file actually stalls.
        let timer: number | undefined;
        if (aspect) {
            const done = play(image, { opacity: ['0', '1'] }, 0.175, { nextFrame: true });
            if (previous) {
                if (done) void done.then(clear);
                else clear();
            }
        } else if (old instanceof HTMLImageElement) {
            timer = window.setTimeout(() => {
                const done = play(old, { opacity: ['1', '0'] }, 0.155, { retain: true });
                if (done) void done.then(clear);
                else clear();
            }, 180);
        }
        return () => {
            current = false;
            window.clearTimeout(timer);
            stop(image, 'opacity');
        };
    }, [src, aspect]);

    useLayoutEffect(() => {
        const frame = area.current!.parentElement!;
        function scroll(e: WheelEvent) {
            if (!e.ctrlKey || !e.deltaY) return;
            e.preventDefault();
            // A wheel notch moves one step. High-resolution trackpads send smaller pixel deltas.
            const amount =
                e.deltaMode === WheelEvent.DOM_DELTA_PIXEL
                    ? Math.min(step, Math.max(1, Math.round(Math.abs(e.deltaY) / 4)))
                    : step;
            change(-Math.sign(e.deltaY) * amount, e);
        }
        // Only suppress browser zoom over the image preview.
        frame.addEventListener('wheel', scroll, { passive: false });
        return () => frame.removeEventListener('wheel', scroll);
    }, [area, change]);

    useLayoutEffect(() => {
        if (!point) return;
        const image = area.current!;
        const frame = image.parentElement!;
        stop(image, 'transform');
        const { width, height } = image.getBoundingClientRect();
        const scale = Math.max(width / frame.clientWidth, height / frame.clientHeight);
        frame.scrollLeft = width / 2 + point.dx * scale - point.x;
        frame.scrollTop = height / 2 + point.dy * scale - point.y;
        if (point.wheel || !scale) return;
        const rect = image.getBoundingClientRect();
        const dx = point.centerX - (rect.left + width / 2);
        const dy = point.centerY - (rect.top + height / 2);
        const from = 'translate(' + dx + 'px,' + dy + 'px) scale(' + point.scale / scale + ')';
        void play(image, { transform: [from, 'none'] }, 0.225, { nextFrame: true });
    }, [area, point]);

    // Limit scrolling to the actual photo, excluding the bars left by object-fit.
    const size = percent + '%';
    return (
        <div
            ref={area}
            className="zoom-area"
            style={{
                width: zoomed && aspect ? `max(100%, min(${size}, ${percent * aspect}cqh))` : size,
                height: zoomed && aspect ? `max(100%, min(${size}, ${percent / aspect}cqw))` : size,
            }}
            data-zoomed={zoomed || undefined}
            onPointerDown={(e) => {
                if (!zoomed || e.pointerType !== 'mouse' || e.button !== 0) return;
                e.preventDefault();
                stop(e.currentTarget, 'transform');
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            }}
            onPointerMove={(e) => {
                const previous = drag.current;
                if (previous?.id !== e.pointerId || !(e.buttons & 1)) return;
                const frame = e.currentTarget.parentElement!;
                frame.scrollLeft += previous.x - e.clientX;
                frame.scrollTop += previous.y - e.clientY;
                previous.x = e.clientX;
                previous.y = e.clientY;
            }}
            onLostPointerCapture={(e) => {
                if (drag.current?.id === e.pointerId) drag.current = null;
            }}
        >
            {previous && (
                <img
                    key={previous}
                    className="outgoing-photo"
                    aria-hidden="true"
                    alt=""
                    draggable={false}
                    src={previous}
                />
            )}
            <img
                key={src}
                ref={photo}
                decoding="async"
                src={src}
                alt={name}
                draggable={zoomed ? false : undefined}
                style={{ opacity: aspect || restored ? undefined : 0 }}
                onError={onError}
            />
        </div>
    );
}
