import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, message, params, type Item } from './api';
import { Button, Icon, Select } from './controls';
import { LinkDialog } from './LinkDialog';
import { SharePeople, type Grant } from './DirectShares';

const titles = {
    replace: 'Replace file',
    mkdir: 'New folder',
    move: 'Move or rename',
    delete: 'Delete original',
    share: 'Share',
};
export type SharedAction = { mode: keyof typeof titles; item: Item };

export function SharedActions({
    action: { mode, item },
    apiPath,
    close,
    complete,
}: {
    action: SharedAction;
    apiPath: string;
    close: () => void;
    complete: () => void;
}) {
    const { Path: path, Name: name } = item;
    const [busy, save] = useState(false);
    const [error, fail] = useState('');
    const [to, set] = useState(mode === 'move' ? path || name : '');
    const [destination, select] = useState('');
    const [folders, list] = useState<Grant[]>();
    const [revision, load] = useState('');
    const [upload, pick] = useState<File>();
    const id = apiPath.split('/').at(-1)!;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        if (mode === 'replace')
            api<{ revision: string }>(apiPath + '/text' + params({ path }), undefined, 'GET', signal)
                .then((data) => load(data.revision))
                .catch((e) => {
                    if (!signal.aborted) fail(message(e));
                });
        if (mode === 'move')
            api<Grant[]>('/direct-shares', undefined, 'GET', signal)
                .then((rows) => list(rows.filter((r) => r.folder && r.id !== id && !!(r.rights & 2))))
                .catch((e) => {
                    if (!signal.aborted) fail(message(e));
                });
        return () => controller.abort();
    }, [mode, apiPath, path, id]);
    async function act() {
        if (busy) return;
        fail('');
        save(true);
        try {
            if (mode === 'replace') {
                await api(apiPath + '/content' + params({ path }), upload, 'PUT', undefined, {
                    'If-Match': '"' + revision + '"',
                });
            } else if (mode === 'delete' && apiPath.startsWith('/public/')) {
                await api(apiPath + '/file' + params({ path }), undefined, 'DELETE');
            } else {
                await api(apiPath + '/action', { op: mode, path, to, destination });
            }
            complete();
        } catch (e) {
            fail(message(e));
            save(false);
        }
    }
    return (
        <LinkDialog close={close} busy={busy}>
            <div className="confirmation-title">
                <h2 id="link-title" className="flex-1 min-w-0 wrap-anywhere">
                    {mode === 'share' ? name : titles[mode]}
                </h2>
                <Icon label="Close" icon={X} disabled={busy} onClick={close} />
            </div>
            {mode === 'share' ? (
                <SharePeople
                    folder={item.Dir}
                    via={id}
                    available={item.shareRights! & ~16}
                    close={close}
                    busy={busy}
                    save={save}
                />
            ) : (
                <form
                    className="stack mt-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void act();
                    }}
                >
                    {mode === 'replace' && (
                        <>
                            <p className="wrap-anywhere">
                                Replace the contents of <b>{name}</b> for everyone? The filename stays the
                                same.
                            </p>
                            <label>
                                Replace with a file
                                <input type="file" required onChange={(e) => pick(e.target.files?.[0])} />
                            </label>
                        </>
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
                            Delete <b>{path || name}</b>
                            {item.Dir ? ' and everything in it' : ''} for everyone, including the owner?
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
                                (mode === 'replace' && (!revision || !upload)) ||
                                (mode === 'move' && !destination && to === (path || name))
                            }
                        >
                            {busy ? 'Working…' : mode === 'mkdir' ? 'Create folder' : titles[mode]}
                        </Button>
                    </div>
                </form>
            )}
        </LinkDialog>
    );
}
