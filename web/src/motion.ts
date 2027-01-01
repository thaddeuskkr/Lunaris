import { animate } from 'motion/mini';
import { createContext, useLayoutEffect, useRef, type RefObject } from 'react';

export const preference = matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => preference.matches;
export const ReducedMotion = createContext(reducedMotion());
const settle: [number, number, number, number] = [0.22, 0.58, 0.26, 1];
const panelEase: typeof settle = [0.28, 0.21, 0.23, 1];
const depart: typeof settle = [0.28, 0.04, 0.65, 0.65];
const running = new WeakMap<Element, Map<string, ReturnType<typeof animate>>>();

type Surface = HTMLElement | SVGElement;
type Frames = Record<string, [string, string, ...string[]]>;
type Options = {
    ease?: typeof settle | 'linear';
    delay?: number;
    pseudoElement?: string;
    retain?: boolean;
    nextFrame?: boolean;
};

export function finishMotion(target?: Element) {
    for (const animation of document.getAnimations()) {
        const effect = animation.effect;
        if (!(effect instanceof KeyframeEffect) || !effect.target) continue;
        if (target && effect.target !== target) continue;
        if (running.has(effect.target) || animation instanceof CSSTransition) animation.finish();
    }
}

export function stop(el: Surface, property: string, pseudoElement = '') {
    const channel = pseudoElement + property;
    const tracks = running.get(el);
    tracks?.get(channel)?.cancel();
    tracks?.delete(channel);
    if (!tracks?.size) running.delete(el);
}

// Keyframes use DOM names. Reading or clearing an inline property uses its CSS name.
const cssName = (key: string) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

export function play(el: Surface, frames: Frames, duration: number, options: Options = {}) {
    if (reducedMotion() && !running.has(el)) return;
    const properties = Object.keys(frames);
    const channel = (options.pseudoElement ?? '') + properties[0];
    let tracks = running.get(el);
    if (!tracks) running.set(el, (tracks = new Map()));
    const previous = tracks.get(channel);
    if (previous) {
        const style = getComputedStyle(el, options.pseudoElement);
        for (const key of properties) {
            // Computed grid tracks are in pixels. The paired fade retains the current fraction on reversal.
            frames[key][0] =
                key === 'gridTemplateRows' && frames.opacity
                    ? style.opacity + 'fr'
                    : style.getPropertyValue(cssName(key));
        }
        previous.cancel();
        tracks.delete(channel);
    }
    if (reducedMotion()) return;
    const { retain, nextFrame, ...timing } = options;
    const defer = nextFrame && !previous;
    const controls = animate(el, frames, { duration, ease: settle, autoplay: !defer, ...timing });
    tracks.set(channel, controls);
    if (defer)
        requestAnimationFrame(() => {
            if (tracks.get(channel) === controls && !reducedMotion()) controls.play();
        });
    return controls.finished.then(() => {
        if (tracks.get(channel) !== controls) return;
        tracks.delete(channel);
        if (!tracks.size) running.delete(el);
        if (options.pseudoElement) controls.cancel();
        else if (!retain) for (const key of properties) el.style.removeProperty(cssName(key));
    });
}

export function fadeIn(el: Surface | null) {
    if (el) void play(el, { opacity: ['0.08', '1'] }, 0.195, { nextFrame: true });
}

export function arrive(el: Surface | null) {
    if (el)
        void play(el, { opacity: ['0', '1'], transform: ['translateY(5px)', 'none'] }, 0.21, {
            nextFrame: true,
        });
}

export function playResize(el: HTMLElement, frames: Frames, duration: number, options?: Options) {
    if (
        el.matches('.setup-card form, .smtp-fields') ||
        (el.matches('.account-menu, .link-dialog') && el.scrollHeight <= el.clientHeight)
    )
        frames.overflow = ['clip', 'clip'];
    if (el.matches('.file-menu, .search-panel, .histogram')) {
        const inner = el.querySelector<HTMLElement>('.menu-items, .search-fields');
        if (!inner || inner.scrollHeight <= inner.clientHeight)
            frames['--resize-overflow'] = ['hidden', 'hidden'];
    }
    return play(el, frames, duration, options);
}

export function useSizeMotion(page: string | number | boolean) {
    const snapshot = useRef<{ el: HTMLElement; before: DOMRect }>(null);
    useLayoutEffect(() => {
        if (!snapshot.current) return;
        const { el, before } = snapshot.current;
        snapshot.current = null;
        if (!el.isConnected || el.inert || reducedMotion()) return;
        const after = el.getBoundingClientRect();
        if (!after.height || !before.height) return;
        const frames: Frames = { height: [before.height + 'px', after.height + 'px'] };
        if (el.classList.contains('file-menu') && el.dataset.side !== 'sheet') {
            const dx = before.left - after.left;
            const dy = before.top - after.top;
            frames.translate = [dx + 'px ' + dy + 'px', 'none'];
            frames.width = [before.width + 'px', after.width + 'px'];
        }
        void playResize(el, frames, 0.215, { ease: panelEase, nextFrame: true });
    }, [page]);
    return (el?: HTMLElement | null) => {
        if (!el || reducedMotion()) return;
        snapshot.current = { el, before: el.getBoundingClientRect() };
        stop(el, 'height');
    };
}

export function useChangeMotion<T extends Surface>(key: unknown, effect: (el: T | null) => void = fadeIn) {
    const ref = useRef<T>(null);
    const previous = useRef(key);
    useLayoutEffect(() => {
        if (previous.current !== key) effect(ref.current);
        previous.current = key;
    }, [key, effect]);
    return ref;
}

export function useListingMotion(
    ref: RefObject<HTMLElement | null>,
    grid: boolean,
    location: string,
    rows: readonly unknown[] | undefined,
    loading = !rows,
) {
    const order = useRef<Map<HTMLElement, DOMRect>>(null);
    const waiting = loading && !rows?.length;
    useLayoutEffect(() => {
        const el = ref.current;
        if (el && !waiting && !reducedMotion() && el.clientHeight) {
            void play(el, { opacity: ['0.12', '1'] }, 0.215, { nextFrame: true });
        }
        return () => {
            order.current = null;
            if (el) movingGrids.get(el)?.();
        };
    }, [grid, location, ref, waiting]);
    useLayoutEffect(() => {
        const el = ref.current;
        const starts = order.current;
        order.current = null;
        if (!el || !starts?.size || !el.clientHeight || !rows?.length || reducedMotion()) return;
        movingGrids.get(el)?.();
        reflowGrid(el, starts, 'sort', 0.255);
    }, [rows, ref]);
    return () => {
        const el = ref.current;
        if (el && !reducedMotion()) order.current = gridPositions(el);
    };
}

export function useTabIndicator(selected: string | boolean) {
    const root = useRef<HTMLDivElement>(null);
    const previous = useRef<HTMLElement | null>(null);
    useLayoutEffect(() => {
        const tab = root.current?.querySelector<HTMLElement>('[aria-selected=true], [aria-pressed=true]');
        const from = previous.current;
        previous.current = tab ?? null;
        if (!tab || !from?.isConnected || from === tab || reducedMotion()) return;
        const a = from.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        if (!a.width || !b.width) return;
        const transform = getComputedStyle(from, '::after').transform;
        const offset = new DOMMatrix(transform === 'none' ? undefined : transform);
        stop(from, 'transform', '::after');
        const start =
            Math.abs(a.top - b.top) < 2
                ? `translateX(${a.left + offset.e - b.left}px) scaleX(${(a.width * offset.a) / b.width})`
                : 'scaleX(0.65)';
        void play(tab, { transform: [start, 'none'] }, 0.21, { pseudoElement: '::after', nextFrame: true });
    }, [selected]);
    return root;
}

export function useTurn(degrees: number) {
    const ref = useRef<SVGSVGElement>(null);
    const last = useRef(degrees);
    useLayoutEffect(() => {
        if (ref.current && last.current !== degrees)
            void play(ref.current, { rotate: [last.current + 'deg', degrees + 'deg'] }, 0.19);
        last.current = degrees;
    }, [degrees]);
    return ref;
}

export function surfaceMotion(el: HTMLElement, show: boolean, offset: string, duration = 0.19, delay = 0) {
    const pair = (from: string, to: string): [string, string] => (show ? [from, to] : [to, from]);
    const frames: Frames = { opacity: pair('0', '1'), transform: pair(offset, 'none') };
    // Navigation can mount a whole settings page in the click handler. Keep
    // the popover in the top layer and start its exit at the next paint.
    const closingPopover = !show && el.hasAttribute('popover');
    if (closingPopover) {
        const display = getComputedStyle(el).display;
        frames.display = [display, display];
        frames.overlay = ['auto', 'auto'];
    }
    return play(el, frames, show ? duration : 0.155, {
        nextFrame: show || closingPopover,
        ease: show ? settle : depart,
        delay: show ? delay : 0,
    });
}

export function reveal(el: HTMLElement, show: boolean, initial: boolean) {
    const pair = (closed: string, open: string): [string, string] => (show ? [closed, open] : [open, closed]);
    if (el.classList.contains('sidebar-tooltip')) return surfaceMotion(el, show, 'translateX(-4px)', 0.16);
    if (el.classList.contains('path-entry')) return surfaceMotion(el, show, 'translateY(-4px)', 0.18);
    if (el.classList.contains('permission-editor')) {
        const trigger = el.previousElementSibling?.querySelector('button[aria-expanded]');
        if (trigger) {
            const button = trigger.getBoundingClientRect();
            el.style.transformOrigin =
                button.left + button.width / 2 - el.parentElement!.getBoundingClientRect().left + 'px top';
        }
        const content = el.firstElementChild as HTMLElement;
        return play(
            el,
            {
                height: pair('0px', content.offsetHeight + 'px'),
                transform: pair('translateY(-0.875rem) scale(0.84)', 'none'),
                opacity: pair('0', '1'),
            },
            show ? 0.265 : 0.195,
            { ease: panelEase, nextFrame: true },
        );
    }
    if (el.classList.contains('folding-bar')) {
        const inner = el.firstElementChild as HTMLElement;
        return play(
            el,
            { height: pair('0px', inner.getBoundingClientRect().height + 'px'), opacity: pair('0', '1') },
            show ? 0.22 : 0.18,
            { ease: panelEase, nextFrame: true },
        );
    }
    if (el.classList.contains('selection')) return surfaceMotion(el, show, 'translateY(5px)', 0.21);
    if (el.classList.contains('undo-menu') && el.parentElement && !reducedMotion()) {
        const gap = parseFloat(getComputedStyle(el.parentElement).columnGap) || 0;
        const space = el.offsetWidth + gap;
        return play(
            el,
            {
                marginRight: pair(-space + 'px', '0px'),
                transform: pair(`translateX(${6 - space}px) scale(0.94)`, 'none'),
                opacity: pair('0', '1'),
            },
            show ? 0.2 : 0.16,
            { nextFrame: true, retain: !show },
        );
    }
    if (el.classList.contains('second-pane')) {
        if (el.parentElement?.hasAttribute('data-stacked'))
            return surfaceMotion(el, show, 'translateY(12px)', 0.24);
        return animatePanel(el, show);
    }
    if (el.classList.contains('preview-file-list')) {
        return play(el, { '--panel-open': pair('0', '1'), opacity: pair('0', '1') }, show ? 0.255 : 0.21, {
            nextFrame: true,
            ease: panelEase,
        });
    }
    if (el.classList.contains('details-slot')) {
        const panel = el.querySelector<HTMLElement>('.inspector');
        if (panel && !initial) return animatePanel(panel, show);
        return;
    }
    if (el.classList.contains('subtree') || el.classList.contains('disclosure')) {
        if (initial && el.classList.contains('field-reveal')) return;
        if (show && el.matches('.subtree:has(> .tree:empty)')) return;
        return playResize(
            el,
            { gridTemplateRows: pair('0fr', '1fr'), opacity: pair('0', '1') },
            show ? 0.225 : 0.175,
            { nextFrame: true, ease: panelEase },
        );
    }
    if (el.classList.contains('file-menu')) {
        const sheet = el.dataset.side === 'sheet';
        if (!sheet) return surfaceMotion(el, show, 'translateY(var(--menu-offset)) scale(0.987)');
        // Keep the dimmer and sheet on the same curve, including on a quick reversal.
        const duration = show ? 0.26 : 0.185;
        const timing = { nextFrame: true, ease: panelEase };
        if (el.nextElementSibling instanceof HTMLElement)
            void play(el.nextElementSibling, { opacity: pair('0', '1') }, duration, timing);
        return play(
            el,
            { opacity: pair('0', '1'), transform: pair('translateY(26px)', 'none') },
            duration,
            timing,
        );
    }
    const wait = el.classList.contains('save-success') && el.parentElement?.querySelector('.save-bar[inert]');
    return surfaceMotion(el, show, 'translateY(9px) scale(0.986)', 0.215, wait ? 0.085 : 0);
}

const movingGrids = new WeakMap<HTMLElement, () => void>();
export const gridWindows = new WeakMap<HTMLElement, (columns: number, ready: () => void) => void>();

function panelGrids(shell: Element) {
    return Array.from(shell.querySelectorAll<HTMLElement>('.listing.grid-view')).filter(
        (grid) => grid.clientHeight && grid.querySelector('.entry'),
    );
}

function gridPositions(grid: HTMLElement) {
    const positions = new Map<HTMLElement, DOMRect>();
    for (const tile of grid.querySelectorAll<HTMLElement>(':scope > .entry'))
        positions.set(tile, tile.getBoundingClientRect());
    return positions;
}

export function captureRowChange(grid: HTMLElement) {
    if (reducedMotion() || grid.style.gridTemplateColumns || !grid.clientHeight) return null;
    const starts = gridPositions(grid);
    const top = grid.scrollTop;
    return () => {
        movingGrids.get(grid)?.();
        if (grid.scrollTop !== top || grid.inert) return;
        reflowGrid(grid, starts, 'change', 0.205);
    };
}

type Movement = 'sort' | 'narrow' | 'widen' | 'change';

function animateTiles(
    grid: HTMLElement,
    starts: Map<HTMLElement, DOMRect>,
    movement: Movement,
    duration: number,
    nextFrame: boolean,
) {
    const bounds = grid.getBoundingClientRect();
    const visible = (rect?: DOMRect) => !!rect && rect.top < bounds.bottom && rect.bottom > bounds.top;
    const ends = gridPositions(grid);
    const list = grid.classList.contains('list-view');
    // Deep in a folder, a column change can replace the entire visible page.
    // Let new files enter nearby instead of flying through several screens.
    const shared = Array.from(ends).some(([tile, to]) => visible(to) && visible(starts.get(tile)));
    const effects = new Map<HTMLElement, ReturnType<typeof play>>();
    for (const [tile, to] of ends) {
        const from = shared ? starts.get(tile) : undefined;
        if (!to.width || !to.height || (!visible(to) && !visible(from))) continue;
        const spaceBelow = Math.max(0, bounds.bottom - to.bottom);
        if (movement === 'change') {
            if (!visible(to) || tile.classList.contains('name-editor')) continue;
            const dx = from ? from.left - to.left : 0;
            const dy = from ? from.top - to.top : 0;
            if (from && !dx && !dy) continue;
            const nearby = from && Math.abs(dx) <= to.width * 1.5 && Math.abs(dy) <= to.height * 1.5;
            const frames: Frames = nearby
                ? { transform: [`translate(${dx}px, ${dy}px)`, 'none'] }
                : { transform: [`translateY(${Math.min(5, spaceBelow)}px)`, 'none'], opacity: ['0', '1'] };
            effects.set(tile, play(tile, frames, duration, { nextFrame: true }));
            continue;
        }
        if (movement === 'sort') {
            if (!visible(to)) continue;
            if (from && from.top === to.top && from.left === to.left) continue;
            if (!visible(from) || (list && from && Math.abs(from.top - to.top) > to.height * 1.5)) {
                const step = (from && from.top < to.top ? -1 : 1) * to.height * 0.3;
                effects.set(
                    tile,
                    play(
                        tile,
                        {
                            transform: [`translateY(${Math.min(step, spaceBelow)}px)`, 'none'],
                            opacity: ['0', '1'],
                        },
                        duration,
                        { ease: settle },
                    ),
                );
                continue;
            }
        }
        const x = from ? from.left - to.left + (from.width - to.width) / 2 : 0;
        const y = from
            ? from.top - to.top + (from.height - to.height) / 2
            : (movement === 'narrow' ? -1 : 1) * to.height * 0.2;
        const sx = from ? from.width / to.width : 1;
        const sy = from ? from.height / to.height : 1;
        const start = `translate(${x}px, ${y}px) scale(${sx}, ${sy})`;
        const transform: Frames[string] = [start, 'none'];
        if (movement === 'sort') {
            if (!list) {
                tile.dataset.wrapping = '';
                transform.splice(1, 0, `translate(${x / 2 - y * 0.08}px, ${y / 2 + x * 0.04}px) scale(0.94)`);
            }
            effects.set(
                tile,
                play(tile, { transform, opacity: ['1', '0.6', '1'] }, duration, { ease: panelEase }),
            );
            continue;
        }
        if (Math.abs(y) > to.height * 0.5) {
            tile.dataset.wrapping = '';
            transform.splice(1, 0, `translate(${x / 2}px, ${y / 2}px) scale(0.94)`);
        }
        effects.set(tile, play(tile, { transform }, duration, { ease: panelEase, nextFrame }));
    }
    return effects;
}

function reflowGrid(
    grid: HTMLElement,
    starts: Map<HTMLElement, DOMRect>,
    movement: Movement,
    duration: number,
    columns?: number,
    panelDone?: Promise<void>,
) {
    let effects: ReturnType<typeof animateTiles> | undefined;
    const clear = () => {
        if (movingGrids.get(grid) !== clear) return;
        movingGrids.delete(grid);
        window.removeEventListener('resize', clear);
        if (panelDone) grid.style.removeProperty('grid-template-columns');
        grid.style.removeProperty('overflow-x');
        if (!effects) return;
        for (const tile of effects.keys()) {
            stop(tile, 'transform');
            delete tile.dataset.wrapping;
        }
    };
    grid.style.overflowX = 'hidden';
    movingGrids.set(grid, clear);
    window.addEventListener('resize', clear);
    void panelDone?.then(clear);
    const move = () => {
        if (movingGrids.get(grid) !== clear) return;
        effects = animateTiles(grid, starts, movement, duration, !!panelDone);
        if (!panelDone) void Promise.all(effects.values()).then(clear);
    };
    const update = gridWindows.get(grid);
    if (update && columns) update(columns, move);
    else move();
}

function moveGridTiles(panel: HTMLElement, open: boolean, duration: number, done: Promise<void>) {
    const shell = panel.closest<HTMLElement>('.shell');
    if (!shell) return;
    const grids = panelGrids(shell).filter((grid) => !panel.contains(grid));
    const description = shell.querySelector<HTMLElement>('.directory .folder-readme');
    if (!grids.length && !description) return;
    const height = description?.getBoundingClientRect().height;
    const starts = grids.map(gridPositions);
    for (const grid of grids) movingGrids.get(grid)?.();
    // Resolve auto-fill once at the panels' destination widths. Lock only
    // the tracks so the listing edge can still follow the sidebar.
    shell.dataset.measurePanels = '';
    const columns = grids.map((grid) => getComputedStyle(grid).gridTemplateColumns);
    const target = description?.getBoundingClientRect().height;
    delete shell.dataset.measurePanels;
    if (description && height && target && height !== target)
        void play(
            description,
            { height: [height + 'px', target + 'px'], overflow: ['clip', 'clip'] },
            duration,
            { ease: panelEase, nextFrame: true },
        );
    for (const [i, grid] of grids.entries()) grid.style.gridTemplateColumns = columns[i];
    for (const [i, grid] of grids.entries())
        reflowGrid(grid, starts[i], open ? 'narrow' : 'widen', duration, columns[i].split(' ').length, done);
}

export function useGridResizeMotion(ref: RefObject<HTMLElement | null>, width: number, dragging: boolean) {
    const previous = useRef<Map<HTMLElement, string>>(null);
    useLayoutEffect(() => {
        if (reducedMotion()) {
            previous.current = null;
            return;
        }
        if (!previous.current) {
            if (!dragging) return;
            const shell = ref.current?.closest('.shell');
            if (!shell) return;
            previous.current = new Map(panelGrids(shell).map((grid) => [grid, '']));
        }
        for (const [grid, tracks] of previous.current) {
            const next = getComputedStyle(grid).gridTemplateColumns;
            previous.current.set(grid, next);
            if (!tracks || next === tracks || grid.style.gridTemplateColumns) continue;
            const before = tracks.split(' ').length;
            const after = next.split(' ').length;
            if (before === after) continue;
            grid.style.gridTemplateColumns = tracks;
            const starts = gridPositions(grid);
            grid.style.removeProperty('grid-template-columns');
            movingGrids.get(grid)?.();
            reflowGrid(grid, starts, after < before ? 'narrow' : 'widen', 0.21, after);
        }
        if (!dragging) previous.current = null;
    }, [ref, width, dragging]);
}

function animatePanel(el: HTMLElement, open: boolean, mobile = false) {
    const time = open ? 0.29 : 0.245;
    const timing = { ease: panelEase, nextFrame: true };
    const pair = (closed: string, expanded: string): [string, string] =>
        open ? [closed, expanded] : [expanded, closed];
    if (mobile) {
        if (el.previousElementSibling instanceof HTMLElement)
            void play(el.previousElementSibling, { opacity: pair('0', '1') }, time, timing);
        return play(
            el,
            { transform: pair('translateX(calc(-100% - var(--gap)))', 'translateX(0px)') },
            time,
            timing,
        );
    }
    const info = el.querySelector<HTMLElement>('.storage-info');
    if (info)
        void play(info, { gridTemplateRows: pair('0fr', '1fr'), opacity: pair('0', '1') }, time, timing);
    const done = play(el, { '--panel-open': pair('0', '1') }, time, timing);
    if (done && !el.matches('.directory[data-split] .inspector')) moveGridTiles(el, open, time, done);
    return done;
}

export function useSidebarMotion(ref: RefObject<HTMLElement | null>, mobile: boolean, open: boolean) {
    const previous = useRef({ mobile, open });
    useLayoutEffect(() => {
        const el = ref.current;
        const last = previous.current;
        previous.current = { mobile, open };
        if (!el) return;
        if (last.mobile !== mobile || reducedMotion()) {
            stop(el, '--panel-open');
            stop(el, 'transform');
            return;
        }
        if (open === last.open) return;
        el.dataset.moving = '';
        const done = animatePanel(el, open, mobile);
        let current = true;
        done?.then(() => {
            if (current) delete el.dataset.moving;
        });
        return () => {
            current = false;
            delete el.dataset.moving;
        };
    }, [ref, mobile, open]);
}
