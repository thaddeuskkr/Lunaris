import { EmailSettings } from './EmailSettings';
import { FieldReveal } from './Reveal';
import { fadeIn, play, useChangeMotion, useTabIndicator } from './motion';
import { Overview } from './Overview';
import { AuditLog } from './AuditLog';
import { RecentUploads } from './Activity';
import { DriveRules, pathProblem, useDriveRules, type FolderRule } from './DriveRules';
import { SharedDriveLinks } from './Links';
import { PrivateLocation, StorageLimit, storageBytes, storageDraft } from './Storage';
import { SaveBar, useSaveNotice } from './SaveBar';
import './admin.css';
import { Button, LoadError, PasswordInput, Select } from './controls';
import { useConfirmation } from './Confirmation';
import { useEffect, useMemo, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, Plus, LogOut, Trash2, HardDrive, Shield } from 'lucide-react';
import { api, ApiError, bytes, message, type BrowseDefaults, type PasswordPolicy } from './api';
import {
    confirmDiscard,
    isServerSection,
    useUnsavedChanges,
    sections,
    type Section,
    type Workspace,
} from './navigation';
import { ServerSettings } from './Settings';
import { Avatar } from './ui';

type Props = { refresh: () => void; defaults: BrowseDefaults; passwordPolicy: PasswordPolicy };
type User = {
    id: string;
    name: string;
    username: string;
    email?: string;
    picture?: string;
    admin: number;
    disabled: number;
    oidc: number;
    storageLimit: number | null;
    effectiveLimit: number;
    personalBase: string;
    hasHome: number;
    personalOverride: number;
    uploadLimit: number;
    downloadLimit: number;
};
type Group = { id: string; name: string; source: string; storageLimit: number | null };
type Vol = {
    id: string;
    name: string;
    root: string;
    quota: number;
    enabled: number;
    available: boolean;
    folderRules?: FolderRule[] | null;
    hideHidden?: boolean;
};
type Data = {
    defaultStorageLimit: number;
    personalBase: string;
    storageBase: string;
    users: User[];
    groups: Group[];
    volumes: Vol[];
    members: { uid: string; gid: string }[];
    grants: { vid: string; principal: string; rights: number }[];
};
const rightsLabels = ['List', 'Read', 'Write', 'Delete', 'Share', 'Move'];
const listAndRead = 1 | 2,
    writeRight = 4,
    deleteRight = 8,
    shareRight = 16,
    moveRight = 32;
const sharingRights = listAndRead | shareRight;
const allRights = sharingRights | writeRight | deleteRight | moveRight;
const accessLabel = (mask: number) => rightsLabels.filter((_, i) => mask & (1 << i)).join(', ') || 'None';

type Entity = User | Group | Vol;
const displayName = (x: Entity) =>
    'username' in x && x.username && x.username !== x.name ? x.name + ' (' + x.username + ')' : x.name;
const groupOrigin = (g: Group) => (g.source ? 'OIDC group · ' + g.source : 'Local group');
const limitLabel = (n: number) => (Number.isNaN(n) ? 'Invalid amount' : n ? bytes(n, 2) : 'Unlimited');

function refreshResults(list: HTMLDivElement | null) {
    if (list) void play(list, { opacity: ['0.58', '1'] }, 0.16);
}

function useFilter(label: string, filters: string[], initial?: Entity) {
    const [query, search] = useState(initial ? displayName(initial) : '');
    const [principal, setPrincipal] = useState(initial?.id);
    const [filter, choose] = useState('');
    const term = query.trim().toLowerCase();
    const matches = (x: Entity) =>
        principal
            ? x.id === principal
            : [displayName(x), 'root' in x ? x.root : 'source' in x ? x.source : ''].some((s) =>
                  s.toLowerCase().includes(term),
              );
    const controls = (
        <div className="admin-filter">
            <input
                type="search"
                aria-label={'Search ' + label}
                placeholder={'Search ' + label}
                value={query}
                onChange={(e) => {
                    setPrincipal(undefined);
                    search(e.target.value);
                }}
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
        results: useChangeMotion<HTMLDivElement>(JSON.stringify([filter, term, principal]), refreshResults),
        showChanges: () => {
            setPrincipal(undefined);
            search('');
            choose('Changed');
        },
    };
}

function Directory({ entries, tab, edit }: { entries: Entity[]; tab: Section; edit: (id: string) => void }) {
    const { label, icon: SectionIcon } = sections[tab];
    const { filter, matches, controls, results } = useFilter(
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
            <div ref={results} className="admin-list">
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
    if (!(mask & writeRight)) mask &= ~moveRight;
    return (mask & listAndRead) === listAndRead ? mask : mask & ~shareRight;
}

function moveRequirement(mask: number, group = false) {
    if (!(mask & moveRight) || mask & writeRight) return '';
    return group
        ? 'Members also need Write from another grant to move or rename items.'
        : 'Move and rename also require Write.';
}

function delegation(mask: number, group = false) {
    if (!(mask & shareRight)) return '';
    if (!(usableRights(mask) & shareRight)) {
        const missing = listAndRead & ~mask;
        const needed = missing === listAndRead ? 'List and Read' : accessLabel(missing);
        return group
            ? 'Members also need ' + needed + ' from other grants to share.'
            : 'Sharing is unavailable without ' + needed + '.';
    }
    const actions = ['browse, preview and download files'];
    if (mask & writeRight) actions.push('upload to folders');
    if (mask & deleteRight) actions.push('delete individual files');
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

function applicable(rules: FolderRule[] | null | undefined, id: string | undefined, groups: Group[]) {
    if (!rules?.length) return [];
    const members = new Set(groups.map((group) => group.id));
    return rules.filter((rule) => rule.Principal === id || members.has(rule.Principal));
}

type RuleResult = { path: string; rights: number; sources: number[] };

function Restrictions({
    rules,
    hidden,
    rights,
    groups,
    subject,
    isGroup,
    draft = false,
    edit,
}: {
    rules: FolderRule[];
    hidden?: boolean;
    rights: number;
    groups: Group[];
    subject: string;
    isGroup?: boolean;
    draft?: boolean;
    edit?: (rule: FolderRule) => void;
}) {
    const [open, expand] = useState(false);
    const [preview, setPreview] = useState<{ request: string; rows?: RuleResult[]; error?: string }>();
    const [attempt, retry] = useState(0);
    // Resolve only expanded rows, including pending grant and membership changes.
    const incomplete = open && draft ? rules.find((rule) => pathProblem(rule.Path)) : undefined;
    const request =
        open && !incomplete && rules.length
            ? JSON.stringify({ rights, hideHidden: hidden, folders: rules })
            : '';
    useEffect(() => {
        if (!request) return;
        const controller = new AbortController();
        api<RuleResult[]>('/rules/preview', JSON.parse(request), 'POST', controller.signal)
            .then((rows) => {
                if (!controller.signal.aborted) setPreview({ request, rows });
            })
            .catch((e) => {
                if (!controller.signal.aborted) setPreview({ request, error: message(e) });
            });
        return () => controller.abort();
    }, [request, attempt]);
    const result = preview?.request === request ? preview : undefined;
    const count = rules.length + Number(!!hidden);
    if (!count) return null;
    return (
        <details className="access-restrictions" onToggle={(e) => expand(e.currentTarget.open)}>
            <summary>
                {draft ? 'Unsaved' : 'Saved'} · {count} folder {count === 1 ? 'restriction' : 'restrictions'}
            </summary>
            {hidden && <small>Dotfiles and dot folders are hidden.</small>}
            {incomplete && (
                <div className="rule-outcome">
                    <small>Finish the folder path to preview access. {pathProblem(incomplete.Path)}</small>
                    {edit && (
                        <button type="button" onClick={() => edit(incomplete)}>
                            Edit folder rule
                        </button>
                    )}
                </div>
            )}
            {request && !result && <small role="status">Checking folder access…</small>}
            {result?.error && (
                <LoadError
                    retry={() => {
                        setPreview(undefined);
                        retry(attempt + 1);
                    }}
                >
                    {result.error}
                </LoadError>
            )}
            {result?.rows?.map((row) => (
                <div className="rule-outcome" key={row.path}>
                    <strong>
                        <bdi>{row.path}</bdi>
                    </strong>
                    <div>
                        {isGroup ? 'Group grant' : 'Effective access'} ·{' '}
                        {accessLabel(isGroup ? row.rights : usableRights(row.rights))}
                    </div>
                    {row.sources.map((i) => {
                        const rule = rules[i];
                        const group = groups.find((g) => g.id === rule.Principal);
                        return (
                            <div key={i}>
                                <small>
                                    {group || isGroup ? 'Group' : 'User'} ·{' '}
                                    <bdi>{group?.name ?? subject}</bdi>
                                    {rule.Path !== row.path && (
                                        <>
                                            {' '}
                                            · <bdi>{rule.Path}</bdi>
                                        </>
                                    )}{' '}
                                    · {rule.Rights ? 'Limited to ' + accessLabel(rule.Rights) : 'No access'}
                                </small>
                                {edit && (
                                    <button
                                        type="button"
                                        className="text-link"
                                        aria-label={
                                            'Edit folder rule for ' +
                                            (group?.name ?? subject) +
                                            ' at ' +
                                            rule.Path
                                        }
                                        onClick={() => edit(rule)}
                                    >
                                        Edit folder rule
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            ))}
        </details>
    );
}

function Impact({
    data,
    user,
    groups,
    limit,
    admin,
    disabled,
    changesOnly,
    open,
}: {
    data: ReturnType<typeof indexAccess>;
    user?: User;
    groups: Group[];
    limit: number | null;
    admin: boolean;
    disabled: boolean;
    changesOnly?: boolean;
    open?: (volume: string) => void;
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
        const restrictions = applicable(vol.folderRules, user?.id, groups);
        const changed =
            before &&
            (before !== result ||
                (!admin &&
                    JSON.stringify(restrictions) !==
                        JSON.stringify(applicable(vol.folderRules, user?.id, oldGroups))));
        if (changesOnly && !changed) return null;
        const direct = user && grants.get(user.id);
        const active = !admin && vol.enabled && vol.available && !disabled ? after : 0;
        const moveHint = moveRequirement(active);
        return (
            <div key={vol.id} className="impact-row">
                {open && user ? (
                    <button
                        className="access-link"
                        type="button"
                        aria-label={'Open access for ' + displayName(user) + ' on ' + vol.name}
                        onClick={() => open(vol.id)}
                    >
                        <strong>{vol.name}</strong>
                        <ChevronRight />
                    </button>
                ) : (
                    <strong>{vol.name}</strong>
                )}
                {changed && <small>Now · {before}</small>}
                <div>
                    {changed && 'After saving · '}
                    {result}
                </div>
                {!admin && !!direct && <small>Direct · {accessLabel(direct)}</small>}
                {!admin && <GrantSources grants={grants} groups={groups} />}
                {moveHint && <small>{moveHint}</small>}
                {!!(active & shareRight) && <small>{delegation(active)}</small>}
                {!admin && (
                    <Restrictions
                        rules={restrictions}
                        hidden={vol.hideHidden}
                        rights={active}
                        groups={groups}
                        subject={user ? displayName(user) : 'New user'}
                        draft={!!changed}
                    />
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
    const { controls, matches, filter, results } = useFilter(open ? 'users' : 'groups', [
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
    const canBulkEdit = !!open && !readonly && filtered.length > 1;
    const selectedCount = canBulkEdit
        ? filtered.reduce((count, x) => count + Number(selected.has(x.id)), 0)
        : 0;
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
            {canBulkEdit && (
                <div className="flex gap-1 flex-wrap">
                    <Button
                        compact
                        tone="quiet"
                        disabled={selectedCount === filtered.length}
                        onClick={() => update(filtered, true)}
                    >
                        Add shown ({filtered.length - selectedCount})
                    </Button>
                    <Button
                        compact
                        tone="quiet"
                        disabled={!selectedCount}
                        onClick={() => update(filtered, false)}
                    >
                        Remove shown ({selectedCount})
                    </Button>
                </div>
            )}
            {!filtered.length && <p className="muted">{items.length ? 'No matches.' : 'No members yet.'}</p>}
            <div ref={results} className="membership-list">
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
    rules,
    editRule,
    volume,
    drafts,
    update,
    saving,
}: {
    data: ReturnType<typeof indexAccess>;
    volume: Vol;
    rules: ReturnType<typeof useDriveRules>;
    editRule?: (rule: FolderRule) => void;
    drafts: Edits;
    update: React.Dispatch<React.SetStateAction<Edits>>;
    saving: boolean;
}) {
    const principal = history.state?.principal;
    const initialPerson =
        principal &&
        (data.users.find((x) => x.id === principal) ?? data.groups.find((x) => x.id === principal));
    const { controls, matches, filter, term, showChanges, results } = useFilter(
        'permissions',
        ['Changed', 'Groups', 'Users', 'With access', 'Without access', ...rightsLabels],
        initialPerson,
    );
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
    const editedGrant = useRef<HTMLInputElement | null>(null);
    useLayoutEffect(() => {
        const input = editedGrant.current;
        editedGrant.current = null;
        if (!input?.isConnected) return;
        const hint = input.getAttribute('aria-describedby');
        const result =
            (hint && document.getElementById(hint)) ||
            input.closest('.permission')?.querySelector('.grant-result');
        if (!result) return;
        const available = input.closest('.editor-body')?.clientHeight ?? 0;
        if (result.getBoundingClientRect().bottom - input.getBoundingClientRect().top + 20 <= available)
            result.scrollIntoView({ block: 'nearest' });
    }, [drafts]);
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
    const rightIndex = rightsLabels.indexOf(filter);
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
            (rightIndex >= 0 && !((hadAccess | hasAccess) & (1 << rightIndex)))
        )
            return null;
        const origin = group ? groupOrigin(x) : x.oidc ? 'OIDC user' : 'Local user';
        const shareHint = active & shareRight ? 'share-hint-' + x.id : undefined;
        const moveHint = moveRequirement(active, group);
        const saved = applicable(rules.saved ? rules.saved.Folders : volume.folderRules, x.id, sources);
        const hideHidden = rules.saved?.HideHidden ?? volume.hideHidden;
        const draft = rules.draft ? applicable(rules.draft.Folders, x.id, sources) : undefined;
        const context = { groups: sources, subject: displayName(x), isGroup: group };
        const changes =
            draft &&
            ((initial !== active && (saved.length || hideHidden)) ||
                (!!rules.count && JSON.stringify(saved) !== JSON.stringify(draft)) ||
                !!hideHidden !== rules.draft?.HideHidden);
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
                        <fieldset>
                            <legend className="muted text-sm">
                                {group ? 'Group permissions' : 'Direct permissions'}
                            </legend>
                            <div className="grant-options">
                                {rightsLabels.map((k, i) => (
                                    <label key={k}>
                                        <input
                                            type="checkbox"
                                            checked={!!(mask & (1 << i))}
                                            aria-describedby={
                                                k === 'Share'
                                                    ? shareHint
                                                    : k === 'Move' && moveHint
                                                      ? 'move-hint-' + x.id
                                                      : undefined
                                            }
                                            onChange={(e) => {
                                                editedGrant.current = e.currentTarget;
                                                toggle(x.id, 1 << i);
                                            }}
                                        />
                                        {k}
                                    </label>
                                ))}
                            </div>
                        </fieldset>
                    )}
                    {group ? (
                        <>
                            <div
                                className={edit ? 'grant-result grant-state' : 'grant-result'}
                                role={edit ? 'status' : undefined}
                            >
                                {edit?.saved ? 'Saved group grant' : 'Group grant'} ·{' '}
                                {pending && accessLabel(before) + ' → '}
                                {accessLabel(mask)}
                            </div>
                            {!enabled && <small>Drive-level access · {after}</small>}
                        </>
                    ) : (
                        <div className="grant-result">
                            Drive-level access · {current !== after && current + ' → '}
                            {after}
                        </div>
                    )}
                    {moveHint && <small id={'move-hint-' + x.id}>{moveHint}</small>}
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
                    {!admin && (
                        <Restrictions
                            {...context}
                            rights={initial}
                            rules={changes || !draft ? saved : draft}
                            hidden={hideHidden}
                            edit={changes ? undefined : editRule}
                        />
                    )}
                    {!admin &&
                        changes &&
                        (draft.length || rules.draft?.HideHidden ? (
                            <Restrictions
                                {...context}
                                draft
                                rights={active}
                                rules={draft}
                                hidden={rules.draft?.HideHidden}
                                edit={editRule}
                            />
                        ) : (
                            <small>Unsaved · Folder restrictions will be removed.</small>
                        ))}
                    {impact && !!active && (
                        <small className={impact.remove ? 'destructive' : ''}>
                            Across all grants, {impact.share} non-admin{' '}
                            {impact.share === 1 ? 'member can' : 'members can'} share with accounts or create
                            public links. {impact.upload} can allow uploads and {impact.remove} can allow file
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
                User and group grants combine. Move needs Write. Share needs List and Read and allows both
                direct sharing and public links. With Write or Delete, a link owner can also let guests upload
                or delete files.
            </p>
            {controls}
            {(term || (filter && filter !== 'Changed')) && [...drafts.values()].some((d) => !d.saved) && (
                <Button compact tone="quiet" onClick={showChanges}>
                    Review all changes
                </Button>
            )}
            <div ref={results}>
                {!rows.some(Boolean) && (
                    <p className="muted py-4" role="status">
                        No matching users or groups.
                    </p>
                )}
                {rows}
            </div>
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
                        const active = vol.enabled && vol.available ? rights : 0;
                        const moveHint = moveRequirement(active, true);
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
                                        <small>Drive-level access · {access(vol, rights)}</small>
                                    )}
                                    {moveHint && <small>{moveHint}</small>}
                                    {!!(active & shareRight) && <small>{delegation(active, true)}</small>}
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

function MovePrivateFiles({
    from,
    to,
    name,
    count,
}: {
    from: string;
    to: string;
    name?: string;
    count?: number;
}) {
    return (
        <>
            {name ? (
                <>
                    Move private files for <b>{name}</b>?
                </>
            ) : (
                <>
                    Move{' '}
                    <b>
                        {count} {count === 1 ? 'private drive' : 'private drives'}
                    </b>{' '}
                    using the default? Accounts with a custom location stay in place.
                </>
            )}
            <dl className="private-move">
                <dt>From</dt>
                <dd>{from}</dd>
                <dt>To</dt>
                <dd>{to}</dd>
            </dl>
            {name || count === 1 ? 'The drive will be unavailable' : 'These drives will be unavailable'}{' '}
            during the move. Allow space for a full copy. Lunaris verifies the files before saving changes.
            <p className="mt-2">
                Track progress in <b>Overview → Jobs</b>. You can close the browser once the move starts.
            </p>{' '}
        </>
    );
}

export function Admin(props: Props & { tab: Section; workspace: Workspace }) {
    if (props.tab === 'email') return <EmailSettings />;
    if (props.tab === 'overview') return <Overview workspace={props.workspace} />;
    return props.tab === 'audit' ? <AuditLog /> : <AdminSettings {...props} tab={props.tab} />;
}
function AdminSettings({
    passwordPolicy,
    tab,
    refresh,
    workspace,
    defaults,
}: Props & { tab: Exclude<Section, 'audit' | 'overview' | 'email'>; workspace: Workspace }) {
    const { go } = workspace;
    const server = isServerSection(tab);
    const [snapshot, set] = useState<Data>(),
        [id, setId] = useState<string | undefined>(() => (server ? undefined : history.state?.entity));
    const data = useMemo(() => snapshot && indexAccess(snapshot), [snapshot]);
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [limit, setLimit] = useState<ReturnType<typeof storageDraft>>();
    const [changes, setChanges] = useState(0);
    const [reset, resetForm] = useState(0);
    const [busy, saving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [root, setRoot] = useState<string>();
    const [privateDraft, setPrivateDraft] = useState<string>();
    function changeLocation(next: string) {
        setPrivateDraft(next);
        setSaveError('');
        savedDetails('');
    }
    const [acknowledged, acknowledge] = useState(false);
    const { ask, dismiss, dialog } = useConfirmation();
    const [accessOpen, showAccess] = useState(() => tab === 'volume' && !!history.state?.principal);
    const indicator = useTabIndicator(accessOpen);
    const content = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        fadeIn(content.current);
    }, [tab, id, !!data]);
    const editor = useChangeMotion<HTMLDivElement>(accessOpen);
    const [edits, setEdits] = useState<Edits>(new Map());
    const [savingAccess, setSavingAccess] = useState(false);
    const [draftMembers, setDraftMembers] = useState<Set<string>>();
    const [adminDraft, setAdminDraft] = useState<boolean>();
    const [disabledDraft, setDisabledDraft] = useState<boolean>();
    const [canCreate, setCanCreate] = useState(false);
    const [notice, notify] = useState('');
    const [detailsNotice, savedDetails] = useSaveNotice();
    const [accessNotice, savedAccess] = useSaveNotice();
    const rules = useDriveRules(
        tab !== 'volume'
            ? undefined
            : id === undefined
              ? 'private-defaults'
              : snapshot?.volumes.some((v) => v.id === id && v.enabled && v.available)
                ? id
                : undefined,
        () => {
            setSaveError('');
            savedDetails('');
        },
    );
    function discard() {
        rules.discard();
        setRoot(undefined);
        setPrivateDraft(undefined);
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
            showAccess(tab === 'volume' && !!history.state?.principal);
            setId(server ? undefined : history.state?.entity);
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
        if (!server) load();
    }, [tab]);
    const entries = server ? [] : data?.[tab === 'user' ? 'users' : tab === 'group' ? 'groups' : 'volumes'];
    const entity = entries?.find((x) => x.id === id);
    const u = tab === 'user' ? (entity as User) : undefined,
        v = tab === 'volume' ? (entity as Vol) : undefined,
        g = tab === 'group' ? (entity as Group) : undefined;
    useEffect(() => {
        if (!server && entries && id && !entity) edit(undefined);
    }, [entries, id, entity]);
    const initialPath =
        tab === 'volume' && id === undefined
            ? (data?.personalBase ?? '')
            : u?.personalOverride
              ? u.personalBase
              : '';
    const privatePath = privateDraft ?? initialPath;
    const locationChanged = privatePath !== initialPath;
    const moving = !!u?.hasHome && locationChanged && (privatePath || data?.personalBase) !== u.personalBase;
    const initialLimit = tab === 'volume' ? (v?.quota ?? 0) : (u?.storageLimit ?? g?.storageLimit ?? null);
    const storageLimit = limit ? storageBytes(limit) : initialLimit;
    const originalMembers = useMemo(() => {
        const members = new Set<string>();
        for (const { gid, uid } of data?.members ?? []) {
            if (tab === 'group' ? gid === id : uid === id) members.add(tab === 'group' ? uid : gid);
        }
        return members;
    }, [data, id, tab]);
    const selected = draftMembers ?? originalMembers;
    const { additions, removals, proposedGroups } = useMemo(
        () => ({
            additions: [...selected].filter((x) => !originalMembers.has(x)),
            removals: [...originalMembers].filter((x) => !selected.has(x)),
            proposedGroups: data?.groups.filter((x) => selected.has(x.id)) ?? [],
        }),
        [selected, originalMembers, data],
    );
    // A second group or a direct grant can keep access after a membership is removed.
    const lost =
        data && u && removals.length && !u.admin && !u.disabled && !adminDraft && !disabledDraft
            ? data.volumes
                  .filter((vol) => {
                      if (!vol.enabled || !vol.available) return false;
                      const grants = grantsFor(data, vol.id);
                      return (
                          usableRights(combined(grants, data.byUser.get(u.id) ?? [], u.id)) &&
                          !usableRights(combined(grants, proposedGroups, u.id))
                      );
                  })
                  .map((vol) => vol.name)
            : [];
    const members = originalMembers.size;
    const count =
        rules.count +
        changes +
        Number(locationChanged) +
        Number(storageLimit !== initialLimit) +
        additions.length +
        removals.length;
    const pending = [...edits].filter(([, draft]) => !draft.saved);
    const accessCount = pending.length;
    const unsaved = useUnsavedChanges(count > 0 || accessCount > 0);
    const page = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        page.current?.scrollTo(0, 0);
    }, [tab]);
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
    function editRule(rule: FolderRule) {
        const index = rules.draft?.Folders?.indexOf(rule) ?? -1;
        if (index < 0) return;
        switchPanel(false);
        requestAnimationFrame(() => {
            const details = page.current?.querySelector<HTMLDetailsElement>('.drive-rules');
            const field = details?.querySelectorAll<HTMLInputElement>('.rule-folder input')[index];
            if (!details || !field) return;
            details.dataset.restoreFocus = '';
            details.open = true;
            field.focus({ preventScroll: true });
            field.scrollIntoView({ block: 'center' });
            delete details.dataset.restoreFocus;
        });
    }
    const removal = v ? 'Detach volume' : u ? 'Remove account' : 'Remove group';
    const reconnect = v?.enabled && !v.available;
    function trackChanges(form: HTMLFormElement) {
        setSaveError('');
        savedDetails('');
        dismiss();
        const fields = Array.from(
            form.querySelectorAll<HTMLInputElement>('input[name]:enabled:not([name=personalBase])'),
        );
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
    function saveDefault(e: FormEvent) {
        e.preventDefault();
        if ((!locationChanged && !rules.count) || busy || !data) return;
        const expectedHomes = data.users.filter((user) => user.hasHome && !user.personalOverride).length;
        const commit = async () => {
            saving(true);
            setSaveError('');
            try {
                if (rules.count) {
                    await rules.save();
                    refresh();
                    savedDetails('Private file defaults saved');
                }
                if (!locationChanged) return;
                const result = await api<{ personalBase: string } | { job: string }>(
                    '/admin/private-storage',
                    {
                        root: privatePath,
                        expectedPersonalBase: data.personalBase,
                        expectedHomes,
                        confirm: expectedHomes > 0,
                    },
                );
                if ('job' in result) {
                    workspace.go('overview', 'jobs');
                    return;
                }
                set((prev) => prev && { ...prev, personalBase: result.personalBase });
                setPrivateDraft(undefined);
                refresh();
                savedDetails('Private storage location saved');
            } catch (e) {
                if (locationChanged && expectedHomes) throw e;
                setSaveError(message(e));
            } finally {
                saving(false);
            }
        };
        if (!locationChanged || !expectedHomes) return void commit();
        ask({
            title: 'Move private files?',
            action: 'Move and save',
            icon: HardDrive,
            children: (
                <>
                    <MovePrivateFiles count={expectedHomes} from={data.personalBase} to={privatePath} />
                    {!!rules.count && <p>Private file defaults will be saved before the move starts.</p>}
                </>
            ),
            confirm: commit,
        });
    }
    function openEntity(next: string) {
        if (!busy && (!count || confirmDiscard())) edit(next);
    }
    async function post(kind: string, body: object) {
        saving(true);
        setSaveError('');
        try {
            if (v && rules.count && count === rules.count && !reconnect) {
                await rules.save();
                refresh();
                savedDetails('Volume details saved');
                return;
            }
            const result = await api<{ job?: string }>('/admin/' + kind, body);
            if (result.job) {
                edit(undefined);
                workspace.go('overview', 'jobs');
                return;
            }
            await load();
            refresh();
            if (v && accessCount) {
                discard();
                if (rules.count) rules.retry();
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
        if (
            busy ||
            savingAccess ||
            (!count && !reconnect) ||
            accessOpen ||
            (replacing && !!(accessCount || rules.count))
        )
            return;
        if (Number.isNaN(storageLimit)) return setSaveError('Enter a valid storage limit.');
        const f = new FormData(e.currentTarget);
        const changed = v && f.get('root') !== v.root;
        if (changed && (!acknowledged || f.get('root') !== root)) return;
        const save = () =>
            post(tab, {
                confirm: !!changed || moving,
                personalBase: locationChanged ? privatePath : undefined,
                expectedDefault: locationChanged && !privatePath ? data?.personalBase : undefined,
                expectedPersonalBase: locationChanged ? u?.personalBase : undefined,
                id,
                name: f.get('name') || entity?.name,
                admin: u?.oidc ? !!u.admin : f.has('admin'),
                disabled: f.has('disabled'),
                password: f.get('pass') || '',
                email: f.get('email') ?? undefined,
                groups:
                    tab === 'user'
                        ? data?.groups.filter((x) => !x.source && selected.has(x.id)).map((x) => x.id)
                        : undefined,
                addMembers: tab === 'group' ? additions : undefined,
                removeMembers: tab === 'group' ? removals : undefined,
                uploadLimit: tab === 'user' ? Number(f.get('uploadLimit')) : undefined,
                downloadLimit: tab === 'user' ? Number(f.get('downloadLimit')) : undefined,
                quota: tab === 'volume' ? storageLimit : 0,
                storageLimit: tab === 'volume' ? undefined : storageLimit,
                root: f.get('root') || '',
                rules: v && rules.count && !changed ? rules.draft : undefined,
            });
        if (changed) {
            ask({
                title: 'Replace volume?',
                action: 'Replace volume',
                icon: HardDrive,
                children: (
                    <>
                        Replace <b>{v.name}</b> at <b>{v.root}</b> with <b>{root}</b>? This clears
                        permissions, drive rules, file IDs and upload history. Files stay on disk.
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
        if (effects.length || moving) {
            ask({
                title: moving
                    ? 'Move private files?'
                    : tab === 'user'
                      ? 'Confirm account changes'
                      : 'Disable volume?',
                action: moving ? 'Move and save' : 'Save changes',
                icon: moving ? HardDrive : Shield,
                children: (
                    <>
                        {moving ? (
                            <>
                                <MovePrivateFiles
                                    from={u!.personalBase}
                                    to={privatePath || data!.personalBase}
                                    name={targetName}
                                />
                            </>
                        ) : (
                            <>
                                Save changes for <b>{targetName || String(f.get('name'))}</b>?{' '}
                            </>
                        )}
                        {effects.join(' ')}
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
                <div ref={content} className={'admin-content' + (server ? '' : ' directory-admin')}>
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
                            {!server && id === undefined && data && (
                                <Button className="ml-auto" disabled={busy} onClick={() => openEntity('')}>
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
                            <div
                                ref={indicator}
                                className="editor-switch"
                                role="group"
                                aria-label="Edit volume"
                            >
                                <button
                                    type="button"
                                    disabled={busy || savingAccess}
                                    aria-description={count > 0 ? count + ' unsaved' : undefined}
                                    aria-pressed={!accessOpen}
                                    onClick={() => switchPanel(false)}
                                >
                                    Details{count > 0 && <span aria-hidden="true"> · {count}</span>}
                                </button>
                                <button
                                    type="button"
                                    disabled={busy || savingAccess}
                                    aria-description={accessCount > 0 ? accessCount + ' unsaved' : undefined}
                                    aria-pressed={accessOpen}
                                    onClick={() => switchPanel(true)}
                                >
                                    Access
                                    {accessCount > 0 && <span aria-hidden="true"> · {accessCount}</span>}
                                </button>
                            </div>
                        )}
                    </div>
                    {loadError && <LoadError retry={load}>{loadError}</LoadError>}
                    {server ? (
                        <ServerSettings
                            section={tab}
                            workspace={workspace}
                            refresh={refresh}
                            footer={footer}
                        />
                    ) : !data || !entries ? (
                        !loadError && (
                            <p className="page-loading" role="status">
                                Loading {label.toLowerCase()}…
                            </p>
                        )
                    ) : id === undefined ? (
                        <>
                            {tab === 'volume' && (
                                <>
                                    <form
                                        id="settings-form"
                                        className="private-default"
                                        {...unsaved}
                                        onSubmit={saveDefault}
                                    >
                                        <h2>Private files</h2>
                                        <fieldset className="mt-3" disabled={busy}>
                                            <PrivateLocation
                                                mode="default"
                                                value={privatePath}
                                                change={changeLocation}
                                                paths={data.volumes.map((v) => v.root)}
                                                boundary={data.storageBase}
                                            />
                                        </fieldset>
                                        <DriveRules defaults={defaults} rules={rules} busy={busy} />
                                    </form>
                                    <h2>Shared volumes</h2>
                                </>
                            )}
                            <Directory entries={entries} tab={tab} edit={openEntity} />
                            {tab === 'volume' && <SharedDriveLinks />}
                        </>
                    ) : (
                        <div className="editor-body" ref={editor}>
                            {v && accessOpen && (
                                <form id="settings-form" onSubmit={applyPermissions}>
                                    <Permissions
                                        data={data}
                                        volume={v}
                                        rules={rules}
                                        editRule={
                                            rules.draft && !replacing && !savingAccess ? editRule : undefined
                                        }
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
                                                            policy={passwordPolicy}
                                                            aria-label={
                                                                u ? 'New password (optional)' : 'Password'
                                                            }
                                                            name="pass"
                                                            autoComplete="new-password"
                                                            required={!u}
                                                        />
                                                    </label>
                                                )}
                                                {!u?.oidc && (
                                                    <label>
                                                        Email for sharing (optional)
                                                        <input
                                                            type="email"
                                                            name="email"
                                                            maxLength={254}
                                                            defaultValue={u?.email}
                                                            autoComplete="off"
                                                            spellCheck={false}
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
                                                <PrivateLocation
                                                    mode="user"
                                                    value={privatePath}
                                                    change={changeLocation}
                                                    paths={[
                                                        data.personalBase,
                                                        ...data.volumes.map((v) => v.root),
                                                    ]}
                                                    fallback={data.personalBase}
                                                />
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
                                                <div>
                                                    <StorageLimit
                                                        label="Volume quota"
                                                        value={limit ?? storageDraft(initialLimit)}
                                                        change={setLimit}
                                                    />
                                                    <small className="mt-2">
                                                        The volume quota applies to all files on this drive,
                                                        alongside each user’s storage limit.
                                                    </small>
                                                </div>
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
                                        <FieldReveal>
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
                                                        Replacing this volume removes its permissions, file
                                                        IDs and upload history. Existing files stay on disk.
                                                        Only administrators will have access to the new
                                                        volume.
                                                    </p>
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={acknowledged}
                                                            onChange={(e) => acknowledge(e.target.checked)}
                                                        />
                                                        I understand the consequences of replacing this
                                                        volume.
                                                    </label>
                                                    {!!accessCount && (
                                                        <p role="alert">
                                                            Save or discard the Access draft before replacing
                                                            this volume.
                                                        </p>
                                                    )}
                                                    {!!rules.count && (
                                                        <p role="alert">
                                                            Cancel this directory change to save or discard
                                                            the drive rules first.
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
                                                            disabled={
                                                                !acknowledged ||
                                                                !!accessCount ||
                                                                !!rules.count
                                                            }
                                                        >
                                                            Replace volume
                                                        </Button>
                                                    </div>
                                                </section>
                                            )}
                                        </FieldReveal>
                                        {tab === 'user' && (
                                            <>
                                                <h2>Bandwidth</h2>
                                                <div className="field-pair">
                                                    {(['uploadLimit', 'downloadLimit'] as const).map(
                                                        (key) => (
                                                            <label key={key}>
                                                                {key === 'uploadLimit'
                                                                    ? 'Upload'
                                                                    : 'Download'}{' '}
                                                                cap (KiB/s)
                                                                <input
                                                                    type="number"
                                                                    name={key}
                                                                    inputMode="numeric"
                                                                    min={32}
                                                                    max={1048576}
                                                                    placeholder="Unlimited"
                                                                    defaultValue={u?.[key] || ''}
                                                                />
                                                            </label>
                                                        ),
                                                    )}
                                                </div>
                                                <small>
                                                    Shared across devices, mounts and public links. Leave
                                                    blank for unlimited speed.
                                                </small>
                                            </>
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
                                                <h2 id="drive-impact" tabIndex={-1}>
                                                    Drive-level access
                                                </h2>
                                                {!(adminDraft ?? !!u?.admin) && (
                                                    <small>
                                                        {u
                                                            ? 'Choose a drive to edit this user’s access.'
                                                            : 'Create the user, then open Volumes, choose a drive and select Access.'}
                                                    </small>
                                                )}
                                                <Impact
                                                    data={data}
                                                    user={u}
                                                    open={
                                                        u
                                                            ? (key) => {
                                                                  if (confirmDiscard())
                                                                      go('volume', {
                                                                          entity: key,
                                                                          principal: u.id,
                                                                      });
                                                              }
                                                            : undefined
                                                    }
                                                    groups={proposedGroups}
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
                                                    if (g && confirmDiscard())
                                                        go('volume', { entity: key, principal: g.id });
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
                                            </section>
                                        )}
                                    </div>
                                    {v && !!v.enabled && v.available && !replacing && (
                                        <DriveRules
                                            defaults={defaults}
                                            drive={v}
                                            rules={rules}
                                            users={data.users}
                                            groups={data.groups}
                                            busy={busy}
                                        />
                                    )}
                                </form>
                                {v && !!v.enabled && v.available && !replacing && (
                                    <RecentUploads key={v.id} id={v.id} />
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
                                                ? 'Detach this directory and remove its permissions, drive rules, file IDs and upload history. Files stay on disk.'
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
            {!server && id !== '' && (
                <SaveBar
                    key={accessOpen ? 'access' : 'details'}
                    target={footer}
                    count={accessOpen ? accessCount : replacing ? 0 : count}
                    action={v ? (accessOpen ? 'Save access' : 'Save details') : undefined}
                    scope={
                        lost.length && u ? (
                            <button
                                type="button"
                                className="review-impact"
                                title="Review drive-level access"
                                onClick={() => {
                                    const section = page.current?.querySelector<HTMLElement>('#drive-impact');
                                    section?.focus({ preventScroll: true });
                                    section?.scrollIntoView({ block: 'center' });
                                }}
                            >
                                {displayName(u)} will lose access to {lost.slice(0, 2).join(', ')}
                                {lost.length > 2 && ' and ' + (lost.length - 2) + ' more'}
                            </button>
                        ) : v && count && accessCount ? (
                            accessOpen ? (
                                'Details also unsaved'
                            ) : (
                                'Access also unsaved'
                            )
                        ) : undefined
                    }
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
