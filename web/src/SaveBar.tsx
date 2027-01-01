import { usePresence } from './Reveal';
import { useChangeMotion } from './motion';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, NoticeIcon } from './controls';

type Props = {
    target: HTMLDivElement | null;
    count: number;
    scope?: ReactNode;
    action?: string;
    form?: string;
    discard: () => void;
    busy: boolean;
    error?: string;
    notice?: string;
};

// Skip the disclosure transition so the field is immediately focusable and measurable.
export function focusField(field: HTMLElement, center = false) {
    const panels: HTMLDetailsElement[] = [];
    for (let parent = field.parentElement; parent; parent = parent.parentElement) {
        if (!(parent instanceof HTMLDetailsElement)) continue;
        parent.dataset.restoreFocus = '';
        parent.open = true;
        panels.push(parent);
    }
    field.focus({ preventScroll: center });
    if (center) field.scrollIntoView({ block: 'center', behavior: 'instant' });
    for (const panel of panels) delete panel.dataset.restoreFocus;
}

export function useSaveNotice() {
    const [saved, notice] = useState('');
    useEffect(() => {
        if (!saved) return;
        const timer = setTimeout(() => notice(''), 3000);
        return () => clearTimeout(timer);
    }, [saved]);
    return [saved, notice] as const;
}

export function SaveBar({
    target,
    count,
    scope,
    action = 'Save',
    discard,
    busy,
    error,
    notice,
    form = 'settings-form',
}: Props) {
    const dirty = count > 0;
    const bar = usePresence(count);
    const changes = useChangeMotion<HTMLElement>(bar.value);
    const alert = usePresence(error, dirty);
    const success = usePresence(notice, dirty);
    const edited = useRef<{ field: HTMLElement; index: number } | undefined>(undefined);
    const restore = useRef(false);
    const revealHint = useRef(false);
    // Tab may cross several other controls on its way to the bar. Keep the
    // actual edited field, even when Discard remounts the form.
    useLayoutEffect(() => {
        function remember(e: Event) {
            const field = e.target;
            if (!(field instanceof HTMLElement)) return;
            const owner = field.closest('form');
            if (owner?.id !== form) return;
            restore.current = false;
            revealHint.current = true;
            if (field === edited.current?.field) return;
            edited.current = { field, index: Array.from(owner.elements).indexOf(field) };
        }
        document.addEventListener('input', remember, true);
        document.addEventListener('change', remember, true);
        return () => {
            document.removeEventListener('input', remember, true);
            document.removeEventListener('change', remember, true);
        };
    }, [form]);
    useLayoutEffect(() => {
        if (dirty || busy) return;
        const last = edited.current;
        edited.current = undefined;
        if (!restore.current) return;
        restore.current = false;
        const active = document.activeElement;
        if (!last || (active !== document.body && !target?.contains(active))) return;
        const owner = document.getElementById(form);
        if (!(owner instanceof HTMLFormElement)) return;
        const field = owner.contains(last.field) ? last.field : owner.elements.item(last.index);
        if (
            !(field instanceof HTMLElement) ||
            field.tagName !== last.field.tagName ||
            field.getAttribute('type') !== last.field.getAttribute('type') ||
            field.getAttribute('name') !== last.field.getAttribute('name')
        )
            return;
        focusField(field);
    }, [busy, dirty, form, target]);
    useLayoutEffect(() => {
        const field = document.activeElement;
        if (dirty && field?.closest('#' + form) && !target?.contains(field))
            field.scrollIntoView({ block: 'nearest' });
    }, [dirty, form, target]);
    useLayoutEffect(() => {
        if (!revealHint.current) return;
        revealHint.current = false;
        const field = document.activeElement;
        if (!dirty || field?.getAttribute('aria-invalid') !== 'true' || !field.closest('#' + form)) return;
        const hint = field.getAttribute('aria-describedby');
        if (hint) document.getElementById(hint)?.scrollIntoView({ block: 'nearest' });
    });
    if (!target) return null;
    return createPortal(
        <>
            {alert.value && (
                <div {...alert.props} role="alert">
                    <NoticeIcon status="error" />
                    {alert.value}
                </div>
            )}
            {success.value && (
                <div {...success.props} role="status" className="save-success">
                    <NoticeIcon status="success" />
                    {success.value}
                </div>
            )}
            {bar.value > 0 && (
                <div
                    {...bar.props}
                    className="save-bar"
                    onClickCapture={(e) => {
                        restore.current = e.currentTarget.contains(document.activeElement);
                    }}
                >
                    <span role="status">
                        <b ref={changes} className="font-medium">
                            {bar.value} unsaved {bar.value === 1 ? 'change' : 'changes'}
                        </b>
                        {scope && <small>{scope}</small>}
                    </span>
                    <Button tone="quiet" disabled={busy} onClick={discard}>
                        Discard
                    </Button>
                    <Button form={form} type="submit" disabled={busy}>
                        {busy ? 'Saving…' : action}
                    </Button>
                </div>
            )}
        </>,
        target,
    );
}
