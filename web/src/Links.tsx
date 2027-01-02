import {
    DirectRecipients,
    ShareLocation,
    SharePeople,
    shareRights,
    type DirectRecipient,
} from './DirectShares';
import { DialogLayer } from './DialogLayer';
import { fadeIn, useSizeMotion } from './motion';
import { LinkWatermark, type MarkDraft } from './Watermark';
import {
    useEffect,
    useLayoutEffect,
    useId,
    useRef,
    useState,
    type ComponentProps,
    type ReactNode,
} from 'react';
import { CopyField, LinkDialog, LinkFilename } from './LinkDialog';
import { ArrowLeft, Download, Link2, LockKeyhole, Share2, QrCode, Users } from 'lucide-react';
import {
    api,
    localTime,
    ApiError,
    base,
    download,
    kind,
    parentPath,
    message,
    params,
    request,
    type Item,
    type Profile,
    type Volume,
} from './api';
import { Button, ActionLink, LoadError, Select, PasswordInput, Icon } from './controls';
import { Brand } from './Branding';
import { GuestPage, guest, type GuestInfo } from './GuestPage';
import { useConfirmation } from './Confirmation';
import './guest.css';

function expiry(value: number) {
    return value ? 'Expires ' + localTime.format(value * 1000) : 'No expiry';
}

export function CopyDialog({ href, close }: { href: string; close: () => void }) {
    return (
        <LinkDialog close={close}>
            <div className="confirmation-title">
                <Link2 />
                <h2 id="link-title">Copy link</h2>
            </div>
            <p className="muted my-4">Only people with access can open this link.</p>
            <CopyField href={href} close={close} />
        </LinkDialog>
    );
}

function permissionNames(folder: boolean) {
    return [
        folder ? 'Browse and preview' : 'Preview',
        'Download',
        'Upload new files',
        folder ? 'Delete files' : 'Delete this file',
        'Review files',
    ];
}
export type LinkAccess = {
    direct: number;
    inherited: number;
    ancestor?: string;
    permissions: number;
    recipients?: number;
    failed?: boolean;
};
type AccessMap = Record<string, LinkAccess | undefined>;
const noLinks: LinkAccess = { direct: 0, inherited: 0, permissions: 0 };
const checkFailed: LinkAccess = { ...noLinks, failed: true };

export function useLinkStatus(volume: string, items: Item[], path: string, paused: boolean) {
    const [snapshot, set] = useState<{ volume: string; path: string; items: Item[]; results: AccessMap }>();
    useEffect(() => {
        if (!volume || (paused && snapshot?.volume === volume && snapshot.results[path])) return;
        const controller = new AbortController();
        const { signal } = controller;
        async function load() {
            const results: AccessMap = Object.create(null);
            // Only Load more preserves earlier row objects. Refreshes, edits and a
            // return from sharing must check existing links again, even at the same path.
            const appended =
                snapshot?.volume === volume &&
                snapshot.path === path &&
                snapshot.items.length > 0 &&
                snapshot.items.length < items.length &&
                snapshot.items.every((row, i) => row === items[i]);
            const names: string[] = [];
            function include(name: string) {
                const known = appended && snapshot.results[name];
                if (known && !known.failed) results[name] = known;
                else names.push(name);
            }
            include(path);
            for (const item of items) include(item.Path);
            for (let i = 0; i < names.length; i += 201) {
                const paths = names.slice(i, i + 201);
                try {
                    const page = await api<AccessMap>('/shares/status', { volume, paths }, 'POST', signal);
                    for (const name of paths)
                        results[name] = Object.hasOwn(page, name) ? page[name] : noLinks;
                } catch {
                    if (signal.aborted) return;
                    for (const name of paths) results[name] = checkFailed;
                }
                if (signal.aborted) return;
            }
            set({ volume, path, items, results });
        }
        load();
        return () => controller.abort();
    }, [volume, items, path, paused]);
    return snapshot?.volume === volume ? snapshot.results : (Object.create(null) as AccessMap);
}

function summary(access: LinkAccess) {
    const { direct, inherited, ancestor } = access;
    const parts = [];
    if (direct) parts.push(direct + ' direct public link' + (direct === 1 ? '' : 's'));
    if (inherited)
        parts.push(inherited + ' via ' + ancestor + (inherited > 1 ? ' or other parent folders' : ''));
    return parts.join(' · ');
}

export function directShareLabel(access?: LinkAccess) {
    const count = access?.recipients;
    return count ? 'Shared directly with ' + count + (count === 1 ? ' person' : ' people') : '';
}

type AccessInfo = {
    rights: number;
    private: boolean;
    admin: boolean;
    publicFolder: boolean;
    recipients: DirectRecipient[];
    grants: { name: string; team: number; rights: number }[];
    restrictions: { folder: string; name: string; rights: number }[];
};
function rightsText(n: number) {
    return n === 63
        ? 'Full access'
        : ['List', 'Read', 'Write', 'Delete', 'Share', 'Move'].filter((_, i) => n & (1 << i)).join(', ') ||
              'No access';
}
export function AccessSummary({
    volume,
    path,
    access,
    manage,
    folder,
}: {
    volume: string;
    path: string;
    access?: LinkAccess;
    manage: ComponentProps<'a'>;
    folder: boolean;
}) {
    const [data, set] = useState<AccessInfo>(),
        [error, fail] = useState('');
    const recipients = data?.recipients ?? [];
    useEffect(() => {
        const controller = new AbortController();
        api<AccessInfo>(
            '/access' + params({ volume, path, pictures: '1' }),
            undefined,
            'GET',
            controller.signal,
        )
            .then((result) => {
                if (!controller.signal.aborted) {
                    set(result);
                    fail('');
                }
            })
            .catch((e) => {
                if (!controller.signal.aborted) {
                    fail(message(e));
                    set(undefined);
                }
            });
        return () => controller.abort();
    }, [volume, path, access]);
    return (
        <section className="link-detail access-summary">
            <h3>Access</h3>
            {error ? (
                <p role="alert">{error}</p>
            ) : data ? (
                <>
                    <p>
                        {data.private ? 'Private drive' : data.admin ? 'Administrator' : 'Your permissions'} ·{' '}
                        {rightsText(data.rights)}
                    </p>
                    {(!!data.grants.length || !!data.restrictions.length) && (
                        <details>
                            <summary>
                                {data.admin
                                    ? 'Drive grants and restrictions'
                                    : 'Where your access comes from'}
                            </summary>
                            {data.grants.map((g, i) => (
                                <p key={i}>
                                    {g.team ? 'Group · ' : ''}
                                    {g.name}
                                    <small>{rightsText(g.rights)}</small>
                                </p>
                            ))}
                            {data.restrictions.map((r, i) => (
                                <p key={i}>
                                    {r.name} · {r.folder}
                                    <small>Limited to {rightsText(r.rights).toLowerCase()}</small>
                                </p>
                            ))}
                            {data.admin && (
                                <small>
                                    Group grants combine. Folder rules can restrict access. Admins have full
                                    shared drive access.
                                </small>
                            )}
                        </details>
                    )}
                    {data.publicFolder && !access?.inherited && !(folder && access?.direct) && (
                        <p>Public folder links may also provide access.</p>
                    )}
                </>
            ) : (
                <p>Checking access…</p>
            )}
            {recipients.length > 0 && <DirectRecipients recipients={recipients} />}
            <section className="link-detail">
                <h3>Your public links</h3>
                <p>
                    {!access
                        ? 'Checking links…'
                        : access.failed
                          ? 'Couldn’t check your links.'
                          : summary(access) || 'No active links from your account.'}
                </p>
                {access && !!access.permissions && (
                    <small>Across these links · {existingPermissions(access, folder)}</small>
                )}
                <a {...manage}>
                    {recipients.length || access?.recipients ? 'Manage sharing' : 'Manage public links'}
                </a>
            </section>
        </section>
    );
}
function existingPermissions(access: LinkAccess, folder: boolean) {
    if (folder || !(access.permissions & guest.write)) return labels(access.permissions, folder);
    const file = labels(access.permissions & ~guest.write, false);
    return (
        (file ? file + '. Guests can also' : 'Guests can') +
        ' upload new files to ' +
        ((access.inherited === 1 && access.ancestor) || 'a shared parent folder') +
        '.'
    );
}

export function LinkStatus({ access }: { access?: LinkAccess }) {
    const description = access && summary(access);
    const people = directShareLabel(access);
    if (!description && !people) return null;
    const links = description && 'Your public links · ' + description;
    return (
        <span className="link-indicator">
            {links && (
                <span role="img" aria-label={links} title={links}>
                    <Link2 aria-hidden="true" />
                </span>
            )}
            {people && (
                <span role="img" aria-label={people} title={people}>
                    <Users aria-hidden="true" />
                </span>
            )}
        </span>
    );
}

function PrivateLabel({ value, change }: { value: string; change: (value: string) => void }) {
    return (
        <label>
            Private label (optional)
            <input
                name="label"
                placeholder="e.g. Design review"
                maxLength={80}
                value={value}
                onChange={(e) => change(e.target.value)}
            />
        </label>
    );
}
type Reference = { id: string; label: string };
type CreatedLink = Reference & { url: string; downloadUrl?: string; expires: number; aliases?: string[] };
function reference(link: Reference) {
    return (link.label || 'Link') + ' · #' + link.id.slice(0, 10);
}

function labels(mask: number, folder: boolean) {
    return permissionNames(folder)
        .filter((_, i) => mask & (1 << i))
        .join(', ');
}
function Permissions({
    folder,
    pdf,
    selection,
    available,
    value,
    set,
}: {
    folder: boolean;
    pdf?: boolean;
    selection?: boolean;
    available: number;
    value: number;
    set: (mask: number) => void;
}) {
    const description = useId();
    const descriptions = [
        selection
            ? 'See the selected filenames and preview supported files'
            : folder
              ? 'Browse folders and preview files'
              : pdf
                ? 'PDF previews require Download.'
                : 'Preview the file in the browser',
        folder ? 'Download files or ZIPs, even without browsing' : 'Download the file',
        'Upload new files without replacing existing ones',
        folder
            ? 'Guests can delete original files from this drive, including files added by others.'
            : 'Guests can delete the original file from this drive.',
        'Guests can see and change your picks, rejections, colour labels and custom tags, including existing markings. Requires Browse and preview.',
    ];
    return (
        <fieldset className="guest-permissions">
            <legend>
                Guest permissions
                {folder && !selection && !!(available & guest.write) && (
                    <Button
                        tone="quiet"
                        compact
                        aria-pressed={value === guest.write}
                        onClick={() => set(guest.write)}
                    >
                        Upload only
                    </Button>
                )}
            </legend>
            {permissionNames(folder).map((name, i) => {
                const bit = 1 << i;
                if (selection && i >= 2) return null;
                if (!folder && (bit === guest.write || bit === guest.review)) return null;
                if (!folder && bit === guest.read && !(available & bit))
                    return (
                        <p key={name} className="muted">
                            No preview for this file type. Select Download to let guests open a copy.
                        </p>
                    );
                return (
                    <label key={name}>
                        <input
                            type="checkbox"
                            aria-label={name}
                            aria-describedby={description + i}
                            disabled={
                                !(available & bit) ||
                                (bit === guest.review && !(value & guest.read)) ||
                                (pdf && bit === guest.read && !(value & guest.get))
                            }
                            checked={!!(value & bit)}
                            onChange={() => {
                                const next = value ^ bit;
                                set(
                                    pdf && !(next & guest.get)
                                        ? next & ~guest.read
                                        : next & guest.read
                                          ? next
                                          : next & ~guest.review,
                                );
                            }}
                        />
                        <span className={bit === guest.delete && value & bit ? 'destructive' : ''}>
                            {name}
                            <small id={description + i}>{descriptions[i]}</small>
                        </span>
                    </label>
                );
            })}
            {!value ? (
                <small>Select at least one action.</small>
            ) : (
                !!(value & guest.read) &&
                !(value & guest.get) && <small>Guests can still save content their browser previews.</small>
            )}
        </fieldset>
    );
}

const durations = [
    ['3600', 'In 1 hour'],
    ['86400', 'In 1 day'],
    ['604800', 'In 7 days'],
    ['2592000', 'In 30 days'],
    ['0', 'Never'],
];
function LinkExpiry({
    value,
    change,
    editing,
}: {
    value: string;
    change: (ttl: string) => void;
    editing?: boolean;
}) {
    return (
        <label>
            Link expires
            <Select name="ttl" value={value} onChange={(e) => change(e.target.value)}>
                {editing && <option value="">Keep current</option>}
                {durations.map(([seconds, label]) => (
                    <option key={seconds} value={seconds}>
                        {label}
                    </option>
                ))}
            </Select>
        </label>
    );
}

function SelectedFiles({ paths, aliases, title }: { paths: string[]; aliases?: string[]; title?: string }) {
    const renamed = new Set<string>();
    aliases?.forEach((alias, i) => {
        const name = paths[i]?.split('/').pop();
        if (name && alias !== name) renamed.add(name.toLowerCase());
    });
    return (
        <details className="share-contents">
            <summary>
                {title || paths.length + ' selected files'}
                {renamed.size > 0 && ' · View guest filenames'}
            </summary>
            <ul tabIndex={0} aria-label="Selected files">
                {paths.map((path, i) => (
                    <li key={path}>
                        <bdi>{path}</bdi>
                        {renamed.has(path.split('/').pop()!.toLowerCase()) && aliases?.[i] && (
                            <strong className="block">
                                Guests see <bdi>{aliases[i]}</bdi>
                            </strong>
                        )}
                    </li>
                ))}
            </ul>
        </details>
    );
}

function focusReview(element: HTMLElement | null) {
    element?.focus();
}

export function ShareDialog({
    passwordPolicy,
    privateLinks,
    items,
    rights,
    close,
    access,
}: {
    items: Item[];
    rights: number;
    close: () => void;
    access?: LinkAccess;
    passwordPolicy: Profile['passwordPolicies']['SharedLinks'];
    privateLinks?: ReactNode;
}) {
    const [publicMode, showPublic] = useState<boolean>();
    const title = useRef<HTMLHeadingElement>(null);
    useLayoutEffect(() => {
        // Changing sections can remove the focused button in a scrolled dialog.
        const dialog = title.current?.closest('dialog');
        if (publicMode === undefined || !dialog?.open) return;
        dialog.scrollTop = 0;
        if (publicMode) title.current?.focus({ preventScroll: true });
        else dialog.querySelector<HTMLButtonElement>('.public-link-option')?.focus();
    }, [publicMode]);
    const item = items[0];
    const selection = items.length > 1;
    const folder = selection || item.Dir;
    const image = kind(item.Name, true) === 'image';
    const [mark, setMark] = useState<MarkDraft>();
    const preview =
        folder ||
        image ||
        (item.Name.includes('.') && ['image', 'video', 'audio', 'text', 'pdf'].includes(kind(item.Name)));
    const available = selection
        ? guest.get | guest.read
        : (rights & (guest.write | guest.delete)) |
          guest.get |
          (preview ? guest.read : 0) |
          (folder ? guest.review : 0);
    const [label, rename] = useState('');
    const [permissions, change] = useState(preview ? guest.read | guest.get : 0);
    const watermark = (folder || image) && !!(permissions & guest.read) && !(permissions & guest.get);
    const [created, set] = useState<CreatedLink>();
    const [error, fail] = useState('');
    const [busy, save] = useState(false);
    const [protect, toggle] = useState(false);
    const [ttl, setTTL] = useState('604800');
    const duration = durations.find(([seconds]) => seconds === ttl)![1];
    const password = useRef<HTMLLabelElement>(null);
    useLayoutEffect(() => {
        if (!protect) return;
        password.current?.querySelector('input')?.focus({ preventScroll: true });
        password.current?.scrollIntoView({ block: 'center' });
    }, [protect]);
    const [saved, markSaved] = useState(false);
    const [review, checkClose] = useState(false);
    const measure = useSizeMotion(created ? 'created' : publicMode ? 'public' : 'people');
    function switchMode(next: boolean) {
        measure(title.current?.closest('dialog'));
        showPublic(next);
    }
    const dismiss = () => (created && !saved ? checkClose(true) : close());
    useEffect(() => {
        if (!created || saved) return;
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [created, saved]);
    return (
        <LinkDialog close={dismiss} busy={busy}>
            <div className="confirmation-title">
                {publicMode && !created ? (
                    <Icon
                        label="Back to sharing"
                        icon={ArrowLeft}
                        disabled={busy}
                        onClick={() => {
                            switchMode(false);
                            fail('');
                        }}
                    />
                ) : (
                    <Share2 />
                )}
                <h2 id="link-title" ref={title} tabIndex={-1}>
                    {created
                        ? 'Public link created'
                        : publicMode
                          ? 'Public link'
                          : selection
                            ? 'Share files'
                            : 'Share ' + (item.Dir ? 'folder' : 'file')}
                </h2>
            </div>
            {selection ? (
                <SelectedFiles paths={items.map((item) => item.Path)} aliases={created?.aliases} />
            ) : created?.downloadUrl ? (
                <LinkFilename name={item.Path} />
            ) : (
                <strong className="block my-3 wrap-anywhere">{item.Path}</strong>
            )}
            {!created && (
                <div hidden={publicMode} ref={publicMode ? undefined : fadeIn}>
                    <SharePeople
                        available={shareRights(rights)}
                        items={items}
                        close={close}
                        publicLink={() => switchMode(true)}
                        privateLinks={privateLinks}
                        busy={busy}
                        save={save}
                    />
                </div>
            )}
            {created ? (
                <>
                    <small className="wrap-anywhere mb-2">
                        {reference(created)} · {labels(permissions, folder)}
                        <span className="block">
                            {expiry(created.expires)}
                            {protect && ' · Password protected'}
                        </span>
                    </small>
                    <p id="link-warning" role="status">
                        Shown only once. Manage access in Settings → Sharing.
                    </p>
                    <CopyField
                        href={created.url}
                        downloadUrl={created.downloadUrl}
                        protectedLink={protect}
                        close={dismiss}
                        saved={() => {
                            markSaved(true);
                            checkClose(false);
                        }}
                    />
                    {review && (
                        <div className="link-review" tabIndex={-1} ref={focusReview}>
                            <p role="alert">
                                Did you save the address? You won’t be able to recover it after closing.
                            </p>
                            <div className="confirmation-actions">
                                <Button tone="secondary" disabled={busy} onClick={close}>
                                    I saved the link
                                </Button>
                                <Button
                                    tone="danger"
                                    disabled={busy}
                                    onClick={async () => {
                                        save(true);
                                        try {
                                            await api('/shares/' + created.id, undefined, 'DELETE');
                                            close();
                                        } catch (e) {
                                            fail(message(e));
                                            save(false);
                                        }
                                    }}
                                >
                                    Revoke and close
                                </Button>
                            </div>
                        </div>
                    )}
                    {error && <p role="alert">{error}</p>}
                </>
            ) : (
                publicMode && (
                    <form
                        ref={fadeIn}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            if (busy || !permissions) return;
                            const data = new FormData(e.currentTarget);
                            save(true);
                            fail('');
                            try {
                                const link = await api<CreatedLink>('/shares', {
                                    ...(selection ? { ids: items.map((item) => item.ID) } : { id: item.ID }),
                                    label,
                                    permissions,
                                    ...(watermark ? mark : {}),
                                    password: data.get('password') || '',
                                    ttl: Number(data.get('ttl')),
                                });
                                measure(title.current?.closest('dialog'));
                                set(link);
                            } catch (e) {
                                fail(message(e));
                            } finally {
                                save(false);
                            }
                        }}
                    >
                        <p className="muted mb-3">
                            No account needed.
                            {item.Dir && ' Applies to future files too.'}
                            {selection && ' Only selected files are shared.'}
                        </p>
                        <fieldset className="stack" disabled={busy}>
                            {access && !!access.permissions && (
                                <p className="link-overlap">
                                    Your existing links · {summary(access)}
                                    <small>
                                        Already allowed across them · {existingPermissions(access, item.Dir)}
                                    </small>
                                </p>
                            )}
                            {access?.failed && <small>Couldn’t check your other public links.</small>}
                            <Permissions
                                folder={folder}
                                pdf={!folder && kind(item.Name) === 'pdf'}
                                selection={selection}
                                available={available}
                                value={permissions}
                                set={change}
                            />
                            {watermark && (
                                <LinkWatermark
                                    folder={!selection && item.Dir ? item.ID : undefined}
                                    draft={mark}
                                    change={setMark}
                                />
                            )}
                            <div className="link-settings">
                                <PrivateLabel value={label} change={rename} />
                                <LinkExpiry value={ttl} change={setTTL} />
                            </div>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={protect}
                                    onChange={(e) => toggle(e.target.checked)}
                                />
                                Require a password
                            </label>
                            {protect && (
                                <label ref={password}>
                                    Link password
                                    <PasswordInput
                                        policy={passwordPolicy}
                                        aria-label="Link password"
                                        name="password"
                                        type="password"
                                        required
                                        autoComplete="new-password"
                                    />
                                </label>
                            )}
                        </fieldset>
                        {error && <p role="alert">{error}</p>}
                        <div className="confirmation-actions">
                            <div className="share-decision" role="status">
                                <div className="flex items-center gap-2">
                                    <strong className="truncate" title={selection ? undefined : item.Path}>
                                        {selection ? items.length + ' files' : <bdi>{item.Name}</bdi>}
                                    </strong>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        className="shrink-0 ml-auto"
                                        onClick={(e) => {
                                            const field =
                                                e.currentTarget.form?.querySelector<HTMLSelectElement>(
                                                    'select[name=ttl]',
                                                );
                                            field?.focus({ preventScroll: true });
                                            field?.scrollIntoView({ block: 'center' });
                                        }}
                                    >
                                        Review protection
                                    </button>
                                </div>
                                <div>
                                    Anyone with the link · {protect ? 'Password required' : 'No password'}
                                </div>
                                {ttl === '0' ? 'No expiry' : 'Expires ' + duration.toLowerCase()}
                                {!!(permissions & guest.review) && ' · Can edit markings'}
                                {!!(permissions & guest.delete) && (
                                    <b className="destructive">
                                        {' '}
                                        · Can delete {item.Dir ? 'originals' : 'this file'}
                                    </b>
                                )}
                                {item.Dir && !!permissions && (
                                    <div className="font-semibold">
                                        {permissions === guest.write
                                            ? 'Upload only'
                                            : [
                                                  permissions & guest.read && 'Browse',
                                                  permissions & guest.get && 'Download entire folder',
                                                  permissions & guest.write && 'Upload',
                                              ]
                                                  .filter(Boolean)
                                                  .join(' · ')}
                                    </div>
                                )}
                            </div>
                            <Button tone="secondary" disabled={busy} onClick={close}>
                                Cancel
                            </Button>
                            <Button type="submit" disabled={busy || !permissions}>
                                {busy ? 'Creating…' : 'Create public link'}
                            </Button>
                        </div>
                    </form>
                )
            )}
        </LinkDialog>
    );
}

type Share = Reference & {
    fid: string;
    watermark: MarkDraft['watermark'];
    effective: number;
    permissions: number;
    available?: number;
    folder: number;
    id: string;
    location?: string;
    created: number;
    expires: number;
    protected: number;
    views: number;
    downloads: number;
    uploads: number;
    lastActivity: number;
    items?: string[];
    aliases?: string[];
    owner?: string;
};
function EditPermissions({ link, close, saved }: { link: Share; close: () => void; saved: () => void }) {
    const available = link.available || 0;
    const [value, set] = useState(link.effective);
    const [mark, setMark] = useState<MarkDraft>();
    const watermark =
        !!(value & guest.read) &&
        !(value & guest.get) &&
        (!!link.folder || !!link.items || kind(link.location ?? '', true) === 'image');
    const [label, rename] = useState(link.label);
    const [ttl, setTTL] = useState('');
    const [busy, save] = useState(false);
    const [error, fail] = useState('');
    return (
        <LinkDialog busy={busy} close={close}>
            <div className="confirmation-title">
                <Share2 />
                <h2 id="link-title">Edit permissions</h2>
            </div>
            <strong className="my-3" title={link.location}>
                {link.location} · {reference(link)}
            </strong>
            <p className="muted mb-3">{expiry(link.expires)}. Changes apply to everyone with this link.</p>
            {value !== link.permissions && (
                <div className="mb-3" role="status">
                    {!!(value & ~link.permissions) && (
                        <p>
                            Guests will gain access to{' '}
                            {labels(value & ~link.permissions, !!link.folder).toLowerCase()}.
                        </p>
                    )}
                    {!!(link.permissions & ~value) && (
                        <p>
                            Guests will lose access to{' '}
                            {labels(link.permissions & ~value, !!link.folder).toLowerCase()}.
                        </p>
                    )}
                </div>
            )}
            {link.permissions !== link.effective && (
                <p className="mb-3">
                    Saving replaces the previous selection, including unavailable actions (
                    {labels(link.permissions & ~link.effective, !!link.folder)}).
                </p>
            )}
            <fieldset className="stack" disabled={busy}>
                <div className="link-settings">
                    <PrivateLabel value={label} change={rename} />
                    <LinkExpiry editing value={ttl} change={setTTL} />
                </div>
                <Permissions
                    folder={!!link.folder}
                    pdf={!link.folder && !link.items && kind(link.location ?? '') === 'pdf'}
                    selection={!!link.items}
                    available={available}
                    value={value}
                    set={set}
                />
                {watermark && (
                    <LinkWatermark
                        folder={link.folder && !link.items ? link.fid : undefined}
                        current={link.watermark}
                        draft={mark}
                        change={setMark}
                    />
                )}
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <div className="confirmation-actions">
                <Button tone="secondary" disabled={busy} onClick={close}>
                    Cancel
                </Button>
                <Button
                    disabled={
                        busy ||
                        !value ||
                        (!(watermark && mark) &&
                            !ttl &&
                            value === link.permissions &&
                            label.trim() === link.label)
                    }
                    onClick={async () => {
                        save(true);
                        try {
                            await api(
                                '/shares/' + link.id,
                                {
                                    permissions: value,
                                    label,
                                    ...(watermark ? mark : {}),
                                    ttl: ttl ? Number(ttl) : undefined,
                                },
                                'PUT',
                            );
                            saved();
                        } catch (e) {
                            fail(message(e));
                            save(false);
                        }
                    }}
                >
                    {busy ? 'Saving…' : 'Save permissions'}
                </Button>
            </div>
        </LinkDialog>
    );
}

export function DriveLinks({ volumes }: { volumes: Volume[] }) {
    const drives = volumes.filter((v) => !v.Personal && !!(v.Rights & 1));
    const [chosen, choose] = useState('');
    const [href, show] = useState('');
    const drive = drives.find((v) => v.ID === chosen) || drives[0];
    if (!drive) return null;
    return (
        <section className="drive-links">
            <h2>Drive links</h2>
            <p className="muted my-2">These links require sign-in and access to the drive.</p>
            <div>
                <Select aria-label="Drive" value={drive.ID} onChange={(e) => choose(e.target.value)}>
                    {drives.map((v) => (
                        <option key={v.ID} value={v.ID}>
                            {v.Name}
                        </option>
                    ))}
                </Select>
                <Button tone="secondary" onClick={() => show(location.origin + '/drive/' + drive.ID)}>
                    <QrCode />
                    Show link and QR code
                </Button>
            </div>
            <DialogLayer>{href && <CopyDialog href={href} close={() => show('')} />}</DialogLayer>
        </section>
    );
}

export function SharedDriveLinks() {
    const [open, show] = useState(false);
    return (
        <details className="review admin-shares" onToggle={(e) => show(e.currentTarget.open)}>
            <summary>Public links on shared drives</summary>
            {open && <PublicLinks admin />}
        </details>
    );
}

export function PublicLinks({ admin = false }: { admin?: boolean }) {
    const endpoint = admin ? '/admin/shares' : '/shares';
    const [editing, edit] = useState<Share>();
    const [shares, set] = useState<Share[]>();
    const [error, fail] = useState('');
    const { ask, dialog } = useConfirmation();
    function load() {
        fail('');
        api<Share[]>(endpoint)
            .then(set)
            .catch((e) => fail(message(e)));
    }
    useEffect(load, [endpoint]);
    return (
        <>
            {admin ? (
                <p className="muted mt-2">
                    Shared drives only. Permissions depend on the creator’s current access.
                </p>
            ) : (
                <h2>Public links</h2>
            )}
            {error ? (
                <LoadError retry={load}>{error}</LoadError>
            ) : (
                !shares?.length && (
                    <p className="muted mt-2" role="status">
                        {shares
                            ? admin
                                ? 'No public links on shared drives.'
                                : 'No public links. Use Share → Public link.'
                            : 'Loading links…'}
                    </p>
                )
            )}
            {!admin && !!shares?.length && (
                <p className="muted mt-2">Labels and reference numbers are hidden from guests.</p>
            )}
            {shares?.map((link) => (
                <div className={admin ? 'line public-link-row' : 'sharing-row'} key={link.id}>
                    <div className={admin ? 'min-w-0 flex-1 wrap-anywhere' : 'sharing-info'}>
                        {admin && (
                            <strong>
                                {link.owner} · {reference(link)}
                            </strong>
                        )}
                        {link.items ? (
                            <SelectedFiles paths={link.items} aliases={link.aliases} title={link.location} />
                        ) : admin ? (
                            <p>{link.location || 'Unavailable item'}</p>
                        ) : (
                            <ShareLocation location={link.location} />
                        )}
                        <p className={admin ? undefined : 'muted'}>
                            {!admin && (
                                <>
                                    <bdi>{reference(link)}</bdi> ·{' '}
                                </>
                            )}
                            {labels(admin ? link.permissions : link.effective, !!link.folder) ||
                                'No actions available'}
                        </p>
                        {!admin && link.effective !== link.permissions && (
                            <small>Configured · {labels(link.permissions, !!link.folder)}</small>
                        )}
                        <small className="link-metadata">
                            <span>Created {localTime.format(link.created * 1000)}</span>
                            <span>{expiry(link.expires)}</span>
                            {!!link.protected && <span>Password protected</span>}
                        </small>
                        <small className="link-metadata">
                            {link.lastActivity ? (
                                <>
                                    <span>
                                        {link.views.toLocaleString()} {link.views === 1 ? 'open' : 'opens'} ·{' '}
                                        {link.downloads.toLocaleString()}{' '}
                                        {link.downloads === 1 ? 'download' : 'downloads'}
                                        {link.uploads
                                            ? ' · ' +
                                              link.uploads +
                                              ' ' +
                                              (link.uploads === 1 ? 'upload' : 'uploads')
                                            : ''}
                                    </span>
                                    <span>Last active {localTime.format(link.lastActivity * 1000)}</span>
                                </>
                            ) : (
                                'No activity recorded'
                            )}
                        </small>
                    </div>
                    <div className="sharing-actions">
                        {!admin && !!link.available && (
                            <Button
                                compact
                                tone="secondary"
                                aria-label={'Edit permissions for ' + reference(link) + ' · ' + link.location}
                                onClick={() => edit(link)}
                            >
                                Edit permissions
                            </Button>
                        )}
                        <Button
                            compact
                            aria-label={
                                'Revoke link ' +
                                reference(link) +
                                ' · ' +
                                (link.location || 'Unavailable item')
                            }
                            tone="secondary"
                            onClick={() =>
                                ask({
                                    title: 'Revoke public link?',
                                    action: 'Revoke link',
                                    children: (
                                        <>
                                            Anyone using <b>{reference(link)}</b> for{' '}
                                            <b>{link.location || 'this item'}</b> will lose access. Other
                                            links will keep working.
                                        </>
                                    ),
                                    confirm: async () => {
                                        await api(endpoint + '/' + link.id, undefined, 'DELETE');
                                        set((old) => old?.filter((x) => x.id !== link.id));
                                    },
                                })
                            }
                        >
                            Revoke link
                        </Button>
                    </div>
                </div>
            ))}
            <DialogLayer>
                {editing && (
                    <EditPermissions
                        link={editing}
                        close={() => edit(undefined)}
                        saved={() => {
                            load();
                            edit(undefined);
                        }}
                    />
                )}
            </DialogLayer>
            {dialog}
        </>
    );
}

export function LinkNotice({ children, back = false }: { children: ReactNode; back?: boolean }) {
    return (
        <main className="login">
            <div ref={fadeIn} className="glass login-card stack">
                {children}
                {back && (
                    <ActionLink tone="secondary" href="/">
                        Back to files
                    </ActionLink>
                )}
            </div>
        </main>
    );
}

// The embedded server handles signed-in downloads directly. After a local
// sign-in (and on the dev server), start the same download from the client.
export function DownloadLink({ id }: { id: string }) {
    const path = '/downloads/' + id;
    const [error, fail] = useState('');
    const [busy, wait] = useState(true);
    async function start() {
        fail('');
        wait(true);
        try {
            await request(path, undefined, 'HEAD');
            download(base + path);
        } catch (e) {
            fail(
                e instanceof ApiError && e.status < 500
                    ? 'Download unavailable. Check the address and your access with the sender.'
                    : 'Couldn’t reach the server. Check your connection and try again.',
            );
        } finally {
            wait(false);
        }
    }
    useEffect(() => {
        start();
    }, [path]);
    return (
        <LinkNotice back>
            {error ? (
                <p role="alert">{error}</p>
            ) : (
                <p>{busy ? 'Checking download…' : 'If your download hasn’t started, try again.'}</p>
            )}
            <Button onClick={start} disabled={busy}>
                <Download />
                {error ? 'Try again' : 'Download'}
            </Button>
        </LinkNotice>
    );
}

type SharedItem = { locked: true } | GuestInfo;
export function PublicLink({ profile }: { profile: Profile }) {
    const path = '/public/' + location.pathname.slice(3);
    return (
        <OpenShare path={path} profile={profile}>
            {(info) => <GuestPage info={info} apiPath={path} profile={profile} />}
        </OpenShare>
    );
}
export function OpenShare({
    profile,
    path,
    children,
    back,
}: {
    profile: Profile;
    path: string;
    children: (info: GuestInfo) => React.ReactNode;
    back?: React.ReactNode;
}) {
    const [info, set] = useState<SharedItem>();
    const [error, fail] = useState('');
    const [busy, submit] = useState(false);
    async function load() {
        fail('');
        try {
            const opening = location.href;
            const info = await api<SharedItem>(path);
            const params = new URLSearchParams(location.hash.slice(1));
            const saved = params.get('saved') ?? params.get('favourite');
            if (back && !info.locked && saved && location.href === opening) {
                // Resolve the current path only after the link is unlocked. A
                // moved item must not open a replacement by name.
                const target = await api<{ path: string; folder: boolean }>(
                    path + '/browser/locate?id=' + encodeURIComponent(saved),
                );
                if (location.href !== opening) return;
                const parent = params.has('parent');
                const folder = parent || !target.folder ? parentPath(target.path) : target.path;
                const file = !parent && !target.folder ? target.path : '';
                const hash = !info.folder
                    ? parent
                        ? '#files'
                        : ''
                    : folder || file
                      ? '#' + new URLSearchParams({ path: folder, ...(file ? { file } : {}) })
                      : '';
                const reveal = parent && (!target.folder || target.path) ? target.path : undefined;
                history.replaceState(
                    { fromLibrary: history.state?.entity ?? 'favourites', reveal },
                    '',
                    location.pathname + hash,
                );
            }
            set(info);
        } catch (e) {
            set(undefined);
            fail(
                e instanceof ApiError && e.status < 500
                    ? path.startsWith('/direct-shares/')
                        ? 'This item is no longer available to your account.'
                        : 'This link is unavailable. Ask the sender for a new link.'
                    : 'Couldn’t open this link. Check your connection and try again.',
            );
        }
    }
    useEffect(() => {
        load();
    }, [path]);
    if (!info && !error) return null;
    if (info && !info.locked) return children(info);
    const body = (
        <>
            {back || <Brand appearance={profile.appearance} />}
            {info?.locked && (
                <form
                    className="stack"
                    onSubmit={async (e) => {
                        e.preventDefault();
                        const data = new FormData(e.currentTarget);
                        fail('');
                        submit(true);
                        try {
                            await api(path, { password: data.get('password') });
                            await load();
                        } catch (e) {
                            fail(message(e));
                        } finally {
                            submit(false);
                        }
                    }}
                >
                    <h2>Password required</h2>
                    <label>
                        Link password
                        <div className="input-wrap">
                            <LockKeyhole />
                            <input type="password" name="password" required autoComplete="current-password" />
                        </div>
                    </label>
                    <Button type="submit" className="login-action" disabled={busy}>
                        {busy ? 'Checking…' : 'Unlock'}
                    </Button>
                </form>
            )}
            {error &&
                (info?.locked ? <p role="alert">{error}</p> : <LoadError retry={load}>{error}</LoadError>)}
        </>
    );
    return back ? (
        <div className="share-notice" ref={fadeIn}>
            {body}
        </div>
    ) : (
        <LinkNotice>{body}</LinkNotice>
    );
}
