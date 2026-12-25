import { StorageLimit, storageBytes, storageDraft } from './Storage';
import { SaveBar, useSaveNotice } from './SaveBar';
import { Button, LoadError } from './controls';
import { useConfirmation } from './Confirmation';
import { useEffect, useMemo, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Plus, LogOut, Trash2, HardDrive, Shield } from 'lucide-react';
import { api, bytes, message } from './api';
import { confirmDiscard, useUnsavedChanges, sections, type Section, type Workspace } from './navigation';
import { ServerSettings } from './Settings';
import { Avatar } from './ui';

type Props = { refresh: () => void; error: (e: unknown) => void };
type User = {
    id: string;
    name: string;
    username: string;
    picture?: string;
    admin: number;
    disabled: number;
    oidc: number;
    storageLimit: number | null;
    effectiveLimit: number;
};
type Group = { id: string; name: string; source: string; storageLimit: number | null };
type Vol = { id: string; name: string; root: string; quota: number; enabled: number; available: boolean };
type Data = {
    users: User[];
    groups: Group[];
    volumes: Vol[];

    members: { uid: string; gid: string }[];
    grants: { vid: string; principal: string; rights: number }[];
};
const rightsLabels = ['List', 'Read', 'Write', 'Delete', 'Share'];
const accessLabel = (mask: number) => rightsLabels.filter((_, i) => mask & (1 << i)).join(', ') || 'None';

export function Admin({ tab, refresh, error, go }: Props & { tab: Section; go: Workspace['go'] }) {
    const [grantNotice, granted] = useSaveNotice();
    const [data, set] = useState<Data>(),
        [id, setId] = useState<string | undefined>(() => history.state?.entity);
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [limit, setLimit] = useState<ReturnType<typeof storageDraft>>();
    const [changes, setChanges] = useState(0);
    const [reset, resetForm] = useState(0);
    const [busy, saving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [root, setRoot] = useState<string>();
    const [acknowledged, acknowledge] = useState(false);
    const { ask, dismiss, dialog } = useConfirmation();
    const [pendingGrant, pending] = useState<{ principal: string; rights: number }>();
    const [notice, notify] = useState('');
    function discard() {
        setRoot(undefined);
        acknowledge(false);
        dismiss();
        notify('');
        setLimit(undefined);
        setChanges(0);
        resetForm((n) => n + 1);
        setSaveError('');
    }
    function edit(next: string | undefined) {
        if (next === undefined) history.replaceState(null, '');
        else history.pushState({ entity: next }, '');
        discard();
        setId(next);
    }
    useEffect(() => {
        function sync() {
            discard();
            setId(history.state?.entity);
        }
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    const { label, icon: SectionIcon } = sections[tab];
    const [loadError, fail] = useState('');
    const load = () => {
        fail('');
        return api<Data>(tab === 'user' ? '/admin?pictures=1' : '/admin')
            .then(set)
            .catch((e) => fail(message(e)));
    };
    useEffect(() => {
        if (tab !== 'setting') load();
    }, [tab]);
    const entries =
        tab === 'setting' ? [] : data?.[tab === 'user' ? 'users' : tab === 'group' ? 'groups' : 'volumes'];
    const entity = entries?.find((x) => x.id === id);
    const u = tab === 'user' ? (entity as User) : undefined,
        v = tab === 'volume' ? (entity as Vol) : undefined,
        g = tab === 'group' ? (entity as Group) : undefined;
    useEffect(() => {
        if (entries && id && !entity) edit(undefined);
    }, [entries, id, entity]);
    const initialLimit = tab === 'volume' ? (v?.quota ?? 0) : (u?.storageLimit ?? g?.storageLimit ?? null);
    const storageLimit = limit ? storageBytes(limit) : initialLimit;
    const count = changes + Number(storageLimit !== initialLimit);
    const unsaved = useUnsavedChanges(count > 0);
    const page = useRef<HTMLDivElement>(null);
    const previousId = useRef(id);
    useLayoutEffect(() => {
        if (previousId.current !== id && document.activeElement === document.body) page.current?.focus();
        previousId.current = id;
    }, [id]);
    const targetName = u?.username && u.username !== u.name ? u.name + ' (' + u.username + ')' : entity?.name;
    const replacing = !!v && root !== undefined && root !== v.root;
    const memberIDs = new Set(data?.members.filter((m) => m.gid === id).map((m) => m.uid));
    const members = memberIDs.size;
    const permissions = useMemo(
        () => new Map(data?.grants.filter((x) => x.vid === id).map((x) => [x.principal, x.rights])),
        [data, id],
    );
    const inherited = useMemo(() => {
        const byUser = new Map<string, Group[]>();
        const groups = new Map(data?.groups.map((group) => [group.id, group]));
        for (const { uid, gid } of data?.members ?? []) {
            const group = groups.get(gid);
            if (!group || !permissions.get(gid)) continue;
            const list = byUser.get(uid) ?? [];
            list.push(group);
            byUser.set(uid, list);
        }
        return byUser;
    }, [data, permissions]);
    const memberships = useMemo(
        () => new Set(data?.members.filter((x) => x.uid === id).map((x) => x.gid)),
        [data, id],
    );
    const removal = v ? 'Detach volume' : u ? 'Remove account' : 'Remove group';
    const reconnect = v?.enabled && !v.available;
    function trackChanges(form: HTMLFormElement) {
        setSaveError('');
        dismiss();
        const fields = form.querySelectorAll<HTMLInputElement>('input[name]:enabled');
        setChanges(
            Array.from(fields).filter((field) =>
                field.type === 'checkbox'
                    ? field.checked !== field.defaultChecked
                    : field.value !== field.defaultValue,
            ).length,
        );
    }
    async function post(kind: string, body: object, submitting = false) {
        if (submitting) {
            saving(true);
            setSaveError('');
        }
        try {
            await api('/admin/' + kind, body);
            await load();
            refresh();
            if (kind !== 'grant') edit(undefined);
            else granted('Permissions saved');
        } catch (e) {
            if (submitting) setSaveError(message(e));
            else error(e);
        } finally {
            if (kind === 'grant') pending(undefined);
            if (submitting) saving(false);
        }
    }
    function grant(principal: string, rights: number) {
        if (pendingGrant || busy) return;
        pending({ principal, rights });
        post('grant', { id, principal, rights });
    }
    function reviewRemoval() {
        const consequences = v ? (
            <>
                will be detached from <b>{v.root}</b>. Permissions, file IDs and upload history will be
                removed. Files stay on disk.
            </>
        ) : u ? (
            <>
                will lose access, memberships and grants. Their private files stay on disk.
                {!!u.oidc && ' The sign-in provider may recreate this account.'}
            </>
        ) : (
            <>
                will be removed along with its grants and{' '}
                {members === 1 ? '1 membership' : members + ' memberships'}. Member accounts will remain.
            </>
        );
        ask({
            title: removal + '?',
            action: removal,
            icon: v ? HardDrive : Trash2,
            children: (
                <>
                    <b>{targetName}</b> {consequences} This cannot be undone.
                </>
            ),
            confirm: () => confirmAction(false),
        });
    }
    async function confirmAction(revoke: boolean) {
        saving(true);
        try {
            await api(
                '/admin/' + (revoke ? 'revoke' : tab),
                revoke ? { id } : { id, remove: true, confirm: !!v },
            );
            if (revoke) notify('Sessions revoked.');
            else edit(undefined);
            await load();
            refresh();
        } finally {
            saving(false);
        }
    }
    function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (busy || pendingGrant || (!count && !reconnect)) return;
        if (Number.isNaN(storageLimit)) return setSaveError('Enter a valid storage limit.');
        const f = new FormData(e.currentTarget);
        const changed = v && f.get('root') !== v.root;
        if (changed && (!acknowledged || f.get('root') !== root)) return;
        const save = () =>
            post(
                tab,
                {
                    confirm: !!changed,
                    id,
                    name: f.get('name') || entity?.name,
                    admin: u?.oidc ? !!u.admin : f.has('admin'),
                    disabled: f.has('disabled'),
                    password: f.get('pass') || '',
                    groups: f.getAll('groups'),
                    quota: tab === 'volume' ? storageLimit : 0,
                    storageLimit: tab === 'volume' ? undefined : storageLimit,
                    root: f.get('root') || '',
                },
                true,
            );
        if (changed) {
            ask({
                title: 'Replace volume?',
                action: 'Replace volume',
                icon: HardDrive,
                children: (
                    <>
                        Replace <b>{v.name}</b> at <b>{v.root}</b> with <b>{root}</b>? This clears
                        permissions, file IDs and upload history. Files stay on disk.
                    </>
                ),
                confirm: save,
            });
            return;
        }
        const effects: string[] = [];
        if (tab === 'user') {
            if (u && !u.disabled && f.has('disabled')) effects.push('Disable sign-in and end all sessions.');
            if (u && f.get('pass')) effects.push('Change the password and end all sessions.');
            if (!u?.oidc && !!u?.admin !== f.has('admin'))
                effects.push(
                    f.has('admin')
                        ? 'Grant administrator access to the server and all shared volumes.'
                        : 'Remove administrator access.',
                );
        }
        if (v?.enabled && f.has('disabled'))
            effects.push('Make this volume unavailable to everyone. Its files and permissions will be kept.');
        if (effects.length) {
            ask({
                title: tab === 'user' ? 'Confirm account changes' : 'Disable volume?',
                action: 'Save changes',
                icon: Shield,
                children: (
                    <>
                        Save changes for <b>{targetName || String(f.get('name'))}</b>? {effects.join(' ')}
                    </>
                ),
                confirm: save,
            });
            return;
        }
        save();
    }
    return (
        <>
            <div className="admin-page" key={id} tabIndex={-1} ref={page}>
                <div className="admin-content">
                    <div className="admin-heading">
                        <div className="admin-icon">
                            <SectionIcon />
                        </div>
                        <div className="min-w-0">
                            <p className="muted">Administration</p>
                            <h1>{id === undefined ? label : entity?.name || 'New ' + tab}</h1>
                        </div>
                        {tab !== 'setting' && id === undefined && data && (
                            <Button className="ml-auto" onClick={() => edit('')}>
                                <Plus />
                                Add {tab}
                            </Button>
                        )}
                    </div>
                    {loadError && <LoadError retry={load}>{loadError}</LoadError>}
                    {tab === 'setting' ? (
                        <ServerSettings refresh={refresh} footer={footer} />
                    ) : !data || !entries ? (
                        !loadError && <p role="status">Loading {label.toLowerCase()}…</p>
                    ) : id === undefined ? (
                        <div className="admin-list">
                            {entries.length === 0 && (
                                <p className="muted py-6">No {label.toLowerCase()} yet.</p>
                            )}
                            {entries.map((x) => (
                                <button
                                    key={x.id}
                                    className="line w-full text-left"
                                    onClick={() => edit(x.id)}
                                >
                                    {'oidc' in x ? (
                                        <Avatar
                                            name={x.name}
                                            picture={x.picture}
                                            className="entity-icon"
                                            lazy
                                        />
                                    ) : (
                                        <span className="entity-icon">
                                            <SectionIcon />
                                        </span>
                                    )}
                                    <div className="flex-1 min-w-0">
                                        <strong>{x.name}</strong>
                                        <small>
                                            {'root' in x
                                                ? (x.available ? '' : 'Unavailable · ') +
                                                  x.root +
                                                  (x.enabled ? '' : ' · Disabled')
                                                : 'source' in x
                                                  ? x.source || 'Local group'
                                                  : (x.oidc ? 'OIDC' : 'Local') +
                                                    (x.username && x.username !== x.name
                                                        ? ' · ' + x.username
                                                        : '') +
                                                    (x.admin ? ' · Admin' : '') +
                                                    (x.disabled ? ' · Disabled' : '')}
                                            {'effectiveLimit' in x
                                                ? ' · ' +
                                                  (x.effectiveLimit
                                                      ? bytes(x.effectiveLimit, 2)
                                                      : 'Unlimited')
                                                : 'source' in x && x.storageLimit !== null
                                                  ? ' · ' +
                                                    (x.storageLimit ? bytes(x.storageLimit, 2) : 'Unlimited')
                                                  : ''}
                                        </small>
                                    </div>
                                    <ChevronRight />
                                </button>
                            ))}
                        </div>
                    ) : (
                        <>
                            <form
                                id="settings-form"
                                {...unsaved}
                                onSubmit={submit}
                                key={reset}
                                onChange={(e) => trackChanges(e.currentTarget)}
                            >
                                <fieldset className="stack" disabled={busy || !!pendingGrant}>
                                    <label>
                                        Name
                                        <input
                                            name="name"
                                            autoComplete="off"
                                            spellCheck={false}
                                            required
                                            defaultValue={entity?.name}
                                            disabled={!!(u?.oidc || g?.source)}
                                        />
                                    </label>
                                    {tab === 'user' && (
                                        <>
                                            {!u?.oidc && (
                                                <label>
                                                    {u ? 'New password (optional)' : 'Password'}
                                                    <input
                                                        type="password"
                                                        name="pass"
                                                        autoComplete="new-password"
                                                        required={!u}
                                                        minLength={12}
                                                    />
                                                </label>
                                            )}
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    name="admin"
                                                    defaultChecked={!!u?.admin}
                                                    disabled={!!u?.oidc}
                                                />
                                                Administrator
                                            </label>
                                            {data.groups.length > 0 && <h2>Groups</h2>}
                                            {data.groups.map((x) => (
                                                <label key={x.id}>
                                                    <input
                                                        type="checkbox"
                                                        value={x.id}
                                                        name="groups"
                                                        disabled={!!x.source}
                                                        defaultChecked={memberships.has(x.id)}
                                                    />
                                                    {x.name}
                                                    {x.source ? ' · OIDC' : ''}
                                                </label>
                                            ))}
                                        </>
                                    )}
                                    {(tab === 'user' || tab === 'group') && (
                                        <>
                                            <StorageLimit
                                                value={limit ?? storageDraft(initialLimit)}
                                                change={setLimit}
                                                inherit={
                                                    tab === 'user'
                                                        ? 'Use group or default limit'
                                                        : 'Use default limit'
                                                }
                                            />
                                            <small className="muted -mt-2">
                                                {tab === 'user'
                                                    ? 'A user limit overrides all group limits and the server default.'
                                                    : 'Each member gets this limit. The smallest group limit applies unless the user has an override.'}
                                            </small>
                                        </>
                                    )}
                                    {tab === 'volume' && (
                                        <>
                                            <label>
                                                Directory path
                                                <input
                                                    required
                                                    spellCheck={false}
                                                    name="root"
                                                    defaultValue={v?.root}
                                                    onChange={(e) => {
                                                        setRoot(e.target.value);
                                                        acknowledge(false);
                                                    }}
                                                    placeholder="/srv/files"
                                                />
                                                <small className="mt-2">
                                                    Use a directory accessible to the server. Changing this
                                                    path resets permissions, file IDs and upload history.
                                                </small>
                                            </label>
                                            <StorageLimit
                                                label="Volume quota"
                                                value={limit ?? storageDraft(initialLimit)}
                                                change={setLimit}
                                            />
                                        </>
                                    )}
                                    {(u || v) && (
                                        <label>
                                            <input
                                                type="checkbox"
                                                name="disabled"
                                                defaultChecked={!!u?.disabled || (!!v && !v.enabled)}
                                            />
                                            Disabled
                                        </label>
                                    )}
                                    {replacing && (
                                        <section className="review stack">
                                            <h2>Directory change</h2>
                                            <dl>
                                                <dt>Current</dt>
                                                <dd>{v.root}</dd>
                                                <dt>New</dt>
                                                <dd>{root}</dd>
                                            </dl>
                                            <p>
                                                Replacing this volume removes its permissions, file IDs and
                                                upload history. Existing files stay on disk. Only
                                                administrators will have access to the new volume.
                                            </p>
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    checked={acknowledged}
                                                    onChange={(e) => acknowledge(e.target.checked)}
                                                />
                                                I understand the consequences of replacing this volume.
                                            </label>
                                            {saveError && <p role="alert">{saveError}</p>}
                                            <div className="flex gap-2 justify-end">
                                                <Button
                                                    tone="secondary"
                                                    onClick={(e) => {
                                                        const form = e.currentTarget.form!;
                                                        const input = form.elements.namedItem(
                                                            'root',
                                                        ) as HTMLInputElement;
                                                        input.value = v.root;
                                                        setRoot(undefined);
                                                        acknowledge(false);
                                                        trackChanges(form);
                                                        input.focus();
                                                    }}
                                                >
                                                    Cancel
                                                </Button>
                                                <Button type="submit" tone="danger" disabled={!acknowledged}>
                                                    Replace volume
                                                </Button>
                                            </div>
                                        </section>
                                    )}
                                    {!replacing && (
                                        <div className="flex items-center gap-2 justify-end">
                                            <Button
                                                tone="secondary"
                                                onClick={() => {
                                                    if (confirmDiscard()) edit(undefined);
                                                }}
                                            >
                                                Back
                                            </Button>
                                            {!!reconnect && !count && (
                                                <Button type="submit">Reconnect</Button>
                                            )}
                                        </div>
                                    )}
                                </fieldset>
                            </form>
                            {g && (
                                <section className="review">
                                    <h2>Members · {members}</h2>
                                    <p className="muted">
                                        {g.source
                                            ? 'Membership synced from OpenID Connect.'
                                            : 'Manage membership in each user’s account.'}
                                    </p>
                                    {data.users
                                        .filter((x) => memberIDs.has(x.id))
                                        .map((x) => (
                                            <button
                                                key={x.id}
                                                className="line w-full"
                                                onClick={() => {
                                                    if (confirmDiscard()) go('user', x.id);
                                                }}
                                            >
                                                <strong>{x.name}</strong>
                                                <small>
                                                    {x.oidc ? 'OIDC' : 'Local'}
                                                    {x.disabled ? ' · Disabled' : ''}
                                                </small>
                                                <ChevronRight className="ml-auto" />
                                            </button>
                                        ))}
                                    <h2 className="mt-5">Volume grants</h2>
                                    {data.volumes.map((vol) => (
                                        <button
                                            key={vol.id}
                                            className="line w-full text-left"
                                            onClick={() => {
                                                if (confirmDiscard()) go('volume', vol.id);
                                            }}
                                        >
                                            <strong>{vol.name}</strong>
                                            <small>
                                                {accessLabel(
                                                    data.grants.find(
                                                        (r) => r.vid === vol.id && r.principal === g.id,
                                                    )?.rights ?? 0,
                                                )}
                                            </small>
                                            <ChevronRight className="ml-auto" />
                                        </button>
                                    ))}
                                </section>
                            )}
                            {v && !replacing && (
                                <>
                                    <h2 className="mt-6">Volume permissions</h2>
                                    <p className="muted my-2">
                                        Direct grants apply immediately. Share allows public download links
                                        and requires List and Read.
                                    </p>
                                    {[...data.groups, ...data.users].map((x) => {
                                        const updating = pendingGrant?.principal === x.id;
                                        const mask = updating
                                            ? pendingGrant.rights
                                            : (permissions.get(x.id) ?? 0);
                                        const sources = inherited.get(x.id) ?? [];
                                        const effective = sources.reduce(
                                            (rights, group) => rights | (permissions.get(group.id) ?? 0),
                                            permissions.get(x.id) ?? 0,
                                        );
                                        return (
                                            <div
                                                key={x.id}
                                                className="permission"
                                                role="group"
                                                aria-busy={updating}
                                                aria-label={x.name}
                                            >
                                                <strong>
                                                    {x.name}
                                                    {'username' in x && x.username && x.username !== x.name
                                                        ? ' (' + x.username + ')'
                                                        : ''}{' '}
                                                    ·{' '}
                                                    {'source' in x
                                                        ? x.source
                                                            ? 'OIDC group'
                                                            : 'Group'
                                                        : x.oidc
                                                          ? 'OIDC user'
                                                          : 'User'}
                                                    {'disabled' in x && !!x.disabled && ' · Disabled'}
                                                </strong>
                                                {'admin' in x && x.admin ? (
                                                    <small>Administrator</small>
                                                ) : (
                                                    <div className="flex flex-wrap gap-3">
                                                        {rightsLabels.map((k, i) => (
                                                            <label key={k}>
                                                                <input
                                                                    type="checkbox"
                                                                    disabled={busy}
                                                                    aria-disabled={!!pendingGrant}
                                                                    checked={!!(mask & (1 << i))}
                                                                    onChange={() =>
                                                                        grant(x.id, mask ^ (1 << i))
                                                                    }
                                                                />
                                                                {k}
                                                            </label>
                                                        ))}
                                                    </div>
                                                )}
                                                {'admin' in x && (
                                                    <small className="access-result">
                                                        Access ·{' '}
                                                        {x.disabled
                                                            ? 'None (account disabled)'
                                                            : !v.enabled
                                                              ? 'None (volume disabled)'
                                                              : !v.available
                                                                ? 'Volume unavailable'
                                                                : accessLabel(x.admin ? 31 : effective)}
                                                        {!x.admin &&
                                                            sources.map((group) => (
                                                                <span key={group.id}>
                                                                    From {group.name} ·{' '}
                                                                    {accessLabel(
                                                                        permissions.get(group.id) ?? 0,
                                                                    )}
                                                                </span>
                                                            ))}
                                                    </small>
                                                )}
                                            </div>
                                        );
                                    })}
                                </>
                            )}
                            {u && (
                                <section className="review">
                                    <h2>Sessions</h2>
                                    <p className="muted">Sign this user out of all connected devices.</p>
                                    {notice && <p role="status">{notice}</p>}
                                    <Button
                                        disabled={busy}
                                        tone="secondary"
                                        onClick={() =>
                                            ask({
                                                title: 'Revoke all sessions?',
                                                action: 'Revoke sessions',
                                                icon: LogOut,
                                                children: (
                                                    <>
                                                        <b>{targetName}</b> will be signed out on every device
                                                        and will need to sign in again.
                                                    </>
                                                ),
                                                confirm: () => confirmAction(true),
                                            })
                                        }
                                    >
                                        Revoke sessions
                                    </Button>
                                </section>
                            )}
                            {entity && !g?.source && !replacing && (
                                <section className="review">
                                    <h2>{removal}</h2>
                                    <p className="muted">
                                        {v
                                            ? 'Detach this directory and remove its permissions, file IDs and upload history. Files stay on disk.'
                                            : u
                                              ? 'Remove this account, its memberships and access grants. Their private files stay on disk.' +
                                                (u.oidc
                                                    ? ' The OIDC provider may provision this account again on sign-in. Disable the account to block sign-in.'
                                                    : '')
                                              : 'Remove all associated grants and memberships (' +
                                                members +
                                                (members === 1 ? ' member' : ' members') +
                                                ').'}
                                    </p>
                                    <Button
                                        disabled={busy || !!pendingGrant}
                                        tone="secondary"
                                        className="destructive"
                                        onClick={reviewRemoval}
                                    >
                                        {removal}
                                    </Button>
                                </section>
                            )}
                        </>
                    )}
                </div>
            </div>
            {dialog}
            <div className="admin-save" ref={setFooter} />
            {tab !== 'setting' && (
                <SaveBar
                    target={footer}
                    count={replacing ? 0 : count}
                    scope={tab === 'volume' ? 'Volume details' : undefined}
                    notice={v ? grantNotice : undefined}
                    busy={busy || !!pendingGrant}
                    discard={discard}
                    error={replacing ? '' : saveError}
                />
            )}
        </>
    );
}
