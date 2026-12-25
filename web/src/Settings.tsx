import { useConfirmation } from './Confirmation';
import { StorageLimit, storageBytes, storageDraft } from './Storage';
import { SaveBar, useSaveNotice } from './SaveBar';
import { useUnsavedChanges } from './navigation';
import { Button, Select, Icon, Slider, LoadError } from './controls';
import { useState, useEffect, useRef, type FormEvent, type CSSProperties } from 'react';
import {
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
import { Brand, BrandingEditor, iconPNG, ProviderLabel, ImagePicker, type ImageField } from './Branding';
import { Themes, fontFamily } from './ui';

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
function Provider({
    value: o,
    set,
    callback,
    hasSecret = false,
    setup = false,
    providerIcon,
}: {
    value: Identity;
    set: (o: Identity) => void;
    callback: string;
    hasSecret?: boolean;
    setup?: boolean;
    providerIcon?: { src: string; busy: boolean; change: (file?: File | 'pocket-id') => void };
}) {
    const change = (delta: Partial<Identity>) => set({ ...o, ...delta });
    return (
        <div className="stack provider">
            <div className="hint">
                Register this callback URL with your provider<code>{callback}</code>
            </div>
            <label>
                Provider name
                <input
                    maxLength={48}
                    placeholder="OpenID Connect"
                    value={o.Name}
                    onChange={(e) => change({ Name: e.target.value })}
                />
            </label>
            {providerIcon ? (
                <>
                    <div className="field-pair provider-images">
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
                        <div className="provider-preview">
                            <div className={'btn login-action ' + (o.Only ? 'primary' : 'secondary')}>
                                <ProviderLabel name={o.Name} icon={providerIcon.src} />
                            </div>
                        </div>
                    </div>
                    <small>
                        Choose the Pocket ID logo or upload your own image up to 8 MiB. Icon changes are
                        public and apply immediately.
                    </small>
                </>
            ) : (
                <small className="provider-label">
                    <ProviderLabel name={o.Name} />
                </small>
            )}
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
            <div className="field-pair">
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
                <label>
                    Allowed groups
                    <input
                        placeholder="All identities"
                        value={o.Allowed?.join(',') || ''}
                        onChange={(e) => change({ Allowed: e.target.value.split(',') })}
                    />
                </label>
            </div>
            <small>
                Separate names with commas. Administrators also need a match when you restrict allowed groups.
            </small>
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
            {o.Only && (
                <div className="hint">
                    Local sign-in will be disabled. Confirm your provider includes the administrator group in
                    its claims.
                </div>
            )}
        </div>
    );
}

export function Setup({ profile, refresh }: { profile: Profile; refresh: () => void }) {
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
        if (invalid)
            document.querySelector<HTMLInputElement>('.setup-card [name="' + invalid + '"]')?.focus();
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
    const labels = ['Access', 'Storage', 'Sign-in'];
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
                if (length(password) < 12 || length(password) > 72)
                    return problem(
                        0,
                        'password',
                        'Use 12–72 bytes. Some characters take more than one byte.',
                    );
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
            refresh();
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
                    {['Set up Lunaris', 'Connect your files', 'Configure sign-in'][step]}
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
                                            <input
                                                type="password"
                                                autoComplete="new-password"
                                                required
                                                placeholder="12–72 bytes"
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
                                setup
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

function StyleEditor({
    value: a,
    change,
    wallpaper,
    busy,
}: {
    value: Appearance;
    change: (a: Appearance) => void;
    wallpaper: (f?: File) => void;
    busy: boolean;
}) {
    const picker = useRef<HTMLInputElement>(null);
    const update = (patch: Partial<Appearance>) => change({ ...a, ...patch });
    return (
        <>
            <div
                className="appearance-preview"
                style={
                    {
                        background: a.Wallpaper
                            ? 'url(' + a.Wallpaper + ') center / cover'
                            : a.Background || 'url(/dusk.svg) center / cover',
                        '--font': fontFamily(a.Font),
                        '--heading-font': fontFamily(a.HeadingFont),
                        '--base': a.Base,
                        '--opacity': a.Opacity + '%',
                        '--blur': a.Blur + 'px',
                    } as CSSProperties
                }
            >
                <div>
                    <span style={{ background: a.Accent }}>
                        <FolderOpen />
                    </span>
                    <div>
                        <strong>Shared storage</strong>
                        <small>12 items</small>
                    </div>
                </div>
            </div>
            <div className="field-pair">
                {(['Base', 'Accent'] as const).map((k) => (
                    <label key={k}>
                        {k} colour
                        <div className="picker">
                            <input
                                aria-label={k + ' colour'}
                                type="color"
                                value={a[k]}
                                onChange={(e) => update({ [k]: e.target.value })}
                            />
                            <code>{a[k]}</code>
                        </div>
                    </label>
                ))}
            </div>
            <div className="field-pair">
                <label>
                    Font family
                    <input
                        list="fonts"
                        name="bodyFont"
                        value={a.Font}
                        required
                        onChange={(e) => update({ Font: e.target.value })}
                    />
                </label>
                <label>
                    Heading font
                    <input
                        list="fonts"
                        name="headingFont"
                        value={a.HeadingFont}
                        required
                        onChange={(e) => update({ HeadingFont: e.target.value })}
                    />
                </label>
            </div>
            <datalist id="fonts">
                {['DM Sans', 'Inter', 'Fraunces', 'system-ui', 'Georgia', 'Avenir Next', 'Arial'].map((f) => (
                    <option key={f}>{f}</option>
                ))}
            </datalist>
            <label>
                Background colour or gradient
                <input
                    placeholder="Default illustration"
                    name="background"
                    value={a.Background}
                    onChange={(e) => update({ Background: e.target.value })}
                />
            </label>
            <div className="field-pair">
                <Slider
                    label="Opacity"
                    unit="%"
                    min={80}
                    max={100}
                    value={a.Opacity}
                    onChange={(Opacity) => update({ Opacity })}
                />
                <Slider
                    label="Blur"
                    unit="px"
                    min={0}
                    max={80}
                    value={a.Blur}
                    onChange={(Blur) => update({ Blur })}
                />
            </div>
            <div className="hint stack">
                <div className="between">
                    <strong>Wallpaper</strong>
                    <div className="flex items-center gap-1">
                        {a.Wallpaper && (
                            <Button tone="quiet" compact disabled={busy} onClick={() => wallpaper()}>
                                Remove
                            </Button>
                        )}
                        <Button
                            tone="secondary"
                            compact
                            disabled={busy}
                            onClick={() => picker.current?.click()}
                        >
                            {a.Wallpaper ? 'Replace' : 'Upload image'}
                        </Button>
                        <input
                            ref={picker}
                            disabled={busy}
                            hidden
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) wallpaper(file);
                                e.target.value = '';
                            }}
                        />
                    </div>
                </div>
                <small>
                    Wallpaper changes are immediate and visible on the sign-in page. JPEG, PNG or WebP up to 8
                    MiB. A wallpaper overrides the background.
                </small>
            </div>
        </>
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
        setDraft(undefined);
        setLimit(undefined);
        invalid('');
        enable(!!initial.OIDC.Issuer);
        fail('');
        notice('');
    }
    function upload(field: ImageField, file?: File | 'pocket-id') {
        if (!c.Appearance[field]) return publishImage(field, file);
        const label = {
            Icon: 'application icon',
            Favicon: 'favicon',
            ProviderIcon: 'provider icon',
            Wallpaper: 'wallpaper',
        }[field];
        const action = file ? 'Replace' : field === 'Wallpaper' ? 'Remove' : 'Reset';
        ask({
            title: action + ' ' + label + '?',
            action,
            children:
                'The current ' +
                label +
                ' will be removed immediately for everyone. Discard cannot restore it.',
            confirm: () => publishImage(field, file),
        });
    }
    async function publishImage(field: ImageField, file?: File | 'pocket-id') {
        saving(true);
        fail('');
        notice('');
        try {
            const source = file === 'pocket-id' ? await (await fetch('/pocket-id.svg')).blob() : file;
            const image =
                source && field !== 'Wallpaper' ? await iconPNG(source, field === 'Icon' ? 512 : 64) : source;
            const endpoint = field === 'ProviderIcon' ? 'provider-icon' : field.toLowerCase();
            const updated = await api<View>(
                '/admin/' + endpoint + '?revision=' + c.Revision,
                image,
                file ? 'PUT' : 'DELETE',
            );
            // Discard must retain the image and revision that were just published.
            set(updated);
            setDraft(
                (current) =>
                    current && {
                        ...current,
                        Revision: updated.settings.Revision,
                        Appearance: { ...current.Appearance, [field]: updated.settings.Appearance[field] },
                    },
            );
            refresh();
            notice(field === 'ProviderIcon' ? 'Provider icon updated' : field + ' updated');
        } catch (e) {
            fail(message(e));
        } finally {
            saving(false);
        }
    }
    function save(e: FormEvent) {
        e.preventDefault();
        if (busy || !count) return;
        if (!Number.isInteger(c.SessionHours) || c.SessionHours < 1 || c.SessionHours > 8760)
            return problem('Server', '[name=hours]', 'Session lifetime must be 1–8760 whole hours.');
        if (!Number.isSafeInteger(c.DefaultStorageLimit))
            return problem('Server', '[aria-label="Storage amount"]', 'Enter a valid default storage limit.');
        if (enabled) {
            const o = normalized(c.OIDC);
            if (!o.Issuer) return problem('Sign-in', '[name=issuer]', 'Enter an issuer URL.');
            if (!o.Client) return problem('Sign-in', '[name=client]', 'Enter a client ID.');
            if (o.Only && !o.Admin?.length)
                return problem('Sign-in', '[name=admins]', 'Enter an administrator group.');
            if (!o.Claim.trim()) return problem('Sign-in', '[name=claim]', 'Enter a group claim.');
            if (!o.Scopes.includes('openid'))
                return problem('Sign-in', '[name=scopes]', 'Include openid in the scopes.');
        }
        for (const [key, font] of [
            ['bodyFont', c.Appearance.Font],
            ['headingFont', c.Appearance.HeadingFont],
        ]) {
            if (!font.trim() || new TextEncoder().encode(font).length > 128 || /[();{}]/.test(font))
                return problem('Appearance', '[name=' + key + ']', 'Enter a valid font family.');
        }
        if (c.Appearance.Background && !CSS.supports('background', c.Appearance.Background))
            return problem('Appearance', '[name=background]', 'Enter a hex colour or gradient.');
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
            if (/gradient/i.test(reason)) problem('Appearance', '[name=background]', reason);
            else if (/issuer|provider discovery/i.test(reason)) problem('Sign-in', '[name=issuer]', reason);
            else if (/secret/i.test(reason)) problem('Sign-in', '[name=client-secret]', reason);
            else fail(reason);
        } finally {
            saving(false);
        }
    }
    return (
        <form id="settings-form" {...unsaved} onSubmit={save}>
            <fieldset disabled={busy} className="stack settings">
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
                        value={c.Appearance}
                        change={(Appearance) => edit({ Appearance })}
                        busy={busy}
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
                count={count}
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
