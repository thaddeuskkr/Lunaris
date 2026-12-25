import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Link2, LockKeyhole, Share2 } from 'lucide-react';
import { api, ApiError, base, download, kind, message, request, type Item, type Profile } from './api';
import { Button, ActionLink, LoadError, Select, PasswordInput } from './controls';
import { Brand } from './Branding';
import { GuestPage, guest, type GuestInfo } from './GuestPage';
import { useConfirmation } from './Confirmation';
import './guest.css';

function expiry(value: number) {
    return value ? 'Expires ' + new Date(value * 1000).toLocaleString() : 'No expiry';
}

function LinkDialog({
    children,
    close,
    busy = false,
}: {
    children: ReactNode;
    close: () => void;
    busy?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return createPortal(
        <dialog
            className="confirmation link-dialog"
            ref={ref}
            aria-labelledby="link-title"
            aria-busy={busy}
            onCancel={(e) => {
                e.preventDefault();
                if (!busy) close();
            }}
            onClick={(e) => {
                if (!busy && e.target === e.currentTarget) close();
            }}
        >
            <div>{children}</div>
        </dialog>,
        document.body,
    );
}

function CopyField({ href, close, saved }: { href: string; close: () => void; saved?: () => void }) {
    const field = useRef<HTMLInputElement>(null);
    const [status, set] = useState('');
    async function copy() {
        try {
            await navigator.clipboard.writeText(href);
            set('Copied');
            saved?.();
        } catch {
            field.current?.focus();
            field.current?.select();
            set('Select and copy the link above.');
        }
    }
    return (
        <>
            <input
                ref={field}
                aria-label="Link address"
                value={href}
                readOnly
                onFocus={(e) => e.target.select()}
                onCopy={(e) => {
                    const field = e.currentTarget;
                    if (field.selectionStart === 0 && field.selectionEnd === href.length) saved?.();
                }}
            />
            {status && <small role="status">{status}</small>}
            <div className="confirmation-actions">
                <Button tone="secondary" onClick={close}>
                    Done
                </Button>
                <Button onClick={copy}>{status === 'Copied' ? <Check /> : <Copy />}Copy link</Button>
            </div>
        </>
    );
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
    ];
}
export type LinkAccess = {
    direct: number;
    inherited: number;
    ancestor?: string;
    permissions: number;
    failed?: boolean;
};
type AccessMap = Record<string, LinkAccess | undefined>;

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
            if (appended) Object.assign(results, snapshot.results);
            const names = [path, ...items.map((item) => item.Path)].filter(
                (name) => !results[name] || results[name]?.failed,
            );
            for (let i = 0; i < names.length; i += 201) {
                const paths = names.slice(i, i + 201);
                try {
                    const page = await api<AccessMap>('/shares/status', { volume, paths }, 'POST', signal);
                    for (const name of paths)
                        results[name] = Object.hasOwn(page, name)
                            ? page[name]
                            : { direct: 0, inherited: 0, permissions: 0 };
                } catch {
                    if (signal.aborted) return;
                    for (const name of paths)
                        results[name] = { failed: true, direct: 0, inherited: 0, permissions: 0 };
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

export function LinkStatus({
    access,
    manage,
    folder = true,
}: {
    access?: LinkAccess;
    manage?: ComponentProps<'a'>;
    folder?: boolean;
}) {
    const description = access && summary(access);
    if (!manage)
        return description ? (
            <span
                className="link-indicator"
                role="img"
                aria-label={'Your public links · ' + description}
                title={'Your public links · ' + description}
            >
                <Link2 aria-hidden="true" />
            </span>
        ) : null;
    return (
        <section className="link-detail">
            <h3>Your public links</h3>
            <p>
                {!access
                    ? 'Checking links…'
                    : access.failed
                      ? 'Couldn’t check your links.'
                      : description || 'No active links from your account.'}
            </p>
            {access && !!access.permissions && (
                <small>Across these links · {labels(access.permissions, folder)}</small>
            )}
            <a {...manage}>Manage public links</a>
        </section>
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
    available,
    value,
    set,
}: {
    folder: boolean;
    available: number;
    value: number;
    set: (mask: number) => void;
}) {
    const descriptions = [
        folder ? 'Browse folders and preview files' : 'Preview the file in the browser',
        folder ? 'Download files or ZIPs, even without browsing' : 'Download the file',
        'Upload new files without replacing existing ones',
        folder ? 'Permanently delete individual files' : 'Permanently delete this file',
    ];
    return (
        <fieldset className="guest-permissions">
            <legend>Guest permissions</legend>
            {permissionNames(folder).map((name, i) => {
                const bit = 1 << i;
                if (bit === guest.write && !folder) return null;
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
                            disabled={!(available & bit)}
                            checked={!!(value & bit)}
                            onChange={() => set(value ^ bit)}
                        />
                        <span>
                            {name}
                            <small>{descriptions[i]}</small>
                        </span>
                    </label>
                );
            })}
            {!value ? (
                <small>Select at least one action.</small>
            ) : value === guest.write ? (
                <small>
                    Upload only. This link cannot show other files. People with access through another link or
                    account may see new uploads.
                </small>
            ) : (
                !!(value & guest.read) &&
                !(value & guest.get) && <small>Guests can still save content their browser previews.</small>
            )}
        </fieldset>
    );
}

function focusReview(element: HTMLElement | null) {
    element?.focus();
}

export function ShareDialog({
    item,
    rights,
    close,
    access,
}: {
    item: Item;
    rights: number;
    close: () => void;
    access?: LinkAccess;
}) {
    const preview =
        item.Dir ||
        (item.Name.includes('.') && ['image', 'video', 'audio', 'text'].includes(kind(item.Name)));
    const available = (rights & (guest.write | guest.delete)) | guest.get | (preview ? guest.read : 0);
    const [label, rename] = useState('');
    const [permissions, change] = useState(preview ? guest.read | guest.get : 0);
    const [created, set] = useState<Reference & { url: string; expires: number }>();
    const [error, fail] = useState('');
    const [busy, save] = useState(false);
    const [protect, toggle] = useState(false);
    const [saved, markSaved] = useState(false);
    const [review, checkClose] = useState(false);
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
                <Share2 />
                <h2 id="link-title">
                    {created ? 'Public link created' : 'Share ' + (item.Dir ? 'folder' : 'file')}
                </h2>
            </div>
            <strong className="block my-3 wrap-anywhere">{item.Path}</strong>
            {created ? (
                <>
                    <p className="wrap-anywhere">{reference(created)}</p>
                    <p className="muted mb-4">
                        {labels(permissions, item.Dir)} · {expiry(created.expires)}
                        {protect ? ' · Password protected' : ''}
                    </p>
                    <p className="mb-3">
                        This address is shown only once. Manage access under Settings → Sharing.
                    </p>
                    <CopyField
                        href={created.url}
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
                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        if (busy || !permissions) return;
                        const data = new FormData(e.currentTarget);
                        save(true);
                        fail('');
                        try {
                            set(
                                await api('/shares', {
                                    id: item.ID,
                                    label,
                                    permissions,
                                    password: data.get('password') || '',
                                    ttl: Number(data.get('ttl')),
                                }),
                            );
                        } catch (e) {
                            fail(message(e));
                        } finally {
                            save(false);
                        }
                    }}
                >
                    <p className="muted mb-3">
                        Anyone with this link{protect && ' and password'} can use these actions without an
                        account.
                        {item.Dir && ' This includes files added later.'}
                    </p>
                    <fieldset className="stack" disabled={busy}>
                        {access && !!access.permissions && (
                            <p className="link-overlap">
                                Your existing links · {summary(access)}
                                <small>
                                    Already allowed across them · {labels(access.permissions, item.Dir)}
                                </small>
                            </p>
                        )}
                        {access?.failed && <small>Couldn’t check your other public links.</small>}
                        <Permissions
                            folder={item.Dir}
                            available={available}
                            value={permissions}
                            set={change}
                        />
                        <div className="link-settings">
                            <PrivateLabel value={label} change={rename} />
                            <label>
                                Link expires
                                <Select name="ttl" defaultValue="604800">
                                    <option value="3600">In 1 hour</option>
                                    <option value="86400">In 1 day</option>
                                    <option value="604800">In 7 days</option>
                                    <option value="2592000">In 30 days</option>
                                    <option value="0">Never</option>
                                </Select>
                            </label>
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
                            <label>
                                Link password
                                <PasswordInput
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
                        <Button tone="secondary" disabled={busy} onClick={close}>
                            Cancel
                        </Button>
                        <Button type="submit" disabled={busy || !permissions}>
                            {busy ? 'Creating…' : 'Create public link'}
                        </Button>
                    </div>
                </form>
            )}
        </LinkDialog>
    );
}

type Share = Reference & {
    effective: number;
    permissions: number;
    available?: number;
    folder: number;
    id: string;
    location?: string;
    created: number;
    expires: number;
    protected: number;
};
function EditPermissions({ link, close, saved }: { link: Share; close: () => void; saved: () => void }) {
    const available = link.available || 0;
    const [value, set] = useState(link.effective);
    const [label, rename] = useState(link.label);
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
            <p className="muted mb-3">Changes apply to everyone with this link.</p>
            {link.permissions !== link.effective && (
                <p className="mb-3">
                    Saving replaces the previous selection, including unavailable actions (
                    {labels(link.permissions & ~link.effective, !!link.folder)}).
                </p>
            )}
            <fieldset className="stack" disabled={busy}>
                <PrivateLabel value={label} change={rename} />
                <Permissions folder={!!link.folder} available={available} value={value} set={set} />
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <div className="confirmation-actions">
                <Button tone="secondary" disabled={busy} onClick={close}>
                    Cancel
                </Button>
                <Button
                    disabled={busy || !value || (value === link.permissions && label.trim() === link.label)}
                    onClick={async () => {
                        save(true);
                        try {
                            await api('/shares/' + link.id, { permissions: value, label }, 'PUT');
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
export function PublicLinks() {
    const [editing, edit] = useState<Share>();
    const [shares, set] = useState<Share[]>();
    const [error, fail] = useState('');
    const { ask, dialog } = useConfirmation();
    function load() {
        fail('');
        api<Share[]>('/shares')
            .then(set)
            .catch((e) => fail(message(e)));
    }
    useEffect(load, []);
    return (
        <>
            <h2>Public links</h2>
            {error ? (
                <LoadError retry={load}>{error}</LoadError>
            ) : (
                !shares?.length && (
                    <p className="muted my-3" role="status">
                        {shares
                            ? 'No public links. Choose Share on a file or folder to create one.'
                            : 'Loading links…'}
                    </p>
                )
            )}
            {!!shares?.length && (
                <p className="muted mt-2">
                    Only links you created appear here. Guests can’t see your labels or reference numbers.
                </p>
            )}
            {shares?.map((link) => (
                <div className="line public-link-row" key={link.id}>
                    <div className="min-w-0 flex-1 wrap-anywhere">
                        <strong>{reference(link)}</strong>
                        <p>{link.location || 'Unavailable item'}</p>
                        <p>{labels(link.effective, !!link.folder) || 'No actions available'}</p>
                        {link.effective !== link.permissions && (
                            <small>Configured · {labels(link.permissions, !!link.folder)}</small>
                        )}
                        <small>
                            Created {new Date(link.created * 1000).toLocaleString()} · {expiry(link.expires)}
                            {link.protected ? ' · Password protected' : ''}
                        </small>
                    </div>
                    {!!link.available && (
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
                            'Revoke link ' + reference(link) + ' · ' + (link.location || 'Unavailable item')
                        }
                        tone="secondary"
                        onClick={() =>
                            ask({
                                title: 'Revoke public link?',
                                action: 'Revoke link',
                                children: (
                                    <>
                                        Anyone using <b>{reference(link)}</b> for{' '}
                                        <b>{link.location || 'this item'}</b> will lose access. Other links
                                        will keep working.
                                    </>
                                ),
                                confirm: async () => {
                                    await api('/shares/' + link.id, undefined, 'DELETE');
                                    set((old) => old?.filter((x) => x.id !== link.id));
                                },
                            })
                        }
                    >
                        Revoke link
                    </Button>
                </div>
            ))}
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
            {dialog}
        </>
    );
}

export function LinkNotice({ children, back = false }: { children: ReactNode; back?: boolean }) {
    return (
        <main className="login">
            <div className="glass login-card stack">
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
    const [info, set] = useState<SharedItem>();
    const [error, fail] = useState('');
    const [busy, submit] = useState(false);
    async function load() {
        fail('');
        try {
            set(await api<SharedItem>(path));
        } catch (e) {
            set(undefined);
            fail(
                e instanceof ApiError && e.status < 500
                    ? 'This link is unavailable. Ask the sender for a new link.'
                    : 'Couldn’t open this link. Check your connection and try again.',
            );
        }
    }
    useEffect(() => {
        load();
    }, [path]);
    if (info && !info.locked) return <GuestPage info={info} apiPath={path} profile={profile} />;
    return (
        <LinkNotice>
            <Brand appearance={profile.appearance} />
            {info?.locked ? (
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
            ) : (
                !error && <span role="status">Opening link…</span>
            )}
            {error &&
                (info?.locked ? <p role="alert">{error}</p> : <LoadError retry={load}>{error}</LoadError>)}
        </LinkNotice>
    );
}
