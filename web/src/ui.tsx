import { fadeIn } from './motion';
import { fileURL } from './api';
import { Segments } from './controls';
import {
    Moon,
    Sun,
    Monitor,
    File,
    FileText,
    FileArchive,
    FileSpreadsheet,
    FileImage,
    FileVideo,
    FileMusic,
    ListMusic,
    FileType,
    type LucideIcon,
} from 'lucide-react';
import { kind, type Item, type Theme, base } from './api';
import { loadThumbnail } from './thumbnails';
import { useEffect, useState } from 'react';
export function fontFamily(name: string) {
    return ['DM Sans', 'Inter', 'Fraunces'].includes(name) ? name + ' Variable' : name;
}
export function Avatar({
    name,
    picture,
    className = 'avatar',
    lazy = false,
}: {
    name: string;
    picture?: string;
    className?: string;
    lazy?: boolean;
}) {
    const [failed, fail] = useState('');
    return picture && failed !== picture ? (
        <img
            className={className}
            src={picture}
            loading={lazy ? 'lazy' : 'eager'}
            referrerPolicy="no-referrer"
            onLoad={(e) => fadeIn(e.currentTarget)}
            alt=""
            onError={() => fail(picture)}
        />
    ) : (
        <span aria-hidden="true" className={className}>
            {Array.from(name)[0]?.toUpperCase()}
        </span>
    );
}

export function FileIcon({
    item,
    grid = false,
    read = false,
}: {
    item: Item;
    grid?: boolean;
    read?: boolean;
}) {
    read = read && ((item.Rights ?? 3) & 3) === 3;
    const [failed, set] = useState('');
    if (item.Dir)
        return (
            <span className="folder" aria-hidden="true">
                <i />
            </span>
        );
    const k = kind(item.Name, true);
    const small = !grid && k === 'image' ? '&small=1' : '';
    const src = base + fileURL(item, '/thumbnail?optional=1&v=' + item.Modified + small);
    const original = src + '-original';
    const show = !!(
        read &&
        (!item.shared || item.shared.download || k === 'image') &&
        item.ID &&
        src !== failed &&
        original !== failed
    );
    // Browser-native WebP/AVIF previews remain available without server tools.
    const fallback = grid && read && item.ID && item.Size <= 12 << 20 && /\.(webp|avif)$/i.test(item.Name);
    if ((show && ['image', 'audio', 'video'].includes(k)) || (fallback && failed === src))
        return (
            <img
                key={show ? src : original}
                ref={loadThumbnail}
                decoding="async"
                className={grid ? 'thumb large' : 'thumb'}
                data-src={show ? src : base + fileURL(item, '?preview')}
                alt=""
                onLoad={(e) => fadeIn(e.currentTarget)}
                onError={(e) => {
                    if (e.currentTarget.hasAttribute('src')) set(show ? src : original);
                }}
            />
        );
    const Glyph: LucideIcon =
        (
            {
                image: FileImage,
                text: FileText,
                archive: FileArchive,
                sheet: FileSpreadsheet,
                audio: FileMusic,
                playlist: ListMusic,
                video: FileVideo,
                pdf: FileType,
            } as Record<string, LucideIcon>
        )[k] ?? File;
    return (
        <span className={'file-icon ' + k}>
            <Glyph />
        </span>
    );
}
export const themeChoices = [
    { value: 'light', label: 'light theme', icon: Sun },
    { value: 'system', label: 'system theme', icon: Monitor },
    { value: 'dark', label: 'dark theme', icon: Moon },
] satisfies { value: Theme; label: string; icon: LucideIcon }[];

export function Themes() {
    const [mode, set] = useState<Theme>(localStorage.theme || 'system');
    useEffect(() => {
        document.documentElement.dataset.theme = mode;
    }, [mode]);
    return (
        <Segments
            label="Colour theme"
            value={mode}
            choices={themeChoices}
            onChange={(name) => {
                localStorage.theme = name;
                set(name);
            }}
        />
    );
}
