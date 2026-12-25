import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// Keep the outgoing content only for its CSS exit. A reversal cancels the
// pending unmount, and reduced motion needs no timer or transitionend event.
export function usePresence<T>(value: T, stacked = false) {
    const ref = useRef<HTMLDivElement>(null);
    const [last, setLast] = useState({ value, stacked });
    useLayoutEffect(() => {
        if (value) {
            setLast({ value, stacked });
            return;
        }
        if (!ref.current) return;
        let cancelled = false;
        const transitions = ref.current.getAnimations();
        Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
            if (!cancelled) setLast({ value, stacked });
        });
        return () => {
            cancelled = true;
        };
    }, [value, stacked]);
    return {
        value: value || last.value,
        props: {
            ref,
            inert: !value,
            'aria-hidden': !value || undefined,
            'data-stacked': (value ? stacked : last.stacked) || undefined,
        },
    };
}

export function Reveal({
    open,
    className,
    children,
}: {
    open: boolean;
    className: string;
    children: ReactNode;
}) {
    const { value, props } = usePresence(open);
    return value ? (
        <div {...props} className={className}>
            {children}
        </div>
    ) : null;
}
