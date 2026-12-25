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
    FileType,
    type LucideIcon,
} from 'lucide-react';
import { kind, type Item, type Theme, base } from './api';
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
    const [failed, set] = useState(false);
    if (item.Dir)
        return (
            <span className="folder" aria-hidden="true">
                <i />
            </span>
        );
    const k = kind(item.Name);
    if (read && k === 'image' && !failed && item.Size < 12000000)
        return (
            <img
                loading="lazy"
                className={grid ? 'thumb large' : 'thumb'}
                src={base + '/files/' + item.ID + '?preview'}
                alt=""
                onError={() => set(true)}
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
