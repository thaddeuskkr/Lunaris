import type { ColourKey, ColourRole, Profile } from './api';

export type Scheme = 'light' | 'dark';
export const colourNames: Record<ColourRole, string> = {
    Base: 'Base',
    Accent: 'Accent',
    Folder: 'Folders',
    Sidebar: 'Sidebar',
    Surface: 'Fields and headers',
    Selection: 'Selection',
};
export const colourRoles = Object.keys(colourNames) as ColourRole[];
export function colourKey(scheme: Scheme, role: ColourRole): ColourKey {
    return scheme === 'dark' ? `Dark${role}` : role;
}

export const defaultColours = { light: ['#ffffff', '#7447dc'], dark: ['#191c25', '#7447dc'] } as const;
export const hexColour = /^#[0-9a-f]{6}$/i;
const black = '#000000',
    white = '#ffffff';
function channels(hex: string) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function mix(from: string, to: string, amount: number) {
    const target = channels(to);
    return (
        '#' +
        channels(from)
            .map((c, i) =>
                Math.round(c + (target[i] - c) * amount)
                    .toString(16)
                    .padStart(2, '0'),
            )
            .join('')
    );
}
function luminance(hex: string) {
    const [r, g, b] = channels(hex)
        .map((c) => c / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Keep the requested colour when possible. Move just far enough toward the
// appropriate end of the scale to meet the requested luminance threshold.
function limit(value: string, end: string, threshold: number) {
    const fits = (hex: string) => (end === black ? luminance(hex) <= threshold : luminance(hex) >= threshold);
    if (fits(value)) return value;
    let low = 0,
        high = 1;
    for (let i = 0; i < 9; i++) {
        const mid = (low + high) / 2;
        if (fits(mix(value, end, mid))) high = mid;
        else low = mid;
    }
    return mix(value, end, high);
}

export function palette(a: Profile['appearance'], scheme: Scheme) {
    const dark = scheme === 'dark';
    const get = (role: ColourRole, fallback: string) => {
        const value = a[colourKey(scheme, role)];
        return hexColour.test(value) ? value.toLowerCase() : fallback;
    };
    const paper = dark ? black : white;
    const ink = dark ? white : black;
    const opacity = Math.min(100, Math.max(80, a.Opacity)) / 100;
    // Leave more headroom for text when the wallpaper can show through.
    const surface = (colour: string) =>
        limit(colour, paper, dark ? 0.07 - (1 - opacity) * 0.1 : 0.69 + (1 - opacity) * 0.2);
    const Base = surface(get('Base', defaultColours[scheme][0]));
    const Accent = get('Accent', defaultColours[scheme][1]);
    const tint = limit(Accent, ink, dark ? 0.12 : 0.42);
    const Sidebar = surface(get('Sidebar', dark ? mix(Base, black, 0.16) : mix(Base, tint, 0.055)));
    const Surface = surface(get('Surface', mix(Base, dark ? '#b3c5ff' : '#566bab', dark ? 0.06 : 0.05)));
    const Selection = surface(get('Selection', mix(Base, tint, dark ? 0.32 : 0.11)));
    const Folder = limit(get('Folder', Accent), ink, dark ? 0.18 : 0.39);
    const colours = { Base, Accent, Sidebar, Surface, Selection, Folder };

    // Account for a white wallpaper under a dark pane, or black under light.
    // Link and muted text share the least favourable surface across the UI.
    const backgrounds = [Base, Sidebar, Surface, Selection, mix(Surface, ink, 0.06)];
    const levels = backgrounds.map((hex) => luminance(mix(hex, ink, 1 - opacity)));
    const worst = dark ? Math.max(...levels) : Math.min(...levels);
    const readable = (hex: string, ratio: number) =>
        limit(hex, ink, dark ? (worst + 0.05) * ratio - 0.05 : (worst + 0.05) / ratio - 0.05);
    const onAccent = luminance(Accent) > 0.18 ? black : white;
    return {
        colours,
        variables: {
            '--base': Base,
            '--rail': Sidebar,
            '--field': Surface,
            '--focus-solid': Selection,
            '--accent': Accent,
            '--on-accent': onAccent,
            '--accent-hover': mix(Accent, onAccent === white ? black : white, 0.1),
            '--control': readable(Accent, 3),
            '--link': readable(mix(Accent, dark ? white : '#101333', dark ? 0.64 : 0.16), 4.6),
            '--muted': readable(mix(Base, dark ? '#d7e1ff' : '#212d4a', dark ? 0.8 : 0.76), 4.6),
            '--folder': Folder,
            '--error': readable(dark ? '#ffadb5' : '#af1835', 4.6),
        },
    };
}

// CSS resolves both palettes for System mode without an OS preference listener.
// The settings preview can use a different colour-scheme on the same page.
export function paletteStyle(a: Profile['appearance']) {
    const light = palette(a, 'light').variables;
    const dark = palette(a, 'dark').variables;
    const variables: Record<string, string> = {};
    for (const key of Object.keys(light) as (keyof typeof light)[]) {
        variables[key] = `light-dark(${light[key]}, ${dark[key]})`;
    }
    return variables;
}

export function wallpaperStyle(a: Profile['appearance']) {
    if (a.Wallpaper && !a.WallpaperHidden) return 'url(' + a.Wallpaper + ')';
    if (a.Background.startsWith('#') && !hexColour.test(a.Background)) return '#273455';
    return a.Background || 'url(/dusk.svg)';
}
