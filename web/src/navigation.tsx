import type { SidebarHint } from './SidebarTooltip';
import { useEffect, useState, type MouseEvent } from 'react';
import { tabTitle, withUploadStatus } from './Branding';
import type { Profile, Item } from './api';
import { HardDrive, Settings2, Users, UserRound, ArrowDownUp, Contact, Keyboard, Share2 } from 'lucide-react';

export const sections = {
    user: { label: 'Users', icon: UserRound },
    group: { label: 'Groups', icon: Users },
    volume: { label: 'Volumes', icon: HardDrive },
    setting: { label: 'Settings', icon: Settings2 },
};
export const personalSections = {
    account: { label: 'My account', icon: Contact },
    sharing: { label: 'Sharing', icon: Share2 },
    transfers: { label: 'Transfer settings', icon: ArrowDownUp },
    shortcuts: { label: 'Keyboard shortcuts', icon: Keyboard },
};
export type Section = keyof typeof sections;
export type PersonalSection = keyof typeof personalSections;
type Page = Section | PersonalSection | 'queue';
type FileView = { preview: string; direct?: Item } | { details: true };
export const personal = (page: Page): page is PersonalSection => page in personalSections;
const pathFor = (page?: Page) =>
    !page
        ? '/'
        : page === 'queue'
          ? '/transfers'
          : personal(page)
            ? '/settings/' + page
            : '/admin/' + page + 's';
const pages = { ...sections, ...personalSections, queue: { label: 'Transfers', icon: ArrowDownUp } };
function current(): Page | undefined {
    if (location.pathname === '/settings') return 'account';
    return location.pathname === '/admin'
        ? 'user'
        : (Object.keys(pages) as Page[]).find((k) => pathFor(k) === location.pathname);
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

export function useUnsavedChanges(dirty: boolean) {
    useLeaveWarning(dirty);
    useEffect(() => {
        if (!dirty) return;
        function traverse(e: NavigateEvent) {
            if (
                e.navigationType === 'traverse' &&
                e.destination.sameDocument &&
                e.cancelable &&
                !confirmDiscard()
            )
                e.preventDefault();
        }
        window.navigation?.addEventListener('navigate', traverse);
        return () => window.navigation?.removeEventListener('navigate', traverse);
    }, [dirty]);
    return { 'data-unsaved': dirty };
}

export function useWorkspace(
    isAdmin: boolean,
    appearance: Profile['appearance'],
    volume: string | undefined,
    path: string,
    uploadStatus: string,
    initialFile?: Item,
) {
    const [route, setRoute] = useState(current);
    const [fileView, setFileView] = useState<FileView | undefined>(() =>
        initialFile ? { preview: initialFile.ID, direct: initialFile } : undefined,
    );
    const section = route && (route === 'queue' || personal(route) || isAdmin) ? route : undefined;
    const area = section && personal(section) ? 'Settings' : 'Administration';
    const title = section ? tabTitle(appearance) : tabTitle(appearance, volume, path);
    useEffect(() => {
        const sync = () => {
            setRoute(current());
            setFileView(history.state?.fileView);
        };
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);
    useEffect(() => {
        if (route && !section) {
            window.history.replaceState(null, '', '/');
            setRoute(undefined);
        }
        const page =
            section === 'queue'
                ? 'Transfers · ' + title
                : section
                  ? pages[section].label + ' · ' + area + ' · ' + title
                  : title;
        document.title = withUploadStatus(page, uploadStatus);
    }, [route, section, area, title, uploadStatus]);
    // One history entry per viewer visit. Stepping through files replaces that entry.
    function showFile(view: FileView) {
        const entry = { ...history.state, fileView: view };
        const href = 'preview' in view ? '/item/' + view.preview : location.pathname;
        if (fileView) history.replaceState(entry, '', href);
        else history.pushState(entry, '', href);
        setFileView(view);
    }
    function go(to?: Page, entity?: string) {
        const href = pathFor(to);
        if (location.pathname !== href) history.pushState(entity ? { entity } : null, '', href);
        else if (fileView) history.replaceState(null, '', href);
        setFileView(undefined);
        setRoute(to);
    }
    function link(to?: Page) {
        const href = pathFor(to);
        return {
            href,
            onClick(e: MouseEvent<HTMLAnchorElement>) {
                if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                if (to === section || confirmDiscard()) go(to);
            },
        };
    }
    return { section, link, area, go, fileView, showFile };
}

export type Workspace = ReturnType<typeof useWorkspace>;
export function SettingsLinks({ section, link, hint }: Workspace & { hint?: SidebarHint }) {
    const group = section && personal(section) ? personalSections : sections;
    return (Object.keys(group) as Page[]).map((k) => {
        const { icon: Icon, label } = pages[k];
        return (
            <a
                key={k}
                {...link(k)}
                title={label}
                {...hint?.(label)}
                aria-label={label}
                aria-current={k === section ? 'page' : undefined}
            >
                <Icon />
                <span>{label}</span>
            </a>
        );
    });
}
