export type Volume = { ID: string; Name: string; Rights: number; Quota: number; Personal: boolean };
export type Theme = 'light' | 'system' | 'dark';
export type ColourRole = 'Base' | 'Accent' | 'Sidebar' | 'Surface' | 'Selection' | 'Folder';
export type ColourKey = ColourRole | `Dark${ColourRole}`;
export type TransferPreferences = { parallel: number; chunks: number; policy: string; ttl: number };
export type Profile = {
    setup: boolean;
    revision: number;
    hasAdmin?: boolean;
    hasVolumes?: boolean;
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
    preferences: { theme: Theme; transfers: TransferPreferences };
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
        LoginTitle: string;
        LoginSubtitle: string;
        Icon: string;
        Favicon: string;
        ProviderIcon: string;
        Wallpaper: string;
        WallpaperHidden: boolean;
    };
};
export type Item = {
    ID: string;
    Name: string;
    Path: string;
    Size: number;
    Dir: boolean;
    HasSubfolders?: boolean;
    Modified: number;
};
export type Page = { folderID: string; items: Item[]; total: number; cursor: string };
export const base = '/api/v1';
export function params(obj: Record<string, string>) {
    return '?' + new URLSearchParams(obj);
}
export function join(...names: string[]) {
    return names.filter(Boolean).join('/');
}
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
        method,
        signal,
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
export function message(e: unknown) {
    return e instanceof Error ? e.message : String(e);
}
export function download(href: string, name = '') {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
}
export function kind(name: string) {
    const ext = name.toLowerCase().split('.').pop()!;
    const types = {
        image: 'jpeg jpg png gif webp avif',
        video: 'mp4 webm mov m4v',
        audio: 'wav mp3 flac m4a ogg opus',
        text: 'txt md log ts js jsx tsx yaml yml go py rs rb csv json sql sh css html xml toml ini conf env',
        archive: 'zip tar gz rar 7z',
        pdf: 'pdf',
        sheet: 'xls xlsx numbers',
    };
    return Object.entries(types).find(([, list]) => list.split(' ').includes(ext))?.[0] || 'file';
}
