import { DialogLayer } from './DialogLayer';
import { fadeIn } from './motion';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
    api,
    ApiError,
    bytes,
    kind,
    markings,
    message,
    params,
    parentPath,
    withMarkings,
    type FileMarks,
    type Item,
    type Page,
} from './api';
import { Icon } from './controls';
import { Preview } from './FileViews';
import { useImageZoom, ZoomControls } from './ImagePreview';
import { MarkingEditor, markingKey, type EditMarkings } from './Photos';
import { PreviewFileList, usePreviewFiles } from './PreviewFileList';

type Folder = Pick<Page, 'items' | 'cursor' | 'total'> & { path: string };

// Keep one authorized listing and the write queue when navigating between files.
export function useGuestReview(apiPath: string) {
    const list = usePreviewFiles(true);
    const [folder, remember] = useState<Folder>();
    const [error, fail] = useState('');
    const queue = useRef(Promise.resolve(true));
    const save = (file: Item, patch: Parameters<EditMarkings>[1], saved: (value: FileMarks) => void) => {
        const marks = markings(file)!;
        const submit = async () => {
            try {
                const changes = await api<Record<string, FileMarks>>(
                    apiPath + '/markings' + params({ path: file.Path }),
                    {
                        sharedFlags: marks.SharedFlags,
                        sharedTags: marks.SharedTags,
                        ...patch,
                    },
                    'PUT',
                );
                remember(
                    (previous) =>
                        previous && {
                            ...previous,
                            items: previous.items.map((it) =>
                                withMarkings(
                                    it,
                                    Object.hasOwn(changes, it.Path) ? changes[it.Path] : undefined,
                                ),
                            ),
                        },
                );
                saved(changes[file.Path]);
                fail('');
                return true;
            } catch (e) {
                const reason =
                    e instanceof ApiError && [403, 404].includes(e.status)
                        ? 'Review access or the file changed. Reload the link or contact the sender.'
                        : message(e);
                fail('Couldn’t save markings for ' + file.Name + '. ' + reason);
                return false;
            }
        };
        queue.current = queue.current.then(submit);
        return queue.current;
    };
    return { list, folder, remember, save, error };
}
export type GuestReview = ReturnType<typeof useGuestReview>;

export function GuestPreview({
    apiPath,
    file,
    review,
    browse,
    download,
    navigate,
}: {
    apiPath: string;
    file: Item;
    review: GuestReview;
    browse: boolean;
    download: boolean;
    navigate: (path: string) => void;
}) {
    const { list, folder, remember, save } = review;
    const path = parentPath(file.Path);
    const page = browse && folder?.path === path ? folder : undefined;
    const request = useRef<AbortController>(null);
    const [loading, busy] = useState(false);
    const [error, fail] = useState('');
    const zoom = useImageZoom(file.Path);
    const [updated, setUpdated] = useState<FileMarks>();
    const edit: EditMarkings = ([item], patch) => save(item, patch, setUpdated);
    const files = useMemo(() => page?.items.filter((it) => !it.Dir) ?? [], [page]);
    const index = files.findIndex((it) => it.Path === file.Path);
    const current = withMarkings(file, updated);

    async function load(advance = false) {
        if (request.current) return;
        const task = new AbortController();
        request.current = task;
        const cursor = page?.cursor || '';
        busy(true);
        fail('');
        try {
            const more = await api<Page>(
                apiPath + '/files' + params({ path, cursor }),
                undefined,
                'GET',
                task.signal,
            );
            if (task.signal.aborted) return;
            if (!more.items || (cursor && more.cursor === cursor)) throw Error('Folder changed');
            remember((previous) => ({
                ...more,
                path,
                items: cursor && previous?.path === path ? [...previous.items, ...more.items] : more.items,
            }));
            const next = more.items.find((it) => !it.Dir);
            if (advance && next) navigate(next.Path);
        } catch {
            if (!task.signal.aborted)
                fail('Couldn’t load the file list. Check your connection or reload the link.');
        } finally {
            if (!task.signal.aborted) {
                request.current = null;
                busy(false);
            }
        }
    }
    useEffect(() => {
        if (browse && !page) void load();
        return () => {
            request.current?.abort();
            request.current = null;
        };
    }, [browse, path]);

    function choose(i: number) {
        if (files[i]) navigate(files[i].Path);
        else if (page?.cursor && i === files.length) void load(true);
    }
    useLayoutEffect(() => {
        if (!browse) return;
        const key = (e: KeyboardEvent) => {
            if (
                e.defaultPrevented ||
                e.altKey ||
                e.ctrlKey ||
                e.metaKey ||
                e.shiftKey ||
                e.isComposing ||
                document.querySelector('dialog[open]') ||
                (e.target instanceof Element &&
                    e.target.closest('input,textarea,select,video,audio,[contenteditable]'))
            )
                return;
            const patch = markingKey(e.key.toLowerCase());
            if (patch && (patch.flag !== undefined ? current.Photo?.CanFlag : markings(current)?.CanColour)) {
                e.preventDefault();
                if (!e.repeat) void edit([current], patch);
            } else if (index >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                choose(index + (e.key === 'ArrowLeft' ? -1 : 1));
            } else if (e.key === 'Escape') navigate(path);
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    return (
        <div ref={fadeIn} className="preview-layout guest-preview">
            <div className="guest-canvas">
                <Preview
                    file={current}
                    zoom={zoom}
                    downloadAllowed={download}
                    source={apiPath + '/preview' + params({ path: file.Path })}
                    fallback={
                        <p>
                            {download
                                ? 'Choose Download above to open this file with another app.'
                                : 'Ask the sender to allow downloads for this file.'}
                        </p>
                    }
                />
                {markings(current) && <MarkingEditor guest viewer items={[current]} edit={edit} />}
                <div className="guest-preview-tools">
                    <small>{bytes(current.Size)}</small>
                    {browse && index >= 0 && (
                        <div className="flex items-center gap-1">
                            <Icon
                                icon={ChevronLeft}
                                label="Previous file"
                                disabled={index === 0}
                                onClick={() => choose(index - 1)}
                            />
                            {index + 1} of {files.length}
                            {page?.cursor ? '+' : ''}
                            <Icon
                                icon={ChevronRight}
                                label="Next file"
                                disabled={index === files.length - 1 && (!page?.cursor || loading)}
                                onClick={() => choose(index + 1)}
                            />
                        </div>
                    )}
                    {kind(file.Name, true) === 'image' && <ZoomControls zoom={zoom} />}
                </div>
            </div>
            <DialogLayer>
                {browse && list.mounted && (
                    <PreviewFileList
                        list={list}
                        files={files}
                        current={current}
                        choose={choose}
                        loading={loading}
                        error={error}
                        more={page?.cursor || error ? () => void load() : undefined}
                    />
                )}
            </DialogLayer>
        </div>
    );
}
