import { QRCodeSVG } from 'qrcode.react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useCopy } from './clipboard';
import { Button, CopyIcon } from './controls';
import { useDialog } from './DialogLayer';
import { FileLabel } from './FileLabel';
import { fadeIn, useTabIndicator } from './motion';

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

export function LinkFilename({ name }: { name: string }) {
    return (
        <p className="my-3 link-filename" title={name}>
            <FileLabel item={{ Name: name, Dir: false }} />
        </p>
    );
}

export function CopyField({
    href,
    close,
    saved,
    download = false,
    downloadUrl,
    protectedLink,
}: {
    href: string;
    close: () => void;
    saved?: () => void;
    download?: boolean;
    downloadUrl?: string;
    protectedLink?: boolean;
}) {
    const [direct, selectDirect] = useState(download);
    const address = direct && downloadUrl ? downloadUrl : href;
    const indicator = useTabIndicator(direct);
    const field = useRef<HTMLInputElement>(null);
    const { copy, copied, fallback } = useCopy(
        address,
        () => {
            field.current?.focus();
            field.current?.select();
            return 'Select and copy the address.';
        },
        saved,
    );
    const created = !!saved;
    const action = direct ? 'Copy download link' : 'Copy link';
    useLayoutEffect(() => {
        if (!created || !field.current) return;
        const dialog = field.current.closest('dialog');
        if (dialog) dialog.scrollTop = 0;
        field.current.focus({ preventScroll: true });
    }, [created]);
    return (
        <>
            {downloadUrl && (
                <div
                    ref={indicator}
                    role="group"
                    aria-label="Link destination"
                    className="editor-switch link-destination"
                >
                    <button type="button" aria-pressed={!direct} onClick={() => selectDirect(false)}>
                        Share page
                    </button>
                    <button type="button" aria-pressed={direct} onClick={() => selectDirect(true)}>
                        Direct download
                    </button>
                </div>
            )}
            <input
                ref={field}
                aria-label="Link address"
                aria-describedby={created ? 'link-title link-warning' : undefined}
                value={address}
                readOnly
                onFocus={(e) => e.target.select()}
                onCopy={(e) => {
                    const field = e.currentTarget;
                    if (field.selectionStart === 0 && field.selectionEnd === address.length) saved?.();
                }}
            />
            {(downloadUrl || fallback) && (
                <small className="link-hint" role="status">
                    {fallback || 'Both links have the same permissions.'}
                    {downloadUrl && protectedLink && ' Apps must unlock the link first.'}
                </small>
            )}
            {new TextEncoder().encode(address).length <= 2000 && (
                <div key={address} className="link-code" ref={fadeIn}>
                    <QRCodeSVG
                        className="link-qr"
                        role="img"
                        title={direct ? 'Scan to download file' : 'Scan to open link'}
                        value={address}
                        marginSize={4}
                        level="M"
                        size={196}
                    />
                </div>
            )}
            <div className="confirmation-actions link-copy-actions">
                <Button tone="secondary" onClick={close}>
                    Done
                </Button>
                <Button onClick={copy} aria-label={action}>
                    <CopyIcon copied={copied} />
                    <span key={copied ? 'copied' : 'copy'} ref={fadeIn}>
                        {copied ? 'Copied' : action}
                    </span>
                </Button>
                <span role="status" className="sr-only">
                    {copied ? 'Link copied' : ''}
                </span>
            </div>
        </>
    );
}
