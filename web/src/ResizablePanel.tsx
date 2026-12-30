import { useGridResizeMotion, useSidebarMotion, arrive } from './motion';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

type Panel = 'sidebar' | 'details';

function sizes(panel: Panel, available: number) {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const min = Math.round(13 * rem);
    if (panel === 'details') {
        // Reserve 20rem for the file list plus the inspector's left margin.
        const max = Math.max(min, Math.floor(Math.min(34 * rem, available - 21.25 * rem)));
        const standard = Math.max(15 * rem, Math.min(innerWidth * 0.2, 21 * rem));
        return { min, max, standard };
    }
    // Leave room for the file toolbar and inspector on smaller desktops.
    const max = Math.max(min, Math.floor(Math.min(34 * rem, innerWidth * 0.36, innerWidth - 580)));
    const standard =
        innerWidth <= 1080 ? 14.5 * rem : Math.max(15 * rem, Math.min(innerWidth * 0.15, 18 * rem));
    return { min, max, standard };
}

type Drag = { id: number; start: number; initial: number; width: number };

export function ResizablePanel({
    panel,
    children,
    resizable,
    collapsed,
    close,
    inert,
}: {
    panel: Panel;
    children: ReactNode;
    resizable: boolean;
    collapsed?: boolean;
    close?: () => void;
    inert?: boolean;
}) {
    const sidebar = panel === 'sidebar';
    const Tag = sidebar ? 'aside' : 'section';
    const direction = sidebar ? 1 : -1;
    const storageKey = panel + 'Width';
    const element = useRef<HTMLElement>(null);
    const drawer = sidebar && !resizable && !collapsed;
    useSidebarMotion(element, drawer, sidebar && !inert && !collapsed);
    useLayoutEffect(() => {
        if (!sidebar && !resizable) arrive(element.current);
    }, [sidebar, resizable]);
    const [{ min, max, standard }, setSizes] = useState(() => sizes(panel, innerWidth));
    const [saved, setSaved] = useState(() => Number(localStorage.getItem(storageKey)) || undefined);
    const [drag, setDrag] = useState<Drag>();
    const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
    const width = clamp(drag?.width ?? saved ?? standard);
    useGridResizeMotion(element, width, !!drag);

    useLayoutEffect(() => {
        if (!resizable) {
            setDrag(undefined);
            return;
        }
        // The animated slot clips Details. Size against the whole directory.
        const parent = sidebar ? element.current!.parentElement! : element.current!.closest('.directory')!;
        const resize = () => setSizes(sizes(panel, parent.clientWidth));
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(parent);
        return () => observer.disconnect();
    }, [panel, resizable]);

    function save(value?: number) {
        if (value === undefined) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, String(value));
        setSaved(value);
    }

    return (
        <Tag
            ref={element}
            id={panel}
            aria-label={sidebar ? 'Sidebar' : 'Details'}
            tabIndex={sidebar ? undefined : -1}
            className={sidebar ? 'glass' : 'inspector'}
            inert={inert}
            aria-hidden={inert || undefined}
            style={{ '--panel-width': width + 'px' } as CSSProperties}
            onClick={(e) => {
                if (close && (e.target as Element).closest('a')) close();
            }}
        >
            <div className="panel-content">{children}</div>
            {resizable && (
                <div
                    className="panel-resize"
                    role="separator"
                    tabIndex={0}
                    aria-label={sidebar ? 'Resize sidebar' : 'Resize details'}
                    aria-controls={panel}
                    aria-orientation="vertical"
                    aria-valuemin={min}
                    aria-valuemax={max}
                    aria-valuenow={width}
                    aria-valuetext={width + ' pixels'}
                    title="Drag to resize. Double-click to reset."
                    data-dragging={drag ? '' : undefined}
                    onPointerDown={(e) => {
                        if (drag || !e.isPrimary || e.button !== 0) return;
                        e.preventDefault();
                        e.currentTarget.focus({ preventScroll: true });
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setDrag({ id: e.pointerId, start: e.clientX, initial: width, width });
                    }}
                    onPointerMove={(e) => {
                        if (drag?.id !== e.pointerId) return;
                        const next = clamp(drag.initial + direction * (e.clientX - drag.start));
                        if (next !== drag.width) setDrag({ ...drag, width: next });
                    }}
                    onPointerUp={(e) => {
                        if (drag?.id !== e.pointerId) return;
                        const next = clamp(drag.initial + direction * (e.clientX - drag.start));
                        if (next !== drag.initial) save(next);
                        setDrag(undefined);
                    }}
                    onLostPointerCapture={(e) => {
                        if (drag?.id === e.pointerId) setDrag(undefined);
                    }}
                    onDoubleClick={() => save()}
                    onKeyDown={(e) => {
                        if (drag) {
                            if (e.key !== 'Escape') return;
                            e.currentTarget.releasePointerCapture(drag.id);
                            setDrag(undefined);
                        } else if (e.key === 'ArrowLeft') save(clamp(width - direction * 10));
                        else if (e.key === 'ArrowRight') save(clamp(width + direction * 10));
                        else if (e.key === 'Home') save(min);
                        else if (e.key === 'End') save(max);
                        else if (e.key === 'Enter') save();
                        else return;
                        e.preventDefault();
                    }}
                />
            )}
        </Tag>
    );
}
