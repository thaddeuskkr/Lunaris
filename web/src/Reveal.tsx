import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { reveal } from './motion';

export function usePresence<T>(value: T, stacked = false) {
    const ref = useRef<HTMLDivElement>(null);
    const mounted = useRef(false);
    const [last, setLast] = useState({ value, stacked });
    const visible = !!value;
    if (value && (last.value !== value || last.stacked !== stacked)) setLast({ value, stacked });
    useLayoutEffect(() => {
        const initial = !mounted.current;
        mounted.current = true;
        if (!ref.current) return;
        const done = reveal(ref.current, visible, initial);
        if (visible) return;
        let cancelled = false;
        const clear = () => {
            if (!cancelled) setLast({ value, stacked });
        };
        if (done) void done.then(clear);
        else clear();
        return () => {
            cancelled = true;
        };
    }, [visible]);
    return {
        value: value || last.value,
        props: {
            ref,
            inert: !visible,
            'aria-hidden': !visible || undefined,
            'data-stacked': (visible ? stacked : last.stacked) || undefined,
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

export function FoldingBar({ children }: { children: ReactNode }) {
    const { value, props } = usePresence(children);
    return value ? (
        <div className="folding-bar" {...props}>
            <div>{value}</div>
        </div>
    ) : null;
}

export function FieldReveal({ children }: { children: ReactNode }) {
    const { value, props } = usePresence(children);
    return value ? (
        <div className="disclosure field-reveal" {...props}>
            <div>
                <fieldset disabled={props.inert} className="stack">
                    {value}
                </fieldset>
            </div>
        </div>
    ) : null;
}
