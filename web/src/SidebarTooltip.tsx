import { fadeIn } from './motion';
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';

type Hint = { target: HTMLElement; label: string; detail?: string };

export function useSidebarTooltip(compact: boolean) {
    const [active, show] = useState<Hint>();
    const timer = useRef<number>(undefined);
    const tip = useRef<HTMLDivElement>(null);

    function hide() {
        clearTimeout(timer.current);
        show(undefined);
    }

    function leave() {
        clearTimeout(timer.current);
        // Allow the pointer to cross the gap and rest on the tooltip.
        if (active) timer.current = window.setTimeout(hide, 150);
    }

    useEffect(() => {
        if (!compact) return;
        window.addEventListener('blur', hide);
        window.addEventListener('resize', hide);
        window.addEventListener('scroll', hide, true);
        return () => {
            window.removeEventListener('blur', hide);
            window.removeEventListener('resize', hide);
            window.removeEventListener('scroll', hide, true);
            hide();
        };
    }, [compact]);

    useLayoutEffect(() => {
        if (!active || !tip.current) return;
        const { target } = active;
        const sidebar = target.closest('aside');
        if (!sidebar || !target.isConnected) return hide();
        const rect = target.getBoundingClientRect();
        const height = tip.current.offsetHeight;
        fadeIn(tip.current);
        tip.current.style.left = sidebar.getBoundingClientRect().right + 8 + 'px';
        tip.current.style.top =
            Math.max(8, Math.min(rect.top + (rect.height - height) / 2, innerHeight - height - 8)) + 'px';
        function escape(e: KeyboardEvent) {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            hide();
        }
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [active]);

    function hint(label: string, detail?: string) {
        if (!compact) return { title: label };
        function open(target: HTMLElement) {
            clearTimeout(timer.current);
            if (target.isConnected && !target.closest('aside')?.querySelector(':popover-open'))
                show({ target, label, detail });
        }
        return {
            title: undefined,
            onPointerEnter(e: PointerEvent<HTMLElement>) {
                if (e.pointerType === 'touch') return;
                const target = e.currentTarget;
                if (active?.target === target) return clearTimeout(timer.current);
                hide();
                timer.current = window.setTimeout(() => open(target), 450);
            },
            onPointerLeave: leave,
            onPointerDown: hide,
            onFocus(e: FocusEvent<HTMLElement>) {
                if (e.currentTarget.matches(':focus-visible')) open(e.currentTarget);
            },
            onBlur: hide,
            onClickCapture: hide,
        };
    }

    const tooltip =
        compact &&
        active &&
        createPortal(
            <div
                ref={tip}
                className="sidebar-tooltip"
                role="tooltip"
                onPointerEnter={() => clearTimeout(timer.current)}
                onPointerLeave={leave}
            >
                <div dir="auto">{active.label}</div>
                {active.detail && <div className="muted">{active.detail}</div>}
            </div>,
            document.body,
        );
    return { hint, tooltip };
}

export type SidebarHint = ReturnType<typeof useSidebarTooltip>['hint'];
