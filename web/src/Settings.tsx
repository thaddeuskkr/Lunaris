import { arrive, fadeIn, useTabIndicator, useChangeMotion, useSizeMotion } from './motion';
import { FieldReveal } from './Reveal';
import { useConfirmation } from './Confirmation';
import { PrivateLocation, StorageLimit, storageBytes, storageDraft } from './Storage';
import { BrowseFields, browseLabels } from './Browsing';
import { focusField, SaveBar, useSaveNotice } from './SaveBar';
import {
    isServerSection,
    serverSections,
    useUnsavedChanges,
    type ServerSection,
    type Workspace,
} from './navigation';
import './settings.css';
import {
    Progress,
    Button,
    CopyButton,
    ResultButton,
    Select,
    Icon,
    LoadError,
    PasswordInput,
    passwordRequirements,
} from './controls';
import { useState, useEffect, useLayoutEffect, useRef, type FormEvent } from 'react';
import {
    ExternalLink,
    Upload,
    ArrowRight,
    Check,
    Plus,
    X,
    HardDrive,
    KeyRound,
    FolderOpen,
} from 'lucide-react';
import { api, ApiError, bytes, chunkOptions, message, type Profile, type UploadConcurrency } from './api';
import {
    Brand,
    branding,
    BrandingEditor,
    currentScheme,
    iconPNG,
    iconUsage,
    imageFields,
    ProviderLabel,
    ImagePicker,
    ImagePreview,
    SchemePicker,
    type ImageField,
    type SchemeProps,
} from './Branding';
import { Themes } from './ui';
import { StyleEditor, colourProblem, colourLabels } from './Appearance';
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
const uploadLabels = {
    Hashing: 'Files hashing at once',
    RegisterAhead: 'Files to register ahead',
    Parallel: 'Default files in parallel',
    Verifying: 'Files verifying per tab',
    Chunks: 'Default chunks per file',
    MaxParallel: 'Maximum files in parallel',
    MaxChunks: 'Maximum chunks per file',
    ServerVerifications: 'Server-wide verifications',
} satisfies Record<keyof UploadConcurrency, string>;
const finderFields = [
    {
        key: 'LimitMiB',
        label: 'Finder metadata limit (MiB)',
        min: 1,
        max: 1048576,
        hint: 'Shared across all accounts. Oldest unlocked views are removed first.',
    },
    {
        key: 'ExpiryDays',
        label: 'Expire after (days)',
        min: 0,
        max: 3650,
        hint: 'Counted from the last save. Set to 0 to disable expiry.',
    },
] as const;
const rawFields = [
    { key: 'MaxFileMiB', label: 'Max file size (MiB)', max: 256 },
    { key: 'TimeoutSeconds', label: 'Timeout (seconds)', max: 600 },
    { key: 'Concurrency', label: 'Concurrent previews', max: 8 },
] as const;
const passwordScopes = [
    ['Accounts', 'Local accounts'],
    ['SharedLinks', 'Shared links'],
] as const;
type Settings = {
    Revision: number;
    SessionHours: number;
    PasswordPolicies: Profile['passwordPolicies'];
    DefaultStorageLimit: number;
    UploadInactivityDays: number;
    UploadRetries: number;
    UploadConcurrency: UploadConcurrency;
    WebDAVBlockDSStore: boolean;
    FinderMetadata: Record<(typeof finderFields)[number]['key'], number>;
    ThumbnailCacheMB: number;
    RAWPreviews: Record<(typeof rawFields)[number]['key'], number>;
    Browsing: Profile['browsing'];
    Appearance: Appearance;
    OIDC: Identity;
};
type View = {
    settings: Settings;
    hasSecret: boolean;
    callback: string;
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
    const code = useRef<HTMLElement>(null);
    return (
        <div className="callback-url">
            <p>Register this URL with your provider. Each domain has its own callback URL.</p>
            <div className="flex max-w-full flex-wrap items-center gap-2">
                <code ref={code} tabIndex={0} className="min-w-0 flex-1">
                    {callback}
                </code>
                <CopyButton
                    compact
                    value={callback}
                    label="Copy callback URL"
                    confirmation="Callback URL copied"
                    manual={() => {
                        const selection = window.getSelection();
                        if (!code.current || !selection)
                            return 'Clipboard unavailable. Select and copy the full URL above.';
                        code.current.focus();
                        selection.selectAllChildren(code.current);
                        return 'Clipboard unavailable. Use Copy on the selected URL.';
                    }}
                />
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
    providerIcon?: SchemeProps & {
        appearance: Appearance;
        busy: boolean;
        upload: (field: ImageField, file?: File | 'pocket-id') => void;
    };
    problem: (field: string, reason: string) => void;
}) {
    const setup = token !== undefined;
    const iconField = providerIcon?.scheme === 'dark' ? 'DarkProviderIcon' : 'ProviderIcon';
    const icon = providerIcon && branding(providerIcon.appearance, providerIcon.scheme).providerIcon;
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
                    <p>Checks groups and admin access in a new tab without saving.</p>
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
                <div className="between brand-heading">
                    Sign-in button preview
                    {providerIcon && (
                        <SchemePicker scheme={providerIcon.scheme} setScheme={providerIcon.setScheme} />
                    )}
                </div>
                <div className={providerIcon ? 'field-pair provider-images' : 'provider-images'}>
                    <div className="provider-preview" data-preview={providerIcon?.scheme}>
                        <div className={'btn login-action ' + (o.Only ? 'primary' : 'secondary')}>
                            <ProviderLabel name={o.Name} icon={icon} />
                        </div>
                    </div>
                    {providerIcon && (
                        <ImagePicker
                            label={imageFields[iconField].label}
                            src={icon || ''}
                            scheme={providerIcon.scheme}
                            custom={!!providerIcon.appearance[iconField]}
                            busy={providerIcon.busy}
                            change={(file) => providerIcon.upload(iconField, file)}
                        >
                            <Button
                                compact
                                tone="secondary"
                                disabled={providerIcon.busy}
                                onClick={() => providerIcon.upload(iconField, 'pocket-id')}
                            >
                                <img src="/pocket-id.svg" className="provider-icon" alt="" />
                                Pocket ID
                            </Button>
                        </ImagePicker>
                    )}
                </div>
                {providerIcon && (
                    <small>
                        {iconUsage(
                            providerIcon.appearance.ProviderIcon,
                            providerIcon.appearance.DarkProviderIcon,
                        )}{' '}
                        Choose Pocket ID or an image up to 8 MiB. Publishing makes the icon public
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
    const [personalBase, setPersonalBase] = useState('');
    const [volumes, roots] = useState(
        profile.hasVolumes ? [] : [{ name: 'Shared storage', path: './storage' }],
    );
    function editVolume(index: number, field: 'name' | 'path', value: string) {
        roots(volumes.map((volume, i) => (i === index ? { ...volume, [field]: value } : volume)));
    }
    const firstPath = profile.hasVolumes ? '' : volumes[0]?.path;
    const [busy, saving] = useState(false),
        [error, fail] = useState('');
    const heading = useRef<HTMLHeadingElement>(null);
    const started = useRef(false);
    const [invalid, focus] = useState('');
    useEffect(() => {
        if (!invalid) return;
        const input = document.querySelector<HTMLInputElement>('.setup-card [name="' + invalid + '"]');
        if (input) focusField(input, true);
    }, [invalid, error, step]);
    const form = useChangeMotion<HTMLFormElement>(step, arrive);
    const measure = useSizeMotion(step);
    function problem(page: number, field: string, reason: string) {
        if (page !== step) measure(form.current);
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
        measure(form.current);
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
                personalBase,
                oidc: mode === 'local' ? empty : normalized({ ...o, Only: mode === 'only' }),
            });
            key('');
            pass('');
            provider(empty);
            onComplete(mode === 'only' || profile.hasAdmin ? '' : username.trim());
        } catch (e) {
            const reason = message(e);
            if (e instanceof ApiError && e.failedIndex === -1) problem(1, 'personalBase', reason);
            else if (e instanceof ApiError && e.failedIndex !== undefined)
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
            <section ref={arrive} className="glass setup-card">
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
                            <span>{i < step ? <Check ref={arrive} /> : i + 1}</span>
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
                <form className="stack" ref={form} onSubmit={submit}>
                    {step === 0 && (
                        <>
                            <p className="muted">Find the one-time token in the server log.</p>
                            <label>
                                Setup token
                                <input
                                    type="password"
                                    required
                                    name="token"
                                    value={token}
                                    onChange={(e) => key(e.target.value)}
                                    autoComplete="off"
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
                                    <p className="hint">Your local administrator account stays active.</p>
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
                                                policy={profile.passwordPolicies.Accounts}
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
                                Enter writable directories on the server. For Docker, use paths inside the
                                container.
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
                                            onChange={(e) => editVolume(i, 'name', e.target.value)}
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
                                            onChange={(e) => editVolume(i, 'path', e.target.value)}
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
                            <small>Only ./storage is created automatically.</small>
                            {profile.hasHomes ? (
                                <small>
                                    Private drives stay in place. Move them later in Administration → Volumes.
                                </small>
                            ) : (
                                <PrivateLocation
                                    mode="setup"
                                    value={personalBase}
                                    change={setPersonalBase}
                                    fallback={firstPath}
                                    paths={volumes.map((v) => v.path)}
                                />
                            )}
                        </>
                    )}
                    {step === 2 &&
                        (mode === 'local' ? (
                            <>
                                <p className="muted">
                                    Sign in as administrator after setup. You can enable OpenID Connect later.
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
                                    <div className="line">
                                        <HardDrive />
                                        <div className="min-w-0">
                                            <strong>Private files</strong>
                                            <small className="break-all">
                                                {personalBase || firstPath || 'Existing location'}
                                            </small>
                                        </div>
                                    </div>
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
                    <div className="setup-actions flex flex-wrap gap-3 mt-2">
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

const serverTabs = ['General', 'Thumbnails', 'RAW previews', 'Browsing'] as const;
type ServerTab = (typeof serverTabs)[number];

function LimitFields<K extends string>({
    prefix,
    fields,
    values,
    change,
    field,
    error,
}: {
    prefix: string;
    fields: readonly { key: K; label: string; min?: number; max: number; hint?: string }[];
    values: Record<K, number>;
    change: (next: Record<K, number>) => void;
    field?: string;
    error: string;
}) {
    return (
        <div className={'settings-limits ' + prefix + '-limits'}>
            {fields.map(({ key, label, min = 1, max, hint }) => {
                const name = prefix + key;
                const invalid = field === '[name=' + name + ']' && !!error;
                return (
                    <label key={key}>
                        {label}
                        <input
                            type="number"
                            inputMode="numeric"
                            name={name}
                            aria-label={label}
                            aria-describedby={name + '-hint'}
                            aria-invalid={invalid}
                            min={min}
                            max={max}
                            required
                            value={Number.isNaN(values[key]) ? '' : values[key]}
                            onChange={(e) => change({ ...values, [key]: e.target.valueAsNumber })}
                        />
                        <small role={invalid ? 'alert' : undefined} id={name + '-hint'}>
                            {invalid ? error : (hint ?? min + '–' + max)}
                        </small>
                    </label>
                );
            })}
        </div>
    );
}

function UploadFields({
    value,
    change,
}: {
    value: UploadConcurrency;
    change: (next: UploadConcurrency) => void;
}) {
    function field(key: keyof UploadConcurrency, choices: number[]) {
        function select(n: number) {
            const next = { ...value, [key]: n };
            if (key === 'MaxParallel') next.Parallel = Math.min(next.Parallel, n);
            if (key === 'MaxChunks') next.Chunks = Math.min(next.Chunks, n);
            change(next);
        }
        return (
            <label>
                {uploadLabels[key]}
                <Select name={'upload' + key} value={value[key]} onChange={(e) => select(+e.target.value)}>
                    {choices.map((n) => (
                        <option key={n} value={n}>
                            {n || 'Off'}
                        </option>
                    ))}
                </Select>
            </label>
        );
    }
    const range = (max: number) => Array.from({ length: max }, (_, i) => i + 1);
    return (
        <>
            <h2>Upload concurrency</h2>
            <fieldset className="upload-limits">
                <legend>Per signed-in tab</legend>
                <div>
                    {field('Hashing', range(4))}
                    {field('RegisterAhead', [0, ...range(6)])}
                    {field('Verifying', range(4))}
                </div>
            </fieldset>
            <small>Registration reserves storage and counts toward hourly limits.</small>
            <fieldset className="upload-limits">
                <legend>Account defaults</legend>
                <div>
                    {field('Parallel', range(value.MaxParallel))}
                    {field(
                        'Chunks',
                        chunkOptions.filter((n) => n <= value.MaxChunks),
                    )}
                </div>
            </fieldset>
            <small>
                {value.Parallel} {value.Parallel === 1 ? 'file' : 'files'} × {value.Chunks}{' '}
                {value.Chunks === 1 ? 'chunk' : 'chunks'} · up to {value.Parallel * value.Chunks}{' '}
                {value.Parallel * value.Chunks === 1 ? 'request' : 'requests'} per tab
                {value.Parallel * value.Chunks > 5 && ' (5 on HTTP/1)'}
            </small>
            <details className="tuning">
                <summary>Account and server limits</summary>
                <fieldset className="upload-limits">
                    <legend>Account limits</legend>
                    <div>
                        {field('MaxParallel', range(6))}
                        {field('MaxChunks', chunkOptions)}
                    </div>
                    <small>Lower limits also cap defaults and account overrides.</small>
                </fieldset>
                <div className="upload-limits">
                    <div>{field('ServerVerifications', range(32))}</div>
                    <small>
                        Shared by all users and guests. Guest tabs upload one file and register up to one
                        ahead.
                    </small>
                </div>
            </details>
        </>
    );
}

function serverChanges(initial: Settings, current: Settings) {
    return {
        General:
            Number(initial.SessionHours !== current.SessionHours) +
            Number(initial.DefaultStorageLimit !== current.DefaultStorageLimit) +
            Number(initial.UploadInactivityDays !== current.UploadInactivityDays) +
            Number(initial.UploadRetries !== current.UploadRetries) +
            Number(initial.WebDAVBlockDSStore !== current.WebDAVBlockDSStore) +
            changed(initial.FinderMetadata, current.FinderMetadata) +
            changed(initial.UploadConcurrency, current.UploadConcurrency),
        Thumbnails: Number(initial.ThumbnailCacheMB !== current.ThumbnailCacheMB),
        'RAW previews': changed(initial.RAWPreviews, current.RAWPreviews),
        Browsing: changed(initial.Browsing, current.Browsing),
    };
}

function ServerTabs({
    active,
    select,
    changes,
}: {
    active: ServerTab;
    select: (tab: ServerTab) => void;
    changes: Record<ServerTab, number>;
}) {
    const indicator = useTabIndicator(active);
    return (
        <div
            ref={indicator}
            className="editor-switch server-tabs"
            role="tablist"
            aria-label="Server settings"
        >
            {serverTabs.map((tab, i) => (
                <button
                    key={tab}
                    type="button"
                    role="tab"
                    id={'server-tab-' + i}
                    aria-selected={tab === active}
                    tabIndex={tab === active ? 0 : -1}
                    aria-controls="server-panel"
                    aria-description={changes[tab] ? changes[tab] + ' unsaved' : undefined}
                    onClick={() => select(tab)}
                    onKeyDown={(e) => {
                        const n = serverTabs.length;
                        const index = {
                            ArrowLeft: (i + n - 1) % n,
                            ArrowRight: (i + 1) % n,
                            Home: 0,
                            End: n - 1,
                        }[e.key];
                        if (index === undefined) return;
                        e.preventDefault();
                        select(serverTabs[index]);
                        document.getElementById('server-tab-' + index)?.focus();
                    }}
                >
                    {tab}
                    {!!changes[tab] && <span aria-hidden="true" />}
                </button>
            ))}
        </div>
    );
}

const settingsPages = Object.keys(serverSections) as ServerSection[];
const noChanges = { appearance: 0, branding: 0, 'sign-in': 0, server: 0 };
// Each setting counts once, including lists edited in a single input.
const changed = (a: object, b: object) => {
    const fields = a as Record<string, unknown>;
    return Object.entries(b).filter(([key, value]) =>
        Array.isArray(value)
            ? JSON.stringify(value) !== JSON.stringify(fields[key] ?? [])
            : (value ?? '') !== (fields[key] ?? ''),
    ).length;
};
function countChanges(initial: Settings, current: Settings, enabled: boolean) {
    const tabs = { ...noChanges };
    for (const key of Object.keys(current.Appearance) as (keyof Appearance)[]) {
        if (initial.Appearance[key] === current.Appearance[key]) continue;
        const branding = [
            'AppName',
            'LoginTitle',
            'LoginSubtitle',
            'TabTitle',
            'ShowUploadProgress',
            'ShowNowPlaying',
        ].includes(key);
        tabs[branding ? 'branding' : 'appearance']++;
    }
    tabs.server = Object.values(serverChanges(initial, current)).reduce((total, n) => total + n, 0);
    for (const [scope] of passwordScopes)
        tabs['sign-in'] += changed(initial.PasswordPolicies[scope], current.PasswordPolicies[scope]);
    if (!!initial.OIDC.Issuer !== enabled) tabs['sign-in']++;
    if (enabled) tabs['sign-in'] += changed(normalized(initial.OIDC), normalized(current.OIDC));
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
        // Published images always come from the latest server snapshot.
        if (Object.hasOwn(imageFields, key)) return;
        const label =
            (
                {
                    AppName: 'Application name',
                    LoginTitle: 'Sign-in heading',
                    LoginSubtitle: 'Sign-in subtitle',
                    TabTitle: 'Browser tab title',
                    ShowUploadProgress: 'Show upload progress',
                    ShowNowPlaying: 'Show song title and artist',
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
    const browsing = { ...saved.Browsing };
    function mergeBrowse<K extends keyof typeof browsing>(key: K) {
        browsing[key] = merge(browseLabels[key], base.Browsing[key], mine.Browsing[key], saved.Browsing[key]);
    }
    for (const key of Object.keys(browsing) as (keyof typeof browsing)[]) mergeBrowse(key);
    const finder = { ...saved.FinderMetadata };
    for (const { key, label } of finderFields) {
        finder[key] = merge(
            label,
            base.FinderMetadata[key],
            mine.FinderMetadata[key],
            saved.FinderMetadata[key],
        );
    }
    const raw = { ...saved.RAWPreviews };
    for (const { key, label } of rawFields) {
        raw[key] = merge(
            'RAW previews · ' + label,
            base.RAWPreviews[key],
            mine.RAWPreviews[key],
            saved.RAWPreviews[key],
        );
    }
    const uploads = { ...saved.UploadConcurrency };
    // A default and cap can each be valid in their own draft but impossible
    // together. Only group them when mixing the two versions could do that.
    const paired = new Set<keyof UploadConcurrency>();
    for (const [field, cap, label] of [
        ['Parallel', 'MaxParallel', 'Files in parallel'],
        ['Chunks', 'MaxChunks', 'Chunks per file'],
    ] as const) {
        const pair = (s: Settings) => [s.UploadConcurrency[field], s.UploadConcurrency[cap]] as const;
        const local = pair(mine),
            remote = pair(saved);
        if (local[0] <= remote[1] && remote[0] <= local[1]) continue;
        [uploads[field], uploads[cap]] = merge(
            label,
            pair(base),
            local,
            remote,
            ([value, max]) => `Default ${value} · Maximum ${max}`,
        );
        paired.add(field);
        paired.add(cap);
    }
    for (const key of Object.keys(uploadLabels) as (keyof UploadConcurrency)[]) {
        if (paired.has(key)) continue;
        uploads[key] = merge(
            uploadLabels[key],
            base.UploadConcurrency[key],
            mine.UploadConcurrency[key],
            saved.UploadConcurrency[key],
        );
    }
    const policies = { ...saved.PasswordPolicies };
    for (const [scope, label] of passwordScopes) {
        const before = base.PasswordPolicies[scope];
        const local = mine.PasswordPolicies[scope];
        const remote = saved.PasswordPolicies[scope];
        const policy = { ...remote };
        policy.MinBytes = merge(
            label + ' · Minimum length',
            before.MinBytes,
            local.MinBytes,
            remote.MinBytes,
            (bytes) => bytes + ' bytes',
        );
        for (const [key, description] of passwordRequirements)
            policy[key] = merge(label + ' · Require ' + description, before[key], local[key], remote[key]);
        policies[scope] = policy;
    }
    const settings: Settings = {
        ...saved,
        UploadConcurrency: uploads,
        PasswordPolicies: policies,
        FinderMetadata: finder,
        RAWPreviews: raw,
        Browsing: browsing,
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
        UploadInactivityDays: merge(
            'Inactive upload cleanup',
            base.UploadInactivityDays,
            mine.UploadInactivityDays,
            saved.UploadInactivityDays,
            (x) => (x ? x + (x === 1 ? ' day' : ' days') : 'Off'),
        ),
        UploadRetries: merge(
            'Automatic upload retries',
            base.UploadRetries,
            mine.UploadRetries,
            saved.UploadRetries,
            (x) => (x ? x + (x === 1 ? ' retry' : ' retries') : 'Off'),
        ),
        WebDAVBlockDSStore: merge(
            'Store Finder metadata separately',
            base.WebDAVBlockDSStore,
            mine.WebDAVBlockDSStore,
            saved.WebDAVBlockDSStore,
        ),
        ThumbnailCacheMB: merge(
            'Thumbnail cache limit',
            base.ThumbnailCacheMB,
            mine.ThumbnailCacheMB,
            saved.ThumbnailCacheMB,
            (x) => (x ? x + ' MB' : 'Off'),
        ),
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
            <p>Choose which values to keep. Your other edits stay in the draft.</p>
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

type CacheStatus =
    | { available: false; limit: number }
    | {
          available: true;
          limit: number;
          used: number;
          entries: number;
          rawPreviews: number;
          paused: boolean;
          hits: number;
          misses: number;
          queued: number;
          job: { state: string; checked: number; total: number; failed: number; manual: boolean };
      };

function ThumbnailJobs({
    status,
    busy,
    run,
}: {
    status: Extract<CacheStatus, { available: true }>;
    busy: boolean;
    run: (request: object) => Promise<void>;
}) {
    const [volume, setVolume] = useState('');
    const [path, setPath] = useState('');
    const [drives, setDrives] = useState<Profile['volumes']>();
    const [error, fail] = useState('');
    const { job, queued, hits, misses } = status;
    const working = job.state === 'running' || queued > 0;
    const states: Record<string, string> = {
        running: 'Generating',
        done: 'Scan complete',
        failed: 'Scan failed',
        incomplete: 'Scan incomplete',
        paused: 'Paused',
        stopped: 'Stopped',
        full: 'Cache full',
    };
    return (
        <details
            className="cache-jobs"
            onToggle={(e) => {
                if (e.currentTarget.open && !drives) {
                    api<Profile>('/me')
                        .then((p) => {
                            setDrives(p.volumes);
                            fail('');
                        })
                        .catch((e) => fail(message(e)));
                }
            }}
        >
            <summary>
                Background generation{' '}
                <small>
                    {' '}
                    ·{' '}
                    {working
                        ? job.state === 'running'
                            ? job.checked.toLocaleString() + ' of ' + job.total.toLocaleString()
                            : 'Queued'
                        : states[job.state] || 'Idle'}
                </small>
            </summary>
            <div className="stack">
                <small>
                    {hits + misses
                        ? Math.round((hits / (hits + misses)) * 100) +
                          '% cache hits · ' +
                          hits.toLocaleString() +
                          ' hits · ' +
                          misses.toLocaleString() +
                          ' misses'
                        : 'No thumbnail requests yet'}
                    . Counts include memory and disk hits since startup or clearing.
                </small>
                {job.state && (
                    <div>
                        <span>
                            {job.manual ? 'Requested scan' : 'Automatic scan'} ·{' '}
                            {job.checked.toLocaleString()} of {job.total.toLocaleString()} photos checked
                        </span>
                        {job.state === 'running' && !!job.total && (
                            <Progress aria-label="Thumbnail generation" value={job.checked} max={job.total} />
                        )}
                        <small>
                            {Math.max(0, job.total - job.checked).toLocaleString()} remaining ·{' '}
                            {job.failed.toLocaleString()} unavailable · {queued} queued
                        </small>
                    </div>
                )}
                <label>
                    Scan for missing thumbnails
                    <Select
                        value={volume}
                        onChange={(e) => {
                            setVolume(e.target.value);
                            setPath('');
                        }}
                    >
                        <option value="">All drives</option>
                        {drives?.map((d) => (
                            <option key={d.ID} value={d.ID}>
                                {d.Name}
                            </option>
                        ))}
                    </Select>
                </label>
                {volume && (
                    <label>
                        Prioritize a folder
                        <input
                            value={path}
                            placeholder="Whole drive"
                            onChange={(e) => setPath(e.target.value)}
                        />
                    </label>
                )}
                {error && <small role="alert">{error}</small>}
                <small>
                    Repairs thumbnails and builds RAW previews from sensor data when a camera JPEG is missing.
                </small>
                <div className="flex flex-wrap gap-2">
                    <Button
                        tone="secondary"
                        disabled={
                            busy || !status.limit || status.paused || (job.manual && job.state === 'running')
                        }
                        onClick={() => run({ volume, path: path.replace(/^\/+|\/+$/g, '') })}
                    >
                        Generate missing
                    </Button>
                    {working && (
                        <Button tone="quiet" disabled={busy} onClick={() => run({ stop: true })}>
                            Stop scan
                        </Button>
                    )}
                </div>
            </div>
        </details>
    );
}
function ThumbnailCache({
    value,
    savedLimit,
    change,
    error,
}: {
    value: number;
    savedLimit: number;
    change: (limit: number) => void;
    error: string;
}) {
    const endpoint = '/admin/thumbnail-cache';
    useEffect(() => {
        if (history.state?.entity === 'thumbnail-cache') {
            history.replaceState({ serverTab: 'Thumbnails' }, '');
            const cache = document.querySelector<HTMLElement>('.thumbnail-cache');
            cache?.scrollIntoView({ block: 'center' });
            cache?.querySelector('input')?.focus({ preventScroll: true });
        }
    }, []);
    const [running, setRunning] = useState(false);
    const [jobError, jobFail] = useState('');
    async function run(data: object) {
        setRunning(true);
        jobFail('');
        try {
            update(await api<CacheStatus>(endpoint, data, 'POST'));
        } catch (e) {
            jobFail(message(e));
        } finally {
            setRunning(false);
        }
    }
    const [status, update] = useState<CacheStatus>();
    const [failed, fail] = useState('');
    const [clearing, setClearing] = useState(false);
    const [notice, notify] = useSaveNotice();
    const { ask, dialog } = useConfirmation();
    useEffect(() => {
        if (clearing || running) return;
        const controller = new AbortController();
        const { signal } = controller;
        let timer: number;
        async function refresh() {
            try {
                if (document.hidden) return;
                const result = await api<CacheStatus>(endpoint, undefined, 'GET', signal);
                if (!signal.aborted) {
                    update(result);
                    fail('');
                }
            } catch (e) {
                if (!signal.aborted) fail(message(e));
            } finally {
                if (!signal.aborted) timer = window.setTimeout(refresh, document.hidden ? 5000 : 3000);
            }
        }
        void refresh();
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [savedLimit, clearing, running]);

    function confirmClear() {
        ask({
            title: 'Clear thumbnail cache?',
            action: 'Clear cache',
            children:
                'This clears thumbnails and RAW previews for all accounts. Original files stay intact. Lunaris rebuilds previews when caching is on.',
            confirm: async () => {
                setClearing(true);
                try {
                    update(await api<CacheStatus>(endpoint, undefined, 'DELETE'));
                    fail('');
                    notify('Thumbnail cache cleared');
                } finally {
                    setClearing(false);
                }
            },
        });
    }
    const raw = status?.available ? (status.rawPreviews ?? 0) : 0;
    const thumbnails = status?.available ? status.entries - raw : 0;
    const usage = status?.available
        ? bytes(status.used) + (status.limit ? ' of ' + bytes(status.limit) : '') + ' used'
        : '';
    return (
        <>
            <h2>Thumbnail cache</h2>
            <div className="thumbnail-cache">
                {failed ? (
                    <small role="alert">Couldn’t refresh disk usage. {failed}</small>
                ) : !status ? (
                    <small role="status">Checking disk usage…</small>
                ) : !status.available ? (
                    <small role="alert">
                        Disk cache unavailable. Check the server’s cache directory permissions.
                    </small>
                ) : (
                    <div className="cache-usage">
                        <div className="between">
                            <span>{usage}</span>
                            <small>
                                {thumbnails.toLocaleString()} {thumbnails === 1 ? 'thumbnail' : 'thumbnails'}
                                {raw > 0 &&
                                    ' · ' +
                                        raw.toLocaleString() +
                                        (raw === 1 ? ' RAW preview' : ' RAW previews')}
                            </small>
                        </div>
                        {status.limit > 0 && (
                            <Progress
                                aria-label="Thumbnail cache usage"
                                aria-valuetext={usage}
                                max={status.limit}
                                value={status.used}
                            />
                        )}
                        {status.limit === 0 ? (
                            <small>Disk caching is off.</small>
                        ) : (
                            status.paused && (
                                <small>Cache writes paused. Check disk space and permissions.</small>
                            )
                        )}
                    </div>
                )}
                <div className="cache-controls">
                    <label>
                        Cache limit (MB)
                        <input
                            name="thumbnailCache"
                            type="number"
                            inputMode="numeric"
                            required
                            min={0}
                            max={1048576}
                            value={Number.isNaN(value) ? '' : value}
                            aria-invalid={!!error}
                            aria-describedby="cache-help"
                            onChange={(event) => change(event.target.valueAsNumber)}
                        />
                    </label>
                    <ResultButton
                        label="Clear cache"
                        result="Cleared"
                        notice={status?.available && !status.entries ? notice : ''}
                        tone="secondary"
                        onClick={confirmClear}
                        disabled={!status?.available || !status.entries || clearing || running || !!failed}
                    />
                </div>
                <small id="cache-help" role={error ? 'alert' : undefined}>
                    {error || 'Set to 0 to pause caching and keep existing thumbnails.'}
                </small>
                {status?.available && <ThumbnailJobs status={status} busy={clearing || running} run={run} />}
                {jobError && <small role="alert">{jobError}</small>}
            </div>
            {dialog}
        </>
    );
}

export function ServerSettings({
    section,
    workspace,
    refresh,
    footer,
}: {
    section: ServerSection;
    workspace: Workspace;
    refresh: () => void;
    footer: HTMLDivElement | null;
}) {
    const { go, setModified } = workspace;
    const { ask, dialog } = useConfirmation();
    const [view, set] = useState<View>(),
        [draft, setDraft] = useState<Settings>(),
        [limit, setLimit] = useState<ReturnType<typeof storageDraft>>(),
        [busy, saving] = useState(false),
        [error, fail] = useState(''),
        [saved, notice] = useSaveNotice();
    const [enabled, enable] = useState(false);
    const [serverTab, setServerTab] = useState<ServerTab>(() =>
        history.state?.entity === 'thumbnail-cache'
            ? 'Thumbnails'
            : (serverTabs.find((tab) => tab === history.state?.serverTab) ?? 'General'),
    );
    function selectServerTab(tab: ServerTab) {
        setServerTab(tab);
        history.replaceState({ ...history.state, serverTab: tab }, '');
    }
    const [scheme, setScheme] = useState<Scheme>(currentScheme);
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
    const changes = view ? countChanges(view.settings, draft ?? view.settings, enabled) : noChanges;
    const count = Object.values(changes).reduce((sum, n) => sum + n, 0);
    // Publish only count changes to the two navigation surfaces, not every keystroke.
    const { appearance, branding, 'sign-in': signIn, server } = changes;
    useLayoutEffect(() => {
        setModified({ appearance, branding, 'sign-in': signIn, server });
        return () => setModified({});
    }, [appearance, branding, signIn, server, setModified]);
    const [issue, invalid] = useState<{ section: ServerSection; selector: string }>();
    const field = issue?.selector;
    useEffect(() => {
        if (issue && issue.section !== section) {
            invalid(undefined);
            fail('');
            return;
        }
        if (!field || !error || busy) return;
        const input = document.querySelector<HTMLElement>('#settings-form ' + field);
        if (input) focusField(input, true);
    }, [issue, field, error, busy, section]);
    function problem(tab: ServerSection, selector: string, reason: string) {
        if (tab !== section) go(tab);
        if (tab === 'server')
            selectServerTab(
                selector === '[name=thumbnailCache]'
                    ? 'Thumbnails'
                    : selector.startsWith('[name=raw')
                      ? 'RAW previews'
                      : 'General',
            );
        invalid({ section: tab, selector });
        fail(reason);
    }
    const unsaved = useUnsavedChanges(count > 0, isServerSection);
    if (!view)
        return error ? (
            <LoadError retry={load}>{error}</LoadError>
        ) : (
            <p className="page-loading" role="status">
                Loading settings…
            </p>
        );
    const initial = view.settings;
    const c = draft ?? initial;
    function edit(patch: Partial<Settings>) {
        notice('');
        fail('');
        invalid(undefined);
        setDraft({ ...c, ...patch });
    }
    function discard() {
        if (review) set(review.latest);
        setReview(undefined);
        setDraft(undefined);
        setLimit(undefined);
        invalid(undefined);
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
        invalid(undefined);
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
        const { size, scheme, label: name } = imageFields[field];
        const label = name.toLowerCase();
        const action = file ? 'Publish image' : field === 'Wallpaper' ? 'Remove' : 'Reset';
        saving(true);
        fail('');
        notice('');
        try {
            const source = file === 'pocket-id' ? await (await fetch('/pocket-id.svg')).blob() : file;
            if (source && source.size > 8 * 1024 * 1024) throw Error('Choose an image up to 8 MiB.');
            const image = source && size ? await iconPNG(source, size) : source;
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
                        <ImagePreview image={image} label={label} scheme={scheme} />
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
            const { endpoint, label } = imageFields[field];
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
            notice(label + ' updated');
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
        for (const [scope, label] of passwordScopes) {
            const bytes = c.PasswordPolicies[scope].MinBytes;
            if (!Number.isInteger(bytes) || bytes < 8 || bytes > 72)
                return problem(
                    'sign-in',
                    '[name=' + scope + 'MinBytes]',
                    'Enter a whole number from 8 to 72 bytes for ' + label.toLowerCase() + '.',
                );
        }
        if (!Number.isInteger(c.SessionHours) || c.SessionHours < 1 || c.SessionHours > 8760)
            return problem('server', '[name=hours]', 'Session lifetime must be 1–8760 whole hours.');
        if (!Number.isSafeInteger(c.DefaultStorageLimit))
            return problem('server', '[aria-label="Storage amount"]', 'Enter a valid default storage limit.');
        if (
            !Number.isInteger(c.UploadInactivityDays) ||
            c.UploadInactivityDays < 0 ||
            c.UploadInactivityDays > 3650
        )
            return problem('server', '[name=uploadInactivity]', 'Enter a whole number from 0 to 3,650 days.');
        if (!Number.isInteger(c.UploadRetries) || c.UploadRetries < 0 || c.UploadRetries > 10)
            return problem('server', '[name=uploadRetries]', 'Enter a whole number from 0 to 10 retries.');
        // Concurrent edits can combine a new default with a lower maximum.
        if (c.UploadConcurrency.Parallel > c.UploadConcurrency.MaxParallel)
            return problem(
                'server',
                '[name=uploadParallel]',
                'Choose a default within the maximum files in parallel.',
            );
        if (c.UploadConcurrency.Chunks > c.UploadConcurrency.MaxChunks)
            return problem(
                'server',
                '[name=uploadChunks]',
                'Choose a default within the maximum chunks per file.',
            );
        for (const { key, min, max } of finderFields) {
            const value = c.FinderMetadata[key];
            if (!Number.isInteger(value) || value < min || value > max)
                return problem(
                    'server',
                    '[name=finder' + key + ']',
                    'Enter a whole number from ' + min + ' to ' + max.toLocaleString() + '.',
                );
        }
        if (!Number.isInteger(c.ThumbnailCacheMB) || c.ThumbnailCacheMB < 0 || c.ThumbnailCacheMB > 1048576)
            return problem('server', '[name=thumbnailCache]', 'Enter a whole number from 0 to 1,048,576 MB.');
        for (const { key, max } of rawFields) {
            const value = c.RAWPreviews[key];
            if (!Number.isInteger(value) || value < 1 || value > max)
                return problem(
                    'server',
                    '[name=raw' + key + ']',
                    'Enter a whole number from 1 to ' + max + '.',
                );
        }
        if (enabled) {
            const issue = providerProblem(c.OIDC);
            if (issue) return problem('sign-in', '[name=' + issue[0] + ']', issue[1]);
        }
        for (const [key, font] of [
            ['bodyFont', c.Appearance.Font],
            ['headingFont', c.Appearance.HeadingFont],
        ]) {
            if (!font.trim() || new TextEncoder().encode(font).length > 128 || /[();{}]/.test(font))
                return problem('appearance', '[name=' + key + ']', 'Enter a valid font family.');
        }
        const invalidColour = colourProblem(c.Appearance);
        if (invalidColour) {
            if (invalidColour.scheme) setScheme(invalidColour.scheme);
            return problem('appearance', '[name=' + invalidColour.key + ']', 'Enter a six-digit hex colour.');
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
            else if (/issuer|provider discovery/i.test(reason)) problem('sign-in', '[name=issuer]', reason);
            else if (/secret/i.test(reason)) problem('sign-in', '[name=client-secret]', reason);
            else fail(reason);
        } finally {
            saving(false);
        }
    }
    return (
        <form ref={fadeIn} id="settings-form" {...unsaved} onSubmit={save}>
            {review && (
                <ConflictReview
                    conflicts={review.conflicts}
                    image={review.image}
                    discard={discard}
                    resolve={(answers) => rebase(review.latest, review.image, answers)}
                />
            )}
            <fieldset disabled={busy || !!review} className="stack settings">
                {section === 'appearance' ? (
                    <StyleEditor
                        scheme={scheme}
                        setScheme={setScheme}
                        value={c.Appearance}
                        change={(Appearance) => edit({ Appearance })}
                        wallpaper={(file) => upload('Wallpaper', file)}
                    />
                ) : section === 'branding' ? (
                    <BrandingEditor
                        scheme={scheme}
                        setScheme={setScheme}
                        value={c.Appearance}
                        nowPlaying={workspace.nowPlaying}
                        change={(Appearance) => edit({ Appearance })}
                        upload={upload}
                        busy={busy}
                    />
                ) : section === 'sign-in' ? (
                    <>
                        <h2>Password requirements</h2>
                        <small id="password-length-hint">
                            8–72 bytes. Some characters use multiple bytes. Existing passwords still work.
                        </small>
                        <div className="password-policies">
                            {passwordScopes.map(([scope, label]) => {
                                const policy = c.PasswordPolicies[scope];
                                const name = scope + 'MinBytes';
                                const update = (patch: Partial<typeof policy>) =>
                                    edit({
                                        PasswordPolicies: {
                                            ...c.PasswordPolicies,
                                            [scope]: { ...policy, ...patch },
                                        },
                                    });
                                return (
                                    <fieldset key={scope}>
                                        <legend>{label}</legend>
                                        <label className="password-minimum">
                                            Minimum length (bytes)
                                            <input
                                                type="number"
                                                name={name}
                                                inputMode="numeric"
                                                min={8}
                                                max={72}
                                                required
                                                value={Number.isNaN(policy.MinBytes) ? '' : policy.MinBytes}
                                                aria-describedby="password-length-hint"
                                                aria-invalid={field === '[name=' + name + ']' && !!error}
                                                onChange={(e) => update({ MinBytes: e.target.valueAsNumber })}
                                            />
                                        </label>
                                        {passwordRequirements.map(([key, description]) => (
                                            <label key={key}>
                                                <input
                                                    type="checkbox"
                                                    checked={policy[key]}
                                                    onChange={(e) => update({ [key]: e.target.checked })}
                                                />
                                                Require {description}
                                            </label>
                                        ))}
                                    </fieldset>
                                );
                            })}
                        </div>
                        <h2>OpenID Connect</h2>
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
                        <FieldReveal>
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
                                        problem('sign-in', '[name=' + field + ']', reason)
                                    }
                                    value={c.OIDC}
                                    hasSecret={view.hasSecret}
                                    providerIcon={{
                                        appearance: c.Appearance,
                                        scheme,
                                        setScheme,
                                        busy,
                                        upload,
                                    }}
                                    set={(OIDC) => edit({ OIDC })}
                                />
                            )}
                        </FieldReveal>
                        <small>
                            Changing the provider name or icon keeps sessions active. Other provider changes
                            sign out OIDC users. OIDC-only mode also signs out local accounts.
                        </small>
                    </>
                ) : (
                    <>
                        <ServerTabs
                            active={serverTab}
                            select={selectServerTab}
                            changes={serverChanges(initial, c)}
                        />
                        <div
                            ref={fadeIn}
                            className="stack settings server-panel"
                            role="tabpanel"
                            id="server-panel"
                            key={serverTab}
                            aria-labelledby={'server-tab-' + serverTabs.indexOf(serverTab)}
                        >
                            {serverTab === 'General' && (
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
                                    <small>User and group limits override this default.</small>
                                    <label>
                                        Automatic upload retries
                                        <input
                                            name="uploadRetries"
                                            type="number"
                                            inputMode="numeric"
                                            min={0}
                                            max={10}
                                            required
                                            aria-describedby="upload-retries-hint"
                                            aria-invalid={field === '[name=uploadRetries]' && !!error}
                                            value={Number.isNaN(c.UploadRetries) ? '' : c.UploadRetries}
                                            onChange={(e) => edit({ UploadRetries: e.target.valueAsNumber })}
                                        />
                                    </label>
                                    <small id="upload-retries-hint">
                                        {field === '[name=uploadRetries]' && error ? (
                                            <span role="alert">{error}</span>
                                        ) : (
                                            <>
                                                0 disables retries. Each chunk retries separately.
                                                Registration and verification share a limit.
                                            </>
                                        )}
                                    </small>
                                    <label>
                                        Inactive upload cleanup (days)
                                        <input
                                            name="uploadInactivity"
                                            type="number"
                                            inputMode="numeric"
                                            min={0}
                                            max={3650}
                                            required
                                            aria-describedby="upload-inactivity-hint"
                                            aria-invalid={field === '[name=uploadInactivity]' && !!error}
                                            value={
                                                Number.isNaN(c.UploadInactivityDays)
                                                    ? ''
                                                    : c.UploadInactivityDays
                                            }
                                            onChange={(e) =>
                                                edit({ UploadInactivityDays: e.target.valueAsNumber })
                                            }
                                        />
                                    </label>
                                    <small id="upload-inactivity-hint">
                                        {field === '[name=uploadInactivity]' && error ? (
                                            <span role="alert">{error}</span>
                                        ) : (
                                            <>
                                                Removes inactive, unfinished uploads from signed-in users. 0
                                                disables cleanup.
                                            </>
                                        )}
                                    </small>
                                    <UploadFields
                                        value={c.UploadConcurrency}
                                        change={(UploadConcurrency) => edit({ UploadConcurrency })}
                                    />
                                    <h2>WebDAV</h2>
                                    <label>
                                        <input
                                            type="checkbox"
                                            className="scroll-mb-16"
                                            checked={c.WebDAVBlockDSStore}
                                            aria-describedby="webdav-finder-hint"
                                            onChange={(e) => edit({ WebDAVBlockDSStore: e.target.checked })}
                                        />
                                        Store Finder metadata separately
                                    </label>
                                    <small id="webdav-finder-hint">
                                        Save .DS_Store files in Lunaris data so Finder remembers folder views
                                        without adding files to drives.
                                    </small>
                                    <LimitFields
                                        prefix="finder"
                                        fields={finderFields}
                                        values={c.FinderMetadata}
                                        change={(FinderMetadata) => edit({ FinderMetadata })}
                                        field={field}
                                        error={error}
                                    />
                                </>
                            )}
                            {serverTab === 'Thumbnails' && (
                                <ThumbnailCache
                                    value={c.ThumbnailCacheMB}
                                    savedLimit={initial.ThumbnailCacheMB}
                                    change={(ThumbnailCacheMB) => edit({ ThumbnailCacheMB })}
                                    error={field === '[name=thumbnailCache]' ? error : ''}
                                />
                            )}
                            {serverTab === 'RAW previews' && (
                                <>
                                    <h2>RAW previews</h2>
                                    <small>
                                        For RAW files without an embedded JPEG. Changes apply to new renders
                                        in the viewer and background scans.
                                    </small>
                                    <LimitFields
                                        prefix="raw"
                                        fields={rawFields}
                                        values={c.RAWPreviews}
                                        change={(RAWPreviews) => edit({ RAWPreviews })}
                                        field={field}
                                        error={error}
                                    />
                                    <small>
                                        Each decoder uses up to 640 MiB plus file buffers. High-resolution
                                        photos can exceed the decoder limit.
                                    </small>
                                </>
                            )}
                            {serverTab === 'Browsing' && (
                                <>
                                    <h2>File browsing defaults</h2>
                                    <small>
                                        All signed-in users can see these defaults. Drive rules and personal
                                        choices take priority.
                                    </small>
                                    <BrowseFields
                                        value={c.Browsing}
                                        change={(Browsing) => edit({ Browsing })}
                                    />
                                </>
                            )}
                        </div>
                    </>
                )}
            </fieldset>
            {dialog}
            <SaveBar
                target={footer}
                count={review ? 0 : count}
                scope={settingsPages
                    .filter((tab) => changes[tab])
                    .map((tab) => serverSections[tab].label)
                    .join(' · ')}
                busy={busy}
                discard={discard}
                error={
                    section === 'server' &&
                    (field === '[name=hours]' ||
                        field === '[name=thumbnailCache]' ||
                        field?.startsWith('[name=finder') ||
                        field?.startsWith('[name=raw'))
                        ? ''
                        : error
                }
                notice={saved}
            />
        </form>
    );
}
