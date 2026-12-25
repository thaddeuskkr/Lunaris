import type { SidebarHint } from './SidebarTooltip';
import { useConfirmation } from './Confirmation';
import { PublicLinks } from './Links';
import { Shortcuts } from './Shortcuts';
import { useEffect, useRef, useState } from 'react';
import {
    Check,
    ChevronsUpDown,
    ChevronLeft,
    ChevronRight,
    KeyRound,
    LogOut,
    Palette,
    Settings2,
    Shield,
    ShieldCheck,
} from 'lucide-react';
import { api, message, type Profile, type TransferPreferences } from './api';
import { PasswordInput, Button, Select, LoadError } from './controls';
import { useUnsavedChanges, personalSections, type PersonalSection, type Workspace } from './navigation';
import { SaveBar, useSaveNotice } from './SaveBar';
import { Avatar, themeChoices } from './ui';

type Props = { profile: Profile; signOut: () => void };
type Identity = Profile['user'];

function IdentityRow({ user }: { user: Identity }) {
    const detail =
        user.Email ||
        (user.Username !== user.Name && user.Username) ||
        (user.OIDC ? 'OpenID Connect' : 'Local account');
    return (
        <div className="identity-row">
            <Avatar name={user.Name} picture={user.Picture} />
            <div className="min-w-0">
                <strong title={user.Name}>{user.Name}</strong>
                <small className="truncate" title={detail}>
                    {detail}
                </small>
            </div>
        </div>
    );
}

export function AccountMenu({
    hint,
    profile,
    error,
    signOut,
    workspace,
    reload,
}: { hint: SidebarHint; workspace: Workspace; reload: () => void; error: (e: unknown) => void } & Props) {
    const { user, preferences } = profile;
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLElement>(null);
    const { link, section } = workspace;
    function menuLink(page: 'account' | 'user'): ReturnType<typeof link> {
        const target = link(page);
        return {
            href: target.href,
            onClick(e) {
                menu.current?.hidePopover();
                target.onClick(e);
            },
        };
    }
    const [appearance, showAppearance] = useState(false);
    const appearanceButton = useRef<HTMLButtonElement>(null);
    function back() {
        showAppearance(false);
        requestAnimationFrame(() => appearanceButton.current?.focus());
    }
    useEffect(() => {
        const close = () => menu.current?.hidePopover();
        close();
        window.addEventListener('resize', close);
        return () => window.removeEventListener('resize', close);
    }, [section]);
    return (
        <>
            <button ref={trigger} className="person" {...hint(user.Name)} popoverTarget="account-menu">
                <Avatar name={user.Name} picture={user.Picture} />
                <strong>
                    <span className="sr-only">Account · </span>
                    {user.Name}
                </strong>
                <ChevronsUpDown className="ml-auto muted" />
            </button>
            <nav
                id="account-menu"
                ref={menu}
                className="account-menu"
                aria-label="Account menu"
                popover="auto"
                onBeforeToggle={(e) => {
                    if (e.newState !== 'open') return;
                    // Leave the current page in place while the popover fades out.
                    showAppearance(false);
                    const rect = trigger.current!.getBoundingClientRect();
                    const row = e.currentTarget.parentElement!.getBoundingClientRect();
                    const style = e.currentTarget.style;
                    style.setProperty('--account-row-width', row.width + 'px');
                    style.left = Math.max(8, row.left) + 'px';
                    style.bottom = Math.max(8, innerHeight - rect.top + 6) + 'px';
                    style.maxHeight = Math.max(0, rect.top - 14) + 'px';
                }}
                onKeyDown={(e) => {
                    if (appearance && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
                        e.preventDefault();
                        e.stopPropagation();
                        back();
                    }
                }}
            >
                {appearance ? (
                    <>
                        <button onClick={back} aria-label="Back to account menu">
                            <ChevronLeft /> Appearance
                        </button>
                        <div className="account-links" role="group" aria-label="Colour theme">
                            {themeChoices.map(({ value, label, icon: Icon }) => (
                                <button
                                    key={value}
                                    autoFocus={preferences.theme === value}
                                    aria-pressed={preferences.theme === value}
                                    aria-label={label}
                                    onClick={() => {
                                        menu.current?.hidePopover();
                                        if (preferences.theme !== value)
                                            api('/preferences/theme', value, 'PUT').then(reload).catch(error);
                                    }}
                                >
                                    <Icon />
                                    <span className="capitalize">{value}</span>
                                    {preferences.theme === value && <Check className="ml-auto" />}
                                </button>
                            ))}
                        </div>
                    </>
                ) : (
                    <>
                        <IdentityRow user={user} />
                        <div className="account-links">
                            <a {...menuLink('account')}>
                                <Settings2 /> Settings
                            </a>
                            <button ref={appearanceButton} onClick={() => showAppearance(true)}>
                                <Palette />
                                <span>
                                    Appearance<small className="capitalize">{preferences.theme}</small>
                                </span>
                                <ChevronRight className="ml-auto" />
                            </button>
                            {user.Admin && (
                                <a {...menuLink('user')}>
                                    <Shield /> Administration
                                </a>
                            )}
                        </div>
                        <button
                            onClick={() => {
                                menu.current?.hidePopover();
                                trigger.current?.focus();
                                signOut();
                            }}
                        >
                            <LogOut />
                            Sign out
                        </button>
                    </>
                )}
            </nav>
        </>
    );
}

function device(agent: string) {
    const browser = /Edg(e|A|iOS)?\//.test(agent)
        ? 'Edge'
        : /OPR\//.test(agent)
          ? 'Opera'
          : /Firefox|FxiOS/.test(agent)
            ? 'Firefox'
            : /Chrome|CriOS/.test(agent)
              ? 'Chrome'
              : /Safari/.test(agent)
                ? 'Safari'
                : 'Other client';
    const platform = /iPad/.test(agent)
        ? 'iPad'
        : /iPhone/.test(agent)
          ? 'iPhone'
          : /Android/.test(agent)
            ? 'Android'
            : /Windows/.test(agent)
              ? 'Windows'
              : /Macintosh/.test(agent)
                ? 'macOS'
                : /Linux/.test(agent)
                  ? 'Linux'
                  : '';
    return platform ? browser + ' on ' + platform : browser;
}
function Account({ profile, signOut }: Props) {
    const { ask, dialog } = useConfirmation();
    type Session = { id: string; current: number; agent: string; expires: number };
    const [sessions, set] = useState<Session[]>();
    const [sessionError, fail] = useState('');
    const [saving, setSaving] = useState(false);
    const [passwordError, passwordFailed] = useState('');
    const [changed, notice] = useState(false);
    function load() {
        fail('');
        return api<Session[]>('/sessions')
            .then(set)
            .catch((e) => fail(message(e)));
    }
    useEffect(() => {
        load();
    }, []);
    const u = profile.user;
    return (
        <>
            <div className="profile-card">
                <IdentityRow user={u} />
                <div className="flex items-center gap-2 muted">
                    <ShieldCheck />
                    {u.Admin ? 'Administrator' : 'Member'}
                </div>
            </div>
            {u.OIDC ? (
                <div className="border-b border-(--edge) py-4">
                    <dl className="flex flex-wrap gap-x-10 gap-y-3 wrap-anywhere">
                        <div>
                            <dt className="muted">Sign-in provider</dt>
                            <dd className="font-medium">{profile.providerName || 'OpenID Connect'}</dd>
                        </div>
                        {u.Username && (
                            <div>
                                <dt className="muted">Username</dt>
                                <dd className="font-medium">{u.Username}</dd>
                            </div>
                        )}
                    </dl>
                    <small className="mt-3">
                        Profile changes made with your provider appear the next time you sign in.
                    </small>
                </div>
            ) : (
                <details className="line-password">
                    <summary className="flex items-center gap-2">
                        <KeyRound />
                        Change local password
                    </summary>
                    <form
                        className="stack my-4"
                        onSubmit={(e) => {
                            e.preventDefault();
                            const form = e.currentTarget;
                            if (saving) return;
                            ask({
                                title: 'Change password?',
                                action: 'Change password',
                                icon: KeyRound,
                                children: (
                                    <>
                                        Changing the password for <b>{u.Name}</b> will sign you out of every
                                        other session.
                                    </>
                                ),
                                confirm: async () => {
                                    const values = Object.fromEntries(new FormData(form));
                                    setSaving(true);
                                    notice(false);
                                    passwordFailed('');
                                    try {
                                        await api('/password', values);
                                        form.reset();
                                        notice(true);
                                        await load();
                                    } catch (e) {
                                        passwordFailed(message(e));
                                    } finally {
                                        setSaving(false);
                                    }
                                },
                            });
                        }}
                    >
                        <fieldset disabled={saving} className="field-pair">
                            <label>
                                Current password
                                <input
                                    name="current"
                                    type="password"
                                    autoComplete="current-password"
                                    required
                                />
                            </label>
                            <label>
                                New password
                                <PasswordInput
                                    name="password"
                                    aria-label="New password"
                                    autoComplete="new-password"
                                    required
                                />
                            </label>
                        </fieldset>
                        {passwordError && <p role="alert">{passwordError}</p>}
                        <div className="between">
                            <small role="status">
                                {changed
                                    ? 'Password updated'
                                    : 'Changing your password signs out other sessions.'}
                            </small>
                            <Button type="submit" disabled={saving}>
                                {saving ? 'Saving…' : 'Save password'}
                            </Button>
                        </div>
                    </form>
                </details>
            )}
            <h2 className="mt-6">Active sessions</h2>
            {sessionError ? (
                <LoadError retry={load}>{sessionError}</LoadError>
            ) : (
                !sessions && (
                    <p className="muted my-4" role="status">
                        Loading sessions…
                    </p>
                )
            )}
            {sessions?.map((x) => (
                <div className="line" key={x.id}>
                    <div className="min-w-0 flex-1">
                        <details>
                            <summary>
                                {x.current ? 'This session · ' : ''}
                                {device(x.agent)} · {x.id.slice(0, 8)}
                            </summary>
                            <small className="break-all">{x.agent}</small>
                        </details>
                        <small>Expires {new Date(x.expires * 1000).toLocaleString()}</small>
                    </div>
                    {!x.current && (
                        <Button
                            tone="secondary"
                            compact
                            aria-description={
                                device(x.agent) +
                                ' · ' +
                                x.id.slice(0, 8) +
                                ' · ' +
                                new Date(x.expires * 1000).toLocaleString()
                            }
                            onClick={() =>
                                ask({
                                    title: 'Revoke session?',
                                    action: 'Revoke session',
                                    icon: LogOut,
                                    children: (
                                        <>
                                            End the{' '}
                                            <b>
                                                {device(x.agent)} · {x.id.slice(0, 8)}
                                            </b>{' '}
                                            session that expires on{' '}
                                            {new Date(x.expires * 1000).toLocaleString()}? Your current
                                            session will stay signed in.
                                        </>
                                    ),
                                    confirm: async () => {
                                        await api('/sessions/' + x.id, undefined, 'DELETE');
                                        await load();
                                    },
                                })
                            }
                        >
                            Revoke
                        </Button>
                    )}
                </div>
            ))}
            {dialog}
            <Button tone="secondary" className="mt-5" onClick={signOut}>
                <LogOut />
                Sign out
            </Button>
        </>
    );
}

// Older releases shared these choices across the browser. Let the user
// review them before applying a replace or expiry policy to this account.
function browserTransfers(): TransferPreferences | undefined {
    try {
        const old = localStorage.getItem('lunaris-transfers');
        if (!old) return;
        const { parallel, chunks, policy, ttl } = JSON.parse(old);
        if (
            [1, 2, 3, 4, 5, 6].includes(parallel) &&
            [1, 2, 3, 4, 6, 8].includes(chunks) &&
            ['rename', 'fail', 'replace'].includes(policy) &&
            [0, 3600, 86400, 604800, 2592000].includes(ttl)
        )
            return { parallel, chunks, policy, ttl };
    } catch {
        return;
    }
}

function uploadWarning({ policy, ttl }: TransferPreferences) {
    const duration = ttl === 3600 ? '1 hour' : ttl === 86400 ? '1 day' : ttl / 86400 + ' days';
    return (
        (policy === 'replace'
            ? 'Matching files are permanently replaced. Undo cannot restore the old contents. '
            : '') + (ttl > 0 ? 'New uploads are deleted ' + duration + ' after completion.' : '')
    ).trim();
}

export function UploadPolicy({ value }: { value: TransferPreferences }) {
    const warning = uploadWarning(value);
    return warning ? (
        <p className="policy-warning" role="note">
            {warning}
        </p>
    ) : null;
}

function TransferEditor({
    value: s,
    change,
}: {
    value: TransferPreferences;
    change: (t: TransferPreferences) => void;
}) {
    const [old] = useState(browserTransfers);
    return (
        <>
            {old &&
                (old.parallel !== s.parallel ||
                    old.chunks !== s.chunks ||
                    old.policy !== s.policy ||
                    old.ttl !== s.ttl) && (
                    <Button tone="secondary" className="self-start" onClick={() => change(old)}>
                        Load previous browser settings
                    </Button>
                )}
            <h2>New uploads</h2>
            <div className="field-pair">
                <label>
                    Name conflicts
                    <Select value={s.policy} onChange={(e) => change({ ...s, policy: e.target.value })}>
                        <option value="rename">Keep both</option>
                        <option value="fail">Stop</option>
                        <option value="replace">Replace</option>
                    </Select>
                </label>
                <label>
                    Expire new uploads
                    <Select value={s.ttl} onChange={(e) => change({ ...s, ttl: +e.target.value })}>
                        <option value="0">Never</option>
                        <option value="3600">1 hour</option>
                        <option value="86400">1 day</option>
                        <option value="604800">7 days</option>
                        <option value="2592000">30 days</option>
                    </Select>
                </label>
            </div>
            <UploadPolicy value={s} />
            <small>Replacing files and setting an expiry require Delete permission.</small>
            <details className="tuning">
                <summary>Advanced transfer settings</summary>
                <p className="muted">
                    Each file can send several chunks at once. More parallel requests can speed up a fast
                    connection or slow down other work. Reduce these values if uploads stall.
                </p>
                <div className="field-pair">
                    <label>
                        Files in parallel
                        <Select
                            value={s.parallel}
                            onChange={(e) => change({ ...s, parallel: +e.target.value })}
                        >
                            {[1, 2, 3, 4, 5, 6].map((n) => (
                                <option key={n}>{n}</option>
                            ))}
                        </Select>
                    </label>
                    <label>
                        Chunks per file
                        <Select value={s.chunks} onChange={(e) => change({ ...s, chunks: +e.target.value })}>
                            {[1, 2, 3, 4, 6, 8].map((n) => (
                                <option key={n}>{n}</option>
                            ))}
                        </Select>
                    </label>
                </div>
                <Button tone="secondary" compact onClick={() => change({ ...s, parallel: 2, chunks: 3 })}>
                    Restore speed defaults
                </Button>
            </details>
        </>
    );
}

function changedFields<T extends object>(draft: T, saved: T) {
    return (Object.keys(draft) as (keyof T)[]).filter((key) => draft[key] !== saved[key]).length;
}

type SettingsProps = Props & { workspace: Workspace; tab: PersonalSection; reload: () => void };
export function PersonalSettings({ workspace, tab, profile, signOut, reload }: SettingsProps) {
    const { label, icon: Icon } = personalSections[tab];
    const { ask, dialog } = useConfirmation();
    const [transfers, configure] = useState<TransferPreferences>();
    const [busy, saving] = useState(false);
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [saved, notice] = useSaveNotice(),
        [saveError, fail] = useState('');
    const count = transfers ? changedFields(transfers, profile.preferences.transfers) : 0;
    const unsaved = useUnsavedChanges(count > 0);
    function discard() {
        configure(undefined);
        fail('');
        notice('');
    }
    function reviewTransfers(value: TransferPreferences) {
        const previous = profile.preferences.transfers;
        const overwrite = value.policy === 'replace' && previous.policy !== 'replace';
        const expire = value.ttl > 0 && (!previous.ttl || value.ttl < previous.ttl);
        if (!overwrite && !expire) return save(value);
        ask({
            title: 'Change upload defaults?',
            action: 'Save changes',
            children: uploadWarning(value),
            confirm: () => save(value),
        });
    }
    async function save(value: TransferPreferences) {
        saving(true);
        fail('');
        notice('');
        try {
            await api('/preferences/transfers', value, 'PUT');
            await reload();
            configure(undefined);
            notice('Settings saved');
        } catch (e) {
            fail(message(e));
        } finally {
            saving(false);
        }
    }
    return (
        <>
            <div
                className="admin-page"
                tabIndex={tab === 'shortcuts' ? 0 : -1}
                aria-label={label}
                role="region"
            >
                <div className="admin-content">
                    <div className="admin-heading">
                        <div className="admin-icon">
                            <Icon />
                        </div>
                        <div className="min-w-0">
                            <h1>{label}</h1>
                            {tab === 'transfers' && (
                                <a className="queue-link" {...workspace.link('queue')}>
                                    View transfer queue
                                </a>
                            )}
                        </div>
                    </div>
                    {tab === 'shortcuts' ? (
                        <Shortcuts />
                    ) : tab === 'account' ? (
                        <Account {...{ profile, signOut }} />
                    ) : tab === 'sharing' ? (
                        <PublicLinks />
                    ) : (
                        <form
                            id="settings-form"
                            {...unsaved}
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (!busy && count && transfers) reviewTransfers(transfers);
                            }}
                        >
                            <fieldset className="stack settings" disabled={busy}>
                                <TransferEditor
                                    value={transfers ?? profile.preferences.transfers}
                                    change={(v) => {
                                        configure(v);
                                        fail('');
                                        notice('');
                                    }}
                                />
                            </fieldset>
                        </form>
                    )}
                </div>
            </div>
            {tab === 'transfers' && (
                <>
                    {dialog}
                    <div className="admin-save" ref={setFooter} />
                    <SaveBar
                        target={footer}
                        count={count}
                        busy={busy}
                        discard={discard}
                        error={saveError}
                        notice={saved}
                    />
                </>
            )}
        </>
    );
}
