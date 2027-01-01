import { useChangeMotion } from './motion';
import type { SidebarHint } from './SidebarTooltip';
import {
    createContext,
    useContext,
    useRef,
    useEffect,
    useState,
    useSyncExternalStore,
    type ReactNode,
} from 'react';
import { Upload, RotateCcw, KeyRound, Sun, Moon } from 'lucide-react';
import type { Profile } from './api';
import { Button, Icon } from './controls';
import { paletteStyle, type Scheme } from './palette';

type Appearance = Profile['appearance'];
export const imageFields = {
    Icon: { endpoint: 'icon', label: 'Application icon (light)', scheme: 'light', size: 512 },
    DarkIcon: { endpoint: 'dark-icon', label: 'Application icon (dark)', scheme: 'dark', size: 512 },
    Favicon: { endpoint: 'favicon', label: 'Favicon', scheme: undefined, size: 64 },
    ProviderIcon: { endpoint: 'provider-icon', label: 'Provider icon (light)', scheme: 'light', size: 64 },
    DarkProviderIcon: {
        endpoint: 'dark-provider-icon',
        label: 'Provider icon (dark)',
        scheme: 'dark',
        size: 64,
    },
    Wallpaper: { endpoint: 'wallpaper', label: 'Wallpaper', scheme: undefined, size: undefined },
} as const;
export type ImageField = keyof typeof imageFields;

const systemDark = matchMedia('(prefers-color-scheme: dark)');
export function currentScheme(): Scheme {
    const theme = document.documentElement.dataset.theme;
    return theme === 'dark' || (theme !== 'light' && systemDark.matches) ? 'dark' : 'light';
}
function subscribeScheme(update: () => void) {
    // Account preferences and the signed-out theme control both set data-theme.
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    systemDark.addEventListener('change', update);
    return () => {
        observer.disconnect();
        systemDark.removeEventListener('change', update);
    };
}
const ActiveScheme = createContext<Scheme>('light');
export function SchemeProvider({ children }: { children: ReactNode }) {
    const scheme = useSyncExternalStore(subscribeScheme, currentScheme);
    return <ActiveScheme value={scheme}>{children}</ActiveScheme>;
}
export function useScheme() {
    return useContext(ActiveScheme);
}

export type SchemeProps = { scheme: Scheme; setScheme: (scheme: Scheme) => void };
export function SchemePicker({ scheme, setScheme }: SchemeProps) {
    return (
        <div className="scheme-picker" role="group" aria-label="Preview theme">
            {(['light', 'dark'] as const).map((value) => (
                <Button
                    key={value}
                    tone="quiet"
                    compact
                    aria-label={value === 'light' ? 'Light preview' : 'Dark preview'}
                    aria-pressed={scheme === value}
                    onClick={() => setScheme(value)}
                >
                    {value === 'light' ? <Sun /> : <Moon />}
                    {value === 'light' ? 'Light' : 'Dark'}
                </Button>
            ))}
        </div>
    );
}

export function ImagePreview({ image, label, scheme }: { image: Blob; label: string; scheme?: Scheme }) {
    const [src, setSrc] = useState('');
    useEffect(() => {
        const url = URL.createObjectURL(image);
        setSrc(url);
        return () => URL.revokeObjectURL(url);
    }, [image]);
    return (
        src && <img src={src} className="publish-preview" data-preview={scheme} alt={'Selected ' + label} />
    );
}

// Resolve only known tokens once. Folder names can themselves contain braces.
export function tabTitle(a: Appearance, volume?: string, path = '') {
    const app = a.AppName.trim() || 'Lunaris';
    const template = a.TabTitle.trim();
    if (!template || (!volume && /\{(folder|path|volume)\}/.test(template))) return app;
    const values = {
        app,
        volume: volume || '',
        folder: path.split('/').pop() || volume || '',
        path: '/' + path,
    };
    return template.replace(/\{(app|folder|path|volume)\}/g, (_, key: keyof typeof values) => values[key]);
}

export function withTabStatus(title: string, upload: string, track: string) {
    return [upload, track, title].filter(Boolean).join(' · ');
}

export function lunarisIcon(scheme: Scheme) {
    return scheme === 'dark' ? '/moon-dark.svg' : '/moon.svg';
}

export function branding(a: Appearance, scheme: Scheme) {
    const name = a.AppName.trim() || 'Lunaris';
    const choose = (light: string, dark: string) => (scheme === 'dark' ? dark || light : light || dark);
    const icon = choose(a.Icon, a.DarkIcon) || lunarisIcon(scheme);
    return {
        name,
        icon,
        favicon: a.Favicon || icon,
        providerIcon: choose(a.ProviderIcon, a.DarkProviderIcon),
        title: tabTitle(a),
        heading: a.LoginTitle.trim() || 'Welcome to ' + name,
        subtitle: a.LoginSubtitle.trim() || 'Sign in to access your files.',
    };
}

export function iconUsage(light: string, dark: string) {
    if (light && dark) return 'Each theme has its own icon. Reset one to use the other for both.';
    if (light) return 'Both themes use the light icon. Select Dark to set a separate icon.';
    if (dark) return 'Both themes use the dark icon. Select Light to set a separate icon.';
    return 'Upload one icon for both themes or switch the preview to set each separately.';
}

export function ProviderLabel({ name, icon }: { name: string; icon?: string }) {
    return (
        <>
            {icon ? <img src={icon} className="provider-icon" alt="" /> : <KeyRound />}
            <span>Sign in with {name.trim() || 'OpenID Connect'}</span>
        </>
    );
}

export function applyMetadata(a: Appearance, signedOut: boolean, scheme: Scheme) {
    const brand = branding(a, scheme);
    if (signedOut) document.title = brand.title;
    for (const meta of document.querySelectorAll<HTMLMetaElement>(
        'meta[name="application-name"],meta[name="apple-mobile-web-app-title"]',
    )) {
        if (meta.content !== brand.name) meta.content = brand.name;
    }
    for (const [rel, src] of [
        ['icon', brand.favicon],
        ['apple-touch-icon', brand.icon],
    ]) {
        // Replace the server's System media alternatives with the live selection.
        const [link, alternate] = document.querySelectorAll<HTMLLinkElement>('link[rel="' + rel + '"]');
        if (!link) continue;
        if (link.getAttribute('href') !== src) link.href = src;
        link.removeAttribute('media');
        alternate?.remove();
    }
}

type BrandProps = { appearance: Appearance; scheme?: Scheme; hint?: SidebarHint };
export function Brand({ appearance, hint, scheme }: BrandProps) {
    const active = useScheme();
    const { name, icon } = branding(appearance, scheme ?? active);
    return (
        <div className="brand" title={name} {...hint?.(name)}>
            <img src={icon} alt="" />
            <span>{name}</span>
        </div>
    );
}
export function LoginHeading({ brand }: { brand: ReturnType<typeof branding> }) {
    return (
        <div className="login-heading">
            <div className="login-mark" aria-hidden="true">
                <img src={brand.icon} alt="" />
            </div>
            <h1>{brand.heading}</h1>
            <p className="muted">{brand.subtitle}</p>
        </div>
    );
}

// Fit a browser-decodable image on a transparent square. Only the PNG is uploaded.
export async function iconPNG(file: Blob, size: number) {
    if (file.size > 8 * 1024 * 1024) throw Error('Choose an image up to 8 MiB.');
    const src = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d')!;
        const scale = size / Math.max(image.naturalWidth, image.naturalHeight);
        const w = image.naturalWidth * scale,
            h = image.naturalHeight * scale;
        ctx.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
        if (!blob) throw Error();
        return blob;
    } catch {
        throw Error('Could not read the icon. Try a PNG image.');
    } finally {
        URL.revokeObjectURL(src);
    }
}

export function ImagePicker({
    label,
    scheme,
    src,
    custom,
    busy,
    change,
    children,
}: {
    children?: ReactNode;
    label: string;
    scheme?: Scheme;
    src: string;
    custom: boolean;
    busy: boolean;
    change: (file?: File) => void;
}) {
    const picker = useRef<HTMLInputElement>(null);
    return (
        <div className="brand-picker">
            {src ? <img alt="" src={src} data-preview={scheme} /> : <KeyRound />}
            <div>
                <strong>{label}</strong>
                <input
                    ref={picker}
                    hidden
                    aria-label={label}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml,.ico"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) change(file);
                        e.target.value = '';
                    }}
                />
                <div className="flex flex-wrap gap-2">
                    <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        onClick={() => picker.current?.click()}
                        aria-label={(custom ? 'Replace ' : 'Choose image for ') + label.toLowerCase()}
                    >
                        <Upload />
                        {custom ? 'Replace' : 'Choose image'}
                    </Button>
                    {children}
                </div>
            </div>
            {custom && (
                <Icon
                    disabled={busy}
                    label={'Reset ' + label.toLowerCase()}
                    icon={RotateCcw}
                    onClick={() => change()}
                />
            )}
        </div>
    );
}

export function BrandingEditor({
    value: a,
    nowPlaying,
    change,
    upload,
    busy,
    scheme,
    setScheme,
}: {
    value: Appearance;
    nowPlaying: string;
    change: (value: Appearance) => void;
    upload: (field: ImageField, file?: File) => void;
    busy: boolean;
} & SchemeProps) {
    const brand = branding(a, scheme);
    const field = scheme === 'dark' ? 'DarkIcon' : 'Icon';
    const titleInput = useRef<HTMLInputElement>(null);
    function insert(token: string) {
        const input = titleInput.current!;
        const start = input.selectionStart ?? a.TabTitle.length;
        const end = input.selectionEnd ?? start;
        if (a.TabTitle.length - (end - start) + token.length > input.maxLength) return;
        input.focus();
        input.setRangeText(token, start, end, 'end');
        change({ ...a, TabTitle: input.value });
    }
    const fields = [
        ['AppName', 'Application name', 'Lunaris', 48],
        ['TabTitle', 'Browser tab title', brand.name, 80],
        ['LoginTitle', 'Sign-in heading', 'Welcome to ' + brand.name, 80],
        ['LoginSubtitle', 'Sign-in subtitle', 'Sign in to access your files.', 160],
    ] as const;
    const preview = useChangeMotion<HTMLDivElement>(scheme);
    const renderField = ([field, label, placeholder, maxLength]: (typeof fields)[number]) => (
        <label key={field}>
            {label}
            <input
                ref={field === 'TabTitle' ? titleInput : undefined}
                value={a[field]}
                placeholder={placeholder}
                maxLength={maxLength}
                onChange={(e) => change({ ...a, [field]: e.target.value })}
            />
        </label>
    );
    return (
        <>
            <div className="between brand-heading">
                <h2>Icon preview</h2>
                <SchemePicker scheme={scheme} setScheme={setScheme} />
            </div>
            <div
                className="brand-preview"
                ref={preview}
                aria-label="Branding preview"
                data-preview={scheme}
                style={paletteStyle(a)}
            >
                <div className="preview-tab">
                    <img src={brand.favicon} alt="" />
                    <strong className="truncate">
                        {withTabStatus(
                            tabTitle(a, 'Shared storage', 'Projects/Design'),
                            a.ShowUploadProgress ? '↑ 42%' : '',
                            a.ShowNowPlaying ? nowPlaying : '',
                        )}
                    </strong>
                </div>
                <LoginHeading brand={brand} />
            </div>
            <div className="field-pair brand-images">
                <ImagePicker
                    label={imageFields[field].label}
                    src={brand.icon}
                    scheme={scheme}
                    busy={busy}
                    custom={!!a[field]}
                    change={(file) => upload(field, file)}
                />
                <ImagePicker
                    label="Favicon"
                    src={brand.favicon}
                    scheme={scheme}
                    busy={busy}
                    custom={!!a.Favicon}
                    change={(file) => upload('Favicon', file)}
                />
            </div>
            <small>{iconUsage(a.Icon, a.DarkIcon)} A custom favicon applies to both themes.</small>
            <small>
                Choose a PNG, SVG, JPEG, WebP or ICO up to 8 MiB. Publishing makes the image public
                immediately.
            </small>
            <h2 className="branding-text">Name and sign-in text</h2>
            <div className="field-pair">
                {fields.slice(0, 2).map(renderField)}
                <div className="title-tokens">
                    <span>Insert into tab title</span>
                    {['{folder}', '{path}', '{volume}', '{app}'].map((token) => (
                        <Button key={token} compact tone="secondary" onClick={() => insert(token)}>
                            {token}
                        </Button>
                    ))}
                </div>
                <small className="title-help">
                    Try <code>{'{folder} · {app}'}</code>. The preview uses Shared storage → Projects →
                    Design.
                </small>
                <label className="col-span-full">
                    <input
                        type="checkbox"
                        checked={a.ShowUploadProgress}
                        onChange={(e) => change({ ...a, ShowUploadProgress: e.target.checked })}
                    />
                    Show upload progress in the tab title
                </label>
                <label className="col-span-full">
                    <input
                        type="checkbox"
                        checked={a.ShowNowPlaying}
                        onChange={(e) => change({ ...a, ShowNowPlaying: e.target.checked })}
                    />
                    Show song title and artist in the tab title
                </label>
                {fields.slice(2).map(renderField)}
            </div>
            <small>Leave a field blank to use its default.</small>
        </>
    );
}
