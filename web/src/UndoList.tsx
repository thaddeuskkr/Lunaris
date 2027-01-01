import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePresence } from './Reveal';
import { Undo2, X } from 'lucide-react';
import { Button, Icon } from './controls';

type Action = { id: string; label: string; expires: number };

export function useUndoList(user: string) {
    const key = 'lunaris-undo:' + user;
    const [actions, set] = useState<Action[]>(() => {
        try {
            const saved: Action[] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
            return saved.filter(
                (a) => typeof a.label === 'string' && typeof a.id === 'string' && a.expires > Date.now(),
            );
        } catch {
            return [];
        }
    });
    useEffect(() => {
        try {
            if (actions.length) sessionStorage.setItem(key, JSON.stringify(actions));
            else sessionStorage.removeItem(key);
        } catch {
            /* Still available in the mounted workspace. */
        }
        if (!actions.length) return;
        const expiry = Math.min(...actions.map((a) => a.expires));
        const timer = setTimeout(
            () => set((rows) => rows.filter((a) => a.expires > Date.now())),
            Math.max(0, expiry - Date.now()),
        );
        return () => clearTimeout(timer);
    }, [actions, key]);
    function remember(id: string | null | undefined, label: string) {
        if (!id) return;
        const action = { id, label, expires: Date.now() + 300000 };
        set((rows) => [action, ...rows]);
    }
    function remove(id: string) {
        set((rows) => rows.filter((a) => a.id !== id));
    }
    return { actions, remember, remove };
}

export function UndoList({
    actions,
    busy,
    undo,
}: {
    actions: Action[];
    busy: boolean;
    undo: (id: string) => void;
}) {
    const list = useRef<HTMLDivElement>(null);
    const { value, props } = usePresence(actions.length ? actions : undefined);
    const [open, toggle] = useState(false);
    const [time, tick] = useState(Date.now);
    useLayoutEffect(() => {
        if (props.inert) list.current?.hidePopover();
    }, [props.inert]);
    useEffect(() => {
        if (!open) return;
        const timer = setInterval(() => tick(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [open]);
    if (!value) return null;
    return (
        <div className="undo-menu" {...props}>
            <Icon label="Recent actions" icon={Undo2} popoverTarget="recent-actions" aria-expanded={open} />
            <div
                id="recent-actions"
                popover="auto"
                ref={list}
                onToggle={(e) => {
                    toggle(e.newState === 'open');
                    tick(Date.now());
                }}
            >
                <div className="between">
                    <strong>Recent actions</strong>
                    <Icon
                        icon={X}
                        label="Close recent actions"
                        popoverTarget="recent-actions"
                        popoverTargetAction="hide"
                    />
                </div>
                {value.map((a) => {
                    const seconds = Math.max(0, Math.ceil((a.expires - time) / 1000));
                    return (
                        <div key={a.id} className="line">
                            <div className="min-w-0 flex-1">
                                <bdi>{a.label}</bdi>
                                <small>
                                    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} left to
                                    undo
                                </small>
                            </div>
                            <Button
                                tone="secondary"
                                compact
                                disabled={busy || !seconds}
                                aria-label={'Undo ' + a.label}
                                onClick={() => {
                                    list.current?.hidePopover();
                                    undo(a.id);
                                }}
                            >
                                Undo
                            </Button>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
