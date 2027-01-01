export type DisplayDefaults = {
    ShowHidden?: boolean;
    ShowDescriptions?: boolean;
    Grid?: boolean;
    Columns?: number;
    Density?: number;
};
export type BrowseDefaults = DisplayDefaults & {
    Sort: string;
    Desc: boolean;
    HideRaw: boolean;
    Flag: FileMarks['Flag'] | 'unflagged';
    Colour: FileMarks['Colour'];
    Tag: string;
    Extensions: string;
};
export type BrowseFilters = Pick<BrowseDefaults, 'Flag' | 'Colour' | 'Tag' | 'Extensions'>;
export type BrowsingPreferences = Partial<BrowseDefaults>;

// Older accounts saved a complete Filters group, including explicit blanks.
export function accountBrowsing({
    Filters,
    ...choices
}: Profile['preferences']['browsing']): BrowsingPreferences {
    return { ...choices, ...Filters };
}
export type SharedDefaults = DisplayDefaults &
    Pick<BrowseDefaults, 'Sort' | 'Desc' | 'HideRaw'> & { filtered: boolean };
export type Volume = {
    Browsing?: BrowseDefaults;
    // Only the owner's private drive has overrides above account preferences.
    OwnerBrowsing?: BrowsingPreferences;
    ID: string;
    Name: string;
    Rights: number;
    Quota: number;
    Personal: boolean;
    WebDAVPath?: string;
    SFTPPath?: string;
    Retention?: number;
    HasHistory?: boolean;
    HiddenLocked?: boolean;
    RulesRevision?: number;
    Live?: boolean;
};
export type Theme = 'light' | 'system' | 'dark';
export type ColourRole = 'Base' | 'Accent' | 'Sidebar' | 'Surface' | 'Selection' | 'Folder';
export type ColourKey = ColourRole | `Dark${ColourRole}`;
export type UploadConcurrency = {
    Hashing: number;
    RegisterAhead: number;
    Parallel: number;
    Verifying: number;
    Chunks: number;
    MaxParallel: number;
    MaxChunks: number;
    ServerVerifications: number;
};
export const chunkOptions = [1, 2, 3, 4, 6, 8];
export type TransferPreferences = {
    uploadLimit?: number;
    downloadLimit?: number;
    parallel: number;
    chunks: number;
    policy: string;
    ttl: number;
};
export type Watermark = {
    credit: string;
    position: string;
    camera: boolean;
    lens: boolean;
    exposure: boolean;
    date: boolean;
    opacity: number;
};
export type PasswordPolicy = {
    MinBytes: number;
    Uppercase: boolean;
    Lowercase: boolean;
    Digit: boolean;
    Symbol: boolean;
};
export type Profile = {
    hasSharedItems?: boolean;
    passwordPolicies: { Accounts: PasswordPolicy; SharedLinks: PasswordPolicy };
    uploadRetries: number;
    uploadConcurrency: UploadConcurrency;
    bandwidth: { upload: number; download: number };
    setup: boolean;
    protocols?: { webdav?: string; sftp?: string; fingerprint?: string };
    revision: number;
    buildCommit?: string;
    hasAdmin?: boolean;
    hasVolumes?: boolean;
    hasHomes?: boolean;
    callback?: string;
    user: {
        ID: string;
        Name: string;
        Admin: boolean;
        OIDC: boolean;
        Username: string;
        Email: string;
        Picture: string;
    };
    preferences: {
        watermark: Watermark;
        theme: Theme;
        transfers: TransferPreferences;
        browsing: BrowsingPreferences & { Filters?: BrowseFilters };
    };
    browsing: BrowseDefaults;
    providerName: string;
    oidc: boolean;
    only: boolean;
    redirect: boolean;
    volumes?: Volume[];
    storageLimit: number;
    archiveName?: string;
    appearance: Record<ColourKey, string> & {
        Font: string;
        HeadingFont: string;
        Background: string;
        Blur: number;
        Opacity: number;
        AppName: string;
        TabTitle: string;
        ShowUploadProgress: boolean;
        ShowNowPlaying: boolean;
        LoginTitle: string;
        LoginSubtitle: string;
        Icon: string;
        DarkIcon: string;
        Favicon: string;
        DarkProviderIcon: string;
        ProviderIcon: string;
        Wallpaper: string;
        WallpaperHidden: boolean;
    };
};
export const colours = ['red', 'yellow', 'green', 'blue', 'purple'] as const;
export type FileMarks = {
    Flag: 'pick' | 'reject' | '';
    Colour: (typeof colours)[number] | '';
    Tags?: string[];
    Embedded?: string[];
    Pair?: Item;
    SharedFlags: boolean;
    SharedTags: boolean;
    CanFlag: boolean;
    CanColour: boolean;
    CanTag: boolean;
};
export type SharedSource = { apiPath: string; download: boolean; review: boolean; locked?: boolean };

export function setSharedFavourite(apiPath: string, paths: string[], remove: boolean) {
    return api<{ closed: boolean }>(apiPath + '/browser/favourites', { paths, remove }, 'PUT');
}
export type Item = {
    WebDAVLocked?: boolean;
    WebDAVLockExpires?: number;
    shared?: SharedSource;
    shareRights?: number;
    Photo?: FileMarks;
    Marks?: FileMarks;
    Captured?: string;
    ID: string;
    Rights?: number;
    Favourite?: boolean;
    Name: string;
    Path: string;
    Size: number;
    FolderSize?: number;
    Dir: boolean;
    HasSubfolders?: boolean;
    Duplicate?: string;
    Modified: number;
};
export function scopedFile(item: Item, shared: SharedSource): Item {
    const next = { ...item, shared, ID: 'shared:' + item.Path, shareRights: item.Rights, Rights: 3 };
    if (item.Photo?.Pair) next.Photo = { ...item.Photo, Pair: scopedFile(item.Photo.Pair, shared) };
    return next;
}

export function fileURL(file: Item, suffix: string) {
    if (!file.shared) return '/files/' + file.ID + suffix;
    const { apiPath, download } = file.shared;
    if (suffix === '?preview' || !download)
        return apiPath + '/preview' + params({ path: file.Path, v: String(file.Modified) });
    return (
        apiPath +
        '/browser' +
        suffix +
        (suffix.includes('?') ? '&' : '?') +
        new URLSearchParams({ path: file.Path })
    );
}
export function markings(item: Item) {
    return item.Photo ?? item.Marks;
}

export function hasMarkings(marks: FileMarks) {
    return !!(marks.Flag || marks.Colour || marks.Tags || marks.Embedded || marks.Pair);
}

// Compact newly decoded pages before publishing them. Edits replace markings,
// so files with identical empty defaults can safely share them within a page.
export function compactPage(items: Item[]) {
    let defaults: FileMarks | undefined;
    for (const item of items) {
        if (item.Path === item.Name) item.Path = item.Name;
        const marks = markings(item);
        if (!marks || hasMarkings(marks)) continue;
        if (!defaults) defaults = Object.freeze(marks);
        else if (
            defaults.SharedFlags === marks.SharedFlags &&
            defaults.SharedTags === marks.SharedTags &&
            defaults.CanFlag === marks.CanFlag &&
            defaults.CanColour === marks.CanColour &&
            defaults.CanTag === marks.CanTag
        ) {
            if (item.Photo) item.Photo = defaults;
            else item.Marks = defaults;
        }
    }
    return items;
}

export function withMarkings(item: Item, change?: FileMarks): Item {
    if (!change) return item;
    if (item.Photo) return { ...item, Photo: { ...change, Pair: item.Photo.Pair } };
    return item.Marks ? { ...item, Marks: change } : item;
}

export type Page = {
    revision?: string;
    rights?: number;
    folderID: string;
    items: Item[];
    total: number;
    cursor: string;
};
export const base = '/api/v1';
export function params(obj: Record<string, string>) {
    return '?' + new URLSearchParams(obj);
}
export function join(...names: string[]) {
    return names.filter(Boolean).join('/');
}
export function parentPath(path: string) {
    return path.substring(0, path.lastIndexOf('/'));
}
export const shortDate = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
});
export const localTime = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
});

export function bytes(n: number, precision = 1) {
    if (!n) return '0 B';
    const i = Math.max(0, Math.min(5, Math.floor(Math.log(n) / Math.log(1024))));
    return Number((n / 1024 ** i).toFixed(i ? precision : 0)) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB', 'PB'][i];
}
export class ApiError extends Error {
    constructor(
        message: string,
        public status: number,
        public failedIndex?: number,
    ) {
        super(message);
    }
}
export async function request(
    path: string,
    data?: unknown,
    method = data === undefined ? 'GET' : 'POST',
    signal?: AbortSignal,
    headers?: HeadersInit,
) {
    const blob = data instanceof Blob;
    const res = await fetch(base + path, {
        // API bodies and resume credentials belong only to this origin.
        // OIDC and download navigation use separate links.
        redirect: 'error',
        method,
        signal,
        keepalive:
            (method === 'POST' && (path === '/recent' || path === '/uploads/cancel')) ||
            (method === 'DELETE' &&
                (path.startsWith('/public/') || path.startsWith('/direct-shares/')) &&
                path.includes('/uploads?')),
        headers: {
            'X-Lunaris': '1',
            'Content-Type': blob ? 'application/octet-stream' : 'application/json',
            ...headers,
        },
        body: blob ? data : JSON.stringify(data),
    });
    if (!res.ok) {
        if (res.status === 401 && path != '/login') location.reload();
        throw new ApiError(
            (await res.json().catch(() => null))?.error ?? 'Request failed (' + res.status + ')',
            res.status,
            res.headers.has('X-Lunaris-Failed-Index')
                ? Number(res.headers.get('X-Lunaris-Failed-Index'))
                : undefined,
        );
    }
    return res;
}
export async function api<T = boolean>(...args: Parameters<typeof request>): Promise<T> {
    return (await request(...args)).json();
}

// Poll after each request settles, with a single owner for timers and
// cancellation. Incoming uploads keep their fixed cadence across tab changes.
export function pollResource<T>(
    path: string,
    delay: number | (() => number),
    receive: (value: T) => void,
    fail: (error: unknown) => void,
    refreshOnShow = true,
) {
    const controller = new AbortController();
    const { signal } = controller;
    let timer = 0;
    let busy = false;
    async function poll() {
        if (busy || signal.aborted || (document.hidden && refreshOnShow)) return;
        busy = true;
        clearTimeout(timer);
        try {
            if (document.hidden) return;
            const value = await api<T>(path, undefined, 'GET', signal);
            if (!signal.aborted) receive(value);
        } catch (e) {
            if (!signal.aborted) fail(e);
        } finally {
            busy = false;
            if (!signal.aborted) timer = window.setTimeout(poll, typeof delay === 'number' ? delay : delay());
        }
    }
    void poll();
    if (refreshOnShow) document.addEventListener('visibilitychange', poll);
    return () => {
        controller.abort();
        clearTimeout(timer);
        if (refreshOnShow) document.removeEventListener('visibilitychange', poll);
    };
}

export function message(e: unknown) {
    return e instanceof Error ? e.message : String(e);
}
export function download(href: string, name = '') {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
}
const rawExtensions = new Set(
    'dng nef cr2 cr3 arw raf rw2 orf pef srw raw nrw rwl 3fr iiq x3f erf dcr kdc'.split(' '),
);
function extension(name: string) {
    const dot = name.lastIndexOf('.');
    return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}
export function isRaw(name: string) {
    return rawExtensions.has(extension(name));
}

// Keep native browser formats separate from server-generated previews.
function extensions(groups: Record<string, string>) {
    const result = new Map<string, string>();
    for (const [type, list] of Object.entries(groups))
        for (const ext of list.split(' ')) result.set(ext, type);
    return result;
}
const nativeTypes = extensions({
    image: 'jpeg jpg png gif webp avif',
    video: 'mp4 webm mov m4v',
    audio: 'wav mp3 flac m4a ogg opus',
    text: 'txt md log ts js jsx tsx yaml yml go py rs rb csv json sql sh css html xml toml ini conf env',
    archive: 'zip tar gz tgz xz txz rar 7z',
    pdf: 'pdf',
    sheet: 'xls xlsx numbers',
});
const extraTypes = extensions({
    image: 'heic heif tiff tif',
    video: 'mkv avi mpg mpeg wmv m2ts mts',
    audio: 'aac wma aiff aif',
    playlist: 'm3u m3u8',
    text: 'markdown java php swift c cpp cc h hpp mjs cjs bash zsh diff patch gitignore properties lua kt cs scss vue svelte mod sum jsonl',
});
const textNames = new Set(['readme', 'license', 'makefile', 'dockerfile', 'changelog']);
export function kind(name: string, extendedMedia = false) {
    const ext = extension(name);
    if (extendedMedia) {
        if (!ext && textNames.has(name.toLowerCase())) return 'text';
        if (rawExtensions.has(ext)) return 'image';
        const extra = extraTypes.get(ext);
        if (extra) return extra;
    }
    return nativeTypes.get(ext) ?? 'file';
}
