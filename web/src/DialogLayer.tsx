import { AnimatePresence, usePresence } from 'motion/react';
import { useEffectEvent, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { play, reducedMotion, surfaceMotion } from './motion';

export function useLayerSession(open: boolean, resume = false) {
    const [session, setSession] = useState({ open, id: open ? 1 : 0 });
    // Reopening during an exit needs fresh form state and a single set of accessible IDs.
    if (open !== session.open) {
        const fresh = open && (!resume || !session.id);
        setSession({ open, id: fresh ? session.id + 1 : session.id });
    }
    return session.id;
}

export function DialogLayer({ children }: { children: ReactNode }) {
    const session = useLayerSession(!!children);
    return session ? <AnimatePresence key={session}>{children}</AnimatePresence> : null;
}

let finishExit: (() => void) | undefined;

export function useDialog(ref: RefObject<HTMLDialogElement | null>, open = true) {
    const [present, remove] = usePresence();
    const onExitComplete = useEffectEvent(() => remove?.());
    useLayoutEffect(() => {
        const el = ref.current;
        if (!open || !el || (!present && reducedMotion())) {
            if (open) el?.close();
            // Even a zero-duration exit must wait for AnimatePresence to register it
            // in the parent's layout effect. This also covers the desktop file pane.
            if (!present) queueMicrotask(onExitComplete);
            return;
        }
        if (present) {
            finishExit?.();
            el.showModal();
            void surfaceMotion(el, true, 'translateY(8px) scale(0.985)', 0.235);
            void play(el, { opacity: ['0', '1'] }, 0.195, { pseudoElement: '::backdrop', nextFrame: true });
            return;
        }
        let shade: HTMLElement | undefined;
        if (!el.classList.contains('compare')) {
            shade = document.createElement('div');
            shade.className = 'dialog-shade';
            shade.inert = true;
            const opacity = getComputedStyle(el, '::backdrop').opacity || '1';
            el.before(shade);
            void play(shade, { opacity: [opacity, '0'] }, 0.155);
        }
        el.close();
        // A context menu may have unmounted the native focus return target.
        if (document.activeElement instanceof HTMLElement && el.contains(document.activeElement))
            document.activeElement.blur();
        el.inert = true;
        el.setAttribute('aria-hidden', 'true');
        const finish = () => {
            if (finishExit !== finish) return;
            finishExit = undefined;
            onExitComplete();
        };
        finishExit?.();
        finishExit = finish;
        void surfaceMotion(el, false, 'translateY(5px) scale(0.99)')?.then(finish);
        return () => {
            if (finishExit === finish) finishExit = undefined;
            shade?.remove();
        };
    }, [ref, open, present]);
    useLayoutEffect(() => {
        const el = ref.current;
        return () => el?.close();
    }, [ref, open]);
}
