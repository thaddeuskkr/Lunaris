import { play, playResize, stop, useSizeMotion } from './motion';
import { shortcuts } from './Shortcuts';
import {
    Fragment,
    useCallback,
    useLayoutEffect,
    useState,
    useRef,
    type MouseEvent,
    type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, ArrowLeft, type LucideIcon } from 'lucide-react';

type Kind = 'sort' | 'new' | 'upload' | 'item';
type Menu = { type: Kind; restore?: () => void } & (
    { button: HTMLButtonElement; key: string } | { x: number; y: number; origin?: HTMLElement }
);
export type FileAction = [
    string,
    LucideIcon,
    (() => void) | FileAction[],
    boolean,
    ('link' | 'share' | 'danger' | 'organize' | 'order')?,
    string?,
];

export function useFileMenu() {
    const [menu, set] = useState<Menu>();
    const trigger = useCallback(
        (type: Kind, key: string = type, select?: () => (() => void) | undefined) => {
            const expanded = !!menu && 'button' in menu && menu.key === key;
            return {
                'aria-haspopup': 'menu' as const,
                'aria-expanded': expanded,
                'aria-controls': expanded ? 'file-menu' : undefined,
                onClick(e: MouseEvent<HTMLButtonElement>) {
                    e.stopPropagation();
                    if (expanded) {
                        menu?.restore?.();
                        return set(undefined);
                    }
                    set({ type, key, button: e.currentTarget, restore: select?.() });
                },
            };
        },
        [menu],
    );
    function context(type: 'new' | 'item', e: MouseEvent, restore?: () => void) {
        const root = e.currentTarget;
        const origin = type === 'item' ? root.querySelector<HTMLElement>('.filename') : root;
        set({
            type,
            x: e.clientX,
            y: e.clientY,
            restore,
            origin: origin instanceof HTMLElement ? origin : undefined,
        });
    }
    return { menu, trigger, context, close: () => set(undefined) };
}

function markOverflow(panel: HTMLElement) {
    const list = panel.querySelector<HTMLElement>('.menu-items')!;
    panel.toggleAttribute('data-more', list.scrollTop + list.clientHeight < list.scrollHeight - 1);
}

function position(panel: HTMLElement, menu: Menu) {
    if (
        menu.type === 'item' &&
        matchMedia('(max-width: 600px), (pointer: coarse) and (max-height: 500px)').matches
    ) {
        // A panel can reopen during its exit animation after a resize.
        // Let the mobile sheet use its own insets and available height.
        panel.style.left = '';
        panel.style.top = '';
        panel.style.maxHeight = '';
        panel.dataset.side = 'sheet';
        markOverflow(panel);
        return;
    }
    const edge = 8,
        gap = 5;
    panel.style.maxHeight = '';
    const width = panel.offsetWidth,
        height = panel.offsetHeight;
    const maxLeft = innerWidth - width - edge;
    let left, top, available;
    if ('button' in menu) {
        const rect = menu.button.getBoundingClientRect();
        const below = innerHeight - rect.bottom - gap - edge;
        const above = rect.top - gap - edge;
        const flip = height > below && above > below;
        available = flip ? above : below;
        top = flip ? rect.top - gap - Math.min(height, above) : rect.bottom + gap;
        left = rect.left <= maxLeft ? rect.left : rect.right - width;
        panel.dataset.side = flip ? 'above' : 'below';
    } else {
        available = innerHeight - 2 * edge;
        top = Math.min(menu.y, innerHeight - height - edge);
        left = menu.x;
        panel.dataset.side = 'context';
    }
    panel.style.maxHeight = Math.max(0, available) + 'px';
    panel.style.left = Math.max(edge, Math.min(left, maxLeft)) + 'px';
    panel.style.top = Math.max(edge, top) + 'px';
    markOverflow(panel);
}

type Props = {
    ref: RefObject<HTMLDivElement | null>;
    inert: boolean;
    menu: Menu;
    heading?: string;
    options: FileAction[];
    expandLinks?: boolean;
    close: () => void;
};

export function FileMenu({ ref, inert, menu, heading, options, expandLinks = false, close: finish }: Props) {
    function close() {
        menu.restore?.();
        finish();
    }
    const button = 'button' in menu ? menu.button : undefined;
    const [sub, setSub] = useState<{ menu: Menu; name: string }>();
    const [compact, groupLinks] = useState<Menu>();
    const inline =
        expandLinks &&
        compact !== menu &&
        menu.type === 'item' &&
        options.some((a) => a[3] && a[4] === 'link' && Array.isArray(a[2]));
    const main = inline
        ? options.flatMap((a) => (a[4] === 'link' && Array.isArray(a[2]) ? a[2] : [a]))
        : options;
    const returnFocus = useRef<string | undefined>(undefined);
    const parent = sub?.menu === menu && options.find(([name, , , visible]) => visible && name === sub.name);
    const nested = parent && Array.isArray(parent[2]) ? parent[2] : undefined;
    function back() {
        measure(ref.current);
        returnFocus.current = sub?.name;
        setSub(undefined);
    }
    useLayoutEffect(() => {
        const panel = ref.current!;
        if (inert) {
            if (panel.dataset.side === 'sheet') {
                // A closing submenu can still be changing height. Hold its
                // current bounds until it disappears or opens again.
                const height = panel.offsetHeight;
                stop(panel, 'height');
                panel.style.height = height + 'px';
            }
            return;
        }
        const closingHeight = panel.style.height;
        panel.style.removeProperty('height');
        if (button && (!button.isConnected || button.disabled)) return close();
        // A quick reopen can reuse the panel while its exit transition is running.
        panel.removeAttribute('data-more');
        panel.querySelector('.menu-items')!.scrollTop = 0;
        position(panel, menu);
        if (inline && !nested && panel.hasAttribute('data-more')) {
            groupLinks(menu);
            return;
        }
        if (closingHeight && panel.dataset.side === 'sheet' && closingHeight !== panel.offsetHeight + 'px')
            void playResize(panel, { height: [closingHeight, panel.offsetHeight + 'px'] }, 0.205);
        const controls = Array.from(panel.querySelectorAll<HTMLButtonElement>('.menu-items button'));
        if (nested || returnFocus.current) {
            const list = panel.querySelector<HTMLElement>('.menu-items')!;
            void play(
                list,
                {
                    opacity: [panel.dataset.side === 'sheet' ? '0.08' : '0.35', '1'],
                    transform: [nested ? 'translateX(7px)' : 'translateX(-7px)', 'none'],
                },
                0.19,
            );
        }
        const preferred =
            returnFocus.current && controls.find((item) => item.dataset.action === returnFocus.current);
        returnFocus.current = undefined;
        (preferred || controls[nested ? 1 : 0])?.focus({ preventScroll: true });
        if (preferred) preferred.scrollIntoView({ block: 'nearest' });
        function outside(e: Event) {
            if (!panel.contains(e.target as Node) && !button?.contains(e.target as Node)) {
                if (panel.dataset.side === 'sheet' && panel.nextElementSibling === e.target) return;
                close();
            }
        }
        function scrolled(e: Event) {
            const area = e.target;
            if (area instanceof Node && panel.contains(area)) return;
            if (!button || !(area instanceof Element)) return close();
            // Restoring the listing or selecting the last row can change its scroll
            // offset during menu placement. Keep the menu attached to a visible trigger.
            if (!area.contains(button)) return;
            const box = button.getBoundingClientRect();
            const bounds = area.getBoundingClientRect();
            if (box.bottom <= bounds.top || box.top >= bounds.bottom) close();
            else position(panel, menu);
        }
        window.addEventListener('pointerdown', outside, true);
        window.addEventListener('focusin', outside);
        window.addEventListener('scroll', scrolled, true);
        window.addEventListener('resize', close);
        return () => {
            window.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('focusin', outside);
            window.removeEventListener('scroll', scrolled, true);
            window.removeEventListener('resize', close);
        };
    }, [menu, inert, !!nested, inline]);
    const measure = useSizeMotion(!!nested);
    function dismiss(committed = false) {
        if (committed) finish();
        else close();
        if ('button' in menu) menu.button.focus({ preventScroll: true });
        else if (!committed) menu.origin?.focus({ preventScroll: true });
        else {
            // Give dialogs and inline editors first choice of focus. A command like
            // Copy leaves no control behind, so keep keyboard input in its pane.
            requestAnimationFrame(() => {
                if (document.activeElement === document.body) menu.origin?.focus({ preventScroll: true });
            });
        }
    }
    function revealMore() {
        const list = ref.current?.querySelector<HTMLElement>('.menu-items');
        if (!list) return;
        const bottom = list.getBoundingClientRect().bottom;
        const entries = Array.from(list.querySelectorAll('button'));
        const next = entries.find((el) => el.getBoundingClientRect().bottom > bottom) ?? entries.at(-1);
        if (next) {
            next.focus({ preventScroll: true });
            next.scrollIntoView({ block: 'start' });
        } else list.scrollTop = list.scrollHeight;
    }
    // The workspace isolates its stacking context. Menus must sit above notifications.
    return createPortal(
        <>
            <div
                ref={ref}
                inert={inert}
                id={inert ? undefined : 'file-menu'}
                className="file-menu"
                role="menu"
                aria-hidden={inert || undefined}
                aria-description={menu.type !== 'item' ? heading : undefined}
                aria-label={
                    inert
                        ? undefined
                        : (menu.type === 'item' && heading
                              ? 'Actions for ' + heading
                              : button?.getAttribute('aria-label') ||
                                (menu.type === 'item' ? 'File actions' : 'New')) + ' menu'
                }
                onKeyDown={(e) => {
                    e.stopPropagation();
                    const items = Array.from(
                        e.currentTarget.querySelectorAll<HTMLButtonElement>('.menu-items button'),
                    );
                    const index = items.indexOf(e.target as HTMLButtonElement);
                    if (nested && (e.key === 'Escape' || e.key === 'ArrowLeft')) return back();
                    if (e.key === 'ArrowRight' && items[index]?.hasAttribute('aria-haspopup')) {
                        e.preventDefault();
                        return items[index].click();
                    }
                    if (e.key === 'Escape' || e.key === 'Tab') return dismiss();
                    if (e.key === 'ArrowDown') items[(index + 1) % items.length].focus();
                    else if (e.key === 'ArrowUp') items[(index + items.length - 1) % items.length].focus();
                    else if (e.key === 'Home') items[0].focus();
                    else if (e.key === 'End') items.at(-1)?.focus();
                    else return;
                    e.preventDefault();
                }}
            >
                <div className="menu-items" onScroll={(e) => markOverflow(e.currentTarget.parentElement!)}>
                    {heading && (
                        <div className="menu-heading" aria-hidden="true">
                            <bdi>{heading}</bdi>
                        </div>
                    )}
                    {nested && (
                        <>
                            <button role="menuitem" tabIndex={-1} onClick={back}>
                                <ArrowLeft /> Back
                            </button>
                            <div role="separator" />
                        </>
                    )}
                    {(nested || main)
                        .filter((a) => a[3])
                        .map(([name, Icon, run, , group, description], i, all) => (
                            <Fragment key={name}>
                                {i > 0 && group !== all[i - 1][4] && <div role="separator" />}
                                <button
                                    aria-description={description}
                                    data-action={name}
                                    aria-haspopup={Array.isArray(run) ? 'menu' : undefined}
                                    className={group === 'danger' ? 'destructive' : undefined}
                                    role="menuitem"
                                    tabIndex={-1}
                                    onClick={() => {
                                        if (Array.isArray(run)) {
                                            measure(ref.current);
                                            return setSub({ menu, name });
                                        }
                                        dismiss(true);
                                        run();
                                    }}
                                >
                                    <Icon />
                                    {name}
                                    {Array.isArray(run) && (
                                        <ChevronRight className="link-audience" aria-hidden="true" />
                                    )}
                                    {shortcuts[name] && (
                                        <kbd className="ml-auto" aria-hidden="true">
                                            {shortcuts[name]}
                                        </kbd>
                                    )}
                                </button>
                            </Fragment>
                        ))}
                </div>
                <button
                    className="menu-overflow"
                    role="menuitem"
                    tabIndex={-1}
                    aria-label="Show more actions"
                    onClick={revealMore}
                >
                    <ChevronDown />
                </button>
            </div>
            <div
                className="menu-shade"
                aria-hidden="true"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => dismiss()}
            />
        </>,
        document.body,
    );
}
