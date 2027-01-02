import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus } from 'lucide-react';
import {
    getDocument,
    GlobalWorkerOptions,
    PasswordResponses,
    TextLayer,
    type PDFDocumentProxy,
    type PDFPageProxy,
    type RenderTask,
} from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { Button, Icon } from './controls';
import { fadeIn, play, reducedMotion } from './motion';
import './pdf.css';

GlobalWorkerOptions.workerSrc = worker;
const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/pdfjs/';
type Unlock = { submit: (password: string) => void; incorrect: boolean };

export function PDFPreview({ src, fallback }: { src: string; fallback: ReactNode }) {
    const [doc, setDoc] = useState<PDFDocumentProxy>();
    const [unlock, ask] = useState<Unlock>();
    const [failed, fail] = useState(false);
    useEffect(() => {
        const task = getDocument({
            url: src,
            cMapUrl: resources + 'cmaps/',
            standardFontDataUrl: resources + 'standard_fonts/',
            wasmUrl: resources + 'wasm/',
            useWasm: false,
            disableStream: true,
            disableAutoFetch: true,
            rangeChunkSize: 256 * 1024,
            maxImageSize: 48_000_000,
        });
        task.onPassword = (submit: Unlock['submit'], reason: number) => {
            if (!task.destroyed) ask({ submit, incorrect: reason === PasswordResponses.INCORRECT_PASSWORD });
        };
        task.promise.then(
            (pdf) => {
                if (!task.destroyed) setDoc(pdf);
            },
            () => {
                if (!task.destroyed) fail(true);
            },
        );
        return () => {
            void task.destroy();
        };
    }, [src]);
    if (failed)
        return (
            <div className="media-info">
                <p role="alert">Unable to preview this PDF.</p>
                {fallback}
            </div>
        );
    if (unlock)
        return (
            <form
                className="media-info"
                onSubmit={(e) => {
                    e.preventDefault();
                    const password = new FormData(e.currentTarget).get('password');
                    ask(undefined);
                    unlock.submit(String(password));
                }}
            >
                <label className="stack">
                    PDF password
                    <input name="password" type="password" autoComplete="off" required autoFocus />
                </label>
                {unlock.incorrect && <p role="alert">Incorrect password. Try again.</p>}
                <Button type="submit">Open PDF</Button>
            </form>
        );
    if (!doc) return <p role="status">Opening PDF…</p>;
    return <PDFReader doc={doc} fallback={fallback} />;
}

function PDFReader({ doc, fallback }: { doc: PDFDocumentProxy; fallback: ReactNode }) {
    const [number, go] = useState(1);
    const [zoom, setZoom] = useState(100);
    const [failed, fail] = useState(false);
    const frame = useRef<HTMLDivElement>(null);
    const paper = useRef<HTMLDivElement>(null);
    const rendered = useRef<{ number: number; zoom: number }>(undefined);
    const [size, resize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const observer = new ResizeObserver(([entry]) => {
            const { width, height } = entry.contentRect;
            resize({ width, height });
        });
        observer.observe(frame.current!);
        return () => observer.disconnect();
    }, []);
    useLayoutEffect(() => {
        frame.current?.scrollTo(0, 0);
        paper.current?.querySelector('.pdf-text')?.remove();
        fail(false);
    }, [number]);
    useEffect(() => {
        const target = paper.current!;
        if (!size.width || !size.height) return;
        let page: PDFPageProxy | undefined;
        let task: RenderTask | undefined;
        let layer: TextLayer | undefined;
        let cancelled = false;
        async function render() {
            const current = await doc.getPage(number);
            if (cancelled) return;
            page = current;
            const unit = current.getViewport({ scale: 1 });
            const fit = Math.min(size.width / unit.width, size.height / unit.height);
            const scale = (fit * zoom) / 100;
            const viewport = current.getViewport({ scale });
            const { width, height } = viewport;
            // Cap the backing store independently of zoom and device scale.
            const density = Math.min(
                Math.max(devicePixelRatio, 1.5),
                Math.sqrt(12_000_000 / (width * height)),
                8192 / Math.max(width, height),
            );
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(width * density));
            canvas.height = Math.max(1, Math.floor(height * density));
            canvas.style.width = width + 'px';
            canvas.style.height = height + 'px';
            task = current.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
            await task.promise;
            if (cancelled) return;
            const text = document.createElement('div');
            text.className = 'pdf-text';
            text.style.setProperty('--total-scale-factor', String(scale * current.userUnit));
            const previous = target.querySelector('canvas');
            const last = rendered.current;
            const before = previous?.getBoundingClientRect().width;
            rendered.current = { number, zoom };
            target.replaceChildren(canvas, text);
            if (!previous || !last) fadeIn(target);
            else if (!reducedMotion()) {
                if (last.number !== number) {
                    previous.className = 'pdf-outgoing';
                    previous.setAttribute('aria-hidden', 'true');
                    target.append(previous);
                    void play(previous, { opacity: ['1', '0'] }, 0.18)?.then(() => previous.remove());
                } else if (last.zoom !== zoom && before) {
                    void play(canvas, { transform: ['scale(' + before / width + ')', 'none'] }, 0.19);
                }
            }
            // Text selection is independent of the page bitmap. No forms, scripts or links.
            layer = new TextLayer({
                container: text,
                viewport,
                textContentSource: current.streamTextContent(),
            });
            await layer.render().catch(() => text.remove());
        }
        render().catch(() => {
            if (!cancelled) fail(true);
        });
        return () => {
            cancelled = true;
            task?.cancel();
            layer?.cancel();
            page?.cleanup();
        };
    }, [doc, number, size, zoom]);
    const count = doc.numPages;
    return (
        <section
            className="pdf-reader"
            aria-label="PDF preview"
            onKeyDown={(e) => {
                if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
                if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
                e.preventDefault();
                go(Math.max(1, Math.min(count, number + (e.key === 'PageDown' ? 1 : -1))));
            }}
        >
            <div className="pdf-tools">
                <div className="flex items-center">
                    <Icon
                        label="Previous page"
                        icon={ChevronLeft}
                        disabled={number === 1}
                        onClick={() => go(number - 1)}
                    />
                    <input
                        key={number}
                        aria-label="Page number"
                        inputMode="numeric"
                        defaultValue={number}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        onBlur={(e) => {
                            const n = Number(e.currentTarget.value);
                            if (Number.isInteger(n) && n >= 1 && n <= count) go(n);
                            else e.currentTarget.value = String(number);
                        }}
                    />
                    <span>of {count}</span>
                    <Icon
                        label="Next page"
                        icon={ChevronRight}
                        disabled={number === count}
                        onClick={() => go(number + 1)}
                    />
                </div>
                <div className="image-zoom" role="group" aria-label="PDF zoom">
                    <Icon
                        label="Zoom out"
                        icon={Minus}
                        disabled={zoom <= 50}
                        onClick={() => setZoom(zoom - 25)}
                    />
                    <Button
                        tone="quiet"
                        className="zoom-fit"
                        aria-label="Fit page"
                        title="Fit page"
                        onClick={() => setZoom(100)}
                    >
                        {zoom === 100 ? (
                            <>
                                <Maximize /> Fit
                            </>
                        ) : (
                            zoom + '%'
                        )}
                    </Button>
                    <Icon
                        label="Zoom in"
                        icon={Plus}
                        disabled={zoom >= 400}
                        onClick={() => setZoom(zoom + 25)}
                    />
                </div>
            </div>
            <div className="pdf-frame" ref={frame} tabIndex={0} aria-label={`Page ${number} of ${count}`}>
                <div className="pdf-paper" ref={paper} hidden={failed} />
                {failed && (
                    <div className="media-info">
                        <p role="alert">Unable to render this page.</p>
                        {fallback}
                    </div>
                )}
            </div>
        </section>
    );
}
