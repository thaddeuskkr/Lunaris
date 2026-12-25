import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Link2, LockKeyhole, Share2 } from 'lucide-react';
import { api, base, bytes, download, message, type Item, type Profile } from './api';
import { Button, ActionLink, LoadError, Select } from './controls';
import { Brand } from './Branding';
import { GuestPage, guest, type GuestInfo } from './GuestPage';
import { useConfirmation } from './Confirmation';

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

function CopyField({ href, close }: { href: string; close: () => void }) {
    const field = useRef<HTMLInputElement>(null);
    const [status, set] = useState('');
    async function copy() {
        try {
            await navigator.clipboard.writeText(href);
            set('Copied');
        } catch {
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

const permissionNames = ['Read', 'Get', 'Write', 'Delete'];
function labels(mask: number) {
    return permissionNames.filter((_, i) => mask & (1 << i)).join(', ');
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
            {permissionNames.map((name, i) => {
                const bit = 1 << i;
                if (bit === guest.write && !folder) return null;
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
                <small role="alert">Select at least one permission.</small>
            ) : value === guest.write ? (
                <small>Upload only. Guests won’t see any files in this folder.</small>
            ) : (
                !!(value & guest.read) &&
                !(value & guest.get) && <small>Guests can still save content their browser previews.</small>
            )}
        </fieldset>
    );
}

export function ShareDialog({ item, rights, close }: { item: Item; rights: number; close: () => void }) {
    const [permissions, change] = useState(guest.read | guest.get);
    const [created, set] = useState<{ url: string; expires: number }>();
    const [error, fail] = useState('');
    const [busy, save] = useState(false);
    const [protect, toggle] = useState(false);
    return (
        <LinkDialog close={close} busy={busy}>
            <div className="confirmation-title">
                <Share2 />
                <h2 id="link-title">
                    {created ? 'Public link created' : 'Share ' + (item.Dir ? 'folder' : 'file')}
                </h2>
            </div>
            <strong className="block my-3 wrap-anywhere">{item.Name}</strong>
            {created ? (
                <>
                    <p className="muted mb-4">
                        {labels(permissions)} · {expiry(created.expires)}
                        {protect ? ' · Password protected' : ''}
                    </p>
                    <p className="mb-3">
                        Copy this link before closing. You can edit permissions or revoke it under Settings →
                        Sharing.
                    </p>
                    <CopyField href={created.url} close={close} />
                </>
            ) : (
                <form
                    onSubmit={async (e) => {
                        e.preventDefault();
                        if (busy) return;
                        const data = new FormData(e.currentTarget);
                        save(true);
                        fail('');
                        try {
                            set(
                                await api('/shares', {
                                    id: item.ID,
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
                        Anyone with this link can use the selected permissions without an account.
                        {item.Dir && ' This includes files added later.'}
                    </p>
                    <fieldset className="stack" disabled={busy}>
                        <Permissions folder={item.Dir} available={rights} value={permissions} set={change} />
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
                                <input
                                    name="password"
                                    type="password"
                                    required
                                    minLength={12}
                                    autoComplete="new-password"
                                    placeholder="At least 12 characters"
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

type Share = {
    permissions: number;
    available?: number;
    folder: number;
    id: string;
    location?: string;
    created: number;
    expires: number;
    protected: number;
};
function EditPermissions({
    link,
    close,
    saved,
}: {
    link: Share;
    close: () => void;
    saved: (rights: number) => void;
}) {
    const available = link.available || 0;
    const [value, set] = useState(link.permissions & available);
    const [busy, save] = useState(false);
    const [error, fail] = useState('');
    return (
        <LinkDialog busy={busy} close={close}>
            <div className="confirmation-title">
                <Share2 />
                <h2 id="link-title">Edit permissions</h2>
            </div>
            <strong className="my-3" title={link.location}>
                {link.location}
            </strong>
            <p className="muted mb-3">Changes apply to everyone with this link.</p>
            <fieldset disabled={busy}>
                <Permissions folder={!!link.folder} available={available} value={value} set={set} />
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <div className="confirmation-actions">
                <Button tone="secondary" disabled={busy} onClick={close}>
                    Cancel
                </Button>
                <Button
                    disabled={busy || !value || value === link.permissions}
                    onClick={async () => {
                        save(true);
                        try {
                            await api('/shares/' + link.id, { permissions: value }, 'PUT');
                            saved(value);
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
            {shares?.map((link) => (
                <div className="line public-link-row" key={link.id}>
                    <div className="min-w-0 flex-1 wrap-anywhere">
                        <strong title={link.location}>{link.location || 'Unavailable item'}</strong>
                        <small>
                            {labels(link.permissions)} · Created{' '}
                            {new Date(link.created * 1000).toLocaleString()} · {expiry(link.expires)}
                            {link.protected ? ' · Password protected' : ''}
                        </small>
                    </div>
                    {!!link.available && (
                        <Button compact tone="secondary" onClick={() => edit(link)}>
                            Edit permissions
                        </Button>
                    )}
                    <Button
                        compact
                        tone="secondary"
                        onClick={() =>
                            ask({
                                title: 'Revoke public link?',
                                action: 'Revoke link',
                                children: (
                                    <>
                                        Anyone using this link to <b>{link.location || 'this item'}</b> will
                                        lose access. Other links will keep working.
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
                    saved={(permissions) => {
                        set((old) => old?.map((x) => (x.id === editing.id ? { ...x, permissions } : x)));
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
    const href = base + '/downloads/' + id;
    useEffect(() => download(href), [href]);
    return (
        <LinkNotice back>
            <p>If your download hasn’t started, try again.</p>
            <ActionLink href={href}>
                <Download />
                Download
            </ActionLink>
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
        try {
            set(await api<SharedItem>(path));
        } catch {
            set(undefined);
            fail('This link is unavailable. It may have expired or been revoked.');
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
            {error && <p role="alert">{error}</p>}
        </LinkNotice>
    );
}
