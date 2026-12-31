import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, KeyRound, Plus } from 'lucide-react';
import { api, message, type Profile } from './api';
import { Button, LoadError, Select } from './controls';
import { fadeIn } from './motion';
import { useConfirmation } from './Confirmation';

type Device = {
    id: string;
    label: string;
    expires: number;
    lastused: number;
    volume: string;
    readonly: number;
};
type Credential = { password: string; id: string };
const date = (n: number) => new Date(n * 1000).toLocaleDateString();

export function AppPasswords({ profile, revision }: { profile: Profile; revision: boolean }) {
    const { ask, dialog } = useConfirmation();
    const [devices, setDevices] = useState<Device[]>(),
        [secret, setSecret] = useState<Credential>();
    const [busy, save] = useState(false),
        [error, fail] = useState(''),
        [status, notify] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const drives = useMemo(() => profile.volumes?.filter((v) => v.Rights & 1) ?? [], [profile.volumes]);
    const names = useMemo(() => new Map(drives.map((v) => [v.ID, v.Name])), [drives]);
    function reload() {
        fail('');
        return api<Device[]>('/devices')
            .then(setDevices)
            .catch((e) => fail(message(e)));
    }
    useEffect(() => {
        setSecret(undefined);
        reload();
    }, [revision]);
    useEffect(() => {
        if (secret) field.current?.select();
    }, [secret]);
    return (
        <section aria-labelledby="app-passwords" className="mt-6">
            <h2 id="app-passwords">App passwords</h2>
            <small className="mt-1">
                Give each command-line client its own password. You can revoke it without signing out of
                Lunaris.
            </small>
            {(profile.protocols?.webdav || profile.protocols?.sftp) && (
                <details className="my-3">
                    <summary>Connect to this server</summary>
                    <div className="stack my-3 wrap-anywhere">
                        <p>
                            Use the username <code>lunaris</code> and an app password. Each drive is listed by
                            ID.
                        </p>
                        {profile.protocols.webdav && (
                            <div>
                                WebDAV <code>{location.origin + profile.protocols.webdav}</code>
                            </div>
                        )}
                        {profile.protocols.sftp && (
                            <div>
                                SFTP listener <code>{profile.protocols.sftp}</code>
                                <small>Check the server host key before connecting.</small>
                                <code>{profile.protocols.fingerprint}</code>
                            </div>
                        )}
                        {drives.map((v) => (
                            <div key={v.ID}>
                                <strong>{v.Name}</strong>
                                <small>{v.ID}</small>
                            </div>
                        ))}
                    </div>
                </details>
            )}
            {error && <LoadError retry={reload}>{error}</LoadError>}
            {devices?.map((d) => (
                <div className="line" key={d.id}>
                    <div className="min-w-0 flex-1 wrap-anywhere">
                        <strong>{d.label}</strong>
                        <small>
                            {d.volume ? (names.get(d.volume) ?? 'Unavailable drive') : 'All drives'} ·{' '}
                            {d.readonly ? 'Read only' : 'File management'}
                        </small>
                        <small>
                            {d.lastused ? 'Last used ' + date(d.lastused) : 'Never used'} ·{' '}
                            {d.expires ? 'Expires ' + date(d.expires) : 'No expiry'}
                        </small>
                    </div>
                    <Button
                        tone="secondary"
                        compact
                        aria-label={'Revoke password for ' + d.label}
                        onClick={() =>
                            ask({
                                title: 'Revoke app password?',
                                action: 'Revoke password',
                                icon: KeyRound,
                                children: (
                                    <>
                                        Clients using <b>{d.label}</b> will lose access. Transfers may be
                                        interrupted.
                                    </>
                                ),
                                confirm: async () => {
                                    await api('/devices/' + d.id, undefined, 'DELETE');
                                    if (secret?.id === d.id) setSecret(undefined);
                                    await reload();
                                },
                            })
                        }
                    >
                        Revoke
                    </Button>
                </div>
            ))}
            {secret ? (
                <div className="stack my-4" ref={fadeIn}>
                    <label>
                        App password
                        <input
                            ref={field}
                            readOnly
                            autoComplete="off"
                            value={secret.password}
                            onFocus={(e) => e.target.select()}
                        />
                    </label>
                    <small role="status">
                        {status || 'Save this password now. It will only be shown once.'}
                    </small>
                    <div className="flex gap-2 flex-wrap">
                        <Button
                            tone="secondary"
                            onClick={async () => {
                                try {
                                    await navigator.clipboard.writeText(secret.password);
                                    notify('Password copied');
                                } catch {
                                    field.current?.select();
                                    notify('Copy the selected password manually.');
                                }
                            }}
                        >
                            <Copy />
                            Copy password
                        </Button>
                        <Button onClick={() => setSecret(undefined)}>Done</Button>
                    </div>
                </div>
            ) : (
                <details className="app-password-create py-4" ref={fadeIn}>
                    <summary className="flex items-center gap-2">
                        <Plus />
                        Create app password
                    </summary>
                    <form
                        className="stack my-4"
                        onSubmit={async (e) => {
                            e.preventDefault();
                            if (busy) return;
                            const form = new FormData(e.currentTarget);
                            save(true);
                            notify('');
                            fail('');
                            try {
                                const result = await api<Credential>('/devices', {
                                    label: form.get('label'),
                                    volume: form.get('volume'),
                                    readonly: form.get('access') === 'read',
                                    ttl: Number(form.get('ttl')),
                                });
                                setSecret(result);
                                await reload();
                            } catch (err) {
                                fail(message(err));
                            } finally {
                                save(false);
                            }
                        }}
                    >
                        <fieldset className="field-pair" disabled={busy}>
                            <label>
                                Device name
                                <input name="label" placeholder="Work laptop" maxLength={80} required />
                            </label>
                            <label>
                                Drive
                                <Select name="volume" defaultValue={drives.find((v) => v.Personal)?.ID ?? ''}>
                                    {drives.map((v) => (
                                        <option key={v.ID} value={v.ID}>
                                            {v.Name}
                                        </option>
                                    ))}
                                    <option value="">All current and future drives</option>
                                </Select>
                            </label>
                            <label>
                                Access
                                <Select name="access">
                                    <option value="read">Read only</option>
                                    <option value="manage">File management</option>
                                </Select>
                            </label>
                            <label>
                                Expires in
                                <Select name="ttl" defaultValue="7776000">
                                    <option value="86400">1 day</option>
                                    <option value="2592000">30 days</option>
                                    <option value="7776000">90 days</option>
                                    <option value="31536000">1 year</option>
                                    <option value="0">Never</option>
                                </Select>
                            </label>
                        </fieldset>
                        <small>
                            File management includes uploads, replacements and deletions where your account
                            permits them. App passwords cannot manage accounts or share files with others.
                        </small>
                        <div className="flex">
                            <Button type="submit" disabled={busy}>
                                {busy ? 'Creating…' : 'Generate password'}
                            </Button>
                        </div>
                    </form>
                </details>
            )}
            {dialog}
        </section>
    );
}
