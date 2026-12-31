import { parentPath } from './api';
import { useEffect, useRef, useState } from 'react';

type Clipboard = {
    op: 'move' | 'copy';
    paths: string[];
    volume: string;
    rights: number;
    source: string;
    directory: boolean;
};
type Snapshot = { time: number; clip?: Clipboard };

// Check the same folder boundaries as the server before a batch can partly run.
export function pasteProblem(paths: string[], folder: string) {
    const destination = folder.toLowerCase();
    for (const path of paths) {
        const source = path.toLowerCase();
        if (parentPath(source) === destination) return 'Open a different folder to paste.';
        if (destination === source || destination.startsWith(source + '/'))
            return 'Choose a destination outside the selected folder.';
    }
    return '';
}

// Keep paths only in open, same-account tabs. A tab opened after Copy asks
// its peers for the current selection and ignores stale replies.
export function useFileClipboard(user: string, refresh: () => void) {
    const channel = useRef<BroadcastChannel | null>(null);
    const current = useRef<Snapshot>({ time: 0 });
    const [clip, display] = useState<Clipboard>();
    useEffect(() => {
        if (!('BroadcastChannel' in window)) return;
        const bus = new BroadcastChannel('lunaris-files-' + user);
        channel.current = bus;
        bus.onmessage = ({ data }) => {
            if (data === 'request') {
                if (current.current.time) bus.postMessage(current.current);
                return;
            }
            if (data === 'changed') {
                refresh();
                return;
            }
            if (!Number.isFinite(data?.time) || data.time <= current.current.time) return;
            const c = data.clip;
            if (
                c !== undefined &&
                (!c ||
                    !['move', 'copy'].includes(c.op) ||
                    typeof c.source !== 'string' ||
                    typeof c.volume !== 'string' ||
                    !Array.isArray(c.paths) ||
                    !c.paths.length ||
                    c.paths.length > 5000 ||
                    c.paths.some((p: unknown) => typeof p !== 'string'))
            )
                return;
            current.current = data;
            display(c);
        };
        bus.postMessage('request');
        return () => {
            channel.current = null;
            bus.close();
        };
    }, [user]);

    function set(next?: Clipboard) {
        current.current = { time: Math.max(Date.now(), current.current.time + 1), clip: next };
        display(next);
        channel.current?.postMessage(current.current);
    }
    function consume(used: string[]) {
        // An accepted paste should never clear a newer Copy command.
        if (current.current.clip?.paths === used) set();
    }
    return { clip, copy: set, consume, changed: () => channel.current?.postMessage('changed') };
}
