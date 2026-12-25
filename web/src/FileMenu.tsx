import { shortcuts } from './Shortcuts';
import { Fragment, useLayoutEffect, useState, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LockKeyhole, type LucideIcon } from 'lucide-react';

type Kind = 'sort' | 'new' | 'upload' | 'item';
type Menu = { type: Kind } & ({ button: HTMLButtonElement; key: string } | { x: number; y: number });
export type FileAction = [string, LucideIcon, () => void, boolean, ('link' | 'share' | 'danger')?, string?];

export function useFileMenu() {
    const [menu, set] = useState<Menu>();
    function trigger(type: Kind, key: string = type, select?: () => void) {
        const expanded = !!menu && 'button' in menu && menu.key === key;
        return {
            'aria-haspopup': 'menu' as const,
            'aria-expanded': expanded,
            'aria-controls': expanded ? 'file-menu' : undefined,
            onClick(e: MouseEvent<HTMLButtonElement>) {
                e.stopPropagation();
                if (expanded) return set(undefined);
                select?.();
                set({ type, key, button: e.currentTarget });
            },
        };
    }
    function context(type: 'new' | 'item', e: MouseEvent) {
        set({ type, x: e.clientX, y: e.clientY });
    }
    return { menu, trigger, context, close: () => set(undefined) };
}

function markOverflow(panel: HTMLElement) {
    panel.toggleAttribute('data-more', panel.scrollTop + panel.clientHeight < panel.scrollHeight - 1);
}

function position(panel: HTMLElement, menu: Menu) {
    if (
        menu.type === 'item' &&
        matchMedia('(max-width: 600px), (pointer: coarse) and (max-height: 500px)').matches
    ) {
        panel.dataset.side = 'sheet';
        markOverflow(panel);
        return;
    }
    const edge = 8,
        gap = 5;
    panel.style.maxHeight = '';
    const { width, height } = panel.getBoundingClientRect();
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
    close: () => void;
};

export function FileMenu({ ref, inert, menu, heading, options, close }: Props) {
    const button = 'button' in menu ? menu.button : undefined;
    useLayoutEffect(() => {
        if (inert) return;
        const panel = ref.current!;
        if (button && (!button.isConnected || button.disabled)) return close();
        // A quick reopen can reuse the panel while its exit transition is running.
        panel.scrollTop = 0;
        position(panel, menu);
        // The selection bar can displace the last visible row on a short screen.
        if (panel.dataset.side === 'sheet') button?.closest('.entry')?.scrollIntoView({ block: 'nearest' });
        panel.querySelector('button')?.focus({ preventScroll: true });
        function outside(e: Event) {
            if (!panel.contains(e.target as Node) && !button?.contains(e.target as Node)) {
                if (panel.dataset.side === 'sheet' && e.type === 'pointerdown') dismiss();
                else close();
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
    }, [menu, inert]);
    function dismiss() {
        close();
        button?.focus({ preventScroll: true });
    }
    // The workspace isolates its stacking context. Menus must sit above notifications.
    return createPortal(
        <>
            <div
                ref={ref}
                inert={inert}
                id="file-menu"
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
                onScroll={(e) => markOverflow(e.currentTarget)}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    const items = Array.from(e.currentTarget.querySelectorAll('button'));
                    const index = items.indexOf(e.target as HTMLButtonElement);
                    if (e.key === 'Escape' || e.key === 'Tab') return dismiss();
                    if (e.key === 'ArrowDown') items[(index + 1) % items.length].focus();
                    else if (e.key === 'ArrowUp') items[(index + items.length - 1) % items.length].focus();
                    else if (e.key === 'Home') items[0].focus();
                    else if (e.key === 'End') items.at(-1)?.focus();
                    else return;
                    e.preventDefault();
                }}
            >
                {heading && (
                    <div className="menu-heading" aria-hidden="true">
                        <bdi>{heading}</bdi>
                    </div>
                )}
                {options
                    .filter((a) => a[3])
                    .map(([name, Icon, run, , group, description], i, all) => (
                        <Fragment key={name}>
                            {i > 0 && group !== all[i - 1][4] && <div role="separator" />}
                            <button
                                aria-description={description}
                                className={group === 'danger' ? 'destructive' : undefined}
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => {
                                    dismiss();
                                    run();
                                }}
                            >
                                <Icon />
                                {name}
                                {group === 'link' && (
                                    <LockKeyhole className="link-audience" aria-hidden="true" />
                                )}
                                {shortcuts[name] && (
                                    <kbd className="ml-auto" aria-hidden="true">
                                        {shortcuts[name]}
                                    </kbd>
                                )}
                            </button>
                        </Fragment>
                    ))}
                <span className="menu-overflow" aria-hidden="true">
                    <ChevronDown />
                </span>
            </div>
            <div className="menu-shade" aria-hidden="true" />
        </>,
        document.body,
    );
}
