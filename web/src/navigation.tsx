import { engine } from './engine';
import { Button, useFilePopover } from './controls';
import { SidebarHighlight } from './SidebarNavigation';
import type { SidebarHint } from './SidebarTooltip';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { tabTitle, withTabStatus } from './Branding';
import type { Profile, Item } from './api';
import {
    Activity,
    ChevronDown,
    Mail,
    HardDrive,
    Palette,
    Stamp,
    ScrollText,
    KeyRound,
    Settings2,
    Users,
    UserRound,
    ArrowDownUp,
    Contact,
    FolderOpen,
    FolderLock,
    Keyboard,
    Share2,
    Star,
    History,
} from 'lucide-react';

export const serverSections = {
    appearance: { label: 'Appearance', icon: Palette },
    branding: { label: 'Branding', icon: Stamp },
    'sign-in': { label: 'Sign-in', icon: KeyRound },
    server: { label: 'Server', icon: Settings2 },
};
export const sections = {
    overview: { label: 'Overview', icon: Activity },
    user: { label: 'Users', icon: UserRound },
    group: { label: 'Groups', icon: Users },
    volume: { label: 'Volumes', icon: HardDrive },
    audit: { label: 'Audit log', icon: ScrollText },
    email: { label: 'Email', icon: Mail },
    ...serverSections,
};
export const personalSections = {
    account: { label: 'My account', icon: Contact },
    browsing: { label: 'Browsing', icon: FolderOpen },
    'private-files': { label: 'Private files', icon: FolderLock },
    sharing: { label: 'Sharing', icon: Share2 },
    transfers: { label: 'Transfer settings', icon: ArrowDownUp },
    shortcuts: { label: 'Keyboard shortcuts', icon: Keyboard },
};
export type Section = keyof typeof sections;
export const adminHome = 'overview';
export type ServerSection = keyof typeof serverSections;
export type PersonalSection = keyof typeof personalSections;
type Page = Section | PersonalSection | 'shared' | 'queue' | 'favourites' | 'history';
type FileView =
    | { preview: string; direct?: Item; description?: Item; fromFavourite?: string; second?: boolean }
    | { details: true; second?: boolean };
export const personal = (page: Page): page is PersonalSection => page in personalSections;
export const isServerSection = (page?: Page): page is ServerSection => !!page && page in serverSections;
const pathFor = (page?: Page) =>
    !page
        ? '/'
        : page === 'favourites' || page === 'history' || page === 'shared'
          ? '/' + page
          : page === 'queue'
            ? '/transfers'
            : personal(page)
              ? '/settings/' + page
              : '/admin/' +
                (isServerSection(page) || page === 'audit' || page === 'email' || page === 'overview'
                    ? page
                    : page + 's');
const pages = {
    ...sections,
    ...personalSections,
    shared: { label: 'Shared with me', icon: Share2 },
    history: { label: 'Trash and versions', icon: History },
    favourites: { label: 'Favourites', icon: Star },
    queue: { label: 'Transfers', icon: ArrowDownUp },
};
function libraryLocation() {
    return location.pathname === '/recent'
        ? 'recent'
        : (location.pathname.match(/^\/collections\/([a-f0-9]+)$/)?.[1] ?? 'favourites');
}
function current(path = location.pathname): Page | undefined {
    if (/^\/(shared|s)\/[^/]+$/.test(path)) return 'shared';
    if (path === '/recent' || /^\/collections\/[a-f0-9]+$/.test(path)) return 'favourites';
    if (path === '/settings') return 'account';
    if (path === '/admin/settings') return 'appearance';
    if (path === '/admin') return adminHome;
    return (Object.keys(pages) as Page[]).find((k) => pathFor(k) === path);
}

export function hasUnsavedChanges() {
    return !!document.querySelector('form[data-unsaved="true"]');
}

export function confirmDiscard() {
    return !hasUnsavedChanges() || window.confirm('Discard unsaved changes?');
}

let loggedOut = false;
export function leaveAfterLogout() {
    // Sign out already confirmed the discard and invalidated the current session.
    loggedOut = true;
    location.assign('/?logout');
}

// Separate listeners let a transfer and an unsaved form finish independently.
export function useLeaveWarning(enabled: boolean) {
    useEffect(() => {
        if (!enabled) return;
        function warn(e: BeforeUnloadEvent) {
            if (loggedOut) return;
            e.preventDefault();
            e.returnValue = true;
        }
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [enabled]);
}

export function useUnsavedChanges(dirty: boolean, retainsDraft?: (page?: Page) => boolean) {
    useLeaveWarning(dirty);
    useEffect(() => {
        if (!dirty) return;
        function traverse(e: NavigateEvent) {
            if (
                e.navigationType === 'traverse' &&
                e.destination.sameDocument &&
                e.cancelable &&
                !(e.destination.url && retainsDraft?.(current(new URL(e.destination.url).pathname))) &&
                !confirmDiscard()
            )
                e.preventDefault();
        }
        window.navigation?.addEventListener('navigate', traverse);
        return () => window.navigation?.removeEventListener('navigate', traverse);
    }, [dirty, retainsDraft]);
    return { 'data-unsaved': dirty };
}

function historyPage() {
    return {
        volume: new URLSearchParams(location.search).get('volume'),
        file:
            location.pathname === '/history' && typeof history.state?.entity === 'string'
                ? (history.state.entity as string)
                : undefined,
    };
}
function pageURL(to?: Page, drive?: string) {
    if (to === 'shared' && drive) {
        if (drive.startsWith('/direct-shares/')) return '/shared/' + drive.slice('/direct-shares/'.length);
        if (drive.startsWith('/public/saved-')) return '/s/' + drive.slice('/public/'.length);
        return '/shared/' + drive;
    }
    if (to === 'favourites' && drive && drive !== 'favourites')
        return drive === 'recent' ? '/recent' : '/collections/' + drive;
    return pathFor(to) + (to === 'history' && drive ? '?volume=' + encodeURIComponent(drive) : '');
}

export function useWorkspace(
    isAdmin: boolean,
    appearance: Profile['appearance'],
    volume: string | undefined,
    path: string,
    uploadStatus: string,
    initialFile?: Item,
) {
    const [libraryID, setLibraryID] = useState(libraryLocation);
    const [route, setRoute] = useState(current);
    const [address, setAddress] = useState(location.pathname);
    const [modified, setModified] = useState<Partial<Record<ServerSection, number>>>({});
    const [retained, setRetained] = useState(historyPage);
    const [fileView, setFileView] = useState<FileView | undefined>(() =>
        initialFile ? { preview: initialFile.ID, direct: initialFile } : undefined,
    );
    const section =
        route &&
        (route === 'queue' ||
            route === 'shared' ||
            route === 'favourites' ||
            route === 'history' ||
            personal(route) ||
            isAdmin)
            ? route
            : undefined;
    const area = section && personal(section) ? 'Settings' : 'Administration';
    const [nowPlaying, setNowPlaying] = useState('');
    const track = appearance.ShowNowPlaying ? nowPlaying : '';
    const title = section ? tabTitle(appearance) : tabTitle(appearance, volume, path);
    const nextWrite = useRef(0);
    const pendingStep = useRef<{ timer: number; visit: number; write: () => void }>(undefined);
    function flushStep() {
        const step = pendingStep.current;
        if (!step) return;
        clearTimeout(step.timer);
        // Back can arrive before the timer. Keep the latest file for
        // Forward, without overwriting the folder we just returned to.
        if (history.state?.viewerVisit !== step.visit) return;
        pendingStep.current = undefined;
        step.write();
    }
    useEffect(() => {
        const sync = () => {
            flushStep();
            setRoute(current());
            setAddress(location.pathname);
            if (current() === 'favourites') setLibraryID(libraryLocation());
            setRetained(historyPage());
            setFileView(history.state?.fileView);
        };
        window.addEventListener('popstate', sync);
        return () => {
            clearTimeout(pendingStep.current?.timer);
            window.removeEventListener('popstate', sync);
        };
    }, []);
    useEffect(() => {
        if (route && !section) {
            window.history.replaceState(null, '', '/');
            setRoute(undefined);
        }
        const page =
            section === 'queue' || section === 'shared' || section === 'favourites' || section === 'history'
                ? (section === 'favourites' && libraryID !== 'favourites'
                      ? libraryID === 'recent'
                          ? 'Recent'
                          : 'Collections'
                      : pages[section].label) +
                  ' · ' +
                  title
                : section
                  ? pages[section].label + ' · ' + area + ' · ' + title
                  : title;
        document.title = withTabStatus(page, uploadStatus, track);
        if (appearance.ShowUploadProgress)
            return engine.onProgress(() => {
                const next = withTabStatus(page, engine.uploadStatus(), track);
                if (document.title !== next) document.title = next;
            });
    }, [route, section, area, title, track, uploadStatus, libraryID, appearance.ShowUploadProgress]);
    // One history entry per viewer visit. Stepping through files replaces that entry.
    function showFile(view: FileView) {
        clearTimeout(pendingStep.current?.timer);
        pendingStep.current = undefined;
        const visit = (fileView && history.state?.viewerVisit) ?? Date.now();
        const entry = { ...history.state, fileView: view, viewerVisit: visit };
        const href = 'preview' in view ? '/item/' + view.preview : location.pathname;
        if (!fileView) history.pushState(entry, '', href);
        else {
            // WebKit limits history writes. Render every step immediately,
            // but coalesce address changes while the user holds an arrow.
            const write = () => {
                history.replaceState(entry, '', href);
                nextWrite.current = performance.now() + 400;
            };
            const delay = nextWrite.current - performance.now();
            if (
                delay > 0 &&
                history.state?.viewerVisit === visit &&
                'preview' in view &&
                'preview' in fileView
            )
                pendingStep.current = { timer: window.setTimeout(flushStep, delay), visit, write };
            else write();
        }
        if (route) setRoute(undefined);
        setFileView(view);
    }
    function go(to?: Page, entity?: string | { entity: string; principal: string }, drive?: string) {
        flushStep();
        const href = pageURL(to, drive);
        if (location.pathname + location.search !== href || (to === 'history' && retained.file !== entity))
            history.pushState(typeof entity === 'string' ? { entity } : (entity ?? null), '', href);
        else if (fileView) history.replaceState(null, '', href);
        setFileView(undefined);
        if (to === 'favourites') setLibraryID(libraryLocation());
        if (to === 'history') setRetained(historyPage());
        setRoute(to);
        setAddress(location.pathname);
    }
    function link(to?: Page, drive?: string) {
        const href = pageURL(to, drive);
        return {
            href,
            onClick(e: MouseEvent<HTMLAnchorElement>) {
                if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                if (
                    (to === section && (to !== 'shared' || address === href)) ||
                    (isServerSection(section) && isServerSection(to)) ||
                    confirmDiscard()
                )
                    go(to, undefined, drive);
            },
        };
    }
    return {
        libraryID,
        sharePath:
            section === 'shared' && address !== '/shared'
                ? address.replace(/^\/shared\//, '/direct-shares/').replace(/^\/s\//, '/public/')
                : '',
        section,
        link,
        area,
        go,
        fileView,
        showFile,
        retained,
        modified,
        setModified,
        nowPlaying,
        setNowPlaying,
    };
}

export type Workspace = ReturnType<typeof useWorkspace>;

export function AdminPicker({ workspace, current }: { workspace: Workspace; current: Section }) {
    const { id, trigger, panel, open, show, close } = useFilePopover();
    const label = sections[current].label;
    return (
        <>
            <Button
                ref={trigger}
                tone="quiet"
                className="admin-picker"
                popoverTarget={id}
                aria-expanded={open}
                aria-controls={id}
                aria-label={workspace.area + ' · ' + label}
            >
                <span className="truncate">{label}</span>
                <ChevronDown />
            </Button>
            <div
                ref={panel}
                id={id}
                popover="auto"
                className="file-popover admin-popover"
                onBeforeToggle={(e) => show(e.newState === 'open')}
            >
                <nav
                    aria-label={workspace.area}
                    onClick={(e) => {
                        if ((e.target as Element).closest('a')) close();
                    }}
                >
                    <SettingsLinks {...workspace} />
                </nav>
            </div>
        </>
    );
}

export function SettingsLinks({ section, link, hint, modified }: Workspace & { hint?: SidebarHint }) {
    const group = section && personal(section) ? personalSections : sections;
    return (Object.keys(group) as Page[]).map((k) => {
        const { icon: Icon, label } = pages[k];
        const changes = isServerSection(k) ? modified[k] : 0;
        return (
            <a
                key={k}
                {...link(k)}
                title={label}
                {...hint?.(label)}
                aria-label={label}
                aria-current={k === section ? 'page' : undefined}
                data-modified={changes || undefined}
                aria-description={changes ? 'Unsaved changes' : undefined}
            >
                {hint && k === section && <SidebarHighlight />}
                <Icon />
                <span>{label}</span>
            </a>
        );
    });
}
