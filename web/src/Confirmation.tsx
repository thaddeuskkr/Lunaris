import { useDialog, DialogLayer } from './DialogLayer';

import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button } from './controls';
import { message } from './api';

type Review = {
    title: string;
    children: ReactNode;
    action: string;
    icon?: LucideIcon;
    cancel?: string;
    confirm: () => Promise<void>;
};

// Keep the reviewed target and its action together for forms with several critical actions.
export function useConfirmation() {
    const [review, set] = useState<{ id: number; prompt: Review }>();
    const next = useRef(0);
    const ask = useCallback((prompt: Review) => set({ id: ++next.current, prompt }), []);
    const dismiss = () => set(undefined);
    return {
        ask,
        dismiss,
        reviewing: !!review,
        dialog: (
            <DialogLayer>
                {review && (
                    <Confirmation
                        key={review.id}
                        {...review.prompt}
                        onCancel={() => set((current) => (current === review ? undefined : current))}
                    />
                )}
            </DialogLayer>
        ),
    };
}

export function Confirmation({
    title,
    children,
    action,
    icon: Icon = TriangleAlert,
    cancel = 'Cancel',
    onCancel,
    confirm,
}: Review & { onCancel: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    const id = useId();
    const [busy, setBusy] = useState(false),
        [error, fail] = useState('');
    useDialog(ref);
    useLayoutEffect(() => {
        const dialog = ref.current!;
        // Optional controls in the description must not take initial focus
        // away from the safe action when Enter follows a keyboard shortcut.
        dialog
            .querySelector<HTMLButtonElement>('.confirmation-actions button')
            ?.focus({ preventScroll: true });
    }, []);
    useLayoutEffect(() => {
        if (error) ref.current?.querySelector('button')?.focus();
    }, [error]);
    async function proceed() {
        if (busy) return;
        setBusy(true);
        fail('');
        try {
            await confirm();
            onCancel();
        } catch (e) {
            fail(message(e));
            setBusy(false);
        }
    }
    return createPortal(
        <dialog
            ref={ref}
            className="confirmation"
            aria-labelledby={id}
            aria-describedby={id + '-description'}
            aria-busy={busy}
            onCancel={(event) => {
                event.preventDefault();
                if (!busy) onCancel();
            }}
            onClick={(event) => {
                if (!busy && event.target === event.currentTarget) onCancel();
            }}
        >
            <div>
                <div className="confirmation-title">
                    <Icon aria-hidden="true" />
                    <h2 id={id}>{title}</h2>
                </div>
                <div id={id + '-description'} className="confirmation-description">
                    {children}
                </div>
                {error && <p role="alert">{error}</p>}
                <div className="confirmation-actions">
                    <Button tone="secondary" disabled={busy} onClick={onCancel}>
                        {cancel}
                    </Button>
                    <Button tone="danger" disabled={busy} onClick={proceed}>
                        {busy ? 'Working…' : action}
                    </Button>
                </div>
            </div>
        </dialog>,
        document.body,
    );
}
