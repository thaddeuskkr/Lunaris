import { fadeIn, surfaceMotion, useSizeMotion } from './motion';
import { FoldingBar } from './Reveal';
import { useBuildCommit } from './BuildCommit';
import { WatermarkFields } from './Watermark';
import type { SidebarHint } from './SidebarTooltip';
import { useConfirmation } from './Confirmation';
import { SentShares } from './DirectShares';
import { DriveLinks, PublicLinks } from './Links';
import { DriveRules, useDriveRules } from './DriveRules';
import { AppPasswords } from './AppPasswords';
import { TransferAlerts, readAlerts, prepareAlerts, saveAlerts } from './TransferAlerts';
import { Shortcuts } from './Shortcuts';
import { BrowsingEditor, browsingChanges } from './BrowsingEditor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    ArrowRight,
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
import {
    api,
    localTime,
    accountBrowsing,
    chunkOptions,
    message,
    type BrowsingPreferences,
    type Profile,
    type TransferPreferences,
    type Watermark,
} from './api';
import { PasswordInput, Button, ResultButton, Select, LoadError } from './controls';
import {
    adminHome,
    useUnsavedChanges,
    personalSections,
    type PersonalSection,
    type Workspace,
} from './navigation';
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
    function menuLink(page: 'account' | typeof adminHome): ReturnType<typeof link> {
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
    const [version, resetVersion] = useBuildCommit(profile.buildCommit);
    const measure = useSizeMotion(appearance);
    useLayoutEffect(() => {
        const panel = menu.current;
        if (!panel?.matches(':popover-open')) return;
        for (const row of panel.querySelectorAll<HTMLElement>('.account-links > *'))
            void surfaceMotion(row, true, appearance ? 'translateX(9px)' : 'translateX(-7px)', 0.175);
    }, [appearance]);
    const appearanceButton = useRef<HTMLButtonElement>(null);
    function back() {
        measure(menu.current);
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
                    resetVersion();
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
                        <button onClick={back} aria-label="Appearance, back to account menu">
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
                            <button
                                ref={appearanceButton}
                                onClick={() => {
                                    measure(menu.current);
                                    resetVersion();
                                    showAppearance(true);
                                }}
                            >
                                <Palette />
                                <span>
                                    Appearance<small className="capitalize">{preferences.theme}</small>
                                </span>
                                <ChevronRight className="ml-auto" />
                            </button>
                            {user.Admin && (
                                <a {...menuLink(adminHome)}>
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
                        {version && <div className="border-t border-(--edge)">{version}</div>}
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
    const [passwordRevision, setPasswordRevision] = useState(false);
    const [passwordNotice, notice] = useSaveNotice();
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
                                        This signs <b>{u.Name}</b> out everywhere else and revokes all app
                                        passwords.
                                    </>
                                ),
                                confirm: async () => {
                                    const values = Object.fromEntries(new FormData(form));
                                    setSaving(true);
                                    notice('');
                                    passwordFailed('');
                                    try {
                                        await api('/password', values);
                                        form.reset();
                                        setPasswordRevision((previous) => !previous);
                                        await load();
                                        notice('Password updated');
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
                                    policy={profile.passwordPolicies.Accounts}
                                    name="password"
                                    aria-label="New password"
                                    autoComplete="new-password"
                                    required
                                />
                            </label>
                        </fieldset>
                        {passwordError && <p role="alert">{passwordError}</p>}
                        <div className="between">
                            <small>Changing your password signs out other sessions.</small>
                            <ResultButton
                                label="Save password"
                                pending={saving ? 'Saving…' : undefined}
                                result="Saved"
                                notice={passwordNotice}
                                type="submit"
                                disabled={saving}
                            />
                        </div>
                    </form>
                </details>
            )}
            <h2 className="mt-6">Active sessions</h2>
            {sessionError ? (
                <LoadError retry={load}>{sessionError}</LoadError>
            ) : (
                !sessions && (
                    <p className="muted my-4 page-loading" role="status">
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
                        <small>Expires {localTime.format(x.expires * 1000)}</small>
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
                                localTime.format(x.expires * 1000)
                            }
                            onClick={() =>
                                ask({
                                    title: 'Revoke session?',
                                    action: 'Revoke session',
                                    icon: LogOut,
                                    children: (
                                        <>
                                            Sign out{' '}
                                            <b>
                                                {device(x.agent)} · {x.id.slice(0, 8)}
                                            </b>{' '}
                                            (expires {localTime.format(x.expires * 1000)})? Your current
                                            session stays active.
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
            <AppPasswords profile={profile} revision={passwordRevision} />
            {dialog}
            <div className="border-t border-(--edge) pt-5">
                <Button tone="secondary" onClick={signOut}>
                    <LogOut />
                    Sign out
                </Button>
            </div>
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
            chunkOptions.includes(chunks) &&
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
        (['replace', 'newer', 'different'].includes(policy)
            ? 'Matching files are permanently replaced unless the drive keeps previous versions. '
            : '') + (ttl > 0 ? 'New uploads are deleted ' + duration + ' after completion.' : '')
    ).trim();
}

export function UploadPolicy({ value }: { value: TransferPreferences }) {
    const warning = uploadWarning(value);
    return (
        <FoldingBar>
            {warning && (
                <p className="policy-warning" role="note">
                    {warning}
                </p>
            )}
        </FoldingBar>
    );
}

function TransferEditor({
    bandwidth,
    limits,
    value: s,
    change,
}: {
    bandwidth: Profile['bandwidth'];
    limits: Profile['uploadConcurrency'];
    value: TransferPreferences;
    change: (t: TransferPreferences) => void;
}) {
    const [previous] = useState(browserTransfers);
    const old = previous && {
        ...previous,
        parallel: Math.min(previous.parallel, limits.MaxParallel),
        chunks: Math.min(previous.chunks, limits.MaxChunks),
    };
    return (
        <>
            {old &&
                (old.parallel !== s.parallel ||
                    old.chunks !== s.chunks ||
                    old.policy !== s.policy ||
                    old.ttl !== s.ttl) && (
                    <Button tone="secondary" className="self-start" onClick={() => change({ ...s, ...old })}>
                        Load previous browser settings
                    </Button>
                )}
            <h2>New uploads</h2>
            <div className="field-pair upload-defaults">
                <label>
                    Name conflicts
                    <Select value={s.policy} onChange={(e) => change({ ...s, policy: e.target.value })}>
                        <option value="ask">Ask before uploading</option>
                        <option value="skip">Skip identical, keep both if different</option>
                        <option value="rename">Keep both</option>
                        <option value="fail">Stop</option>
                        <option value="newer">Replace only if newer</option>
                        <option value="different">Replace only if different</option>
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
            <h2>Bandwidth limits</h2>
            <div className="field-pair">
                {(['uploadLimit', 'downloadLimit'] as const).map((k) => (
                    <label key={k}>
                        {k === 'uploadLimit' ? 'Upload limit' : 'Download limit'} (KiB/s)
                        <input
                            inputMode="numeric"
                            type="number"
                            min={32}
                            max={1048576}
                            placeholder="Unlimited"
                            value={s[k] || ''}
                            onChange={(e) => change({ ...s, [k]: +e.target.value })}
                        />
                    </label>
                ))}
            </div>
            {bandwidth?.upload || bandwidth?.download ? (
                <small>
                    Server caps · {bandwidth.upload || 'Unlimited'}
                    {bandwidth.upload ? ' KiB/s' : ''} up · {bandwidth.download || 'Unlimited'}
                    {bandwidth.download ? ' KiB/s' : ''} down. You can set lower limits here.
                </small>
            ) : null}
            <small>
                Blank means unlimited. Limits cover web transfers across devices, excluding previews.
            </small>
            <details className="tuning">
                <summary>Advanced transfer settings</summary>
                <p className="muted">Higher values can speed up uploads. Lower them if uploads stall.</p>
                <div className="field-pair">
                    <label>
                        Files in parallel
                        <Select
                            value={s.parallel}
                            onChange={(e) => change({ ...s, parallel: +e.target.value })}
                        >
                            {Array.from({ length: limits.MaxParallel }, (_, i) => i + 1).map((n) => (
                                <option key={n}>{n}</option>
                            ))}
                        </Select>
                    </label>
                    <label>
                        Chunks per file
                        <Select value={s.chunks} onChange={(e) => change({ ...s, chunks: +e.target.value })}>
                            {chunkOptions
                                .filter((n) => n <= limits.MaxChunks)
                                .map((n) => (
                                    <option key={n}>{n}</option>
                                ))}
                        </Select>
                    </label>
                </div>
                <Button
                    tone="secondary"
                    compact
                    onClick={() => change({ ...s, parallel: limits.Parallel, chunks: limits.Chunks })}
                >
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
    // A profile refresh can change effective caps while this form is open.
    // Track edits alone so untouched fields continue to follow the server.
    const [transferEdits, configure] = useState<Partial<TransferPreferences>>({});
    const transfers = { ...profile.preferences.transfers, ...transferEdits };
    const [browsing, setBrowsing] = useState<BrowsingPreferences>();
    const [busy, saving] = useState(false);
    const [footer, setFooter] = useState<HTMLDivElement | null>(null);
    const [saved, notice] = useSaveNotice(),
        [saveError, fail] = useState('');
    function edited() {
        fail('');
        notice('');
    }
    const home = tab === 'private-files' ? profile.volumes?.find((v) => v.Personal)?.ID : undefined;
    const rules = useDriveRules(home, edited);
    const [savedAlerts, rememberAlerts] = useState(() => readAlerts(profile.user.ID));
    const [alerts, changeAlerts] = useState(savedAlerts);
    const alertChanges = changedFields(alerts, savedAlerts);
    const transferChanges = changedFields(transfers, profile.preferences.transfers);
    const [mark, setMark] = useState<Watermark>();
    const savedBrowsing = accountBrowsing(profile.preferences.browsing);
    const count = {
        browsing: browsing ? browsingChanges(browsing, savedBrowsing) : 0,
        account: 0,
        'private-files': rules.count,
        sharing: mark ? changedFields(mark, profile.preferences.watermark) : 0,
        transfers: transferChanges + alertChanges,
        shortcuts: 0,
    }[tab];
    const unsaved = useUnsavedChanges(count > 0);
    function discard() {
        rules.discard();
        setMark(undefined);
        setBrowsing(undefined);
        changeAlerts(savedAlerts);
        configure({});
        fail('');
        notice('');
    }
    function changeTransfers(next: TransferPreferences) {
        const previous = profile.preferences.transfers;
        const edits = Object.entries(next).filter(
            ([key, value]) => previous[key as keyof TransferPreferences] !== value,
        );
        configure(Object.fromEntries(edits));
        edited();
    }
    function reviewTransfers() {
        const previous = profile.preferences.transfers;
        const overwrite =
            ['replace', 'newer', 'different'].includes(transfers.policy) &&
            previous.policy !== transfers.policy;
        const expire = transfers.ttl > 0 && (!previous.ttl || transfers.ttl < previous.ttl);
        if (!overwrite && !expire) return save();
        ask({
            title: 'Change upload defaults?',
            action: 'Save changes',
            children: uploadWarning(transfers),
            confirm: save,
        });
    }
    async function save() {
        saving(true);
        fail('');
        notice('');
        try {
            if (alerts.desktop && !savedAlerts.desktop) await prepareAlerts(alerts);
            if (transferChanges) {
                await api('/preferences/transfers', transferEdits, 'PATCH');
                await reload();
                configure({});
            }
            if (alertChanges) {
                saveAlerts(profile.user.ID, alerts);
                rememberAlerts(alerts);
            }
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
                <div ref={fadeIn} className="admin-content">
                    <div className="admin-heading settings-heading">
                        <div className="admin-icon">
                            <Icon />
                        </div>
                        <h1>{label}</h1>
                        {tab === 'transfers' && (
                            <a className="queue-link" {...workspace.link('queue')}>
                                View transfer queue
                            </a>
                        )}
                    </div>
                    {tab === 'shortcuts' ? (
                        <Shortcuts />
                    ) : tab === 'browsing' ? (
                        <form
                            id="settings-form"
                            {...unsaved}
                            onSubmit={async (e) => {
                                e.preventDefault();
                                if (!browsing || busy || !count) return;
                                saving(true);
                                edited();
                                try {
                                    await api('/preferences/browsing', browsing, 'PUT');
                                    await reload();
                                    setBrowsing(undefined);
                                    notice('Settings saved');
                                } catch (e) {
                                    fail(message(e));
                                } finally {
                                    saving(false);
                                }
                            }}
                        >
                            <fieldset className="stack settings" disabled={busy}>
                                <BrowsingEditor
                                    value={browsing ?? savedBrowsing}
                                    change={(value) => {
                                        edited();
                                        setBrowsing(value);
                                    }}
                                />
                            </fieldset>
                        </form>
                    ) : tab === 'account' ? (
                        <Account {...{ profile, signOut }} />
                    ) : tab === 'private-files' ? (
                        home ? (
                            <form
                                id="settings-form"
                                {...unsaved}
                                onSubmit={async (e) => {
                                    e.preventDefault();
                                    if (busy || !count) return;
                                    saving(true);
                                    edited();
                                    try {
                                        await rules.save();
                                        await reload();
                                        notice('Settings saved');
                                    } catch (e) {
                                        fail(message(e));
                                    } finally {
                                        saving(false);
                                    }
                                }}
                            >
                                <p className="muted">
                                    These settings override your{' '}
                                    <a className="text-link" {...workspace.link('browsing')}>
                                        account defaults
                                    </a>{' '}
                                    for Private files. Recipients use their own preferences.
                                </p>
                                <DriveRules
                                    defaults={profile.browsing}
                                    rules={rules}
                                    busy={busy}
                                    personal={savedBrowsing}
                                />
                            </form>
                        ) : (
                            <p className="muted">Private storage is unavailable for this account.</p>
                        )
                    ) : tab === 'sharing' ? (
                        <div className="sharing-settings">
                            <SentShares
                                inbox={
                                    <a className="sharing-inbox-link" {...workspace.link('shared')}>
                                        Shared with me <ArrowRight aria-hidden="true" />
                                    </a>
                                }
                            />
                            <section>
                                <PublicLinks />
                            </section>
                            {profile.volumes && <DriveLinks volumes={profile.volumes} />}
                            <details className="mark-settings">
                                <summary>Default photo watermark</summary>
                                <form
                                    id="settings-form"
                                    {...unsaved}
                                    className="stack"
                                    onSubmit={async (e) => {
                                        e.preventDefault();
                                        if (!mark || busy) return;
                                        saving(true);
                                        edited();
                                        try {
                                            await api('/preferences/watermark', mark, 'PUT');
                                            await reload();
                                            setMark(undefined);
                                            notice('Watermark saved');
                                        } catch (e) {
                                            fail(message(e));
                                        } finally {
                                            saving(false);
                                        }
                                    }}
                                >
                                    <small>
                                        Default for new preview-only links. Folder and link settings take
                                        priority.
                                    </small>
                                    <fieldset className="stack" disabled={busy}>
                                        <WatermarkFields
                                            value={mark ?? profile.preferences.watermark}
                                            change={(v) => {
                                                edited();
                                                setMark(v);
                                            }}
                                        />
                                    </fieldset>
                                </form>
                            </details>
                        </div>
                    ) : (
                        <form
                            id="settings-form"
                            {...unsaved}
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (!busy && count) reviewTransfers();
                            }}
                        >
                            <fieldset className="stack settings" disabled={busy}>
                                <TransferEditor
                                    bandwidth={profile.bandwidth}
                                    limits={profile.uploadConcurrency}
                                    value={transfers}
                                    change={changeTransfers}
                                />
                                <TransferAlerts
                                    value={alerts}
                                    change={(value) => {
                                        changeAlerts(value);
                                        edited();
                                    }}
                                />
                            </fieldset>
                        </form>
                    )}
                </div>
            </div>
            {tab !== 'shortcuts' && (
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
