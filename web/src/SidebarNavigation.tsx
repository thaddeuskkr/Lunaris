import { AnimatePresence, LayoutGroup, motion, useIsPresent } from 'motion/react';
import { useId, type ReactNode } from 'react';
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

function SidebarPage({ children, direction }: { children: ReactNode; direction: number }) {
    const present = useIsPresent();
    const group = useId();
    return (
        <motion.div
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
