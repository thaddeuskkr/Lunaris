import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import { api, message, shortDate, type Profile, type Volume } from './api';
import { Button, CopyButton, LoadError, Select } from './controls';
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
const date = (n: number) => shortDate.format(n * 1000);

const fieldNames = {
    'WebDAV address': 'Address',
    'SFTP path': 'Path',
    Username: 'Username',
    'SFTP listener': 'Listener',
    'SSH fingerprint': 'Fingerprint',
};

function ConnectionField({ label, value }: { label: keyof typeof fieldNames; value: string }) {
    const name = fieldNames[label];
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (field.current) field.current.scrollLeft = 0;
    }, [value]);
    return (
        <div className="min-w-0 flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1">
                {label}
                <input
                    ref={field}
                    value={value}
                    title={value}
                    className="text-ellipsis"
                    readOnly
                    dir="ltr"
                    onFocus={(e) => e.target.select()}
                />
            </label>
            <CopyButton
                value={value}
                label={'Copy ' + label}
                confirmation={name + ' copied'}
                manual={() => {
                    field.current?.focus();
                    field.current?.select();
                    return 'Copy the selected ' + name.toLowerCase() + ' manually.';
                }}
            />
        </div>
    );
}

function DriveConnection({
    protocols: { webdav, sftp, fingerprint },
    drives,
}: {
    protocols: NonNullable<Profile['protocols']>;
    drives: Volume[];
}) {
    const [drive, select] = useState('');
    const available = sftp ? drives.filter((v) => v.SFTPPath) : drives;
    const chosen = available.find((v) => v.ID === drive);
    return (
        <>
            <div className="connection-pair">
                <label>
                    Drive
                    <Select value={chosen?.ID ?? ''} onChange={(e) => select(e.target.value)}>
                        <option value="">All accessible drives</option>
                        {available.map((v) => (
                            <option key={v.ID} value={v.ID}>
                                {v.Name}
                            </option>
                        ))}
                    </Select>
                </label>
                <ConnectionField label="Username" value="lunaris" />
            </div>
            {webdav && (
                <ConnectionField
                    label="WebDAV address"
                    value={
                        location.origin + (chosen ? (chosen.WebDAVPath ?? webdav + chosen.ID + '/') : webdav)
                    }
                />
            )}
            {sftp && <ConnectionField label="SFTP path" value={chosen?.SFTPPath ?? '/'} />}
            {sftp && (
                <div className="connection-pair">
                    <ConnectionField label="SFTP listener" value={sftp} />
                    {fingerprint && <ConnectionField label="SSH fingerprint" value={fingerprint} />}
                </div>
            )}
        </>
    );
}

export function AppPasswords({ profile, revision }: { profile: Profile; revision: boolean }) {
    const { ask, dialog } = useConfirmation();
    const [devices, setDevices] = useState<Device[]>(),
        [secret, setSecret] = useState<Credential>();
    const [busy, save] = useState(false),
        [error, fail] = useState('');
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
            <small className="mt-1">Use one password per app. Revoke it anytime.</small>
            {(profile.protocols?.webdav || profile.protocols?.sftp) && (
                <details className="my-3">
                    <summary>Connect to this server</summary>
                    <div className="stack my-3 wrap-anywhere">
                        <DriveConnection protocols={profile.protocols} drives={drives} />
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
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="min-w-0 flex-1">
                            App password
                            <input
                                ref={field}
                                readOnly
                                autoComplete="off"
                                value={secret.password}
                                onFocus={(e) => e.target.select()}
                            />
                        </label>
                        <CopyButton
                            value={secret.password}
                            label="Copy password"
                            confirmation="Password copied"
                            manual={() => {
                                field.current?.focus();
                                field.current?.select();
                                return 'Copy the selected password manually.';
                            }}
                        />
                    </div>
                    <small>Save this password now. It will only be shown once.</small>
                    <Button className="justify-self-start" onClick={() => setSecret(undefined)}>
                        Done
                    </Button>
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
                            File management allows uploads, replacements and deletions within your
                            permissions. No sharing or account management.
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
