import { useConfirmation } from './Confirmation';
import { StorageLimit, storageBytes, storageDraft } from './Storage';
import { SaveBar, useSaveNotice } from './SaveBar';
import { useUnsavedChanges } from './navigation';
import './settings.css';
import { Button, Select, Icon, LoadError, PasswordInput } from './controls';
import { useState, useEffect, useRef, type FormEvent } from 'react';
import {
    Copy,
    ExternalLink,
    Upload,
    ArrowRight,
    Check,
    Plus,
    X,
    HardDrive,
    Stamp,
    Palette,
    KeyRound,
    Settings2,
    FolderOpen,
} from 'lucide-react';
import { api, ApiError, message, type Profile } from './api';
import {
    Brand,
    BrandingEditor,
    iconPNG,
    ProviderLabel,
    ImagePicker,
    ImagePreview,
    type ImageField,
} from './Branding';
import { Themes } from './ui';
import { StyleEditor, initialScheme, colourProblem, colourLabels } from './Appearance';
import { hexColour, type Scheme } from './palette';

type Identity = {
    Name: string;
    Issuer: string;
    Client: string;
    Secret?: string;
    Only: boolean;
    Redirect: boolean;
    Admin: string[] | null;
    Allowed: string[] | null;
    Claim: string;
    Scopes: string[];
};
type Appearance = Profile['appearance'];
type Settings = {
    Revision: number;
    SessionHours: number;
    DefaultStorageLimit: number;
    Deduplicate: boolean;
    Appearance: Appearance;
    OIDC: Identity;
};
type View = {
    settings: Settings;
    hasSecret: boolean;
    callback: string;
    storageBase: string;
    personalBase: string;
};
const empty: Identity = {
    Name: '',
    Issuer: '',
    Client: '',
    Only: false,
    Redirect: false,
    Admin: null,
    Allowed: null,
    Claim: 'groups',
    Scopes: ['openid', 'profile', 'email', 'groups'],
};
const clean = (items: string[] | null) => items?.map((x) => x.trim()).filter(Boolean) ?? null;
function normalized(o: Identity) {
    return {
        ...o,
        Issuer: o.Issuer.trim(),
        Client: o.Client.trim(),
        Admin: clean(o.Admin),
        Allowed: clean(o.Allowed),
        Scopes: clean(o.Scopes) ?? [],
    };
}
function providerProblem(value: Identity): [string, string] | undefined {
    const o = normalized(value);
    if (!o.Issuer) return ['issuer', 'Enter an issuer URL.'];
    if (!o.Client) return ['client', 'Enter a client ID.'];
    if (o.Only && !o.Admin?.length) return ['admins', 'Enter an administrator group.'];
    if (!o.Claim.trim()) return ['claim', 'Enter a group claim.'];
    if (!o.Scopes.includes('openid')) return ['scopes', 'Include openid in the scopes.'];
}

function CallbackURL({ callback }: { callback: string }) {
    const [notice, setNotice] = useState('');
    const code = useRef<HTMLElement>(null);
    async function copy() {
        try {
            await navigator.clipboard.writeText(callback);
            setNotice('Callback URL copied');
        } catch {
            const selection = window.getSelection();
            if (code.current && selection) {
                code.current.focus();
                selection.selectAllChildren(code.current);
                setNotice('Clipboard unavailable. Use Copy on the selected URL.');
            } else setNotice('Clipboard unavailable. Select and copy the full URL above.');
        }
    }
    return (
        <div className="callback-url">
            <p>Register this callback URL with your provider.</p>
            <code ref={code} tabIndex={0}>
                {callback}
            </code>
            <div className="flex flex-wrap items-center gap-2">
                <Button tone="secondary" compact onClick={copy}>
                    <Copy />
                    Copy callback URL
                </Button>
                <span role="status">{notice}</span>
            </div>
        </div>
    );
}

function Provider({
    value: o,
    set,
    callback,
    hasSecret = false,
    token,
    revision,
    onStale,
    providerIcon,
    problem,
}: {
    value: Identity;
    set: (o: Identity) => void;
    callback: string;
    hasSecret?: boolean;
    token?: string;
    revision?: number;
    onStale?: (error: ApiError) => Promise<void>;
    providerIcon?: { src: string; busy: boolean; change: (file?: File | 'pocket-id') => void };
    problem: (field: string, reason: string) => void;
}) {
    const setup = token !== undefined;
    const [testing, test] = useState(false);
    const [failure, fail] = useState<Error>();
    const [link, fallback] = useState('');
    const change = (delta: Partial<Identity>) => {
        fail(undefined);
        fallback('');
        set({ ...o, ...delta });
    };
    async function testSignIn() {
        const invalid = providerProblem(o);
        if (invalid) return problem(...invalid);
        const tab = window.open('', '_blank');
        if (tab) {
            tab.opener = null;
            tab.document.title = 'Sign-in test';
            tab.document.body.textContent = 'Connecting to the provider…';
        }
        test(true);
        fail(undefined);
        fallback('');
        try {
            const OIDC = normalized(o);
            const { url } = await api<{ url: string }>(
                setup ? '/setup/oidc-test' : '/admin/oidc-test',
                setup ? { token, OIDC } : { Revision: revision, OIDC },
            );
            if (tab && !tab.closed) tab.location.replace(url);
            else fallback(url);
        } catch (e) {
            tab?.close();
            fail(e instanceof Error ? e : Error(message(e)));
        } finally {
            test(false);
        }
    }
    return (
        <div
            className="stack provider"
            onInvalidCapture={(e) => (e.target as Element).closest('details')?.setAttribute('open', '')}
        >
            <section className="stack provider-section">
                <h2>Provider registration</h2>
                <CallbackURL callback={callback} />
                <label>
                    Issuer URL
                    <input
                        required
                        type="url"
                        placeholder="https://id.example.com"
                        name="issuer"
                        spellCheck={false}
                        autoComplete="off"
                        value={o.Issuer}
                        onChange={(e) => change({ Issuer: e.target.value })}
                    />
                </label>
            </section>
            <section className="stack provider-section">
                <h2>Client credentials</h2>
                <div className="field-pair">
                    <label>
                        Client ID
                        <input
                            required
                            autoComplete="off"
                            name="client"
                            spellCheck={false}
                            value={o.Client}
                            onChange={(e) => change({ Client: e.target.value })}
                        />
                    </label>
                    <label>
                        Client secret
                        <input
                            type="password"
                            autoComplete="new-password"
                            placeholder={hasSecret ? 'Leave blank to keep' : 'Provider secret'}
                            name="client-secret"
                            value={o.Secret || ''}
                            onChange={(e) => change({ Secret: e.target.value })}
                        />
                    </label>
                </div>
                <details>
                    <summary>Claims and scopes</summary>
                    <div className="field-pair mt-3">
                        <label>
                            Group claim
                            <input
                                required
                                name="claim"
                                value={o.Claim}
                                onChange={(e) => change({ Claim: e.target.value })}
                            />
                        </label>
                        <label>
                            Scopes
                            <input
                                required
                                name="scopes"
                                value={o.Scopes.join(' ')}
                                onChange={(e) => change({ Scopes: e.target.value.split(' ') })}
                            />
                        </label>
                    </div>
                </details>
            </section>
            <section className="stack provider-section">
                <h2>Access policy</h2>
                <div className="field-pair">
                    <label>
                        Allowed groups
                        <input
                            placeholder="All identities"
                            value={o.Allowed?.join(',') || ''}
                            onChange={(e) => change({ Allowed: e.target.value.split(',') })}
                        />
                    </label>
                    <label>
                        Administrator groups
                        <input
                            required={o.Only}
                            placeholder="files-admins"
                            name="admins"
                            value={o.Admin?.join(',') || ''}
                            onChange={(e) => change({ Admin: e.target.value.split(',') })}
                        />
                    </label>
                </div>
                <small>
                    Separate names with commas. If you restrict allowed groups, administrators need a match
                    too.
                </small>
                {!setup && (
                    <label>
                        <input
                            type="checkbox"
                            checked={o.Only}
                            onChange={(e) => change({ Only: e.target.checked })}
                        />
                        Use OIDC only
                    </label>
                )}
                <label>
                    <input
                        type="checkbox"
                        checked={o.Redirect}
                        onChange={(e) => change({ Redirect: e.target.checked })}
                    />
                    Redirect to provider automatically
                </label>
                <div className="provider-test">
                    {o.Only && <strong>Local sign-in will be disabled.</strong>}
                    <p>
                        Check group matches and administrator access in a new tab. This test leaves settings
                        and accounts unchanged.
                    </p>
                    <Button tone="secondary" disabled={testing} onClick={testSignIn}>
                        <ExternalLink />
                        {testing ? 'Connecting…' : 'Test sign-in'}
                    </Button>
                    {failure && <p role="alert">{failure.message}</p>}
                    {failure instanceof ApiError && failure.status === 409 && onStale && (
                        <Button
                            tone="secondary"
                            onClick={async () => {
                                fail(undefined);
                                await onStale(failure);
                            }}
                        >
                            Review latest settings
                        </Button>
                    )}
                    {link && (
                        <a href={link} target="_blank" rel="noopener noreferrer">
                            Open sign-in test in a new tab
                        </a>
                    )}
                </div>
            </section>
            <section className="stack provider-section">
                <h2>Sign-in button</h2>
                <label>
                    Provider name
                    <input
                        maxLength={48}
                        placeholder="OpenID Connect"
                        value={o.Name}
                        onChange={(e) => change({ Name: e.target.value })}
                    />
                </label>
                <div className={providerIcon ? 'field-pair provider-images' : 'provider-images'}>
                    <figure className="provider-preview">
                        <figcaption>Sign-in button preview</figcaption>
                        <div className={'btn login-action ' + (o.Only ? 'primary' : 'secondary')}>
                            <ProviderLabel name={o.Name} icon={providerIcon?.src} />
                        </div>
                    </figure>
                    {providerIcon && (
                        <ImagePicker
                            label="Provider icon"
                            src={providerIcon.src}
                            custom={!!providerIcon.src}
                            busy={providerIcon.busy}
                            change={providerIcon.change}
                        >
                            <Button
                                compact
                                tone="secondary"
                                disabled={providerIcon.busy}
                                onClick={() => providerIcon.change('pocket-id')}
                            >
                                <img src="/pocket-id.svg" className="provider-icon" alt="" />
                                Pocket ID
                            </Button>
                        </ImagePicker>
                    )}
                </div>
                {providerIcon && (
                    <small>
                        Use the Pocket ID logo or an image up to 8 MiB. Publishing makes the icon public
                        immediately.
                    </small>
                )}
            </section>
        </div>
    );
}

export function Setup({ profile, onComplete }: { profile: Profile; onComplete: (username: string) => void }) {
    const [step, go] = useState(0),
        [token, key] = useState(''),
        [username, user] = useState('admin'),
        [password, pass] = useState('');
    const [mode, choose] = useState('local'),
        [o, provider] = useState(empty);
    const [volumes, roots] = useState(
        profile.hasVolumes ? [] : [{ name: 'Shared storage', path: './storage' }],
    );
    const [busy, saving] = useState(false),
        [error, fail] = useState('');
    const heading = useRef<HTMLHeadingElement>(null);
    const started = useRef(false);
    const [invalid, focus] = useState('');
    useEffect(() => {
        if (!invalid) return;
        const input = document.querySelector<HTMLInputElement>('.setup-card [name="' + invalid + '"]');
        input?.closest('details')?.setAttribute('open', '');
        input?.focus();
    }, [invalid, error, step]);
    function problem(page: number, field: string, reason: string) {
        go(page);
        focus(field);
        fail(reason);
    }
    useEffect(() => {
        if (started.current && !invalid) heading.current?.focus();
        started.current = true;
    }, [step]);
    const labels = ['Access', 'Storage', mode === 'local' ? 'Review' : 'Sign-in'];
    function navigate(page: number) {
        go(page);
        focus('');
        fail('');
    }
    async function submit(e: FormEvent) {
        e.preventDefault();
        if (step === 0) {
            if (!token.trim()) return problem(0, 'token', 'Paste the setup token from the server log.');
            if (mode !== 'only' && !profile.hasAdmin) {
                const length = (s: string) => new TextEncoder().encode(s).length;
                if (!username.trim() || length(username.trim()) > 255)
                    return problem(0, 'username', 'Use an administrator name of 1–255 bytes.');
            }
        }
        if (step === 1) {
            const names = new Set<string>();
            for (const [i, v] of volumes.entries()) {
                if (names.has(v.name.trim()))
                    return problem(1, 'volume' + i, 'Each volume needs a different name.');
                names.add(v.name.trim());
                if (!v.name.trim() || new TextEncoder().encode(v.name.trim()).length > 255)
                    return problem(1, 'volume' + i, 'Enter a volume name.');
                if (!v.path.trim()) return problem(1, 'path' + i, 'Enter a directory path.');
            }
        }
        if (step < 2) {
            navigate(step + 1);
            return;
        }
        if (mode !== 'local') {
            const issue = providerProblem({ ...o, Only: mode === 'only' });
            if (issue) return problem(2, ...issue);
        }
        saving(true);
        fail('');
        try {
            await api('/setup', {
                token: token.trim(),
                username,
                password: mode === 'only' ? '' : password,
                volumes,
                oidc: mode === 'local' ? empty : normalized({ ...o, Only: mode === 'only' }),
            });
            key('');
            pass('');
            provider(empty);
            onComplete(mode === 'only' || profile.hasAdmin ? '' : username.trim());
        } catch (e) {
            const reason = message(e);
            if (e instanceof ApiError && e.failedIndex !== undefined)
                problem(1, (/volume name/i.test(reason) ? 'volume' : 'path') + e.failedIndex, reason);
            else if (/setup token/i.test(reason)) problem(0, 'token', reason);
            else if (/storage directory/i.test(reason)) problem(1, 'path0', reason);
            else fail(reason);
        } finally {
            saving(false);
        }
    }
    return (
        <main className="onboard">
            <section className="glass setup-card">
                <div className="between">
                    <Brand appearance={profile.appearance} />
                    <Themes />
                </div>
                <ol className="steps">
                    {labels.map((label, i) => (
                        <li
                            key={label}
                            aria-current={i === step ? 'step' : undefined}
                            className={i <= step ? 'reached' : ''}
                        >
                            <span>{i < step ? <Check /> : i + 1}</span>
                            {label}
                        </li>
                    ))}
                </ol>
                <h1 ref={heading} tabIndex={-1}>
                    {
                        [
                            'Set up Lunaris',
                            'Connect your files',
                            mode === 'local' ? 'Review and finish' : 'Configure sign-in',
                        ][step]
                    }
                </h1>
                <form className="stack" onSubmit={submit}>
                    {step === 0 && (
                        <>
                            <p className="muted">
                                Enter the one-time token printed in the server log to claim this installation.
                            </p>
                            <label>
                                Setup token
                                <input
                                    type="password"
                                    required
                                    name="token"
                                    value={token}
                                    onChange={(e) => key(e.target.value)}
                                    autoComplete="off"
                                    placeholder="Paste the token from startup"
                                />
                            </label>
                            <label>
                                Sign-in method
                                <Select value={mode} onChange={(e) => choose(e.target.value)}>
                                    <option value="local">Local accounts</option>
                                    <option value="both">Local accounts and OpenID Connect</option>
                                    <option value="only">OpenID Connect only</option>
                                </Select>
                            </label>
                            {mode !== 'only' &&
                                (profile.hasAdmin ? (
                                    <p className="hint">
                                        Your existing local administrator account will be preserved.
                                    </p>
                                ) : (
                                    <div className="field-pair">
                                        <label>
                                            Administrator name
                                            <input
                                                required
                                                autoComplete="username"
                                                name="username"
                                                spellCheck={false}
                                                autoCapitalize="none"
                                                value={username}
                                                onChange={(e) => user(e.target.value)}
                                            />
                                        </label>
                                        <label>
                                            Password
                                            <PasswordInput
                                                aria-label="Password"
                                                autoComplete="new-password"
                                                required
                                                name="password"
                                                value={password}
                                                onChange={(e) => pass(e.target.value)}
                                            />
                                        </label>
                                    </div>
                                ))}
                        </>
                    )}
                    {step === 1 && (
                        <>
                            <p className="muted">
                                Each volume appears under Locations for users with access. Choose an existing
                                server directory, or its path inside the Docker container. Lunaris needs write
                                access to the first volume to create each account’s Private files folder.
                            </p>
                            {profile.hasVolumes && (
                                <p className="hint">Your existing volumes and permissions will be kept.</p>
                            )}
                            {volumes.map((v, i) => (
                                <div className="root-fields" key={i}>
                                    <label>
                                        Volume name
                                        <input
                                            required
                                            name={'volume' + i}
                                            value={v.name}
                                            onChange={(e) =>
                                                roots(
                                                    volumes.map((x, n) =>
                                                        i === n ? { ...x, name: e.target.value } : x,
                                                    ),
                                                )
                                            }
                                        />
                                    </label>
                                    <label>
                                        Directory path
                                        <input
                                            required
                                            spellCheck={false}
                                            placeholder="/srv/files"
                                            name={'path' + i}
                                            value={v.path}
                                            onChange={(e) =>
                                                roots(
                                                    volumes.map((x, n) =>
                                                        i === n ? { ...x, path: e.target.value } : x,
                                                    ),
                                                )
                                            }
                                        />
                                    </label>
                                    {(i > 0 || profile.hasVolumes) && (
                                        <Icon
                                            label="Remove volume"
                                            icon={X}
                                            onClick={() => roots(volumes.filter((_, n) => i !== n))}
                                        />
                                    )}
                                </div>
                            ))}
                            <Button
                                tone="secondary"

                                disabled={volumes.length >= 64}
                                onClick={() => roots([...volumes, { name: '', path: '' }])}
                            >
                                <Plus />
                                Add volume
                            </Button>
                            <small>
                                The default ./storage directory is created if needed. Other directories must
                                already exist.
                            </small>
                        </>
                    )}
                    {step === 2 &&
                        (mode === 'local' ? (
                            <>
                                <p className="muted">
                                    Sign in with your local administrator account after setup. You can enable
                                    Pocket ID or another OpenID Connect provider later in Administration.
                                </p>
                                <div className="setup-review">
                                    <div className="line">
                                        <KeyRound />
                                        {profile.hasAdmin ? 'Existing administrator' : username}
                                    </div>
                                    {profile.hasVolumes && (
                                        <div className="line">
                                            <HardDrive />
                                            Existing volumes
                                        </div>
                                    )}
                                    {volumes.map((v, i) => (
                                        <div key={i} className="line">
                                            <FolderOpen />
                                            <div className="min-w-0">
                                                <strong>{v.name}</strong>
                                                <small className="break-all">{v.path}</small>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        ) : (
                            <Provider
                                token={token.trim()}
                                problem={(field, reason) => problem(2, field, reason)}
                                callback={profile.callback!}
                                value={{ ...o, Only: mode === 'only' }}
                                set={provider}
                            />
                        ))}
                    {error && <p role="alert">{error}</p>}
                    <div className="flex gap-3 mt-2">
                        {step > 0 && (
                            <Button tone="secondary" disabled={busy} onClick={() => navigate(step - 1)}>
                                Back
                            </Button>
                        )}
                        <Button className="flex-1" type="submit" disabled={busy}>
                            {busy ? 'Setting up…' : step === 2 ? 'Finish setup' : 'Continue'}
                            <ArrowRight />
                        </Button>
                    </div>
                </form>
            </section>
        </main>
    );
}

function countChanges(initial: Settings, current: Settings, enabled: boolean) {
    // Each setting counts once, including lists edited in a single input.
    const changed = (a: object, b: object) => {
        const fields = a as Record<string, unknown>;
        return Object.entries(b).filter(([key, value]) =>
            Array.isArray(value)
                ? JSON.stringify(value) !== JSON.stringify(fields[key] ?? [])
                : (value ?? '') !== (fields[key] ?? ''),
        ).length;
    };
    const tabs: Record<string, number> = { Appearance: 0, Branding: 0, 'Sign-in': 0, Server: 0 };
    for (const key of Object.keys(current.Appearance) as (keyof Appearance)[]) {
        if (initial.Appearance[key] === current.Appearance[key]) continue;
        const branding = [
            'AppName',
            'LoginTitle',
            'LoginSubtitle',
            'TabTitle',
            'ShowUploadProgress',
        ].includes(key);
        tabs[branding ? 'Branding' : 'Appearance']++;
    }
    if (initial.SessionHours !== current.SessionHours) tabs.Server++;
    if (initial.DefaultStorageLimit !== current.DefaultStorageLimit) tabs.Server++;
    if (initial.Deduplicate !== current.Deduplicate) tabs.Server++;
    if (!!initial.OIDC.Issuer !== enabled) tabs['Sign-in']++;
    if (enabled) tabs['Sign-in'] += changed(normalized(initial.OIDC), normalized(current.OIDC));
    return tabs;
}

type Conflict = { label: string; mine: string; saved: string };
type Answers = Record<string, 'mine' | 'saved'>;

function reconcile(base: Settings, mine: Settings, enabled: boolean, latest: View, answers: Answers = {}) {
    const saved = latest.settings;
    const conflicts: Conflict[] = [];
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    function merge<T>(
        label: string,
        before: T,
        local: T,
        remote: T,
        describe: (value: T) => string = (value) =>
            typeof value === 'boolean'
                ? value
                    ? 'On'
                    : 'Off'
                : Array.isArray(value)
                  ? value.join(', ') || 'None'
                  : String(value === '' || value == null ? 'Default' : value),
        uncertain = false,
    ) {
        if (!uncertain && (same(local, before) || same(local, remote))) return remote;
        if (!uncertain && same(remote, before)) return local;
        if (!answers[label]) conflicts.push({ label, mine: describe(local), saved: describe(remote) });
        return answers[label] === 'saved' ? remote : local;
    }
    const appearance = { ...saved.Appearance };
    function mergeAppearance<K extends keyof Appearance>(key: K) {
        // The four immediate image fields are always taken from the server.
        if (['Icon', 'Favicon', 'ProviderIcon', 'Wallpaper'].includes(key)) return;
        const label =
            (
                {
                    AppName: 'Application name',
                    LoginTitle: 'Sign-in heading',
                    LoginSubtitle: 'Sign-in subtitle',
                    TabTitle: 'Browser tab title',
                    ShowUploadProgress: 'Show upload progress',
                    HeadingFont: 'Heading font',
                    Font: 'Font family',
                    ...colourLabels,
                    Background: 'Wallpaper colour',
                    WallpaperHidden: 'Hide uploaded wallpaper',
                } as Partial<Record<keyof Appearance, string>>
            )[key] ?? key;
        appearance[key] = merge(label, base.Appearance[key], mine.Appearance[key], saved.Appearance[key]);
    }
    for (const key of Object.keys(appearance) as (keyof Appearance)[]) mergeAppearance(key);

    if (!appearance.Wallpaper) appearance.WallpaperHidden = false;

    const providerChanged = (o: Identity) => o.Issuer !== base.OIDC.Issuer || o.Client !== base.OIDC.Client;
    let oidc = { ...saved.OIDC };
    let active = enabled;
    // Never silently combine credentials or group policy from different providers.
    if (enabled !== !!base.OIDC.Issuer || providerChanged(mine.OIDC) || providerChanged(saved.OIDC)) {
        const summary = (o: Identity | null) =>
            o
                ? [
                      o.Issuer || 'New provider',
                      o.Client,
                      o.Only ? 'OIDC only' : 'Local and OIDC',
                      'Admins ' + (o.Admin?.join(', ') || 'none'),
                      'Allowed ' + (o.Allowed?.join(', ') || 'all'),
                  ].join(' · ')
                : 'Disabled';
        const chosen = merge(
            'OpenID Connect',
            base.OIDC.Issuer ? base.OIDC : null,
            enabled ? mine.OIDC : null,
            saved.OIDC.Issuer ? saved.OIDC : null,
            summary,
        );
        active = !!chosen;
        oidc = chosen ?? empty;
    } else if (enabled) {
        const fields = {
            Name: 'Provider name',
            Claim: 'Group claim',
            Scopes: 'Scopes',
            Allowed: 'Allowed groups',
            Admin: 'Administrator groups',
            Only: 'Use OIDC only',
            Redirect: 'Automatic redirect',
        };
        function mergeProvider<K extends keyof typeof fields>(key: K) {
            oidc[key] = merge(fields[key], base.OIDC[key], mine.OIDC[key], saved.OIDC[key]);
        }
        for (const key of Object.keys(fields) as (keyof typeof fields)[]) mergeProvider(key);
        // A stored secret is redacted, so a concurrent rotation cannot be ruled out.
        if (mine.OIDC.Secret)
            oidc.Secret = merge(
                'Client secret',
                undefined,
                mine.OIDC.Secret,
                undefined,
                (value) => (value ? 'New secret' : 'Keep saved secret'),
                latest.hasSecret,
            );
    }
    const settings: Settings = {
        ...saved,
        Appearance: appearance,
        OIDC: oidc,
        SessionHours: merge(
            'Session lifetime',
            base.SessionHours,
            mine.SessionHours,
            saved.SessionHours,
            (x) => x + ' hours',
        ),
        DefaultStorageLimit: merge(
            'Default storage limit',
            base.DefaultStorageLimit,
            mine.DefaultStorageLimit,
            saved.DefaultStorageLimit,
            (x) => (x ? x + ' bytes' : 'Unlimited'),
        ),
        Deduplicate: merge('Deduplicate storage', base.Deduplicate, mine.Deduplicate, saved.Deduplicate),
    };
    return { settings, enabled: active, conflicts };
}

function ConflictReview({
    conflicts,
    resolve,
    discard,
    image,
}: {
    conflicts: Conflict[];
    resolve: (choices: Answers) => void;
    discard: () => void;
    image: boolean;
}) {
    const [choices, choose] = useState<Answers>({});
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => {
        heading.current?.focus();
        heading.current?.scrollIntoView({ block: 'start' });
    }, []);
    return (
        <section className="stack settings-conflicts">
            <h2 ref={heading} tabIndex={-1}>
                Review conflicting changes
            </h2>
            <p>
                Settings changed in another session. Choose which values to keep in your draft. Your other
                edits will be kept.
            </p>
            {image && <p>The image was not changed. Choose it again after this review.</p>}
            {conflicts.map(({ label, mine, saved }) => (
                <fieldset key={label}>
                    <legend>{label}</legend>
                    {(['saved', 'mine'] as const).map((key) => (
                        <label key={key}>
                            <input
                                type="radio"
                                name={'conflict-' + label}
                                checked={choices[label] === key}
                                onChange={() => choose({ ...choices, [label]: key })}
                            />
                            <span>
                                <b>{key === 'mine' ? 'My draft' : 'Latest saved'}</b>
                                {key === 'mine' ? mine : saved}
                            </span>
                        </label>
                    ))}
                </fieldset>
            ))}
            <div className="flex flex-wrap gap-2">
                <Button
                    disabled={conflicts.some((item) => !choices[item.label])}
                    onClick={() => resolve(choices)}
                >
                    Apply to draft
                </Button>
                <Button tone="secondary" onClick={discard}>
                    Discard all edits
                </Button>
            </div>
        </section>
    );
}

export function ServerSettings({ refresh, footer }: { refresh: () => void; footer: HTMLDivElement | null }) {
    const { ask, dialog } = useConfirmation();
    const [view, set] = useState<View>(),
        [draft, setDraft] = useState<Settings>(),
        [limit, setLimit] = useState<ReturnType<typeof storageDraft>>(),
        [section, select] = useState('Appearance'),
        [busy, saving] = useState(false),
        [error, fail] = useState(''),
        [saved, notice] = useSaveNotice();
    const [enabled, enable] = useState(false);
    const [scheme, setScheme] = useState<Scheme>(initialScheme);
    const [review, setReview] = useState<{ latest: View; conflicts: Conflict[]; image: boolean }>();

    function load() {
        fail('');
        api<View>('/admin/settings')
            .then((x) => {
                set(x);
                enable(!!x.settings.OIDC.Issuer);
            })
            .catch((e) => fail(message(e)));
    }
    useEffect(load, []);
    const changes = view ? countChanges(view.settings, draft ?? view.settings, enabled) : {};
    const count = Object.values(changes).reduce((sum, n) => sum + n, 0);
    const [field, invalid] = useState('');
    useEffect(() => {
        if (!field || !error || busy) return;
        const input = document.querySelector<HTMLInputElement>('#settings-form ' + field);
        input?.closest('details')?.setAttribute('open', '');
        input?.focus();
        input?.scrollIntoView({ block: 'center' });
    }, [field, error, busy, section]);
    function problem(tab: string, selector: string, reason: string) {
        select(tab);
        invalid(selector);
        fail(reason);
    }
    const unsaved = useUnsavedChanges(count > 0);
    if (!view)
        return error ? <LoadError retry={load}>{error}</LoadError> : <p role="status">Loading settings…</p>;
    const initial = view.settings;
    const c = draft ?? initial;
    function edit(patch: Partial<Settings>) {
        notice('');
        fail('');
        invalid('');
        setDraft({ ...c, ...patch });
    }
    function discard() {
        if (review) set(review.latest);
        setReview(undefined);
        setDraft(undefined);
        setLimit(undefined);
        invalid('');
        enable(!!(review?.latest.settings ?? initial).OIDC.Issuer);
        fail('');
        notice('');
    }
    function rebase(latest: View, image: boolean, answers?: Answers) {
        const result = reconcile(initial, c, enabled, latest, answers);
        if (result.conflicts.length) {
            setReview({ latest, image, conflicts: result.conflicts });
            return;
        }
        setReview(undefined);
        set(latest);
        setDraft(result.settings);
        if (result.settings.DefaultStorageLimit !== c.DefaultStorageLimit) setLimit(undefined);
        enable(result.enabled);
        invalid('');
        if (image) fail('Settings refreshed. The image did not change. Choose it again to publish.');
        else if (Object.values(countChanges(latest.settings, result.settings, result.enabled)).some(Boolean))
            fail('Settings changed elsewhere. Review your merged draft before saving.');
        else notice('Settings are up to date.');
    }
    async function recover(error: ApiError, image = false) {
        try {
            const latest = await api<View>('/admin/settings');
            if (latest.settings.Revision === initial.Revision) return fail(error.message);
            refresh();
            rebase(latest, image);
        } catch {
            fail('Could not load the latest settings. Your edits are still here. Try again.');
        }
    }
    async function upload(field: ImageField, file?: File | 'pocket-id') {
        const label = {
            Icon: 'application icon',
            Favicon: 'favicon',
            ProviderIcon: 'provider icon',
            Wallpaper: 'wallpaper',
        }[field];
        const action = file ? 'Publish image' : field === 'Wallpaper' ? 'Remove' : 'Reset';
        saving(true);
        fail('');
        notice('');
        try {
            const source = file === 'pocket-id' ? await (await fetch('/pocket-id.svg')).blob() : file;
            if (source && source.size > 8 * 1024 * 1024) throw Error('Choose an image up to 8 MiB.');
            const image =
                source && field !== 'Wallpaper' ? await iconPNG(source, field === 'Icon' ? 512 : 64) : source;
            if (image && field === 'Wallpaper') {
                const src = URL.createObjectURL(image);
                try {
                    const preview = new Image();
                    preview.src = src;
                    await preview.decode();
                } catch {
                    throw Error('Choose a readable PNG, JPEG or WebP image.');
                } finally {
                    URL.revokeObjectURL(src);
                }
            }
            ask({
                title: (image ? 'Publish' : action) + ' ' + label + '?',
                icon: image ? Upload : undefined,
                action,
                children: image ? (
                    <>
                        <ImagePreview image={image} label={label} />
                        <p>This image becomes public immediately. Other edits stay in your draft.</p>
                        {c.Appearance[field] && <p>Discard cannot restore the current {label}.</p>}
                    </>
                ) : (
                    'This removes the current ' +
                    label +
                    ' for everyone immediately. Discard cannot restore it.'
                ),
                confirm: () => publishImage(field, image),
            });
        } catch (e) {
            fail(message(e));
        } finally {
            saving(false);
        }
    }
    async function publishImage(field: ImageField, image?: Blob) {
        saving(true);
        fail('');
        notice('');
        try {
            const endpoint = field === 'ProviderIcon' ? 'provider-icon' : field.toLowerCase();
            const updated = await api<View>(
                '/admin/' + endpoint + '?revision=' + c.Revision,
                image,
                image ? 'PUT' : 'DELETE',
            );
            // Discard must retain the image and revision that were just published.
            set(updated);
            setDraft(
                (current) =>
                    current && {
                        ...current,
                        Revision: updated.settings.Revision,
                        Appearance: {
                            ...current.Appearance,
                            [field]: updated.settings.Appearance[field],
                            ...(field === 'Wallpaper' && {
                                WallpaperHidden: false,
                                ...(current.Appearance.Background.startsWith('#') &&
                                    !hexColour.test(current.Appearance.Background) && {
                                        Background: updated.settings.Appearance.Background,
                                    }),
                            }),
                        },
                    },
            );
            refresh();
            notice(field === 'ProviderIcon' ? 'Provider icon updated' : field + ' updated');
        } catch (e) {
            if (e instanceof ApiError && e.status === 409) await recover(e, true);
            else fail(message(e));
        } finally {
            saving(false);
        }
    }
    function save(e: FormEvent) {
        e.preventDefault();
        if (busy || !count || review) return;
        if (!Number.isInteger(c.SessionHours) || c.SessionHours < 1 || c.SessionHours > 8760)
            return problem('Server', '[name=hours]', 'Session lifetime must be 1–8760 whole hours.');
        if (!Number.isSafeInteger(c.DefaultStorageLimit))
            return problem('Server', '[aria-label="Storage amount"]', 'Enter a valid default storage limit.');
        if (enabled) {
            const issue = providerProblem(c.OIDC);
            if (issue) return problem('Sign-in', '[name=' + issue[0] + ']', issue[1]);
        }
        for (const [key, font] of [
            ['bodyFont', c.Appearance.Font],
            ['headingFont', c.Appearance.HeadingFont],
        ]) {
            if (!font.trim() || new TextEncoder().encode(font).length > 128 || /[();{}]/.test(font))
                return problem('Appearance', '[name=' + key + ']', 'Enter a valid font family.');
        }
        const invalidColour = colourProblem(c.Appearance);
        if (invalidColour) {
            if (invalidColour.scheme) setScheme(invalidColour.scheme);
            return problem('Appearance', '[name=' + invalidColour.key + ']', 'Enter a six-digit hex colour.');
        }
        const o = enabled ? normalized(c.OIDC) : empty;
        // Display-only updates keep existing sessions. Match the server's session invalidation rule.
        const previous = normalized({ ...initial.OIDC, Name: o.Name });
        if ((initial.OIDC.Issuer || o.Only) && JSON.stringify(previous) !== JSON.stringify(o)) {
            ask({
                title: 'Change sign-in settings?',
                icon: KeyRound,
                action: 'Save changes',
                children: o.Only
                    ? 'Everyone will be signed out, including you. Only accounts allowed by the provider will be able to sign in.'
                    : 'All users signed in through OpenID Connect will be signed out and pending sign-ins will be cancelled.',
                confirm: () => publishSettings(o),
            });
            return;
        }
        publishSettings(o);
    }
    async function publishSettings(o: Identity) {
        saving(true);
        fail('');
        notice('');
        try {
            const updated = await api<View>('/admin/settings', { ...c, OIDC: o }, 'PUT');
            set(updated);
            setDraft(undefined);
            setLimit(undefined);
            enable(!!updated.settings.OIDC.Issuer);
            notice('Settings saved');
            refresh();
        } catch (e) {
            const reason = message(e);
            if (e instanceof ApiError && e.status === 409) await recover(e);
            else if (/issuer|provider discovery/i.test(reason)) problem('Sign-in', '[name=issuer]', reason);
            else if (/secret/i.test(reason)) problem('Sign-in', '[name=client-secret]', reason);
            else fail(reason);
        } finally {
            saving(false);
        }
    }
    return (
        <form id="settings-form" {...unsaved} onSubmit={save}>
            {review && (
                <ConflictReview
                    conflicts={review.conflicts}
                    image={review.image}
                    discard={discard}
                    resolve={(answers) => rebase(review.latest, review.image, answers)}
                />
            )}
            <fieldset disabled={busy || !!review} className="stack settings">
                <div className="settings-nav" role="group" aria-label="Server settings">
                    {[Palette, Stamp, KeyRound, Settings2].map((I, i) => {
                        const title = ['Appearance', 'Branding', 'Sign-in', 'Server'][i];
                        return (
                            <button
                                key={title}
                                type="button"
                                aria-pressed={section === title}
                                data-modified={changes[title] || undefined}
                                aria-description={changes[title] ? 'Unsaved changes' : undefined}
                                onClick={() => {
                                    if (title !== section && field) {
                                        invalid('');
                                        fail('');
                                    }
                                    select(title);
                                }}
                            >
                                <I />
                                {title}
                            </button>
                        );
                    })}
                </div>
                {section === 'Appearance' ? (
                    <StyleEditor
                        scheme={scheme}
                        setScheme={setScheme}
                        value={c.Appearance}
                        change={(Appearance) => edit({ Appearance })}
                        wallpaper={(file) => upload('Wallpaper', file)}
                    />
                ) : section === 'Branding' ? (
                    <BrandingEditor
                        value={c.Appearance}
                        change={(Appearance) => edit({ Appearance })}
                        upload={upload}
                        busy={busy}
                    />
                ) : section === 'Sign-in' ? (
                    <>
                        <label>
                            <input
                                type="checkbox"
                                checked={enabled}
                                onChange={(e) => {
                                    enable(e.target.checked);
                                    fail('');
                                    notice('');
                                }}
                            />
                            Enable OpenID Connect
                        </label>
                        {enabled && (
                            <Provider
                                callback={view.callback}
                                revision={c.Revision}
                                onStale={async (error) => {
                                    saving(true);
                                    try {
                                        await recover(error);
                                    } finally {
                                        saving(false);
                                    }
                                }}
                                problem={(field, reason) =>
                                    problem('Sign-in', '[name=' + field + ']', reason)
                                }
                                value={c.OIDC}
                                hasSecret={view.hasSecret}
                                providerIcon={{
                                    src: c.Appearance.ProviderIcon,
                                    busy,
                                    change: (file) => upload('ProviderIcon', file),
                                }}
                                set={(OIDC) => edit({ OIDC })}
                            />
                        )}
                        <small>
                            Changing the provider name or icon keeps sessions active. Other provider changes
                            sign out OIDC users. OIDC-only mode also signs out local accounts.
                        </small>
                    </>
                ) : (
                    <>
                        <label>
                            Session lifetime in hours
                            <input
                                required
                                type="number"
                                min={1}
                                max={8760}
                                name="hours"
                                aria-describedby={
                                    field === '[name=hours]' && error ? 'hours-error' : undefined
                                }
                                aria-invalid={field === '[name=hours]' && !!error}
                                value={c.SessionHours || ''}
                                onChange={(e) => edit({ SessionHours: +e.target.value })}
                            />
                        </label>
                        {field === '[name=hours]' && error ? (
                            <small role="alert" id="hours-error">
                                {error}
                            </small>
                        ) : (
                            <small>Applies to new sign-ins.</small>
                        )}
                        <StorageLimit
                            value={limit ?? storageDraft(c.DefaultStorageLimit)}
                            change={(next) => {
                                setLimit(next);
                                edit({ DefaultStorageLimit: storageBytes(next) ?? 0 });
                            }}
                        />
                        <small>
                            Applies to each account unless a group or user limit overrides it. Set overrides
                            under Groups and Users.
                        </small>
                        <label>
                            <input
                                type="checkbox"
                                checked={c.Deduplicate}
                                onChange={(e) => edit({ Deduplicate: e.target.checked })}
                            />
                            Deduplicate storage with hard links
                        </label>
                        <small>
                            Only identical uploads by the same user on the same volume are eligible. External
                            edits to linked files affect all linked names.
                        </small>
                        <div className="hint">
                            Manage directory paths under Volumes.
                            {view.storageBase && <code>Storage boundary · {view.storageBase}</code>}
                            {view.personalBase && (
                                <code>Personal storage · {view.personalBase}/.lunaris-homes</code>
                            )}
                        </div>
                    </>
                )}
            </fieldset>
            {dialog}
            <SaveBar
                target={footer}
                count={review ? 0 : count}
                scope={Object.keys(changes)
                    .filter((tab) => changes[tab])
                    .join(' · ')}
                busy={busy}
                discard={discard}
                error={section === 'Server' && field === '[name=hours]' ? '' : error}
                notice={saved}
            />
        </form>
    );
}
