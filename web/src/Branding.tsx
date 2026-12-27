import type { SidebarHint } from './SidebarTooltip';
import { useRef, useEffect, useState, type ReactNode } from 'react';
import { Upload, RotateCcw, KeyRound } from 'lucide-react';
import type { Profile } from './api';
import { Button, Icon } from './controls';

type Appearance = Profile['appearance'];
export type ImageField = 'Icon' | 'Favicon' | 'ProviderIcon' | 'Wallpaper';

export function ImagePreview({ image, label }: { image: Blob; label: string }) {
    const [src, setSrc] = useState('');
    useEffect(() => {
        const url = URL.createObjectURL(image);
        setSrc(url);
        return () => URL.revokeObjectURL(url);
    }, [image]);
    return src && <img src={src} className="publish-preview" alt={'Selected ' + label} />;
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

export function branding(a: Appearance) {
    const name = a.AppName.trim() || 'Lunaris';
    const icon = a.Icon || '/moon.svg';
    return {
        name,
        icon,
        favicon: a.Favicon || icon,
        title: tabTitle(a),
        heading: a.LoginTitle.trim() || 'Welcome to ' + name,
        subtitle: a.LoginSubtitle.trim() || 'Sign in to access your files.',
    };
}
export function ProviderLabel({ name, icon }: { name: string; icon?: string }) {
    return (
        <>
            {icon ? <img src={icon} className="provider-icon" alt="" /> : <KeyRound />}
            <span>Sign in with {name.trim() || 'OpenID Connect'}</span>
        </>
    );
}

export function applyMetadata(a: Appearance, signedOut: boolean) {
    const brand = branding(a);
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
        const link = document.querySelector<HTMLLinkElement>('link[rel="' + rel + '"]');
        if (link && link.getAttribute('href') !== src) link.href = src;
    }
}

export function Brand({ appearance, hint }: { appearance: Appearance; hint?: SidebarHint }) {
    const { name, icon } = branding(appearance);
    return (
        <div className="brand" title={name} {...hint?.(name)}>
            <img src={icon} alt="" />
            <span>{name}</span>
        </div>
    );
}
export function LoginHeading({ appearance }: { appearance: Appearance }) {
    const brand = branding(appearance);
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
    src,
    custom,
    busy,
    change,
    children,
}: {
    children?: ReactNode;
    label: string;
    src: string;
    custom: boolean;
    busy: boolean;
    change: (file?: File) => void;
}) {
    const picker = useRef<HTMLInputElement>(null);
    return (
        <div className="brand-picker">
            {src ? <img alt="" src={src} /> : <KeyRound />}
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
}: {
    value: Appearance;
    nowPlaying: string;
    change: (value: Appearance) => void;
    upload: (field: ImageField, file?: File) => void;
    busy: boolean;
}) {
    const brand = branding(a);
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
            <div className="brand-preview" aria-label="Branding preview">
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
                <LoginHeading appearance={a} />
            </div>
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
            <h2 className="image-publishing">Public images</h2>
            <small>
                Preview each image before publishing. Changes go live immediately and survive Discard.
            </small>
            <div className="field-pair">
                <ImagePicker
                    label="Application icon"
                    src={brand.icon}
                    busy={busy}
                    custom={!!a.Icon}
                    change={(file) => upload('Icon', file)}
                />
                <ImagePicker
                    label="Favicon"
                    src={brand.favicon}
                    busy={busy}
                    custom={!!a.Favicon}
                    change={(file) => upload('Favicon', file)}
                />
            </div>
            <small>
                The favicon defaults to the application icon. Choose a PNG, SVG, JPEG, WebP or ICO up to 8
                MiB.
            </small>
        </>
    );
}
