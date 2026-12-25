import { useRef, useState, useLayoutEffect, type CSSProperties } from 'react';
import { Check, Eye, HardDrive, ImagePlus, Lock, Moon, RotateCcw, Sun, Upload } from 'lucide-react';
import { Brand } from './Branding';
import { Button, Icon, Slider } from './controls';
import { fontFamily, FileIcon } from './ui';
import type { Profile, ColourKey } from './api';
import {
    colourKey,
    colourNames,
    colourRoles,
    hexColour,
    palette,
    paletteStyle,
    wallpaperStyle,
    type Scheme,
} from './palette';

type Appearance = Profile['appearance'];
export function initialScheme(): Scheme {
    const theme = document.documentElement.dataset.theme;
    return theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
        ? 'dark'
        : 'light';
}
const schemes = ['light', 'dark'] as const;
const title = { light: 'Light', dark: 'Dark' };
export const colourLabels: Partial<Record<ColourKey, string>> = {};
for (const scheme of schemes) {
    for (const role of colourRoles)
        colourLabels[colourKey(scheme, role)] = title[scheme] + ' · ' + colourNames[role];
}

export function colourProblem(a: Appearance): { scheme?: Scheme; key: string } | undefined {
    for (const scheme of schemes) {
        for (const role of colourRoles) {
            const key = colourKey(scheme, role);
            if ((a[key] || role === 'Base' || role === 'Accent') && !hexColour.test(a[key]))
                return { scheme, key };
        }
    }
    if (a.Background.startsWith('#') && !hexColour.test(a.Background)) return { key: 'Background' };
}

const previewRows = [
    { Name: 'Projects', Dir: true, Size: 0, modified: 'Today', size: '—' },
    { Name: 'Readme.txt', Dir: false, Size: 2048, modified: 'Yesterday', size: '2 KB' },
    { Name: 'Sunset.jpg', Dir: false, Size: 4194304, modified: '8 Dec', size: '4 MB' },
];

type SchemeProps = { scheme: Scheme; setScheme: (scheme: Scheme) => void };
function WorkspacePreview({ appearance: a, scheme, setScheme }: { appearance: Appearance } & SchemeProps) {
    return (
        <figure className="workspace-sample">
            <figcaption className="between">
                Workspace preview
                <div className="scheme-picker" role="group" aria-label="Preview theme">
                    {schemes.map((value) => (
                        <Button
                            key={value}
                            tone="quiet"
                            compact
                            aria-label={title[value] + ' preview'}
                            aria-pressed={scheme === value}
                            onClick={() => setScheme(value)}
                        >
                            {value === 'light' ? <Sun /> : <Moon />}
                            {title[value]}
                        </Button>
                    ))}
                </div>
            </figcaption>
            <div
                className="sample-canvas"
                data-preview={scheme}
                style={
                    {
                        ...paletteStyle(a),
                        background: wallpaperStyle(a),
                        backgroundPosition: 'center',
                        backgroundSize: 'cover',
                        backgroundClip: 'padding-box',
                        '--font': fontFamily(a.Font),
                        '--heading-font': fontFamily(a.HeadingFont),
                        '--opacity': a.Opacity + '%',
                        '--blur': a.Blur + 'px',
                    } as CSSProperties
                }
            >
                <div className="sample-rail">
                    <Brand appearance={a} />
                    <div>
                        <HardDrive />
                        <span>Shared storage</span>
                    </div>
                    <div>
                        <Lock />
                        <span>Private files</span>
                    </div>
                </div>
                <div className="sample-list">
                    <div className="between">
                        <strong>Shared storage</strong>
                        <span className="btn primary compact">
                            <Upload />
                            Upload
                        </span>
                    </div>
                    <div className="sample-columns">
                        <span>Name</span>
                        <span>Modified</span>
                        <span>Size</span>
                    </div>
                    <ul>
                        {previewRows.map((row) => (
                            <li key={row.Name} className={row.Name === 'Readme.txt' ? 'sample-selected' : ''}>
                                <span className="sample-check">{row.Name === 'Readme.txt' && <Check />}</span>
                                <FileIcon item={{ ID: row.Name, Path: row.Name, Modified: 0, ...row }} />
                                <span>{row.Name}</span>
                                <span>{row.modified}</span>
                                <span>{row.size}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </figure>
    );
}

function PreviewDialog({ close, ...preview }: { close: () => void; appearance: Appearance } & SchemeProps) {
    const ref = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return (
        <dialog
            ref={ref}
            className="confirmation appearance-preview"
            aria-label="Workspace preview"
            onClose={close}
            onClick={(e) => {
                if (e.target === e.currentTarget) e.currentTarget.close();
            }}
        >
            <div>
                <WorkspacePreview {...preview} />
                <div className="confirmation-actions">
                    <Button tone="secondary" onClick={() => ref.current?.close()}>
                        Close preview
                    </Button>
                </div>
            </div>
        </dialog>
    );
}

type ColourFieldProps = {
    name: string;
    label: string;
    value: string;
    automatic?: boolean;
    applied: string;
    change: (next: string) => void;
};
function ColourField({ name, label, value, applied, automatic, change }: ColourFieldProps) {
    const invalid = (!automatic || !!value) && !hexColour.test(value);
    const current = !invalid && value ? value : applied;
    const adjusted = !invalid && current.toLowerCase() !== applied;
    const id = 'colour-' + name;
    return (
        <div className="colour-field">
            <label htmlFor={id}>{name === 'Background' ? 'Colour' : label}</label>
            <div className="picker">
                <input
                    type="color"
                    aria-label={label + ' colour'}
                    value={current}
                    onChange={(e) => change(e.target.value)}
                />
                <span aria-hidden="true">#</span>
                <input
                    type="text"
                    name={name}
                    id={id}
                    value={value.slice(1)}
                    placeholder={applied.slice(1)}
                    aria-label={label + ' hex'}
                    aria-invalid={invalid}
                    aria-describedby={invalid || adjusted ? id + '-hint' : undefined}
                    autoCapitalize="off"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => change('#' + e.target.value.trim().replace(/^#/, '').toLowerCase())}
                    onFocus={(e) => e.target.select()}
                />
                {automatic &&
                    (value ? (
                        <Icon
                            icon={RotateCcw}
                            label={'Reset ' + label.toLowerCase() + ' to automatic'}
                            onClick={() => change('')}
                        />
                    ) : (
                        <span className="auto-colour">Auto</span>
                    ))}
            </div>
            {(invalid || adjusted) && (
                <div className={invalid ? 'error' : 'muted'} id={id + '-hint'}>
                    {invalid ? 'Use six hex digits.' : 'Shown as ' + applied + ' for contrast.'}
                </div>
            )}
        </div>
    );
}

const presets = [
    { name: 'Pine', light: ['#f3faf7', '#08735e'], dark: ['#102724', '#69d5ad'] },
    { name: 'Clay', light: ['#fcf6ef', '#a23e23'], dark: ['#2a1c19', '#ff9f77'] },
    { name: 'Plum', light: ['#fbf5ff', '#813f97'], dark: ['#24192e', '#d4a1f4'] },
    { name: 'Slate', light: ['#f7f8fa', '#3c4b61'], dark: ['#15191e', '#bccce3'] },
] as const;
const defaults = { light: ['#ffffff', '#4752d6'], dark: ['#191c25', '#4752d6'] } as const;
type EditorProps = {
    value: Appearance;
    change: (a: Appearance) => void;
    wallpaper: (f?: File) => void;
};
type Patch = (patch: Partial<Appearance>) => void;

function PaletteEditor({ a, scheme, update }: { a: Appearance; scheme: Scheme; update: Patch }) {
    const { colours } = palette(a, scheme);
    function apply([base, accent]: readonly [string, string]) {
        const patch: Partial<Appearance> = {};
        for (const role of colourRoles) {
            patch[colourKey(scheme, role)] = role === 'Base' ? base : role === 'Accent' ? accent : '';
        }
        update(patch);
    }
    return (
        <section className="palette-editor">
            <div className="between">
                <h2>{title[scheme]} colours</h2>
                <div className="colour-presets" role="group" aria-label="Colour presets">
                    {presets.map((preset) => (
                        <Button key={preset.name} tone="quiet" compact onClick={() => apply(preset[scheme])}>
                            <span style={{ background: preset[scheme][0], borderColor: preset[scheme][1] }} />
                            {preset.name}
                        </Button>
                    ))}
                </div>
                <Button
                    tone="quiet"
                    compact
                    onClick={() => apply(defaults[scheme])}
                    aria-label={'Reset ' + scheme + ' colours'}
                >
                    <RotateCcw /> Reset
                </Button>
            </div>
            <div className="colour-grid">
                {colourRoles.map((role) => {
                    const key = colourKey(scheme, role);
                    return (
                        <ColourField
                            key={key}
                            name={key}
                            label={colourNames[role]}
                            value={a[key]}
                            applied={colours[role]}
                            automatic={role !== 'Base' && role !== 'Accent'}
                            change={(next) => update({ [key]: next })}
                        />
                    );
                })}
            </div>
        </section>
    );
}

function WallpaperEditor({
    a,
    update,
    wallpaper,
}: {
    a: Appearance;
    update: Patch;
    wallpaper: EditorProps['wallpaper'];
}) {
    const picker = useRef<HTMLInputElement>(null);
    const image = !!a.Wallpaper && !a.WallpaperHidden;
    const solid = !image && a.Background.startsWith('#');
    const gradient = !image && a.Background && !solid;
    const colour = hexColour.test(a.Background) ? a.Background : '#273455';
    const choose = () => picker.current?.click();
    return (
        <section className="wallpaper-editor">
            <h2>Wallpaper</h2>
            <div role="group" aria-label="Wallpaper options" className="wallpaper-options">
                <button
                    type="button"
                    aria-pressed={!image && !a.Background}
                    onClick={() => update({ Background: '', WallpaperHidden: !!a.Wallpaper })}
                >
                    <span style={{ backgroundImage: 'url(/dusk.svg)' }} />
                    Default
                </button>
                <button
                    type="button"
                    aria-pressed={solid}
                    onClick={() => update({ Background: colour, WallpaperHidden: !!a.Wallpaper })}
                >
                    <span style={{ backgroundColor: colour }} />
                    Solid colour
                </button>
                <button
                    type="button"
                    aria-pressed={image}
                    onClick={() =>
                        a.Wallpaper
                            ? update({ WallpaperHidden: false, Background: solid ? colour : a.Background })
                            : choose()
                    }
                >
                    <span style={a.Wallpaper ? { backgroundImage: 'url(' + a.Wallpaper + ')' } : {}}>
                        {!a.Wallpaper && <ImagePlus />}
                    </span>
                    {a.Wallpaper ? 'Image' : 'Choose image'}
                </button>
            </div>
            <input
                ref={picker}
                hidden
                type="file"
                aria-label="Wallpaper"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) wallpaper(file);
                    e.target.value = '';
                }}
            />
            {gradient && (
                <div className="current-gradient">
                    <span style={{ background: a.Background }} />
                    Your existing gradient stays in use until you choose a new wallpaper.
                </div>
            )}
            {a.Wallpaper && (
                <div className="between">
                    <span className="muted">
                        {image ? 'This image is public.' : 'The saved image stays public until removed.'}
                    </span>
                    <div className="flex">
                        <Button tone="quiet" compact onClick={() => wallpaper()}>
                            Remove
                        </Button>
                        <Button tone="secondary" compact onClick={choose}>
                            Replace
                        </Button>
                    </div>
                </div>
            )}
            <div className="field-pair">
                {solid && (
                    <ColourField
                        name="Background"
                        label="Wallpaper"
                        value={a.Background}
                        applied={colour}
                        change={(Background) => update({ Background })}
                    />
                )}
                <div>
                    <Slider
                        label="Workspace opacity"
                        unit="%"
                        min={80}
                        max={100}
                        value={a.Opacity}
                        onChange={(Opacity) => update({ Opacity })}
                    />
                    <small className="between opacity-scale">
                        <span>More wallpaper</span>
                        <span>Solid workspace</span>
                    </small>
                </div>
                {!solid && (
                    <Slider
                        label="Blur"
                        unit="px"
                        min={0}
                        max={80}
                        value={a.Blur}
                        onChange={(Blur) => update({ Blur })}
                    />
                )}
            </div>
        </section>
    );
}

export function StyleEditor({ value: a, change, wallpaper, scheme, setScheme }: EditorProps & SchemeProps) {
    const update: Patch = (patch) => change({ ...a, ...patch });
    const [preview, showPreview] = useState(false);
    const field = useRef<HTMLElement>(null);
    return (
        <>
            <WorkspacePreview appearance={a} scheme={scheme} setScheme={setScheme} />
            <PaletteEditor a={a} scheme={scheme} update={update} />
            <div
                className="stack"
                onFocus={(e) => {
                    if (!e.target.hasAttribute('aria-haspopup')) field.current = e.target;
                }}
            >
                <WallpaperEditor a={a} update={update} wallpaper={wallpaper} />
                <div className="between preview-action">
                    <p className="muted">
                        The wallpaper also appears on sign-in.
                        {!a.Wallpaper && ' Choose a JPEG, PNG or WebP up to 8 MiB.'}
                    </p>
                    <Button compact tone="secondary" aria-haspopup="dialog" onClick={() => showPreview(true)}>
                        <Eye /> Preview
                    </Button>
                </div>
                <section className="type-editor">
                    <h2>Fonts</h2>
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
                        {['DM Sans', 'Inter', 'Fraunces', 'system-ui', 'Georgia', 'Avenir Next', 'Arial'].map(
                            (f) => (
                                <option key={f}>{f}</option>
                            ),
                        )}
                    </datalist>
                </section>
            </div>
            {preview && (
                <PreviewDialog
                    appearance={a}
                    scheme={scheme}
                    setScheme={setScheme}
                    close={() => {
                        showPreview(false);
                        field.current?.focus();
                    }}
                />
            )}
        </>
    );
}
