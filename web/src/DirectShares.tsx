import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
    Check,
    ChevronRight,
    ChevronDown,
    Download,
    Globe,
    RefreshCw,
    Search,
    Star,
    UserRoundPlus,
    X,
} from 'lucide-react';
import { api, base, message, params, setSharedFavourite, type Item } from './api';
import { Button, Icon, LoadError } from './controls';
import { Avatar, FileIcon } from './ui';
import { FileLabel } from './FileLabel';
import { FoldingBar, Reveal } from './Reveal';
import { fadeIn, play } from './motion';
import type { Workspace } from './navigation';
import { useConfirmation } from './Confirmation';

type Person = { name: string; username: string; email: string; picture?: string };
export type DirectRecipient = Omit<Person, 'email'> & { id: string; rights: number };
type Match = Person & { id: string };
export type Grant = {
    favourite?: boolean;
    rights: number;
    pending: boolean;
    delegated: boolean;
    id: string;
    created: number;
    person: Person;
    name: string;
    folder: boolean;
};
type Sent = Grant & { canTransfer: boolean; available: number; recipient: string; location?: string };

function account(person: Person) {
    return person.username && person.username !== person.name
        ? person.name + ' · ' + person.username
        : person.name;
}

function ShareAccount({ person, sent = false }: { person: Person; sent?: boolean }) {
    return (
        <span className="share-account" title={account(person)}>
            <Avatar name={person.name} picture={person.picture} lazy />
            <span className="min-w-0">
                <span className="sr-only">{sent ? 'Shared with ' : 'Shared by '}</span>
                <bdi className="block truncate">{person.name}</bdi>
                {person.username && person.username !== person.name && (
                    <bdi className="share-username truncate">{person.username}</bdi>
                )}
            </span>
        </span>
    );
}

function ShareColumns({ sent = false }: { sent?: boolean }) {
    return (
        <div className="share-columns" aria-hidden="true">
            <span>{sent ? 'Location' : 'Name'}</span>
            <span>{sent ? 'Shared with' : 'Shared by'}</span>
            <span>Access</span>
            {!sent && <span>Date shared</span>}
        </div>
    );
}

function PersonLabel({ person }: { person: Person }) {
    return (
        <>
            <Avatar name={person.name} picture={person.picture} lazy />
            <span className="min-w-0 flex-1">
                <strong className="block wrap-anywhere">
                    <bdi>{person.name}</bdi>
                </strong>
                <small className="block wrap-anywhere">
                    <bdi>
                        {person.email ||
                            (person.username !== person.name && person.username) ||
                            'No email address'}
                    </bdi>
                </small>
            </span>
        </>
    );
}

const permissions = [
    [1, 'View', 'Open and download'],
    [32, 'Upload', 'Add new files and folders'],
    [2, 'Edit', 'Edit or replace existing files and change shared markings'],
    [4, 'Move', 'Rename or move within shared locations'],
    [8, 'Delete', 'Remove the original for everyone'],
    [16, 'Share', 'Give other accounts access within these permissions'],
] as const;

export function shareRights(drive: number) {
    return (
        1 |
        16 |
        (drive & 4 ? 32 : 0) |
        ((drive & 12) === 12 ? 2 : 0) |
        ((drive & 36) === 36 ? 4 : 0) |
        (drive & 8)
    );
}

export function permissionNames(rights: number) {
    return permissions.filter(([bit]) => rights & bit).map(([, label]) => label);
}

function permissionList(rights: number) {
    return rights === 32 ? 'Upload only' : permissionNames(rights).join(', ');
}

export function DirectRecipients({ recipients }: { recipients: DirectRecipient[] }) {
    return (
        <section className="link-detail">
            <h3>Shared directly</h3>
            <ul className="direct-recipients">
                {recipients.map(({ id, name, username, picture, rights }) => (
                    <li key={id}>
                        <Avatar name={name} picture={picture} lazy />
                        <div className="min-w-0">
                            <bdi className="font-medium">{name}</bdi>
                            {username && username !== name && (
                                <span className="muted">
                                    {' '}
                                    · <bdi>{username}</bdi>
                                </span>
                            )}
                            <small>{permissionList(rights)}</small>
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function accessLabel(rights: number) {
    if (rights === 32) return 'Upload only';
    if (rights === 1) return 'View only';
    if (rights === 33) return 'View and upload';
    if (rights & 2) return 'Can edit';
    return 'View + ' + (permissionNames(rights).length - 1);
}

function Ownership({
    row,
    reload,
    received = false,
}: {
    row: Grant | Sent;
    reload: () => void;
    received?: boolean;
}) {
    const { ask, dialog } = useConfirmation();
    function review(action: 'accept' | 'request' | 'cancel' | 'decline') {
        const requesting = action === 'request';
        const accepting = action === 'accept';
        const title = requesting
            ? 'Transfer ownership?'
            : accepting
              ? 'Accept ownership?'
              : action === 'cancel'
                ? 'Cancel transfer?'
                : 'Decline transfer?';
        ask({
            title,
            action: requesting
                ? 'Request transfer'
                : accepting
                  ? 'Accept ownership'
                  : action === 'cancel'
                    ? 'Cancel transfer'
                    : 'Decline transfer',
            children: requesting ? (
                <>
                    Once <b>{row.person.name}</b> accepts, the item and its contents will move to their
                    Private files. You will lose access and existing shares and links will stop working.
                </>
            ) : accepting ? (
                <>
                    Move <b>{row.name}</b> to your Private files? It will count towards your storage. The
                    previous owner will lose access and existing shares and links will stop working.
                </>
            ) : (
                'The item will stay with its owner. Current permissions will remain in place.'
            ),
            confirm: async () => {
                await api('/direct-shares/' + row.id + '/transfer', { action });
                reload();
            },
        });
    }
    return (
        <div className="ownership-actions" ref={fadeIn}>
            {received ? (
                <>
                    <strong>Ownership offered</strong>
                    <Button compact tone="secondary" onClick={() => review('decline')}>
                        Decline
                    </Button>
                    <Button compact onClick={() => review('accept')}>
                        Accept
                    </Button>
                </>
            ) : row.pending ? (
                <>
                    <small>Awaiting acceptance</small>
                    <Button compact tone="quiet" onClick={() => review('cancel')}>
                        Cancel transfer
                    </Button>
                </>
            ) : (
                <Button compact tone="secondary" onClick={() => review('request')}>
                    Transfer ownership
                </Button>
            )}
            {dialog}
        </div>
    );
}

function PersonAccess({
    folder,
    person,
    rights,
    available,
    busy,
    change,
    row,
    reload,
    remove,
}: {
    person: Person;
    folder: boolean;
    rights: number;
    available: number;
    busy: boolean;
    change?: (rights: number) => void;
    row?: Sent;
    reload?: () => void;
    remove: ReactNode;
}) {
    const [open, toggle] = useState(false);
    const [draft, set] = useState(rights);
    const [saving, save] = useState(false);
    const [error, fail] = useState('');
    const value = change || !open ? rights : draft;
    const names = permissionNames(value);
    async function apply() {
        if (!row || saving) return;
        fail('');
        save(true);
        try {
            await api('/direct-shares/' + row.id, { rights: value }, 'PUT');
            reload?.();
            toggle(false);
        } catch (e) {
            fail(message(e));
        } finally {
            save(false);
        }
    }
    return (
        <div className="person-access" ref={fadeIn}>
            <div className="person-option">
                <PersonLabel person={person} />
                {available ? (
                    <Button
                        compact
                        tone="secondary"
                        disabled={busy || saving}
                        aria-label={'Permissions for ' + person.name + ', ' + names.join(', ')}
                        aria-expanded={open}
                        onClick={() => {
                            toggle(!open);
                            fail('');
                            set(rights);
                        }}
                    >
                        {value === 32
                            ? 'Upload only'
                            : names.length === 1
                              ? names[0]
                              : names.length === 2
                                ? names[1]
                                : 'View + ' + (names.length - 1)}
                        <ChevronDown />
                    </Button>
                ) : (
                    <small>{row?.location ? names.join(', ') : 'Unavailable'}</small>
                )}
                {remove}
            </div>
            <Reveal open={open} className="permission-editor">
                <div>
                    <fieldset disabled={busy || saving}>
                        <legend className="sr-only">Permissions for {person.name}</legend>
                        {permissions.map(
                            ([bit, title, help]) =>
                                (available & bit) !== 0 &&
                                (bit !== 32 || folder) && (
                                    <label key={bit}>
                                        <input
                                            type="checkbox"
                                            aria-label={title}
                                            checked={!!(value & bit)}
                                            disabled={
                                                bit === 1
                                                    ? !folder || !(available & 32)
                                                    : bit === 32
                                                      ? value === 32
                                                      : !(value & 1)
                                            }
                                            onChange={() =>
                                                (change || set)(bit === 1 && value & 1 ? 32 : value ^ bit)
                                            }
                                        />
                                        <span>
                                            {title}
                                            <small className="block">
                                                {bit === 1 && folder && available & 32
                                                    ? 'Open and download. Turn off for upload only.'
                                                    : help}
                                            </small>
                                        </span>
                                    </label>
                                ),
                        )}
                        <Reveal open={value === 32} className="disclosure">
                            <small className="block muted" role="status">
                                Upload only. This person can add items without seeing the folder contents.
                            </small>
                        </Reveal>
                        {row?.delegated && (
                            <small>
                                Saving makes this person’s access independent of the person who shared it.
                            </small>
                        )}
                        {row && !!(rights & 16) && !(value & 16) && (
                            <small>Anyone they shared with will also lose access.</small>
                        )}
                        {error && <p role="alert">{error}</p>}
                        {row && (
                            <div className="flex justify-end gap-2">
                                <Button
                                    compact
                                    tone="quiet"
                                    onClick={() => {
                                        set(rights);
                                        toggle(false);
                                    }}
                                >
                                    Close
                                </Button>
                                <Button compact disabled={value === rights} onClick={apply}>
                                    {saving ? 'Saving…' : 'Save permissions'}
                                </Button>
                            </div>
                        )}
                    </fieldset>
                    {row?.canTransfer && !!(rights & 1) && !row.pending && reload && (
                        <Ownership row={row} reload={reload} />
                    )}
                </div>
            </Reveal>
            {row?.pending && reload && <Ownership row={row} reload={reload} />}
        </div>
    );
}

function useShares<T>(endpoint: string) {
    const [rows, set] = useState<T[]>();
    const [error, fail] = useState('');
    const [version, refresh] = useState(0);
    useEffect(() => {
        if (!endpoint) return;
        const controller = new AbortController();
        fail('');
        api<T[]>(endpoint, undefined, 'GET', controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) set(data);
            })
            .catch((e) => {
                if (!controller.signal.aborted) fail(message(e));
            });
        return () => controller.abort();
    }, [endpoint, version]);
    return { rows, set, error, reload: () => refresh((n) => n + 1) };
}

function RemoveShare({
    row,
    reload,
    disabled,
    quiet = false,
}: {
    row: Sent;
    reload: () => void;
    disabled?: boolean;
    quiet?: boolean;
}) {
    const { ask, dialog } = useConfirmation();
    return (
        <>
            <Button
                compact
                tone={quiet ? 'quiet' : 'secondary'}
                disabled={disabled}
                aria-label={'Remove access for ' + account(row.person)}
                onClick={() =>
                    ask({
                        title: 'Stop sharing?',
                        action: 'Remove access',
                        children: (
                            <>
                                <b>{account(row.person)}</b> will lose direct access to{' '}
                                {row.location || 'this item'}. Anyone they shared it with through this grant
                                will also lose access.
                            </>
                        ),
                        confirm: async () => {
                            await api('/direct-shares/' + row.id, undefined, 'DELETE');
                            reload();
                        },
                    })
                }
            >
                {quiet ? 'Remove' : 'Remove access'}
            </Button>
            {dialog}
        </>
    );
}

export function ShareLocation({ location }: { location?: string }) {
    if (!location) return <strong>Unavailable item</strong>;
    const start = location.lastIndexOf('/') + 1;
    return (
        <strong className="share-location">
            <bdi className="font-normal">{location.slice(0, start)}</bdi>
            <bdi>{location.slice(start)}</bdi>
        </strong>
    );
}

export function SentShares({ inbox }: { inbox: ReactNode }) {
    const { rows, error, reload } = useShares<Sent>('/direct-shares?sent=1&pictures=1');
    return (
        <section className="sent-shares">
            <div className="between">
                <h2>Shared by me</h2>
                {inbox}
            </div>
            {error ? (
                <LoadError retry={reload}>{error}</LoadError>
            ) : !rows?.length ? (
                <p className="muted mt-2">
                    {rows
                        ? 'Choose Share on a file or folder to give someone access.'
                        : 'Loading shared items…'}
                </p>
            ) : (
                <>
                    <ShareColumns sent />
                    {rows.map((row) => (
                        <div className="sharing-row" key={row.id}>
                            <ShareLocation location={row.location} />
                            <ShareAccount person={row.person} sent />
                            <span className="muted">{permissionNames(row.rights).join(', ')}</span>
                            <RemoveShare row={row} reload={reload} />
                            {row.pending && <Ownership row={row} reload={reload} />}
                        </div>
                    ))}
                </>
            )}
        </section>
    );
}

export function SharedStar({
    name,
    active,
    disabled,
    toggle,
}: {
    name?: string;
    active: boolean;
    disabled: boolean;
    toggle: () => void;
}) {
    const icon = useRef<SVGSVGElement>(null);
    const label = active ? 'Remove from favourites' : 'Add to favourites';
    return (
        <Button
            tone="quiet"
            className="icon-btn shared-star"
            title={label}
            aria-label={name ? label + ' · ' + name : label}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
                if (icon.current)
                    void play(icon.current, { transform: ['scale(1)', 'scale(0.8)', 'scale(1)'] }, 0.2);
                toggle();
            }}
        >
            <Star ref={icon} fill={active ? 'currentColor' : 'none'} />
        </Button>
    );
}

export function SharedWithMe({
    query,
    back,
    link,
}: {
    query: string;
    back: ReactNode;
    link: Workspace['link'];
}) {
    const { rows, set, error, reload } = useShares<Grant>('/direct-shares?pictures=1');
    const reveal = useRef(history.state?.entity);
    const [pending, busy] = useState('');
    const [failure, fail] = useState('');
    async function toggle(row: Grant) {
        busy(row.id);
        fail('');
        try {
            await setSharedFavourite('/direct-shares/' + row.id, [''], !!row.favourite);
            set((current) =>
                current?.map((it) => (it.id === row.id ? { ...it, favourite: !row.favourite } : it)),
            );
        } catch (e) {
            fail(message(e));
        } finally {
            busy('');
        }
    }
    const term = query.trim().toLowerCase();
    const visible = rows?.filter(
        (row) => row.name.toLowerCase().includes(term) || account(row.person).toLowerCase().includes(term),
    );
    return (
        <div className="admin-page" ref={fadeIn} tabIndex={-1}>
            <div className="admin-content shared-inbox">
                <div className="titlebar">
                    <div className="heading">
                        {back}
                        <h1>Shared with me</h1>
                    </div>
                    <Icon icon={RefreshCw} label="Refresh shared items" onClick={reload} />
                </div>
                {failure && <p role="alert">{failure}</p>}
                {error ? (
                    <LoadError retry={reload}>{error}</LoadError>
                ) : !visible?.length ? (
                    <p className="muted my-4" role="status">
                        {!rows
                            ? 'Loading shared items…'
                            : term
                              ? 'No matching shared items.'
                              : 'Files and folders people share with your account will appear here.'}
                    </p>
                ) : (
                    <>
                        <ShareColumns />
                        {visible.map((row) => (
                            <div className="received-row" key={row.id} ref={fadeIn}>
                                <a
                                    {...link('shared', row.id)}
                                    className="received-item"
                                    ref={(el) => {
                                        if (el && reveal.current === '/direct-shares/' + row.id) {
                                            reveal.current = undefined;
                                            el.focus();
                                            el.scrollIntoView({ block: 'nearest' });
                                        }
                                    }}
                                >
                                    <span className="received-name">
                                        <FileIcon
                                            item={{
                                                ID: '',
                                                Name: row.name,
                                                Path: '',
                                                Dir: row.folder,
                                                Size: 0,
                                                Modified: 0,
                                            }}
                                        />
                                        <strong className="min-w-0" title={row.name} aria-label={row.name}>
                                            <FileLabel item={{ Name: row.name, Dir: row.folder }} compact />
                                        </strong>
                                    </span>
                                    <small>
                                        <ShareAccount person={row.person} />
                                        <span className="received-summary" aria-hidden>
                                            · {accessLabel(row.rights)}
                                        </span>
                                    </small>
                                    <span
                                        className="received-rights"
                                        title={permissionNames(row.rights).join(', ')}
                                    >
                                        {permissionList(row.rights)}
                                    </span>
                                    <time dateTime={new Date(row.created * 1000).toISOString()}>
                                        {new Date(row.created * 1000).toLocaleDateString()}
                                    </time>
                                </a>
                                <div className="received-actions">
                                    {!!(row.rights & 1) && (
                                        <SharedStar
                                            name={row.name}
                                            active={!!row.favourite}
                                            disabled={!!pending}
                                            toggle={() => toggle(row)}
                                        />
                                    )}
                                    {!!(row.rights & 1) ? (
                                        <a
                                            className="btn quiet icon-btn"
                                            href={base + '/direct-shares/' + row.id + '/download'}
                                            aria-label={'Download ' + row.name}
                                            title={row.folder ? 'Download ZIP' : 'Download'}
                                        >
                                            <Download />
                                        </a>
                                    ) : (
                                        <span className="btn icon-btn" aria-hidden="true">
                                            <ChevronRight />
                                        </span>
                                    )}
                                </div>
                                {row.pending && <Ownership received row={row} reload={reload} />}
                            </div>
                        ))}
                    </>
                )}
            </div>
        </div>
    );
}

export function SharePeople({
    items = [],
    folder = items.length === 1 && items[0].Dir,
    via,
    available,
    close,
    publicLink,
    privateLinks,
    busy,
    save,
}: {
    items?: Item[];
    folder?: boolean;
    via?: string;
    available: number;
    close: () => void;
    publicLink?: () => void;
    privateLinks?: ReactNode;
    busy: boolean;
    save: (value: boolean) => void;
}) {
    const single = items.length === 1 || !!via;
    const item = items[0]?.ID;
    const sent = useShares<Sent>(
        single ? '/direct-shares' + params({ sent: '1', pictures: '1', ...(via ? { via } : { item }) }) : '',
    );
    const [chosen, choose] = useState<(Match & { rights: number })[]>([]);
    const [query, search] = useState('');
    const [results, setResults] = useState<Match[]>();
    const [error, fail] = useState('');
    const [status, notice] = useState('');
    const [index, highlight] = useState(0);
    const field = useRef<HTMLInputElement>(null);
    const term = query.trim();
    const showHelp = !folder || (!chosen.length && !sent.rows?.length);
    useEffect(() => {
        if (!term) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            api<Match[]>('/share-users?pictures=1', { item, via, query: term }, 'POST', controller.signal)
                .then((rows) => {
                    if (!controller.signal.aborted) setResults(rows);
                })
                .catch((e) => {
                    if (!controller.signal.aborted) fail(message(e));
                });
        }, 200);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [item, via, term]);
    const matches = useMemo(() => {
        if (!results || !chosen.length) return results;
        const recipients = new Set(chosen.map((person) => person.id));
        return results.filter((person) => !recipients.has(person.id));
    }, [results, chosen]);
    const shared = useMemo(() => {
        const recipients = new Set<string>();
        for (const row of sent.rows ?? []) if (row.location) recipients.add(row.recipient);
        return recipients;
    }, [sent.rows]);
    function change(value: string) {
        if (term !== value.trim()) setResults(undefined);
        search(value);
        fail('');
        notice('');
        highlight(0);
    }
    function select(person: Match) {
        if (busy || shared.has(person.id)) return;
        choose([...chosen, { ...person, rights: 1 }]);
        change('');
        field.current?.focus();
    }
    async function submit() {
        if (!chosen.length || busy) return;
        save(true);
        fail('');
        try {
            const { added } = await api<{ added: number }>('/direct-shares', {
                via,
                rights: Object.fromEntries(chosen.map((p) => [p.id, p.rights])),
                ids: items.map((it) => it.ID),
                recipients: chosen.map((person) => person.id),
            });
            const audience =
                chosen.length === 1 ? chosen[0].name : added === 1 ? '1 person' : added + ' people';
            notice(added ? 'Shared with ' + audience + '.' : 'They already have access.');
            search('');
            setResults(undefined);
            choose([]);
            sent.reload();
        } catch (e) {
            fail(message(e));
        } finally {
            save(false);
        }
    }
    return (
        <div ref={fadeIn} className="share-people">
            <label htmlFor="share-user-search">Share</label>
            <div className="input-wrap">
                <Search />
                <input
                    id="share-user-search"
                    ref={field}
                    type="text"
                    placeholder="Username or email address"
                    spellCheck={false}
                    autoComplete="off"
                    autoCapitalize="none"
                    maxLength={255}
                    value={query}
                    disabled={busy}
                    role="combobox"
                    aria-label="Share (Username or email address)"
                    aria-controls="share-results"
                    aria-autocomplete="list"
                    aria-describedby={showHelp ? 'share-help' : undefined}
                    aria-expanded={!!term}
                    aria-activedescendant={matches?.[index] ? 'match-' + index : undefined}
                    onChange={(e) => change(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Escape' && term) {
                            e.preventDefault();
                            change('');
                            return;
                        }
                        if (!matches?.length) return;
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            if (matches[index]) select(matches[index]);
                        }
                        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                            e.preventDefault();
                            const next =
                                (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                            highlight(next);
                            document.getElementById('match-' + next)?.scrollIntoView({ block: 'nearest' });
                        }
                    }}
                />
                {query && (
                    <Icon
                        label="Clear search"
                        icon={X}
                        onClick={() => {
                            change('');
                            field.current?.focus();
                        }}
                    />
                )}
            </div>
            <div
                id="share-results"
                aria-label="Matching accounts"
                role="listbox"
                className="share-results"
                hidden={!term}
            >
                {matches?.map((person, i) => (
                    <button
                        type="button"
                        key={person.id}
                        id={'match-' + i}
                        className="person-option"
                        role="option"
                        tabIndex={-1}
                        aria-selected={i === index}
                        disabled={busy || shared.has(person.id)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => select(person)}
                    >
                        <PersonLabel person={person} />
                        {shared.has(person.id) ? <small>Already shared</small> : <UserRoundPlus />}
                    </button>
                ))}
            </div>
            {term && !error && !matches?.length && (
                <small role="status" className={matches ? '' : 'page-loading'}>
                    {matches
                        ? 'No matching accounts. Try a different username or email address.'
                        : 'Searching…'}
                </small>
            )}
            {chosen.map((person) => (
                <PersonAccess
                    key={person.id}
                    folder={folder}
                    person={person}
                    available={available}
                    busy={busy}
                    rights={person.rights}
                    change={(rights) =>
                        choose(chosen.map((p) => (p.id === person.id ? { ...p, rights } : p)))
                    }
                    remove={
                        <Icon
                            label={'Remove ' + person.name}
                            icon={X}
                            disabled={busy}
                            onClick={() => {
                                choose(chosen.filter((x) => x.id !== person.id));
                                field.current?.focus();
                            }}
                        />
                    }
                />
            ))}
            {showHelp && (
                <small id="share-help" className="share-help">
                    {folder
                        ? 'View lets people open and download current and future files.'
                        : 'View includes downloads. Recipients can find shared items in Shared with me.'}
                </small>
            )}
            <FoldingBar>
                {status && (
                    <p role="status" className="share-success">
                        <Check />
                        <span>{status}</span>
                    </p>
                )}
            </FoldingBar>
            {error && <p role="alert">{error}</p>}
            {sent.error ? (
                <LoadError retry={sent.reload}>{sent.error}</LoadError>
            ) : (
                !!sent.rows?.length && (
                    <div className="share-grants">
                        <h3>Shared directly</h3>
                        {sent.rows.map((row) => (
                            <PersonAccess
                                key={row.id}
                                row={row}
                                folder={row.folder}
                                person={row.person}
                                available={via ? 0 : row.available}
                                busy={busy}
                                rights={row.rights}
                                reload={sent.reload}
                                remove={
                                    <RemoveShare
                                        quiet
                                        row={row}
                                        disabled={busy}
                                        reload={() => {
                                            notice('');
                                            sent.reload();
                                        }}
                                    />
                                }
                            />
                        ))}
                    </div>
                )
            )}
            {publicLink && (
                <button
                    type="button"
                    className="public-link-option"
                    aria-label="Public link"
                    disabled={busy}
                    onClick={publicLink}
                >
                    <Globe />
                    <span className="flex-1 min-w-0">
                        <strong>Public link</strong>
                        <small className="block">Share with anyone, no account required</small>
                    </span>
                    <ChevronRight />
                </button>
            )}
            {privateLinks && <div inert={busy}>{privateLinks}</div>}
            <div className="confirmation-actions">
                {status ? (
                    <Button onClick={close}>Done</Button>
                ) : (
                    <>
                        <Button tone="secondary" disabled={busy} onClick={close}>
                            Cancel
                        </Button>
                        <Button disabled={!chosen.length || busy} onClick={submit}>
                            {busy ? 'Sharing…' : 'Share'}
                        </Button>
                    </>
                )}
            </div>
        </div>
    );
}
