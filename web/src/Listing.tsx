import {
    memo,
    useCallback,
    useSyncExternalStore,
    useLayoutEffect,
    useRef,
    useState,
    type RefObject,
    type ReactNode,
} from 'react';
import { api, ApiError, bytes, type Item } from './api';
import { gridWindows, play } from './motion';
type Root = RefObject<HTMLDivElement | null>;

function layout(el: HTMLElement) {
    const style = getComputedStyle(el);
    const cols = style.display === 'grid' ? style.gridTemplateColumns.split(' ').length : 1;
    const gap = parseFloat(style.rowGap) || 0;
    const first = el.querySelector<HTMLElement>('[data-file-index]');
    // The moving tile's transform must not change the virtual row height.
    const stride = (first ? parseFloat(getComputedStyle(first).height) : 0) + gap;
    return { cols, gap, stride };
}

type RowItem = { ID: string; Path?: string };
type RenderRow<T extends RowItem> = (item: T, index: number) => ReactNode;

// Scrolling reuses overlapping rows. Parent updates still supply fresh handlers.
function renderWindowRow<T extends RowItem>({
    item,
    index,
    render,
}: {
    item: T;
    index: number;
    render: RenderRow<T>;
}) {
    return render(item, index);
}
const WindowRow = memo(renderWindowRow) as typeof renderWindowRow;

// Keep the underlying paging and selection model intact. The spacers occupy
// complete grid rows, including their internal gaps. Freeze the window during
// inline edits so scrolling never unmounts the active input.
export function WindowedRows<T extends RowItem>({
    root,
    items,
    children,
    windowed,
    freeze,
    editingID,
    hidden,
}: {
    root: Root;
    items: T[];
    children: RenderRow<T>;
    windowed: boolean;
    freeze: boolean;
    editingID?: string;
    hidden: boolean;
}) {
    const [view, set] = useState({ start: 0, end: 1, cols: 1, gap: 0, stride: 56 });
    // A keyboard or toolbar rename can target a selected item that scrolled
    // out of the window. Mount its row before the editor takes focus.
    useLayoutEffect(() => {
        if (!windowed || !editingID) return;
        const index = items.findIndex((item) => item.ID === editingID);
        if (index < 0 || (index >= view.start && index < view.end)) return;
        const start = Math.floor(index / view.cols) * view.cols;
        set({ ...view, start, end: start + view.end - view.start });
    }, [windowed, editingID, items, view]);
    const trackRow = useRef<() => void>(undefined);
    const afterLayout = useRef<() => void>(undefined);
    useLayoutEffect(() => {
        afterLayout.current?.();
        afterLayout.current = undefined;
    }, [view.cols]);
    useLayoutEffect(() => {
        const el = root.current;
        if (!el || !windowed || hidden || freeze) return;
        // Scroll only changes the first visible row. Measure styles on resize
        // and grid transitions, not for every pixel of touch scrolling.
        let geometry: ReturnType<typeof layout>;
        let rows = 0;
        let firstRow = -1;
        const update = () => {
            if (!rows) return;
            const { cols, gap, stride } = geometry;
            // Safari's elastic scrolling can report offsets beyond either end.
            const last = Math.max(0, Math.ceil(items.length / cols) - rows);
            const top = Math.max(0, Math.min(Math.floor(el.scrollTop / stride), last));
            // Shift in small groups so a flick can advance several rows before
            // React needs to mount more tiles. Keep a buffer in both directions.
            const step = Math.max(2, Math.ceil(rows / 3));
            const anchor = Math.round(top / step) * step;
            if (anchor === firstRow) return;
            firstRow = anchor;
            const pad = step * 2;
            const start = Math.max(0, anchor - pad) * cols,
                end = (anchor + rows + pad + 1) * cols;
            set((old) =>
                old.start === start &&
                old.end === end &&
                old.cols === cols &&
                old.gap === gap &&
                old.stride === stride
                    ? old
                    : { start, end, cols, stride, gap },
            );
        };
        const measure = () => {
            geometry = layout(el);
            rows = geometry.stride ? Math.ceil(el.clientHeight / geometry.stride) : 0;
            firstRow = -1;
            update();
        };
        measure();
        // Commit the new spacers before measuring tile destinations. Waiting
        // for ResizeObserver here would paint a frame with the old rows.
        gridWindows.set(el, (columns, ready) => {
            if (columns === view.cols) return ready();
            afterLayout.current = ready;
            measure();
        });
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        // Keep the pane observer and scroll listener across window shifts.
        let sample: Element | null;
        trackRow.current = () => {
            if (sample?.isConnected) return;
            if (sample) observer.unobserve(sample);
            sample = el.querySelector('[data-file-index]');
            if (sample) observer.observe(sample);
        };
        el.addEventListener('scroll', update, { passive: true });
        return () => {
            gridWindows.delete(el);
            trackRow.current = undefined;
            observer.disconnect();
            el.removeEventListener('scroll', update);
        };
    }, [root, windowed, freeze, hidden, items.length, view.cols]);
    useLayoutEffect(() => {
        trackRow.current?.();
    });
    if (!windowed) return items.map(children);
    const { cols, stride, gap } = view;
    // A refresh can shrink the folder past this window. Keep the last rows
    // mounted as the browser clamps the scroll offset, including a partial row.
    const lastWindow = Math.ceil(items.length / cols) * cols - (view.end - view.start);
    const start = view.start >= items.length ? Math.max(0, lastWindow) : view.start;
    const end = Math.min(items.length, view.end);
    const rows = [];
    for (let i = start; i < end; i++) {
        const item = items[i];
        rows.push(<WindowRow key={item.ID || item.Path} item={item} index={i} render={children} />);
    }
    function spacer(count: number) {
        if (!count) return null;
        return (
            <div
                className="row-spacer"
                aria-hidden
                style={{ height: Math.ceil(count / cols) * stride - gap }}
            />
        );
    }
    return (
        <>
            {spacer(start)}
            {rows}
            {spacer(items.length - end)}
        </>
    );
}

// Parent layout effects can run while the initial spacer still uses the
// estimated row height. Retry a clamped offset after the measured layout commits.
export function restoreListingScroll(el: HTMLElement, top: number) {
    el.scrollTop = top;
    const actual = el.scrollTop;
    if (actual < top && el.dataset.windowed) {
        queueMicrotask(() => {
            if (el.isConnected && el.scrollTop === actual) el.scrollTop = top;
        });
    }
}

// Selection by marking should reveal the first match even if it is outside
// the mounted window. It must not steal focus from the selection controls.
export function revealRow(el: HTMLElement, index: number) {
    if (index < 0) return;
    const row = el.querySelector<HTMLElement>('[data-file-index="' + index + '"]');
    if (row) return row.scrollIntoView({ block: 'nearest' });
    if (!el.dataset.windowed) return;
    const { cols, stride, gap } = layout(el);
    const top = Math.floor(index / cols) * stride;
    const padding = parseFloat(getComputedStyle(el).scrollPaddingBottom) || 0;
    el.scrollTop = top < el.scrollTop ? top : top + stride - gap - el.clientHeight + padding;
}

export function focusRow(el: HTMLElement | null, index: number, selector = '.filename', preserve = false) {
    if (!el || index < 0) return;
    const find = () => el.querySelector<HTMLElement>('[data-file-index="' + index + '"] ' + selector);
    const target = find();
    if (target) {
        target.focus({ preventScroll: preserve });
        return;
    }
    if (!el.dataset.windowed) return;
    const origin = document.activeElement;
    let frames = 0;
    function focus() {
        if (
            !el?.isConnected ||
            (document.activeElement !== origin &&
                document.activeElement !== document.body &&
                document.activeElement !== el)
        )
            return;
        const target = find();
        if (target) {
            target.focus({ preventScroll: preserve });
            return;
        }
        // A resize or view switch may still be committing the new grid
        // spacers. Use the current geometry until the requested row mounts.
        if (!preserve) {
            const { stride, cols } = layout(el);
            if (stride)
                el.scrollTop =
                    index === Number(el.dataset.loaded) - 1
                        ? el.scrollHeight
                        : Math.floor(index / cols) * stride;
        }
        if (++frames <= 12) requestAnimationFrame(focus);
    }
    focus();
}

type BandProps = {
    items: Item[];
    selected: Item[];
    select: (items: Item[]) => void;
    scope: string;
    disabled: boolean;
};
// Blank space starts selection. Filenames, selected rows and controls keep
// their normal click and native drag behaviour.
export function useBand(root: Root, props: BandProps) {
    const latest = useRef(props);
    latest.current = props;
    useLayoutEffect(() => {
        const el = root.current;
        if (!el || props.disabled) return;
        let dispose: (() => void) | undefined;
        function down(e: PointerEvent) {
            if (
                !el ||
                !e.isPrimary ||
                e.pointerType === 'touch' ||
                e.button !== 0 ||
                !(e.target instanceof Element)
            )
                return;
            if (e.target.closest('button,input,a,select,textarea,.chosen,.name-editor,[contenteditable]'))
                return;
            const rect = el.getBoundingClientRect();
            if (e.clientX >= rect.left + el.clientWidth || e.clientY >= rect.top + el.clientHeight) return;
            const { items, selected, select } = latest.current;
            if (!items.length) return;
            const { cols, stride } = layout(el);
            const nodes = el.querySelectorAll<HTMLElement>('[data-file-index]');
            if (!nodes.length || !stride) return;
            const cells: DOMRect[] = [];
            for (let i = 0; i < Math.min(cols, nodes.length); i++)
                cells.push(nodes[i].getBoundingClientRect());
            const startX = e.clientX,
                startY = e.clientY + el.scrollTop;
            const origin =
                cells[0].top + el.scrollTop - Math.floor(Number(nodes[0].dataset.fileIndex) / cols) * stride;
            let x = startX,
                y = e.clientY,
                frame = 0,
                drag = false;
            const overlay = document.createElement('div');
            overlay.className = 'selection-band';
            const initial = e.metaKey || e.ctrlKey || e.shiftKey ? selected : [];
            function draw(commit = false) {
                if (!el) return;
                const scroll = el.scrollTop;
                const left = Math.max(rect.left, Math.min(x, startX)),
                    right = Math.min(rect.right, Math.max(x, startX));
                const minY = Math.min(y + scroll, startY),
                    maxY = Math.max(y + scroll, startY);
                const top = Math.max(rect.top, minY - scroll),
                    bottom = Math.min(rect.bottom, maxY - scroll);
                Object.assign(overlay.style, {
                    left: left + 'px',
                    top: top + 'px',
                    width: right - left + 'px',
                    height: Math.max(0, bottom - top) + 'px',
                });
                const first = Math.max(0, Math.floor((minY - origin) / stride));
                const last = Math.min(
                    Math.ceil(latest.current.items.length / cols) - 1,
                    Math.floor((maxY - origin) / stride),
                );
                // During a drag only mounted rows need a highlight. Walk the
                // full range once on release, including rows scrolled out of view.
                const items = latest.current.items;
                function hit(index: number) {
                    const row = Math.floor(index / cols);
                    const cell = cells[index % cols];
                    return (
                        row >= first &&
                        row <= last &&
                        index < items.length &&
                        !!cell &&
                        cell.left <= right &&
                        cell.right >= left &&
                        origin + row * stride + cell.height >= minY
                    );
                }
                for (const node of el.querySelectorAll<HTMLElement>('[data-file-index]'))
                    node.toggleAttribute('data-in-band', hit(Number(node.dataset.fileIndex)));
                if (commit) {
                    const base = new Set(initial.map((item) => item.ID));
                    const picked = initial.slice();
                    const end = Math.min(items.length, (last + 1) * cols);
                    for (let i = first * cols; i < end; i++)
                        if (hit(i) && !base.has(items[i].ID)) picked.push(items[i]);
                    select(picked);
                }
            }
            function tick() {
                if (!el) return;
                const dy = Math.max(
                    -22,
                    Math.min(22, Math.min(0, y - rect.top - 30) + Math.max(0, y - rect.bottom + 30)),
                );
                if (dy) {
                    el.scrollTop += dy;
                    draw();
                }
                frame = requestAnimationFrame(tick);
            }
            function move(event: PointerEvent) {
                if (event.pointerId !== e.pointerId) return;
                x = event.clientX;
                y = event.clientY;
                if (!drag && Math.hypot(x - startX, y - e.clientY) < 5) return;
                if (!drag) {
                    drag = true;
                    document.body.append(overlay);
                    void play(overlay, { opacity: ['0', '1'] }, 0.105);
                    frame = requestAnimationFrame(tick);
                }
                draw();
            }
            function stopClick(event: MouseEvent) {
                event.stopPropagation();
                event.preventDefault();
            }
            function prevent(event: Event) {
                event.preventDefault();
            }
            function finish(event: PointerEvent) {
                if (event.pointerId !== e.pointerId) return;
                if (drag) {
                    draw(true);
                    window.addEventListener('click', stopClick, { capture: true, once: true });
                    setTimeout(() => window.removeEventListener('click', stopClick, true), 0);
                }
                clean();
            }
            function key(event: KeyboardEvent) {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    clean();
                }
            }
            function clean() {
                cancelAnimationFrame(frame);
                if (overlay.isConnected) {
                    const done = play(overlay, { opacity: ['1', '0'] }, 0.125);
                    if (done) void done.then(() => overlay.remove());
                    else overlay.remove();
                }
                el?.querySelectorAll('[data-in-band]').forEach((n) => n.removeAttribute('data-in-band'));
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', finish);
                window.removeEventListener('pointercancel', clean);
                window.removeEventListener('blur', clean);
                window.removeEventListener('keydown', key, true);
                window.removeEventListener('dragstart', prevent, true);
                window.removeEventListener('selectstart', prevent, true);
                dispose = undefined;
            }
            dispose?.();
            dispose = clean;
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', finish);
            window.addEventListener('pointercancel', clean);
            window.addEventListener('blur', clean);
            window.addEventListener('keydown', key, true);
            window.addEventListener('dragstart', prevent, true);
            window.addEventListener('selectstart', prevent, true);
        }
        el.addEventListener('pointerdown', down);
        return () => {
            dispose?.();
            el.removeEventListener('pointerdown', down);
        };
    }, [root, props.scope, props.disabled]);
}

// Keep a measurement with the loaded item even when its row scrolls out of
// the window. A new listing gets its own permission-checked server snapshot.
const measuredSizes = new WeakMap<Item, number>();
const sizeListeners = new Map<string, Set<(folder: Item, size: number) => void>>();
const sizeOrderListeners = new Set<(changed: Set<string>) => void>();

export function recordFolderSize(folder: Item, size: number) {
    const changed = itemSize(folder) !== size;
    measuredSizes.set(folder, size);
    sizeListeners.get(folder.ID)?.forEach((update) => update(folder, size));
    return changed;
}

export function refreshSizeOrder(changed: Set<string>) {
    if (changed.size) sizeOrderListeners.forEach((update) => update(changed));
}

export function useItemSize(item?: Item) {
    const subscribe = useCallback(
        (notify: () => void) => {
            if (!item?.Dir) return () => {};
            // Both panes can show the same folder with distinct item objects.
            const update = (folder: Item, size: number) => {
                if (folder.Path !== item.Path || folder.Modified !== item.Modified) return;
                measuredSizes.set(item, size);
                notify();
            };
            const listeners = sizeListeners.get(item.ID) ?? new Set();
            sizeListeners.set(item.ID, listeners);
            listeners.add(update);
            return () => {
                listeners.delete(update);
                if (!listeners.size) sizeListeners.delete(item.ID);
            };
        },
        [item],
    );
    const size = useSyncExternalStore(subscribe, () => item && itemSize(item));
    return size === undefined ? undefined : bytes(size);
}

export function itemSize(item: Item) {
    return item.Dir ? (measuredSizes.get(item) ?? item.FolderSize) : item.Size;
}

type Watched = {
    volume: string;
    path: string;
    sort: string;
    revision?: string;
    items: Item[];
    paused: boolean;
    refresh: () => void;
};
export function useFolderWatch(root: Root, now: Watched) {
    const latest = useRef(now);
    latest.current = now;
    // Re-fetch the ordered page once per Details calculation. A folder can
    // move across a page boundary, including in a search with no watch.
    useLayoutEffect(() => {
        if (now.sort !== 'size') return;
        const update = (changed: Set<string>) => {
            const { items, refresh } = latest.current;
            if (items.some((it) => changed.has(it.ID))) refresh();
        };
        sizeOrderListeners.add(update);
        return () => {
            sizeOrderListeners.delete(update);
        };
    }, [now.sort]);
    useLayoutEffect(() => {
        if (!now.revision || !now.volume) return;
        const controller = new AbortController();
        let timer = 0,
            busy = false;
        // A reload disables the selection trigger, which would close the
        // picker and cancel a selection that is still paging through results.
        const interacting = () =>
            document.querySelector('.selection-band,dialog[open],.file-select:popover-open');
        async function check() {
            if (document.hidden || busy || controller.signal.aborted) return;
            busy = true;
            window.clearTimeout(timer);
            try {
                const { paused, items, volume, path, revision } = latest.current;
                const el = root.current;
                if (!el?.clientHeight || paused || interacting()) return;
                const bounds = el.getBoundingClientRect();
                const visible = [];
                for (const row of el.querySelectorAll<HTMLElement>('[data-file-index]')) {
                    const rect = row.getBoundingClientRect();
                    if (rect.top > bounds.bottom || visible.length === 128) break;
                    if (rect.bottom < bounds.top) continue;
                    const item = items[Number(row.dataset.fileIndex)];
                    if (item) {
                        const { Path, Size, Modified, Dir } = item;
                        visible.push({
                            Path,
                            Size,
                            Modified,
                            Dir,
                            WebDAVLocked: !Dir && !!item.WebDAVLocked,
                            FolderSize: Dir ? itemSize(item) : undefined,
                        });
                    }
                }
                const data = await api<{ changed: boolean }>(
                    '/files/changes',
                    { volume, path, revision, visible, watchSizes: true },
                    'POST',
                    controller.signal,
                );
                if (data.changed && !controller.signal.aborted && !latest.current.paused && !interacting())
                    latest.current.refresh();
            } catch (e) {
                if (!controller.signal.aborted && e instanceof ApiError && [403, 404].includes(e.status))
                    latest.current.refresh();
            } finally {
                busy = false;
                if (!controller.signal.aborted) timer = window.setTimeout(check, 3500);
            }
        }
        timer = window.setTimeout(check, 3500);
        document.addEventListener('visibilitychange', check);
        return () => {
            document.removeEventListener('visibilitychange', check);
            controller.abort();
            clearTimeout(timer);
        };
    }, [root, now.volume, now.path, now.revision]);
}
