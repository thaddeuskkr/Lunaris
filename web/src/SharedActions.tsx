import { useState, useEffect, useRef } from 'react';
import { ArrowLeft, Edit3, Ellipsis, FolderInput, FolderPlus, Share2, Trash2, Upload, X } from 'lucide-react';
import { api, message, params, parentPath } from './api';
import { Button, Icon, Select } from './controls';
import { DialogLayer } from './DialogLayer';
import { LinkDialog } from './LinkDialog';
import { SharePeople, type Grant } from './DirectShares';
import { fadeIn } from './motion';

type Target = { apiPath: string; path: string; name: string; file: boolean; rights: number };

export function SharedActions(props: Target) {
    const [open, toggle] = useState(false);
    return (
        <>
            <Button tone="secondary" aria-label={'Actions for ' + props.name} onClick={() => toggle(true)}>
                <Ellipsis />
                <span>Actions</span>
            </Button>
            <DialogLayer>{open && <ActionDialog {...props} close={() => toggle(false)} />}</DialogLayer>
        </>
    );
}

const titles = {
    actions: 'Actions',
    edit: 'Edit file',
    add: 'Add file',
    mkdir: 'New folder',
    move: 'Move or rename',
    delete: 'Delete original',
    share: 'Share',
};

function ActionDialog({ apiPath, path, name, file, rights, close }: Target & { close: () => void }) {
    const [mode, show] = useState<keyof typeof titles>('actions');
    const [busy, save] = useState(false);
    const [error, fail] = useState('');
    const [to, set] = useState('');
    const [destination, select] = useState('');
    const [folders, list] = useState<Grant[]>();
    const [version, load] = useState<{ revision: string; text?: string }>();
    const [text, write] = useState('');
    const [upload, pick] = useState<File>();
    const title = useRef<HTMLHeadingElement>(null);
    const id = apiPath.split('/').at(-1)!;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        fail('');
        select('');
        set(mode === 'move' ? path || name : '');
        pick(undefined);
        load(undefined);
        if (mode === 'edit')
            api<{ revision: string; text?: string }>(
                apiPath + '/text' + params({ path }),
                undefined,
                'GET',
                signal,
            )
                .then((data) => {
                    if (!signal.aborted) {
                        load(data);
                        write(data.text ?? '');
                    }
                })
                .catch((e) => {
                    if (!signal.aborted) fail(message(e));
                });
        if (mode === 'move')
            api<Grant[]>('/direct-shares', undefined, 'GET', signal)
                .then((rows) => {
                    if (!signal.aborted)
                        list(rows.filter((r) => r.folder && r.id !== id && !!(r.rights & 2)));
                })
                .catch((e) => {
                    if (!signal.aborted) fail(message(e));
                });
        if (mode !== 'actions') title.current?.focus();
        return () => controller.abort();
    }, [mode, apiPath, path, id]);
    async function act() {
        if (busy) return;
        fail('');
        save(true);
        try {
            if (mode === 'add' || mode === 'edit') {
                await api(
                    apiPath +
                        '/content' +
                        params({ path, ...(mode === 'add' ? { name: upload!.name } : {}) }),
                    upload || new Blob([text]),
                    'PUT',
                    undefined,
                    version ? { 'If-Match': '"' + version.revision + '"' } : undefined,
                );
            } else {
                await api(apiPath + '/action', { op: mode, path, to, destination });
            }
            if (!path && mode === 'delete') {
                location.replace('/shared');
                return;
            }
            if (path && (mode === 'delete' || mode === 'move'))
                history.replaceState(null, '', '#' + new URLSearchParams({ path: parentPath(path) }));
            location.reload();
        } catch (e) {
            fail(message(e));
            save(false);
        }
    }
    return (
        <LinkDialog close={close} busy={busy}>
            <div className="confirmation-title">
                {mode !== 'actions' && (
                    <Icon
                        label="Back to actions"
                        icon={ArrowLeft}
                        disabled={busy}
                        onClick={() => show('actions')}
                    />
                )}
                <h2 id="link-title" tabIndex={-1} ref={title} className="flex-1 min-w-0 wrap-anywhere">
                    {mode === 'actions' || mode === 'share' ? name : titles[mode]}
                </h2>
                <Icon label="Close" icon={X} disabled={busy} onClick={close} />
            </div>
            {mode === 'actions' ? (
                <div ref={fadeIn} className="shared-action-list">
                    {!!(rights & 2) &&
                        (file ? (
                            <Button tone="quiet" onClick={() => show('edit')}>
                                <Edit3 />
                                {titles.edit}
                            </Button>
                        ) : (
                            <>
                                <Button tone="quiet" onClick={() => show('add')}>
                                    <Upload />
                                    {titles.add}
                                </Button>
                                <Button tone="quiet" onClick={() => show('mkdir')}>
                                    <FolderPlus />
                                    {titles.mkdir}
                                </Button>
                            </>
                        ))}
                    {!!(rights & 4) && (
                        <Button tone="quiet" onClick={() => show('move')}>
                            <FolderInput />
                            {titles.move}
                        </Button>
                    )}
                    {!path && !!(rights & 16) && (
                        <Button tone="quiet" onClick={() => show('share')}>
                            <Share2 />
                            {titles.share}
                        </Button>
                    )}
                    {!!(rights & 8) && (
                        <Button tone="quiet" onClick={() => show('delete')}>
                            <Trash2 />
                            {titles.delete}
                        </Button>
                    )}
                </div>
            ) : mode === 'share' ? (
                <SharePeople
                    folder={!file}
                    via={id}
                    available={rights & ~16}
                    close={close}
                    busy={busy}
                    save={save}
                />
            ) : (
                <form
                    key={mode}
                    ref={fadeIn}
                    className="stack mt-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void act();
                    }}
                >
                    {mode === 'edit' &&
                        (!version ? (
                            !error && <p role="status">Opening file…</p>
                        ) : (
                            <>
                                {version.text !== undefined && !upload && (
                                    <label>
                                        File contents
                                        <textarea
                                            value={text}
                                            rows={9}
                                            onChange={(e) => write(e.target.value)}
                                        />
                                    </label>
                                )}
                                <p className="muted wrap-anywhere">
                                    Saving replaces the original <b>{name}</b> for everyone.
                                </p>
                            </>
                        ))}
                    {(mode === 'add' || (mode === 'edit' && version)) && (
                        <label>
                            {version ? 'Replace with a file' : 'Choose a file'}
                            <input
                                type="file"
                                required={mode === 'add' || version?.text === undefined}
                                onChange={(e) => pick(e.target.files?.[0])}
                            />
                        </label>
                    )}
                    {mode === 'move' && !!folders?.length && (
                        <label>
                            Destination
                            <Select
                                value={destination}
                                onChange={(e) => {
                                    select(e.target.value);
                                    set(e.target.value ? name : path || name);
                                }}
                            >
                                <option value="">Current location</option>
                                {folders.map((r) => (
                                    <option value={r.id} key={r.id}>
                                        {r.name} · {r.person.name}
                                    </option>
                                ))}
                            </Select>
                            <small>Choose a writable folder on the same drive from the same owner.</small>
                        </label>
                    )}
                    {(mode === 'mkdir' || mode === 'move') && (
                        <label>
                            {mode === 'mkdir'
                                ? 'Folder name'
                                : path || destination
                                  ? 'Path within the shared folder, including the name'
                                  : 'New name'}
                            <input required value={to} onChange={(e) => set(e.target.value)} />
                        </label>
                    )}
                    {mode === 'delete' && (
                        <p className="wrap-anywhere">
                            Delete <b>{name}</b>
                            {!file ? ' and everything in it' : ''} for everyone, including the owner?
                        </p>
                    )}
                    {error && <p role="alert">{error}</p>}
                    <div className="confirmation-actions">
                        <Button tone="secondary" disabled={busy} onClick={close}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            tone={mode === 'delete' ? 'danger' : undefined}
                            disabled={
                                busy ||
                                (mode === 'edit' && (!version || (!upload && version.text === text))) ||
                                (mode === 'move' && !destination && to === (path || name))
                            }
                        >
                            {busy
                                ? 'Working…'
                                : mode === 'edit'
                                  ? 'Save file'
                                  : mode === 'mkdir'
                                    ? 'Create folder'
                                    : titles[mode]}
                        </Button>
                    </div>
                </form>
            )}
        </LinkDialog>
    );
}
