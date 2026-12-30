import { Check, Copy } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './controls';
import { useDialog } from './DialogLayer';

export function LinkDialog({
    children,
    close,
    busy = false,
}: {
    children: ReactNode;
    close: () => void;
    busy?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useDialog(ref);
    return createPortal(
        <dialog
            className="confirmation link-dialog"
            ref={ref}
            aria-labelledby="link-title"
            aria-busy={busy}
            onCancel={(e) => {
                e.preventDefault();
                if (!busy) close();
            }}
            onClick={(e) => {
                if (!busy && e.target === e.currentTarget) close();
            }}
        >
            <div>{children}</div>
        </dialog>,
        document.body,
    );
}

export function CopyField({
    href,
    close,
    saved,
    download = false,
}: {
    href: string;
    close: () => void;
    saved?: () => void;
    download?: boolean;
}) {
    const field = useRef<HTMLInputElement>(null);
    const [status, set] = useState('');
    const created = !!saved;
    useLayoutEffect(() => {
        if (created) field.current?.focus();
    }, [created]);
    async function copy() {
        try {
            await navigator.clipboard.writeText(href);
            set('Copied');
            saved?.();
        } catch {
            field.current?.focus();
            field.current?.select();
            set('Select and copy the link above.');
        }
    }
    return (
        <>
            <input
                ref={field}
                aria-label="Link address"
                aria-describedby={created ? 'link-title link-warning' : undefined}
                value={href}
                readOnly
                onFocus={(e) => e.target.select()}
                onCopy={(e) => {
                    const field = e.currentTarget;
                    if (field.selectionStart === 0 && field.selectionEnd === href.length) saved?.();
                }}
            />
            {status && <small role="status">{status}</small>}
            {new TextEncoder().encode(href).length <= 2000 && (
                <QRCodeSVG
                    className="link-qr"
                    role="img"
                    title={download ? 'Scan to download file' : 'Scan to open link'}
                    value={href}
                    marginSize={4}
                    level="M"
                    size={196}
                />
            )}
            <div className="confirmation-actions">
                <Button tone="secondary" onClick={close}>
                    Done
                </Button>
                <Button onClick={copy}>
                    {status === 'Copied' ? <Check /> : <Copy />}
                    {download ? 'Copy download link' : 'Copy link'}
                </Button>
            </div>
        </>
    );
}
