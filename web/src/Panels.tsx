import { StorageLimit, storageBytes, storageDraft } from './Storage';
import { SaveBar, useSaveNotice } from './SaveBar';
import './admin.css';
import { Button, LoadError, PasswordInput, Select } from './controls';
import { useConfirmation } from './Confirmation';
import { useEffect, useMemo, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, Plus, LogOut, Trash2, HardDrive, Shield } from 'lucide-react';
import { api, ApiError, bytes, message } from './api';
import { confirmDiscard, useUnsavedChanges, sections, type Section, type Workspace } from './navigation';
import { ServerSettings } from './Settings';
import { Avatar } from './ui';

type Props = { refresh: () => void };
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
    defaultStorageLimit: number;
    users: User[];
    groups: Group[];
    volumes: Vol[];
    members: { uid: string; gid: string }[];
    grants: { vid: string; principal: string; rights: number }[];
};
const rightsLabels = ['List', 'Read', 'Write', 'Delete', 'Share'];
const listAndRead = 1 | 2,
    writeRight = 4,
    deleteRight = 8,
    shareRight = 16;
const sharingRights = listAndRead | shareRight;
const allRights = sharingRights | writeRight | deleteRight;
const accessLabel = (mask: number) => rightsLabels.filter((_, i) => mask & (1 << i)).join(', ') || 'None';

type Entity = User | Group | Vol;
const displayName = (x: Entity) =>
    'username' in x && x.username && x.username !== x.name ? x.name + ' (' + x.username + ')' : x.name;
const groupOrigin = (g: Group) => (g.source ? 'OIDC group · ' + g.source : 'Local group');
const limitLabel = (n: number) => (Number.isNaN(n) ? 'Invalid amount' : n ? bytes(n, 2) : 'Unlimited');

function useFilter(label: string, filters: string[]) {
    const [query, search] = useState('');
    const [filter, choose] = useState('');
    const term = query.trim().toLowerCase();
    const matches = (x: Entity) =>
        [displayName(x), 'root' in x ? x.root : 'source' in x ? x.source : ''].some((s) =>
            s.toLowerCase().includes(term),
        );
    const controls = (
        <div className="admin-filter">
            <input
                type="search"
                aria-label={'Search ' + label}
                placeholder={'Search ' + label}
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault();
                }}
            />
            <Select aria-label={'Filter ' + label} value={filter} onChange={(e) => choose(e.target.value)}>
                <option value="">All {label}</option>
                {filters.map((key) => (
                    <option key={key}>{key}</option>
                ))}
            </Select>
        </div>
    );
    return {
        matches,
        controls,
        filter,
        term,
        showChanges: () => {
            search('');
            choose('Changed');
        },
    };
}

function Directory({ entries, tab, edit }: { entries: Entity[]; tab: Section; edit: (id: string) => void }) {
    const { label, icon: SectionIcon } = sections[tab];
    const { filter, matches, controls } = useFilter(
        label.toLowerCase(),
        tab === 'volume'
            ? ['Available', 'Unavailable', 'Disabled']
            : tab === 'user'
              ? ['Local', 'OIDC', 'Administrators', 'Disabled']
              : ['Local', 'OIDC'],
    );
    const filtered = entries.filter((x) => {
        if (!matches(x)) return false;
        if (!filter) return true;
        if ('root' in x)
            return filter === 'Disabled' ? !x.enabled : x.enabled && x.available === (filter === 'Available');
        if (filter === 'Administrators') return 'admin' in x && x.admin;
        if (filter === 'Disabled') return 'disabled' in x && x.disabled;
        return Boolean('source' in x ? x.source : x.oidc) === (filter === 'OIDC');
    });
    return (
        <>
            {entries.length > 0 && controls}
            <div className="admin-list">
                {!filtered.length && (
                    <p className="muted py-6" role="status">
                        {entries.length
                            ? 'No matches. Change the search or filter.'
                            : 'No ' + label.toLowerCase() + ' yet.'}
                    </p>
                )}
                {filtered.map((x) => (
                    <button key={x.id} className="line w-full text-left" onClick={() => edit(x.id)}>
                        {'oidc' in x ? (
                            <Avatar name={x.name} picture={x.picture} className="entity-icon" lazy />
                        ) : (
                            <span className="entity-icon">
                                <SectionIcon />
                            </span>
                        )}
                        <div className="flex-1 min-w-0">
                            <strong>{x.name}</strong>
                            <small>
                                {'root' in x
                                    ? x.root +
                                      (!x.enabled ? ' · Disabled' : x.available ? '' : ' · Unavailable')
                                    : 'source' in x
                                      ? (x.source || 'Local group') +
                                        (x.storageLimit === null ? '' : ' · ' + limitLabel(x.storageLimit))
                                      : (x.oidc ? 'OIDC' : 'Local') +
                                        (x.username && x.username !== x.name ? ' · ' + x.username : '') +
                                        (x.admin ? ' · Admin' : '') +
                                        (x.disabled ? ' · Disabled' : '') +
                                        ' · ' +
                                        limitLabel(x.effectiveLimit)}
                            </small>
                        </div>
                        <ChevronRight />
                    </button>
                ))}
            </div>
        </>
    );
}

// Keep the preview separate from submitted direct grants. A group can supply
// one of the required rights while the rest come from another membership.
function usableRights(mask: number) {
    return (mask & listAndRead) === listAndRead ? mask : mask & ~shareRight;
}

function delegation(mask: number, group = false) {
    if (!(mask & shareRight)) return '';
    if (usableRights(mask) !== mask) {
        const missing = listAndRead & ~mask;
        const needed = missing === listAndRead ? 'List and Read' : accessLabel(missing);
        return group
            ? 'Members also need ' + needed + ' from other grants to share.'
            : 'Sharing is unavailable without ' + needed + '.';
    }
    const actions = ['browse, preview and download files'];
    if (mask & writeRight) actions.push('upload to folders');
    if (mask & deleteRight) actions.push('permanently delete individual files');
    const last = actions.pop();
    return (
        (group ? 'This grant lets members allow guests to ' : 'Guests can be allowed to ') +
        (actions.length ? actions.join(', ') + ' and ' : '') +
        last +
        '.'
    );
}

function access(vol: Vol, rights: number, admin = false, disabled = false) {
    if (disabled) return 'None (account disabled)';
    if (!vol.enabled) return 'None (volume disabled)';
    if (!vol.available) return 'None (volume unavailable)';
    return admin ? 'All rights (administrator)' : accessLabel(usableRights(rights));
}

function limitSource(value: number | null, groups: Group[], fallback: number, saved?: number) {
    if (value !== null) return limitLabel(value) + ' · User override';
    const limits = groups.filter((g) => g.storageLimit !== null);
    if (!limits.length) return limitLabel(saved ?? fallback) + ' · Server default';
    const winner = saved ?? limits.reduce((min, g) => Math.min(min, g.storageLimit || Infinity), Infinity);
    const result = winner === Infinity ? 0 : winner;
    return (
        limitLabel(result) +
        ' · ' +
        limits
            .filter((g) => g.storageLimit === result)
            .map((g) => g.name)
            .join(', ')
    );
}

// Index once per server snapshot so a bulk membership review does not
// repeatedly scan other users' grants for every affected drive.
function indexAccess(data: Data) {
    const byUser = new Map<string, Group[]>();
    const groups = new Map(data.groups.map((g) => [g.id, g]));
    for (const { uid, gid } of data.members) {
        const group = groups.get(gid);
        if (!group) continue;
        if (!byUser.has(uid)) byUser.set(uid, []);
        byUser.get(uid)!.push(group);
    }
    const byVolume = new Map<string, Map<string, number>>();
    for (const { vid, principal, rights } of data.grants) {
        if (!byVolume.has(vid)) byVolume.set(vid, new Map());
        byVolume.get(vid)!.set(principal, rights);
    }
    return { ...data, byUser, byVolume };
}

function grantsFor(data: ReturnType<typeof indexAccess>, vid: string) {
    return data.byVolume.get(vid) ?? new Map<string, number>();
}

function combined(grants: Map<string, number>, groups: Group[], uid?: string) {
    let mask = (uid && grants.get(uid)) || 0;
    for (const g of groups) mask |= grants.get(g.id) ?? 0;
    return mask;
}

function GrantSources({ grants, groups }: { grants: Map<string, number>; groups: Group[] }) {
    return groups.map((g) => {
        const rights = grants.get(g.id);
        return rights ? (
            <small key={g.id}>
                From <bdi>{g.name}</bdi> · {groupOrigin(g)} · {accessLabel(rights)}
            </small>
        ) : null;
    });
}

function Impact({
    data,
    user,
    groups,
    limit,
    admin,
    disabled,
    changesOnly,
}: {
    data: ReturnType<typeof indexAccess>;
    user?: User;
    groups: Group[];
    limit: number | null;
    admin: boolean;
    disabled: boolean;
    changesOnly?: boolean;
}) {
    const oldGroups = (user && data.byUser.get(user.id)) || [];
    const previous =
        user && limitSource(user.storageLimit, oldGroups, data.defaultStorageLimit, user.effectiveLimit);
    const next = limitSource(limit, groups, data.defaultStorageLimit);
    const drives = data.volumes.map((vol) => {
        const grants = grantsFor(data, vol.id);
        const old = combined(grants, oldGroups, user?.id);
        const after = combined(grants, groups, user?.id);
        const before = user && access(vol, old, !!user.admin, !!user.disabled);
        const result = access(vol, after, admin, disabled);
        const changed = before && before !== result;
        if (changesOnly && !changed) return null;
        const direct = user && grants.get(user.id);
        return (
            <div key={vol.id} className="impact-row">
                <strong>{vol.name}</strong>
                {changed && <small>Now · {before}</small>}
                <div>
                    {changed && 'After saving · '}
                    {result}
                </div>
                {!admin && !!direct && <small>Direct · {accessLabel(direct)}</small>}
                {!admin && <GrantSources grants={grants} groups={groups} />}
                {!admin && !!vol.enabled && vol.available && !disabled && !!(after & shareRight) && (
                    <small>{delegation(after)}</small>
                )}
                {!!vol.quota && <small>Separate volume quota · {limitLabel(vol.quota)}</small>}
            </div>
        );
    });
    const showLimit = !changesOnly || previous !== next;
    return (
        <>
            {showLimit && (
                <div className="impact-row">
                    <strong>Storage limit</strong>
                    {previous && previous !== next && <small>Now · {previous}</small>}
                    <div>
                        {previous && previous !== next && 'After saving · '}
                        {next}
                    </div>
                </div>
            )}
            {drives}
            {changesOnly && !showLimit && !drives.some(Boolean) && (
                <small>Access and storage limit stay the same.</small>
            )}
        </>
    );
}

function Memberships({
    items,
    selected,
    change,
    readonly,
    open,
}: {
    items: (Group | User)[];
    selected: Set<string>;
    change: (value: Set<string>) => void;
    readonly: boolean;
    open?: (id: string) => void;
}) {
    const { controls, matches, filter } = useFilter(open ? 'users' : 'groups', [
        'Selected',
        'Unselected',
        'Local',
        'OIDC',
    ]);
    const filtered = items.filter(
        (x) =>
            matches(x) &&
            (!filter ||
                (filter === 'Selected' || filter === 'Unselected'
                    ? selected.has(x.id) === (filter === 'Selected')
                    : Boolean('source' in x ? x.source : x.oidc) === (filter === 'OIDC'))),
    );
    const locked = (x: Group | User) => readonly || ('source' in x && !!x.source);
    function update(list: (Group | User)[], checked: boolean) {
        const ids = new Set(selected);
        for (const x of list)
            if (!locked(x)) {
                if (checked) ids.add(x.id);
                else ids.delete(x.id);
            }
        change(ids);
    }
    return (
        <section className="review membership">
            <h2>
                {open ? 'Members' : 'Groups'} · {selected.size}
            </h2>
            {readonly && <p className="muted">OpenID Connect manages these members.</p>}
            {!open && items.some((x) => 'source' in x && !!x.source) && (
                <p className="muted">OpenID Connect manages OIDC groups.</p>
            )}
            {items.length > 0 && controls}
            {!!open && !readonly && filtered.length > 1 && (
                <div className="flex gap-1 flex-wrap">
                    <Button
                        compact
                        tone="quiet"
                        disabled={filtered.every((x) => selected.has(x.id))}
                        onClick={() => update(filtered, true)}
                    >
                        Add shown ({filtered.filter((x) => !selected.has(x.id)).length})
                    </Button>
                    <Button
                        compact
                        tone="quiet"
                        disabled={!filtered.some((x) => selected.has(x.id))}
                        onClick={() => update(filtered, false)}
                    >
                        Remove shown ({filtered.filter((x) => selected.has(x.id)).length})
                    </Button>
                </div>
            )}
            {!filtered.length && <p className="muted">{items.length ? 'No matches.' : 'No members yet.'}</p>}
            <div className="membership-list">
                {filtered.map((x) => (
                    <div key={x.id} className="member">
                        <label>
                            <input
                                type="checkbox"
                                disabled={locked(x)}
                                checked={selected.has(x.id)}
                                onChange={(e) => update([x], e.target.checked)}
                            />
                            <span>
                                {displayName(x)}
                                {('source' in x ? !!x.source : !!x.oidc) && ' · OIDC'}
                                {'disabled' in x && !!x.disabled && ' · Disabled'}
                            </span>
                        </label>
                        {open && (
                            <button type="button" className="member-profile" onClick={() => open(x.id)}>
                                <span className="sr-only">Open {displayName(x)}</span>
                                <ChevronRight />
                            </button>
                        )}
                    </div>
                ))}
            </div>
        </section>
    );
}

type GrantEdit = { rights: number; expected: number; error?: string; saved?: boolean };
type Edits = Map<string, GrantEdit>;

function Permissions({
    data,
    volume,
    drafts,
    update,
    saving,
}: {
    data: ReturnType<typeof indexAccess>;
    volume: Vol;
    drafts: Edits;
    update: React.Dispatch<React.SetStateAction<Edits>>;
    saving: boolean;
}) {
    const { controls, matches, filter, term, showChanges } = useFilter('permissions', [
        'Changed',
        'Groups',
        'Users',
        'With access',
        'Without access',
        ...rightsLabels,
    ]);
    const persisted = grantsFor(data, volume.id);
    const proposed = new Map(persisted);
    for (const [id, edit] of drafts) if (!edit.saved) proposed.set(id, edit.rights);
    const groupImpact = new Map<string, { share: number; upload: number; remove: number }>();
    if (volume.enabled && volume.available)
        for (const user of data.users) {
            if (user.disabled || user.admin) continue;
            const groups = data.byUser.get(user.id) ?? [];
            const mask = combined(proposed, groups, user.id);
            if ((mask & sharingRights) !== sharingRights) continue;
            for (const g of groups) {
                const counts = groupImpact.get(g.id) ?? { share: 0, upload: 0, remove: 0 };
                counts.share++;
                if (mask & writeRight) counts.upload++;
                if (mask & deleteRight) counts.remove++;
                groupImpact.set(g.id, counts);
            }
        }
    function toggle(id: string, bit: number) {
        update((previous) => {
            const next = new Map(previous);
            const existing = previous.get(id);
            const expected = persisted.get(id) ?? 0;
            const rights = (existing?.rights ?? expected) ^ bit;
            if (rights === expected && !saving) next.delete(id);
            else next.set(id, { rights, expected });
            return next;
        });
    }
    const rows = [...data.groups, ...data.users].map((x) => {
        if (!matches(x)) return null;
        const group = 'source' in x;
        const admin = !group && !!x.admin;
        const disabled = !group && !!x.disabled;
        const edit = drafts.get(x.id);
        const mask = proposed.get(x.id) ?? 0;
        const before = persisted.get(x.id) ?? 0;
        const sources = data.byUser.get(x.id) ?? [];
        const impact = groupImpact.get(x.id);
        const effective = combined(proposed, sources, x.id);
        const was = combined(persisted, sources, x.id);
        const current = access(volume, was, admin, disabled);
        const after = access(volume, effective, admin, disabled);
        const enabled = volume.enabled && volume.available && !disabled;
        const active = enabled ? (admin ? allRights : effective) : 0;
        // Keep a row available for a second toggle if the first toggle changed
        // whether it matches the current access filter.
        const initial = enabled ? (admin ? allRights : was) : 0;
        const hasAccess = group ? active : usableRights(active);
        const hadAccess = group ? initial : usableRights(initial);
        const pending = !!edit && !edit.saved;
        if (
            (filter === 'Changed' && !pending && initial === active) ||
            (filter === 'Groups' && !group) ||
            (filter === 'Users' && group) ||
            (filter === 'With access' && !hasAccess && !hadAccess) ||
            (filter === 'Without access' && hasAccess && hadAccess) ||
            (rightsLabels.includes(filter) && !((initial | active) & (1 << rightsLabels.indexOf(filter))))
        )
            return null;
        const origin = group ? groupOrigin(x) : x.oidc ? 'OIDC user' : 'Local user';
        const shareHint = active & shareRight ? 'share-hint-' + x.id : undefined;
        return (
            <div
                key={x.id}
                className="permission"
                role="group"
                aria-label={displayName(x)}
                aria-description={origin}
                data-edited={pending}
            >
                <div>
                    <strong>
                        <bdi>{x.name}</bdi>
                    </strong>
                    {!group && x.username && x.username !== x.name && (
                        <small>
                            <bdi>{x.username}</bdi>
                        </small>
                    )}
                    <small>
                        {origin}
                        {disabled && ' · Disabled'}
                    </small>
                    {!group && edit && (
                        <small className="grant-state" role="status">
                            {edit.saved
                                ? 'Saved direct grant · ' + accessLabel(edit.rights)
                                : 'Direct grant · ' + accessLabel(before) + ' → ' + accessLabel(mask)}
                        </small>
                    )}
                    {edit?.error && <p role="alert">{edit.error}</p>}
                </div>
                <div>
                    {!admin && (
                        <div className="grant-options">
                            {rightsLabels.map((k, i) => (
                                <label key={k}>
                                    <input
                                        type="checkbox"
                                        checked={!!(mask & (1 << i))}
                                        aria-describedby={k === 'Share' ? shareHint : undefined}
                                        onChange={() => toggle(x.id, 1 << i)}
                                    />
                                    {k}
                                </label>
                            ))}
                        </div>
                    )}
                    {group ? (
                        <>
                            <div className={edit ? 'grant-state' : ''} role={edit ? 'status' : undefined}>
                                {edit?.saved ? 'Saved group grant' : 'Group grant'} ·{' '}
                                {pending && accessLabel(before) + ' → '}
                                {accessLabel(mask)}
                            </div>
                            {!enabled && <small>Effective access · {after}</small>}
                        </>
                    ) : (
                        <div>
                            Effective access · {current !== after && current + ' → '}
                            {after}
                        </div>
                    )}
                    {shareHint && (
                        <small
                            id={shareHint}
                            className={
                                active & deleteRight && usableRights(active) & shareRight ? 'destructive' : ''
                            }
                        >
                            {delegation(active, group)}
                        </small>
                    )}
                    {!admin && !!sources.length && <GrantSources grants={proposed} groups={sources} />}
                    {impact && !!active && (
                        <small className={impact.remove ? 'destructive' : ''}>
                            Across all grants, {impact.share} non-admin{' '}
                            {impact.share === 1 ? 'member can' : 'members can'} share public links.{' '}
                            {impact.upload} can allow uploads and {impact.remove} can allow permanent file
                            deletion.
                        </small>
                    )}
                </div>
            </div>
        );
    });
    return (
        <>
            <h2>Volume permissions</h2>
            <p className="muted my-2">
                User and group grants combine. Share needs List and Read. With Write or Delete, a link owner
                can also let guests upload or permanently delete files.
            </p>
            {controls}
            {(term || (filter && filter !== 'Changed')) && [...drafts.values()].some((d) => !d.saved) && (
                <Button compact tone="quiet" onClick={showChanges}>
                    Review all changes
                </Button>
            )}
            {!rows.some(Boolean) && (
                <p className="muted py-4" role="status">
                    No matching users or groups.
                </p>
            )}
            {rows}
        </>
    );
}

function GroupImpact({
    data,
    selected,
    additions,
    removals,
    group,
    limit,
    open,
}: {
    data: ReturnType<typeof indexAccess>;
    selected: Set<string>;
    additions: string[];
    removals: string[];
    group?: Group;
    limit: number | null;
    open: (id: string) => void;
}) {
    const changed = new Set([...additions, ...removals]);
    const affected = data.users.filter(
        (user) => changed.has(user.id) || (selected.has(user.id) && limit !== (group?.storageLimit ?? null)),
    );
    const draft = {
        id: group?.id ?? '',
        name: group?.name ?? 'New group',
        source: group?.source ?? '',
        storageLimit: limit,
    };
    return (
        <>
            {affected.length > 0 && (
                <section className="impact">
                    <h2>Review changes</h2>
                    <p className="muted">
                        {additions.length} joining · {removals.length} leaving
                    </p>
                    {affected.map((user) => {
                        const groups = (data.byUser.get(user.id) ?? []).filter((g) => g.id !== draft.id);
                        if (selected.has(user.id)) groups.push(draft);
                        return (
                            <div className="impact-review" key={user.id}>
                                <strong>
                                    {displayName(user)} ·{' '}
                                    {changed.has(user.id)
                                        ? selected.has(user.id)
                                            ? 'Joining'
                                            : 'Leaving'
                                        : 'Limit change'}
                                </strong>
                                <Impact
                                    data={data}
                                    user={user}
                                    groups={groups}
                                    limit={user.storageLimit}
                                    admin={!!user.admin}
                                    disabled={!!user.disabled}
                                    changesOnly
                                />
                            </div>
                        );
                    })}
                </section>
            )}
            {group ? (
                <section className="impact">
                    <h2>Volume grants</h2>
                    {data.volumes.map((vol) => {
                        const rights = grantsFor(data, vol.id).get(group.id) ?? 0;
                        return (
                            <button
                                key={vol.id}
                                type="button"
                                className="line w-full text-left"
                                onClick={() => open(vol.id)}
                            >
                                <span className="flex-1">
                                    <strong>{vol.name}</strong>
                                    <small>Group grant · {accessLabel(rights)}</small>
                                    {(!vol.enabled || !vol.available) && (
                                        <small>Effective access · {access(vol, rights)}</small>
                                    )}
                                    {!!vol.enabled && vol.available && !!(rights & shareRight) && (
                                        <small>{delegation(rights, true)}</small>
                                    )}
                                </span>
                                <ChevronRight />
                            </button>
                        );
                    })}
                </section>
            ) : (
                <section className="impact">
                    <h2>Volume access</h2>
                    <p>
                        Create the group, then grant access under Volumes. New groups start without
                        permissions.
                    </p>
                </section>
            )}
        </>
    );
}

export function Admin({ tab, refresh, go }: Props & { tab: Section; go: Workspace['go'] }) {
    const [snapshot, set] = useState<Data>(),
        [id, setId] = useState<string | undefined>(() => history.state?.entity);
    const data = useMemo(() => snapshot && indexAccess(snapshot), [snapshot]);
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [limit, setLimit] = useState<ReturnType<typeof storageDraft>>();
    const [changes, setChanges] = useState(0);
    const [reset, resetForm] = useState(0);
    const [busy, saving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [root, setRoot] = useState<string>();
    const [acknowledged, acknowledge] = useState(false);
    const { ask, dismiss, dialog } = useConfirmation();
    const [accessOpen, showAccess] = useState(false);
    const [edits, setEdits] = useState<Edits>(new Map());
    const [savingAccess, setSavingAccess] = useState(false);
    const [draftMembers, setDraftMembers] = useState<Set<string>>();
    const [adminDraft, setAdminDraft] = useState<boolean>();
    const [disabledDraft, setDisabledDraft] = useState<boolean>();
    const [canCreate, setCanCreate] = useState(false);
    const [notice, notify] = useState('');
    const [detailsNotice, savedDetails] = useSaveNotice();
    const [accessNotice, savedAccess] = useSaveNotice();
    function discard() {
        setRoot(undefined);
        acknowledge(false);
        dismiss();
        notify('');
        setDraftMembers(undefined);
        setAdminDraft(undefined);
        setDisabledDraft(undefined);
        setCanCreate(false);
        setLimit(undefined);
        setChanges(0);
        resetForm((n) => n + 1);
        setSaveError('');
        savedDetails('');
    }
    function leaveEditor() {
        discard();
        showAccess(false);
        setEdits(new Map());
        savedAccess('');
    }
    function edit(next: string | undefined) {
        if (next === undefined) history.replaceState(null, '');
        else history.pushState({ entity: next }, '');
        leaveEditor();
        setId(next);
    }
    useEffect(() => {
        function sync() {
            leaveEditor();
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
    const originalMembers = useMemo(
        () =>
            new Set(
                (data?.members ?? [])
                    .filter((m) => (tab === 'group' ? m.gid === id : m.uid === id))
                    .map((m) => (tab === 'group' ? m.uid : m.gid)),
            ),
        [data, id, tab],
    );
    const selected = draftMembers ?? originalMembers;
    const additions = [...selected].filter((x) => !originalMembers.has(x));
    const removals = [...originalMembers].filter((x) => !selected.has(x));
    const members = originalMembers.size;
    const count = changes + Number(storageLimit !== initialLimit) + additions.length + removals.length;
    const pending = [...edits].filter(([, draft]) => !draft.saved);
    const accessCount = pending.length;
    const unsaved = useUnsavedChanges(count > 0 || accessCount > 0);
    const page = useRef<HTMLDivElement>(null);
    const previousId = useRef(id);
    useLayoutEffect(() => {
        if (previousId.current !== id && document.activeElement === document.body) page.current?.focus();
        previousId.current = id;
    }, [id]);
    const targetName = u?.username && u.username !== u.name ? u.name + ' (' + u.username + ')' : entity?.name;
    const replacing = !!v && root !== undefined && root !== v.root;
    function switchPanel(show: boolean) {
        showAccess(show);
        page.current?.scrollTo(0, 0);
        page.current?.querySelector('.editor-body')?.scrollTo(0, 0);
    }
    const removal = v ? 'Detach volume' : u ? 'Remove account' : 'Remove group';
    const reconnect = v?.enabled && !v.available;
    function trackChanges(form: HTMLFormElement) {
        setSaveError('');
        savedDetails('');
        dismiss();
        const fields = Array.from(form.querySelectorAll<HTMLInputElement>('input[name]:enabled'));
        setChanges(
            fields.filter((field) =>
                field.type === 'checkbox'
                    ? field.checked !== field.defaultChecked
                    : field.value !== field.defaultValue,
            ).length,
        );
        setCanCreate(
            fields.every(
                (field) =>
                    field.validity.valid &&
                    (!field.required || field.name === 'pass' || !!field.value.trim()) &&
                    (field.name !== 'name' || new TextEncoder().encode(field.value.trim()).length <= 255),
            ),
        );
        if (tab === 'user')
            setAdminDraft(!!u?.oidc ? !!u.admin : !!form.querySelector('[name=admin]:checked'));
        setDisabledDraft(!!form.querySelector('[name=disabled]:checked'));
    }
    async function post(kind: string, body: object) {
        saving(true);
        setSaveError('');
        try {
            await api('/admin/' + kind, body);
            await load();
            refresh();
            if (v && accessCount) {
                discard();
                savedDetails('Volume details saved. Access changes are still pending.');
            } else edit(undefined);
        } catch (e) {
            setSaveError(message(e));
        } finally {
            saving(false);
        }
    }
    async function applyPermissions(e: FormEvent) {
        e.preventDefault();
        if (!v || savingAccess || !accessCount) return;
        setSavingAccess(true);
        savedAccess('');
        // Send a fixed snapshot. Toggles made while this save is running stay
        // editable and are measured against the acknowledged masks below.
        const confirmed = new Map<string, number>();
        const errors = new Map<string, string>();
        const conflicts = new Set<string>();
        for (const [principal, { rights, expected }] of pending) {
            try {
                const result = await api<{ id: string; principal: string; rights: number }>('/admin/grant', {
                    id: v.id,
                    principal,
                    rights,
                    expectedRights: expected,
                });
                if (result.id !== v.id || result.principal !== principal || result.rights !== rights)
                    throw new Error('Could not verify the saved permissions. Retry this change.');
                confirmed.set(principal, result.rights);
            } catch (err) {
                if (err instanceof ApiError && err.status === 409) conflicts.add(principal);
                errors.set(principal, message(err));
            }
        }
        // Reload conflicting masks only. A draft name or directory must never
        // be replaced by an unrelated access refresh.
        const updated = new Map(confirmed);
        if (conflicts.size) {
            try {
                const latest = await api<Data>('/admin');
                const grants = grantsFor(indexAccess(latest), v.id);
                for (const id of conflicts) updated.set(id, grants.get(id) ?? 0);
            } catch {
                for (const id of conflicts)
                    errors.set(id, 'Could not refresh access. Retry to check the latest permissions.');
            }
        }
        set(
            (current) =>
                current && {
                    ...current,
                    grants: [
                        ...current.grants.filter((x) => x.vid !== v.id || !updated.has(x.principal)),
                        ...Array.from(updated, ([principal, rights]) => ({ vid: v.id, principal, rights })),
                    ],
                },
        );
        setEdits((current) => {
            const next = new Map(current);
            for (const [key, row] of current) {
                const saved = confirmed.get(key);
                if (saved !== undefined)
                    next.set(key, { rights: row.rights, expected: saved, saved: row.rights === saved });
                else if (errors.has(key))
                    next.set(key, {
                        ...row,
                        expected: updated.get(key) ?? row.expected,
                        error: errors.get(key),
                    });
                else if (!row.saved && row.expected === row.rights) next.delete(key);
            }
            return next;
        });
        if (!errors.size)
            savedAccess(confirmed.size + (confirmed.size === 1 ? ' grant saved' : ' grants saved'));
        setSavingAccess(false);
        if (confirmed.size) refresh();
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
        if (busy || savingAccess || (!count && !reconnect) || accessOpen || (replacing && !!accessCount))
            return;
        if (Number.isNaN(storageLimit)) return setSaveError('Enter a valid storage limit.');
        const f = new FormData(e.currentTarget);
        const changed = v && f.get('root') !== v.root;
        if (changed && (!acknowledged || f.get('root') !== root)) return;
        const save = () =>
            post(tab, {
                confirm: !!changed,
                id,
                name: f.get('name') || entity?.name,
                admin: u?.oidc ? !!u.admin : f.has('admin'),
                disabled: f.has('disabled'),
                password: f.get('pass') || '',
                groups:
                    tab === 'user'
                        ? data?.groups.filter((x) => !x.source && selected.has(x.id)).map((x) => x.id)
                        : undefined,
                addMembers: tab === 'group' ? additions : undefined,
                removeMembers: tab === 'group' ? removals : undefined,
                quota: tab === 'volume' ? storageLimit : 0,
                storageLimit: tab === 'volume' ? undefined : storageLimit,
                root: f.get('root') || '',
            });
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
                <div className={'admin-content' + (tab === 'setting' ? '' : ' directory-admin')}>
                    <div className={id !== undefined ? 'editor-head' : undefined}>
                        <div className="admin-heading">
                            {id !== undefined ? (
                                <Button
                                    tone="quiet"
                                    className="admin-back"
                                    disabled={busy || savingAccess}
                                    aria-label={'Back to ' + label.toLowerCase()}
                                    onClick={() => {
                                        if (confirmDiscard()) edit(undefined);
                                    }}
                                >
                                    <ArrowLeft />
                                    <span>{label}</span>
                                </Button>
                            ) : (
                                <div className="admin-icon">
                                    <SectionIcon />
                                </div>
                            )}
                            <h1 title={entity?.name}>
                                {id === undefined ? label : entity?.name || 'New ' + tab}
                            </h1>
                            {tab !== 'setting' && id === undefined && data && (
                                <Button className="ml-auto" onClick={() => edit('')}>
                                    <Plus />
                                    Add {tab}
                                </Button>
                            )}
                            {id === '' && (
                                <Button
                                    className="ml-auto"
                                    form="settings-form"
                                    type="submit"
                                    disabled={busy || !canCreate || Number.isNaN(storageLimit)}
                                >
                                    {busy ? 'Creating…' : 'Create ' + tab}
                                </Button>
                            )}
                        </div>
                        {v && (
                            <div className="editor-switch" role="group" aria-label="Edit volume">
                                <button
                                    type="button"
                                    disabled={busy || savingAccess}
                                    aria-label="Details"
                                    aria-pressed={!accessOpen}
                                    onClick={() => switchPanel(false)}
                                >
                                    Details{count > 0 && <span aria-label="unsaved changes"> · {count}</span>}
                                </button>
                                <button
                                    type="button"
                                    disabled={busy || savingAccess}
                                    aria-label="Access"
                                    aria-pressed={accessOpen}
                                    onClick={() => switchPanel(true)}
                                >
                                    Access
                                    {accessCount > 0 && (
                                        <span aria-label="unsaved changes"> · {accessCount}</span>
                                    )}
                                </button>
                            </div>
                        )}
                    </div>
                    {loadError && <LoadError retry={load}>{loadError}</LoadError>}
                    {tab === 'setting' ? (
                        <ServerSettings refresh={refresh} footer={footer} />
                    ) : !data || !entries ? (
                        !loadError && <p role="status">Loading {label.toLowerCase()}…</p>
                    ) : id === undefined ? (
                        <Directory entries={entries} tab={tab} edit={edit} />
                    ) : (
                        <div className="editor-body">
                            {v && accessOpen && (
                                <form id="settings-form" onSubmit={applyPermissions}>
                                    <Permissions
                                        data={data}
                                        volume={v}
                                        drafts={edits}
                                        update={setEdits}
                                        saving={savingAccess}
                                    />
                                </form>
                            )}
                            <div hidden={accessOpen}>
                                <form
                                    id={accessOpen ? 'volume-details-form' : 'settings-form'}
                                    {...unsaved}
                                    onSubmit={submit}
                                    key={reset}
                                    onChange={(e) => trackChanges(e.currentTarget)}
                                    className="entity-editor"
                                >
                                    <fieldset className="stack" disabled={busy}>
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
                                                        <PasswordInput
                                                            aria-label={
                                                                u ? 'New password (optional)' : 'Password'
                                                            }
                                                            name="pass"
                                                            autoComplete="new-password"
                                                            required={!u}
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
                                                        Use a directory accessible to the server.
                                                        {v &&
                                                            ' Changing this path resets permissions, file IDs and upload history.'}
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
                                                    Replacing this volume removes its permissions, file IDs
                                                    and upload history. Existing files stay on disk. Only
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
                                                {!!accessCount && (
                                                    <p role="alert">
                                                        Save or discard the Access draft before replacing this
                                                        volume.
                                                    </p>
                                                )}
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
                                                    <Button
                                                        type="submit"
                                                        tone="danger"
                                                        disabled={!acknowledged || !!accessCount}
                                                    >
                                                        Replace volume
                                                    </Button>
                                                </div>
                                            </section>
                                        )}
                                        {tab === 'user' && data.groups.length > 0 && (
                                            <Memberships
                                                items={data.groups}
                                                selected={selected}
                                                change={setDraftMembers}
                                                readonly={false}
                                            />
                                        )}
                                        {tab === 'group' && (
                                            <Memberships
                                                items={
                                                    g?.source
                                                        ? data.users.filter((x) => originalMembers.has(x.id))
                                                        : data.users
                                                }
                                                selected={selected}
                                                change={setDraftMembers}
                                                readonly={!!g?.source}
                                                open={(key) => {
                                                    if (confirmDiscard()) go('user', key);
                                                }}
                                            />
                                        )}
                                        {reconnect && !count ? (
                                            <Button type="submit">Reconnect</Button>
                                        ) : null}
                                        {id === '' && saveError && <p role="alert">{saveError}</p>}
                                    </fieldset>
                                    <div className="entity-impact">
                                        {tab === 'user' && (
                                            <section className="impact">
                                                <h2>Effective access</h2>
                                                <Impact
                                                    data={data}
                                                    user={u}
                                                    groups={data.groups.filter((x) => selected.has(x.id))}
                                                    limit={storageLimit}
                                                    admin={adminDraft ?? !!u?.admin}
                                                    disabled={disabledDraft ?? !!u?.disabled}
                                                />
                                            </section>
                                        )}
                                        {tab === 'group' && (
                                            <GroupImpact
                                                data={data}
                                                group={g}
                                                selected={selected}
                                                additions={additions}
                                                removals={removals}
                                                limit={storageLimit}
                                                open={(key) => {
                                                    if (confirmDiscard()) go('volume', key);
                                                }}
                                            />
                                        )}
                                        {tab === 'volume' && !replacing && (
                                            <section className="impact">
                                                <h2>{v ? 'Volume access' : 'Initial access'}</h2>
                                                {v ? (
                                                    <>
                                                        <p>
                                                            {(disabledDraft ?? !v.enabled)
                                                                ? 'Disabled volumes keep their permissions. No one can access this volume while disabled.'
                                                                : !v.available
                                                                  ? 'The directory is unavailable. Check its path and permissions, then reconnect.'
                                                                  : 'Administrators have full access. Other users receive their direct and group permissions.'}
                                                        </p>
                                                        <Button
                                                            tone="secondary"
                                                            onClick={() => switchPanel(true)}
                                                        >
                                                            Review access
                                                        </Button>
                                                    </>
                                                ) : (
                                                    <p>
                                                        Only administrators can access a new volume. After
                                                        creating it, open Access to grant permissions to users
                                                        and groups.
                                                    </p>
                                                )}
                                                <p className="muted">
                                                    The volume quota applies to all files on this drive,
                                                    alongside each user’s storage limit.
                                                </p>
                                            </section>
                                        )}
                                    </div>
                                </form>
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
                                                            <b>{targetName}</b> will be signed out on every
                                                            device and will need to sign in again.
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
                                            disabled={busy || accessCount > 0}
                                            tone="secondary"
                                            className="destructive"
                                            onClick={reviewRemoval}
                                        >
                                            {removal}
                                        </Button>
                                        {!!accessCount && (
                                            <p className="muted">
                                                Save or discard the Access draft before detaching this volume.
                                            </p>
                                        )}
                                    </section>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {dialog}
            <div className="admin-save" ref={setFooter} />
            {tab !== 'setting' && id !== '' && (
                <SaveBar
                    key={accessOpen ? 'access' : 'details'}
                    target={footer}
                    count={accessOpen ? accessCount : replacing ? 0 : count}
                    scope={tab === 'volume' ? (accessOpen ? 'Volume access' : 'Volume details') : undefined}
                    notice={accessOpen ? (accessCount ? '' : accessNotice) : detailsNotice}
                    busy={accessOpen ? savingAccess : busy}
                    discard={
                        accessOpen
                            ? () => {
                                  setEdits(new Map());
                                  savedAccess('');
                              }
                            : discard
                    }
                    error={
                        accessOpen
                            ? pending.some(([, x]) => x.error)
                                ? 'Some changes failed. Review the marked permissions and retry.'
                                : ''
                            : replacing
                              ? ''
                              : saveError
                    }
                />
            )}
        </>
    );
}
