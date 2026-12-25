import { usePresence } from './Reveal';
import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, NoticeIcon } from './controls';

type Props = {
    target: HTMLDivElement | null;
    count: number;
    scope?: string;
    discard: () => void;
    busy: boolean;
    error?: string;
    notice?: string;
};

export function useSaveNotice() {
    const [saved, notice] = useState('');
    useEffect(() => {
        if (!saved) return;
        const timer = setTimeout(() => notice(''), 3000);
        return () => clearTimeout(timer);
    }, [saved]);
    return [saved, notice] as const;
}

export function SaveBar({ target, count, scope, discard, busy, error, notice }: Props) {
    const dirty = count > 0;
    const bar = usePresence(count);
    const alert = usePresence(error, dirty);
    const success = usePresence(notice, dirty);
    useLayoutEffect(() => {
        const field = document.activeElement;
        if (dirty && field?.closest('#settings-form')) field.scrollIntoView({ block: 'nearest' });
    }, [dirty]);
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
                <div {...bar.props} className="save-bar">
                    <span role="status">
                        <b className="font-medium">
                            {bar.value} unsaved {bar.value === 1 ? 'change' : 'changes'}
                        </b>
                        {scope && <small>{scope}</small>}
                    </span>
                    <Button tone="quiet" disabled={busy} onClick={discard}>
                        Discard
                    </Button>
                    <Button form="settings-form" type="submit" disabled={busy}>
                        {busy ? 'Saving…' : 'Save'}
                    </Button>
                </div>
            )}
        </>,
        target,
    );
}
