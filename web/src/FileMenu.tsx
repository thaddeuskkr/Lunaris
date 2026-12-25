import { shortcuts } from './Shortcuts';
import { useLayoutEffect, useState, type MouseEvent, type RefObject } from 'react';
import type { LucideIcon } from 'lucide-react';

type Kind = 'sort' | 'new' | 'upload' | 'item';
type Menu = { type: Kind } & ({ button: HTMLButtonElement; key: string } | { x: number; y: number });
export type FileAction = [string, LucideIcon, () => void, boolean];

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

function position(panel: HTMLElement, menu: Menu) {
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
}

type Props = {
    ref: RefObject<HTMLDivElement | null>;
    inert: boolean;
    menu: Menu;
    options: FileAction[];
    close: () => void;
};

export function FileMenu({ ref, inert, menu, options, close }: Props) {
    const button = 'button' in menu ? menu.button : undefined;
    useLayoutEffect(() => {
        if (inert) return;
        const panel = ref.current!;
        if (button && (!button.isConnected || button.disabled)) return close();
        position(panel, menu);
        panel.querySelector('button')?.focus({ preventScroll: true });
        function outside(e: Event) {
            if (!panel.contains(e.target as Node) && !button?.contains(e.target as Node)) close();
        }
        window.addEventListener('pointerdown', outside, true);
        window.addEventListener('focusin', outside);
        window.addEventListener('scroll', outside, true);
        window.addEventListener('resize', close);
        return () => {
            window.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('focusin', outside);
            window.removeEventListener('scroll', outside, true);
            window.removeEventListener('resize', close);
        };
    }, [menu, inert]);
    function dismiss() {
        close();
        button?.focus({ preventScroll: true });
    }
    return (
        <div
            ref={ref}
            inert={inert}
            id="file-menu"
            className="file-menu"
            role="menu"
            aria-hidden={inert || undefined}
            aria-label={
                inert
                    ? undefined
                    : (button?.getAttribute('aria-label') ||
                          (menu.type === 'item' ? 'File actions' : 'New')) + ' menu'
            }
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
            {options
                .filter((a) => a[3])
                .map(([name, Icon, run]) => (
                    <button
                        key={name}
                        role="menuitem"
                        tabIndex={-1}
                        onClick={() => {
                            dismiss();
                            run();
                        }}
                    >
                        <Icon />
                        {name}
                        {shortcuts[name] && (
                            <kbd className="ml-auto" aria-hidden="true">
                                {shortcuts[name]}
                            </kbd>
                        )}
                    </button>
                ))}
        </div>
    );
}
