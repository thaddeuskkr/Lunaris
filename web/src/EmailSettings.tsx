import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { Mail, Plus, RefreshCw, Send, ChevronDown, Trash2, ArrowUp } from 'lucide-react';
import { api, message } from './api';
import { Button, Icon, LoadError, Select } from './controls';
import { fadeIn, reducedMotion, useSizeMotion } from './motion';
import { useUnsavedChanges } from './navigation';
import { SaveBar, useSaveNotice } from './SaveBar';
import { FieldReveal, FoldingBar } from './Reveal';

type Server = {
    ID: string;
    Host: string;
    Port: number;
    Security: string;
    Username: string;
    Password?: string;
    HasPassword?: boolean;
};
type Config = {
    Revision: number;
    Enabled: boolean;
    From: string;
    Sender: string;
    Site: string;
    Servers: Server[];
};
type Delivery = { settings: Config; pending: number; failed: number };
const endpoint = '/admin/email';

function ServerRow({ id, index, children }: { id: string; index: number; children: ReactNode }) {
    const present = useIsPresent();
    const reduced = reducedMotion();
    return (
        <motion.fieldset
            className="smtp-server"
            data-smtp={id}
            disabled={!present}
            inert={!present}
            aria-hidden={!present || undefined}
            layout={reduced ? false : 'position'}
            layoutDependency={index}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, height: 0, marginTop: 0, paddingTop: 0 }}
            transition={{ duration: reduced ? 0 : 0.19, ease: 'easeOut' }}
        >
            {children}
        </motion.fieldset>
    );
}

function SMTPFields({
    server,
    update,
    stored,
}: {
    server: Server;
    update: (patch: Partial<Server>) => void;
    stored?: Server;
}) {
    const local = server.Security === 'local';
    const measure = useSizeMotion(local);
    const keep =
        stored?.HasPassword &&
        stored.Host === server.Host &&
        stored.Port === server.Port &&
        stored.Username === server.Username &&
        stored.Security === server.Security;
    return (
        <div className="stack smtp-fields">
            <div className="mail-host">
                <label>
                    Host
                    <input
                        required
                        placeholder={local ? '127.0.0.1' : 'smtp.example.com'}
                        value={server.Host}
                        onChange={(e) => update({ Host: e.target.value })}
                    />
                </label>
                <label>
                    Port
                    <input
                        type="number"
                        min="1"
                        max="65535"
                        required
                        value={server.Port || ''}
                        onChange={(e) => update({ Port: Number(e.target.value) })}
                    />
                </label>
                <label>
                    Encryption
                    <Select
                        aria-label="Encryption"
                        value={server.Security}
                        onChange={(e) => {
                            const Security = e.target.value;
                            if ((Security === 'local') !== local)
                                measure(e.currentTarget.closest('.smtp-fields'));
                            update({
                                Security,
                                Port: [25, 465, 587].includes(server.Port)
                                    ? Security === 'tls'
                                        ? 465
                                        : Security === 'local'
                                          ? 25
                                          : 587
                                    : server.Port,
                                ...(Security === 'local' ? { Username: '', Password: '' } : {}),
                            });
                        }}
                    >
                        <option value="starttls">STARTTLS</option>
                        <option value="tls">TLS</option>
                        <option value="local">None · loopback only</option>
                    </Select>
                </label>
            </div>
            {local ? (
                <small ref={fadeIn}>
                    Use a loopback IP such as 127.0.0.1. Local delivery uses no authentication.
                </small>
            ) : (
                <>
                    <div className="mail-pair" ref={fadeIn}>
                        <label>
                            Username
                            <input
                                autoComplete="off"
                                value={server.Username}
                                placeholder="Optional"
                                onChange={(e) => update({ Username: e.target.value })}
                            />
                        </label>
                        <label>
                            Password
                            <input
                                type="password"
                                autoComplete="new-password"
                                required={!!server.Username && !keep}
                                placeholder={keep ? 'Saved · leave blank to keep' : 'SMTP password'}
                                value={server.Password ?? ''}
                                onChange={(e) => update({ Password: e.target.value })}
                            />
                        </label>
                    </div>
                    {!server.Username && !server.Password && (
                        <small>
                            Leave both fields blank for a server that accepts mail without signing in.
                        </small>
                    )}
                    {stored?.HasPassword && !keep && server.Username && !server.Password && (
                        <small>Re-enter the password for the new connection.</small>
                    )}
                </>
            )}
        </div>
    );
}

function TestEmail({ settings }: { settings: Config }) {
    const [id, select] = useState(settings.Servers[0].ID);
    const [to, address] = useState('');
    const [busy, send] = useState(false);
    const [error, fail] = useState('');
    const [result, notice] = useState('');
    return (
        <form
            ref={fadeIn}
            className="stack mail-section"
            onChange={() => {
                fail('');
                notice('');
            }}
            onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                send(true);
                fail('');
                notice('');
                try {
                    await api(endpoint + '/test', { revision: settings.Revision, id, to: to.trim() });
                    notice('The server accepted the test email for ' + to + '.');
                } catch (e) {
                    fail(message(e));
                } finally {
                    send(false);
                }
            }}
        >
            <h2>Test delivery</h2>
            <div className="mail-test">
                <label>
                    SMTP server
                    <Select value={id} onChange={(e) => select(e.target.value)}>
                        {settings.Servers.map((s, i) => (
                            <option value={s.ID} key={s.ID}>
                                {i + 1}. {s.Host} · {s.Port}
                            </option>
                        ))}
                    </Select>
                </label>
                <label>
                    Recipient
                    <input
                        type="email"
                        required
                        value={to}
                        placeholder="you@example.com"
                        onChange={(e) => address(e.target.value)}
                    />
                </label>
                <Button type="submit" tone="secondary" disabled={busy || !to}>
                    <Send />
                    {busy ? 'Sending…' : 'Send test'}
                </Button>
            </div>
            {error && <p role="alert">{error}</p>}
            {result && (
                <p role="status" ref={fadeIn}>
                    {result}
                </p>
            )}
        </form>
    );
}

export function EmailSettings() {
    const [state, set] = useState<Delivery>();
    const [draft, edit] = useState<Config>();
    const [footer, target] = useState<HTMLDivElement | null>(null);
    const [busy, working] = useState(false);
    const [error, fail] = useState('');
    const [notice, saved] = useSaveNotice();
    const [expanded, show] = useState('');
    const next = useRef(0);
    const initial = state?.settings;
    const count =
        initial && draft
            ? (Object.keys(initial) as (keyof Config)[]).filter(
                  (k) => JSON.stringify(initial[k]) !== JSON.stringify(draft[k]),
              ).length
            : 0;
    const guard = useUnsavedChanges(!!count);
    async function load(action: 'refresh' | 'save' | 'retry') {
        working(true);
        fail('');
        saved('');
        try {
            if (action === 'retry') await api(endpoint + '/retry', {});
            const payload =
                action === 'save' && draft
                    ? {
                          ...draft,
                          Servers: draft.Servers.map((s) => ({
                              ...s,
                              ID: s.ID.startsWith('new-') ? '' : s.ID,
                          })),
                      }
                    : undefined;
            const data = await api<Delivery>(endpoint, payload, payload ? 'PUT' : 'GET');
            set(data);
            edit(data.settings);
            if (action === 'save') {
                show('');
                saved('Email settings saved.');
            }
        } catch (e) {
            fail(message(e));
        } finally {
            working(false);
        }
    }
    useEffect(() => {
        void load('refresh');
    }, []);
    function update(changes: Partial<Config>) {
        edit({ ...draft!, ...changes });
        fail('');
        saved('');
    }
    const servers = draft?.Servers ?? [];
    function add() {
        const ID = 'new-' + next.current++;
        update({ Servers: [...servers, { ID, Host: '', Port: 587, Security: 'starttls', Username: '' }] });
        show(ID);
    }
    return (
        <>
            <div className="admin-page" tabIndex={-1} {...guard}>
                <div className="admin-content" ref={fadeIn}>
                    <div className="admin-heading">
                        <div className="admin-icon">
                            <Mail />
                        </div>
                        <h1>Email</h1>
                    </div>
                    {!draft || !initial || !state ? (
                        error ? (
                            <LoadError retry={() => load('refresh')}>{error}</LoadError>
                        ) : (
                            <p role="status" className="page-loading">
                                Loading email settings…
                            </p>
                        )
                    ) : (
                        <div className="mail-settings" ref={fadeIn}>
                            <form
                                id="email-settings"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    if (!busy && count) void load('save');
                                }}
                                onInvalid={(e) => {
                                    const node = (e.target as Element).closest<HTMLElement>('[data-smtp]');
                                    if (node?.dataset.smtp) show(node.dataset.smtp);
                                }}
                            >
                                <fieldset disabled={busy} className="stack">
                                    <label className="flex gap-3 items-center">
                                        <input
                                            type="checkbox"
                                            checked={draft.Enabled}
                                            onChange={(e) => update({ Enabled: e.target.checked })}
                                        />
                                        Email people when items are shared
                                    </label>
                                    <p className="muted">
                                        Send one email per recipient for new shares and ownership requests.
                                        People without an email address can still use Shared with me.
                                    </p>
                                    <FoldingBar>
                                        {initial.Enabled && !draft.Enabled && (
                                            <p role="alert">Saving will discard any queued notifications.</p>
                                        )}
                                    </FoldingBar>
                                    <div className="mail-pair">
                                        <label>
                                            Sender name
                                            <input
                                                placeholder="Lunaris"
                                                value={draft.Sender}
                                                onChange={(e) => update({ Sender: e.target.value })}
                                            />
                                        </label>
                                        <label>
                                            From address
                                            <input
                                                type="email"
                                                required={draft.Enabled}
                                                placeholder="files@example.com"
                                                value={draft.From}
                                                onChange={(e) => update({ From: e.target.value })}
                                            />
                                        </label>
                                    </div>
                                    <label>
                                        Site address
                                        <input
                                            type="url"
                                            required={draft.Enabled}
                                            placeholder="https://files.example.com"
                                            value={draft.Site}
                                            onChange={(e) => update({ Site: e.target.value })}
                                        />
                                    </label>
                                    <small>
                                        Use the address people visit to sign in. Email links open on this
                                        site.
                                    </small>
                                    <section className="mail-section">
                                        <div className="between flex-wrap gap-2">
                                            <h2>SMTP servers</h2>
                                            <Button
                                                tone="secondary"
                                                disabled={servers.length >= 10}
                                                onClick={add}
                                            >
                                                <Plus />
                                                Add server
                                            </Button>
                                        </div>
                                        <p className="muted mt-2">
                                            {!servers.length
                                                ? 'Add a server to start sending notifications.'
                                                : 'If a server fails, Lunaris tries the next one in order.'}
                                        </p>
                                        <AnimatePresence initial={false} key={initial.Revision}>
                                            {servers.map((server, i) => {
                                                const open = server.ID === expanded;
                                                return (
                                                    <ServerRow key={server.ID} id={server.ID} index={i}>
                                                        <div className="flex items-center gap-1">
                                                            <button
                                                                type="button"
                                                                className="smtp-title"
                                                                aria-expanded={open}
                                                                onClick={() => show(open ? '' : server.ID)}
                                                            >
                                                                <ChevronDown />
                                                                <span className="min-w-0">
                                                                    <strong className="block truncate">
                                                                        {server.Host || 'New SMTP server'}
                                                                    </strong>
                                                                    <small>
                                                                        {i ? 'Fallback ' + i : 'Primary'} ·{' '}
                                                                        {server.Security === 'local'
                                                                            ? 'Loopback'
                                                                            : server.Security.toUpperCase()}{' '}
                                                                        · {server.Port || 'Set port'}
                                                                    </small>
                                                                </span>
                                                            </button>
                                                            {!!i && (
                                                                <Icon
                                                                    icon={ArrowUp}
                                                                    label={'Move server ' + (i + 1) + ' up'}
                                                                    onClick={() => {
                                                                        const order = [...servers];
                                                                        order.splice(i, 1);
                                                                        order.splice(i - 1, 0, server);
                                                                        update({ Servers: order });
                                                                    }}
                                                                />
                                                            )}
                                                            <Icon
                                                                icon={Trash2}
                                                                label={'Remove server ' + (i + 1)}
                                                                onClick={() =>
                                                                    update({
                                                                        Servers: servers.filter(
                                                                            (s) => s !== server,
                                                                        ),
                                                                    })
                                                                }
                                                            />
                                                        </div>
                                                        <FieldReveal>
                                                            {open && (
                                                                <SMTPFields
                                                                    server={server}
                                                                    stored={initial.Servers.find(
                                                                        (s) => s.ID === server.ID,
                                                                    )}
                                                                    update={(patch) =>
                                                                        update({
                                                                            Servers: servers.map((s) =>
                                                                                s === server
                                                                                    ? { ...s, ...patch }
                                                                                    : s,
                                                                            ),
                                                                        })
                                                                    }
                                                                />
                                                            )}
                                                        </FieldReveal>
                                                    </ServerRow>
                                                );
                                            })}
                                        </AnimatePresence>
                                    </section>
                                </fieldset>
                            </form>
                            {!count && !!servers.length && initial.From && (
                                <TestEmail key={initial.Revision} settings={initial} />
                            )}
                            {initial.Enabled && (
                                <section className="mail-section flex flex-wrap gap-3 items-center">
                                    <h2>Delivery queue</h2>
                                    <span className="muted">
                                        {state.pending} pending · {state.failed} failed
                                    </span>
                                    <Icon
                                        icon={RefreshCw}
                                        label="Refresh queue"
                                        disabled={!!count || busy}
                                        onClick={() => load('refresh')}
                                    />
                                    {state.failed > 0 && (
                                        <Button
                                            tone="secondary"
                                            disabled={!!count || busy}
                                            onClick={() => load('retry')}
                                        >
                                            Retry failed emails
                                        </Button>
                                    )}
                                </section>
                            )}
                        </div>
                    )}
                </div>
            </div>
            <div className="admin-save" ref={target} />
            <SaveBar
                form="email-settings"
                target={footer}
                count={count}
                busy={busy}
                notice={notice}
                error={draft ? error : ''}
                discard={() => {
                    edit(initial);
                    show('');
                    fail('');
                }}
            />
        </>
    );
}
