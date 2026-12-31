import { AnimatePresence, LayoutGroup, motion, useIsPresent } from 'motion/react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useMediaQuery } from './controls';
import { preference } from './motion';

export function SidebarHighlight({ folder = false }: { folder?: boolean }) {
    const reduced = useMediaQuery(preference.media);
    return (
        <motion.i
            aria-hidden="true"
            className="sidebar-highlight"
            layoutId={reduced ? undefined : folder ? 'folder' : 'location'}
            transition={{ type: 'spring', stiffness: 560, damping: 44 }}
        />
    );
}

// A classic scrollbar takes layout space. Overlay indicators occupy it only
// while scrolling, and Safari can expand them when the pointer reaches the edge.
function watchScrollbar(el: HTMLElement) {
    let hide: number | undefined;
    let gutter = 0;
    let overflow = false;
    let hovering = false;
    const overlay = matchMedia('(pointer: coarse)').matches ? 9 : 17;
    function update() {
        const inset = gutter ? gutter + 4 : overflow && (hide || hovering) ? overlay : 0;
        // Short drawers scroll the whole group. Let its inner list inherit the inset.
        const value = inset ? inset + 'px' : '';
        if (el.style.getPropertyValue('--scroll-clearance') !== value)
            el.style.setProperty('--scroll-clearance', value);
    }
    function measure() {
        overflow =
            el.clientHeight > 0 &&
            el.scrollHeight > el.clientHeight &&
            getComputedStyle(el).overflowY === 'auto';
        gutter = overflow ? el.offsetWidth - el.clientWidth : 0;
        if (!overflow || gutter) {
            window.clearTimeout(hide);
            hide = undefined;
            hovering = false;
        }
        update();
    }
    function scrolling() {
        // Safari may deliver the first scroll before ResizeObserver sees a new folder tree.
        if (!overflow) measure();
        if (!overflow || gutter) return;
        window.clearTimeout(hide);
        hide = window.setTimeout(() => {
            hide = undefined;
            update();
        }, 850);
        update();
    }
    function pointer(e: PointerEvent) {
        if (e.pointerType === 'touch' || (!hide && !hovering)) return;
        const near = e.type !== 'pointerleave' && el.getBoundingClientRect().right - e.clientX <= overlay;
        if (hovering !== near) {
            hovering = near;
            update();
        }
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    measure();
    el.addEventListener('scroll', scrolling);
    el.addEventListener('wheel', scrolling, { passive: true });
    el.addEventListener('pointermove', pointer);
    el.addEventListener('pointerleave', pointer);
    return () => {
        window.clearTimeout(hide);
        observer.disconnect();
        el.removeEventListener('scroll', scrolling);
        el.removeEventListener('wheel', scrolling);
        el.removeEventListener('pointermove', pointer);
        el.removeEventListener('pointerleave', pointer);
    };
}

function SidebarPage({ children, direction }: { children: ReactNode; direction: number }) {
    const present = useIsPresent();
    const group = useId();
    const page = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const scrollers = page.current!.querySelectorAll<HTMLElement>(
            '.sidebar-scroll, .sidebar-files, .admin-links',
        );
        const dispose = Array.from(scrollers, watchScrollbar);
        return () => dispose.forEach((stop) => stop());
    }, []);
    return (
        <motion.div
            ref={page}
            className="sidebar-page"
            inert={!present}
            aria-hidden={!present || undefined}
            initial={direction ? { opacity: 0, x: direction * 20 } : false}
            animate={{ opacity: 1, x: 0 }}
            exit="leave"
            variants={{
                leave: (next: number) => ({
                    opacity: 0,
                    x: -next * 16,
                    transition: { duration: next ? 0.14 : 0 },
                }),
            }}
            transition={{ duration: direction ? 0.22 : 0, ease: [0.22, 0.58, 0.26, 1] }}
        >
            {/* A moving highlight must not hold the page open if navigation reverses. */}
            <AnimatePresence initial={false}>
                <LayoutGroup id={group}>{children}</LayoutGroup>
            </AnimatePresence>
        </motion.div>
    );
}

export function SidebarNavigation({ area, children }: { area?: string; children: ReactNode }) {
    const reduced = useMediaQuery(preference.media);
    const direction = reduced ? 0 : area ? 1 : -1;
    return (
        <div className="sidebar-pages">
            <AnimatePresence initial={false} custom={direction}>
                <SidebarPage key={area ?? 'files'} direction={direction}>
                    {children}
                </SidebarPage>
            </AnimatePresence>
        </div>
    );
}
