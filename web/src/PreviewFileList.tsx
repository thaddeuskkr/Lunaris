import { useDialog } from './DialogLayer';
import { usePresence } from './Reveal';

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { List, X } from 'lucide-react';
import { bytes, markings, type Item } from './api';
import { Button, Icon, useMediaQuery } from './controls';
import { FileIcon } from './ui';
import { FileLabel, nameHints } from './FileLabel';
import { MarkIcons, markSummary } from './Photos';
import { WindowedRows } from './Listing';
import './preview-files.css';

export function usePreviewFiles(shared = false) {
    const id = useId();
    const narrow = useMediaQuery('(max-width: 900px), (pointer: coarse) and (max-height: 480px)');
    const [pinned, pin] = useState(shared);
    const [sheet, show] = useState(false);
    const open = narrow ? sheet : pinned;
    const desktop = usePresence(!narrow && pinned);
    const toggle = narrow ? show : pin;
    const trigger = useRef<HTMLButtonElement>(null);
    function close() {
        toggle(false);
        trigger.current?.focus({ preventScroll: true });
    }
    return {
        id,
        open,
        desktop: desktop.props,
        mounted: narrow ? sheet : desktop.value,
        close,
        shared,
        narrow,
        button: (
            <Button
                ref={trigger}
                tone="quiet"
                className="preview-list-toggle"
                title="File list"
                aria-label="File list"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                aria-haspopup={narrow ? 'dialog' : undefined}
                onClick={() => toggle(!open)}
            >
                <List />
                <span>Files</span>
            </Button>
        ),
    };
}

export function PreviewFileList({
    list,
    files,
    current,
    choose,
    more,
    loading,
    error,
}: {
    list: ReturnType<typeof usePreviewFiles>;
    files: Item[];
    current: Item;
    choose: (index: number) => void;
    more?: () => void;
    loading: boolean;
    error?: string;
}) {
    const panel = useRef<HTMLDialogElement>(null);
    // A new dialog or pane can open directly on a later page. Bind WindowedRows
    // once its scroll container exists, even if all pages are already cached.
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    const root = useMemo(() => ({ current: container }), [container]);
    const hints = useMemo(() => nameHints(files.map((file) => file.Name)), [files]);
    const index = files.findIndex((f) => f.Path === current.Path);
    useDialog(panel, list.narrow);
    const close = list.close;
    useLayoutEffect(() => {
        const el = root.current;
        const row = el?.querySelector<HTMLElement>('[data-file-index]');
        if (!el || !row || index < 0) return;
        const height = row.getBoundingClientRect().height;
        const top = height * index;
        if (top < el.scrollTop || top + height > el.scrollTop + el.clientHeight)
            el.scrollTop = top - (el.clientHeight - height) / 2;
    }, [index, root]);

    const content = (
        <>
            <div className="between">
                <h2>Files</h2>
                <Icon icon={X} label="Close file list" onClick={close} />
            </div>
            {index < 0 && more && !loading && (
                <small className="px-2 pb-2">
                    This file is outside the loaded results. Load more files to find it in the list.
                </small>
            )}
            <div className="preview-file-rows" ref={setContainer}>
                <WindowedRows
                    root={root}
                    items={files}
                    windowed={files.length > 200}
                    freeze={false}
                    hidden={false}
                >
                    {(file, i) => {
                        const marks = markings(file);
                        return (
                            <button
                                type="button"
                                key={file.Path}
                                data-file-index={i}
                                aria-current={index === i ? 'true' : undefined}
                                aria-label={file.Name}
                                aria-description={markSummary(marks) || bytes(file.Size)}
                                title={file.Path}
                                onClick={() => {
                                    if (list.narrow) list.close();
                                    if (i !== index) choose(i);
                                }}
                            >
                                <FileIcon item={file} read={!list.shared} />
                                <FileLabel item={file} hint={hints.get(file.Name)} compact />
                                {marks && <MarkIcons marks={marks} />}
                            </button>
                        );
                    }}
                </WindowedRows>
                {error && <p role="alert">{error}</p>}
                {loading ? (
                    <p role="status">Loading files…</p>
                ) : more ? (
                    <Button tone="quiet" onClick={more}>
                        {error ? 'Retry' : 'Load more files'}
                    </Button>
                ) : (
                    !files.length && !error && <p>No other files in this folder.</p>
                )}
            </div>
        </>
    );
    return list.narrow ? (
        <dialog
            className="preview-file-list"
            id={list.id}
            ref={panel}
            aria-label="File list"
            onCancel={(e) => {
                e.preventDefault();
                close();
            }}
            onClick={(e) => {
                if (e.target === e.currentTarget) close();
            }}
        >
            {content}
        </dialog>
    ) : (
        <aside {...list.desktop} className="preview-file-list" id={list.id} aria-label="File list">
            {content}
        </aside>
    );
}
