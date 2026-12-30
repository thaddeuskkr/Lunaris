import { SidebarHighlight } from './SidebarNavigation';
import { useDialog } from './DialogLayer';
import { Reveal } from './Reveal';
import { useTurn } from './motion';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Clock3, FolderSearch, Library, Plus, Settings2, Star, Trash2 } from 'lucide-react';
import { api, message, type Volume } from './api';
import type { Filters } from './Search';
import { Button, Icon, Select } from './controls';
import type { Workspace } from './navigation';
import type { SidebarHint } from './SidebarTooltip';
import { useConfirmation } from './Confirmation';

type Criteria = { query: string; filters?: Filters };
export type Collection = { id: string; name: string; volume: string; path: string; search?: Criteria };
type Draft = {
    ids?: string[];
    shared?: { apiPath: string; paths: string[] };
    smart?: Pick<Collection, 'path' | 'volume' | 'search'>;
    manage?: boolean;
};
export function useLibrary(volumes: Volume[], version: number) {
    const [rows, set] = useState<Collection[]>([]);
    const [failure, warn] = useState('');
    const [draft, edit] = useState<Draft>();
    const permissions = JSON.stringify(volumes.map((v) => [v.ID, v.Rights, v.RulesRevision]));
    useEffect(() => {
        const c = new AbortController();
        api<Collection[]>('/collections', undefined, 'GET', c.signal).then(
            (data) => {
                if (!c.signal.aborted) {
                    set(data);
                    warn('');
                }
            },
            (e) => {
                if (!c.signal.aborted) {
                    set([]);
                    warn(message(e));
                }
            },
        );
        return () => c.abort();
    }, [permissions, version]);
    return { rows, failure, draft, edit };
}
export type LibraryState = ReturnType<typeof useLibrary>;
export function LibraryLinks({
    library,
    userID,
    compact,
    workspace,
    active,
    hint,
    apply,
    refresh,
}: {
    library: LibraryState;
    userID: string;
    compact: boolean;
    workspace: Workspace;
    active: boolean;
    hint: SidebarHint;
    apply: (item: Collection) => void;
    refresh: () => void;
}) {
    const { link, libraryID } = workspace;
    const key = 'collections:' + userID;
    const [expanded, setExpanded] = useState(() => localStorage.getItem(key) !== 'collapsed');
    const arrow = useTurn(expanded ? 90 : 0);
    const hasCollections = library.rows.length > 0;
    return (
        <>
            <div className="library-divider" />
            <a
                {...link('favourites', 'recent')}
                {...hint('Recent')}
                aria-label="Recent"
                aria-current={active && libraryID === 'recent' ? 'page' : undefined}
            >
                {active && libraryID === 'recent' && <SidebarHighlight />}
                <Clock3 />
                <span>Recent</span>
            </a>
            <a
                {...link('favourites')}
                {...hint('Favourites')}
                aria-current={active && libraryID === 'favourites' ? 'page' : undefined}
                aria-label="Favourites"
            >
                {active && libraryID === 'favourites' && <SidebarHighlight />}
                <Star />
                <span className="truncate">Favourites</span>
            </a>
            <div className="library-heading">
                {hasCollections ? (
                    <button
                        type="button"
                        className="nav-label"
                        aria-expanded={expanded}
                        title={expanded ? 'Collapse collections' : 'Expand collections'}
                        onClick={() => {
                            localStorage.setItem(key, expanded ? 'collapsed' : 'expanded');
                            setExpanded(!expanded);
                        }}
                    >
                        <span className="truncate">Collections</span>
                        <ChevronRight ref={arrow} />
                    </button>
                ) : (
                    <p className="nav-label">Collections</p>
                )}
                <Icon
                    icon={Plus}
                    label="New collection"
                    {...hint('New collection')}
                    onClick={() => library.edit({})}
                />
                {hasCollections && (
                    <Icon
                        icon={Settings2}
                        label="Manage collections"
                        {...hint('Manage collections')}
                        onClick={() => library.edit({ manage: true })}
                    />
                )}
            </div>
            {library.failure && (
                <button type="button" onClick={refresh} title={library.failure}>
                    <Library />
                    <span className="truncate">Retry collections</span>
                </button>
            )}
            {/* The icon-only sidebar has no heading to reopen the list. */}
            <Reveal open={hasCollections && (compact || expanded)} className="disclosure">
                <div className="nav" role="group" aria-label="Collections">
                    {library.rows.map((row) =>
                        row.search ? (
                            <button
                                type="button"
                                key={row.id}
                                {...hint(row.name, 'Smart folder')}
                                onClick={() => apply(row)}
                                aria-description="Smart folder"
                            >
                                <FolderSearch />
                                <span className="truncate">{row.name}</span>
                            </button>
                        ) : (
                            <a
                                key={row.id}
                                {...link('favourites', row.id)}
                                {...hint(row.name)}
                                aria-label={row.name}
                                aria-current={active && libraryID === row.id ? 'page' : undefined}
                            >
                                {active && libraryID === row.id && <SidebarHighlight />}
                                <Library />
                                <span className="truncate">{row.name}</span>
                            </a>
                        ),
                    )}
                </div>
            </Reveal>
        </>
    );
}

export function CollectionEditor({
    draft,
    rows,
    done,
    close,
}: {
    draft: Draft;
    rows: Collection[];
    done: (text: string, deleted?: string) => void;
    close: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const [name, rename] = useState('');
    const [busy, wait] = useState(false);
    const [failure, warn] = useState('');
    const confirmation = useConfirmation();
    const [choice, pick] = useState('');
    const [days, windowDays] = useState(draft.smart?.search?.filters?.days ?? '');
    const candidates = rows.filter((item) => draft.manage || !!item.search === !!draft.smart);
    const chosen = candidates.find((item) => item.id === choice);
    const smart = !!(chosen?.search || draft.smart);
    const items = draft.shared?.paths ?? draft.ids;
    const title = draft.manage
        ? 'Manage collections'
        : items
          ? 'Add to collection'
          : smart
            ? 'Save smart folder'
            : 'New collection';
    const adding = !!items && !!chosen;
    useDialog(ref);
    async function submit() {
        if (busy) return;
        wait(true);
        warn('');
        try {
            if (draft.shared) {
                const { apiPath, paths } = draft.shared;
                await api(
                    apiPath + '/browser/collections',
                    adding ? { id: chosen.id, paths } : { name, paths },
                );
                done(adding ? 'Added to ' + chosen.name : 'Created ' + name.trim());
            } else if (adding) {
                await api('/collections/' + chosen.id + '/items', { ids: draft.ids }, 'PUT');
                done('Added to ' + chosen.name);
            } else {
                let smart = draft.smart;
                if (smart?.search) {
                    const filters = { ...smart.search.filters };
                    if (days) {
                        filters.days = days;
                        delete filters.from;
                        delete filters.until;
                    } else delete filters.days;
                    smart = { ...smart, search: { ...smart.search, filters } };
                }
                await api('/collections', { id: choice, name, ids: draft.ids, ...smart });
                done((choice ? 'Updated ' : 'Created ') + name.trim());
            }
        } catch (e) {
            warn(message(e));
            wait(false);
        }
    }
    return createPortal(
        <>
            <dialog
                className="confirmation"
                aria-label={title}
                ref={ref}
                onCancel={(e) => {
                    e.preventDefault();
                    if (!busy) close();
                }}
            >
                <div>
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submit();
                        }}
                    >
                        <h2>{title}</h2>
                        {draft.smart && (
                            <p className="confirmation-description">
                                This search runs again whenever you open it. New matches appear automatically.
                            </p>
                        )}
                        {draft.smart && (
                            <label className="block mt-3">
                                Modified within
                                <Select value={days} onChange={(e) => windowDays(e.target.value)}>
                                    <option value="">Use search dates</option>
                                    <option value="1">Last 24 hours</option>
                                    <option value="7">Last 7 days</option>
                                    <option value="30">Last 30 days</option>
                                    <option value="90">Last 90 days</option>
                                </Select>
                            </label>
                        )}
                        {items && (
                            <p className="confirmation-description">
                                {items.length === 1 ? 'One item' : items.length + ' items'} · Originals stay
                                in place.
                            </p>
                        )}
                        {(draft.manage || items || draft.smart) && !!candidates.length && (
                            <label className="mt-4">
                                {draft.manage
                                    ? 'Collection or smart folder'
                                    : draft.smart
                                      ? 'Save search to'
                                      : 'Collection'}
                                <Select
                                    value={choice}
                                    disabled={busy}
                                    onChange={(e) => {
                                        pick(e.target.value);
                                        warn('');
                                        rename(candidates.find((c) => c.id === e.target.value)?.name ?? '');
                                    }}
                                >
                                    <option value="">
                                        {draft.manage
                                            ? 'Choose an item'
                                            : smart
                                              ? 'New smart folder'
                                              : 'New collection'}
                                    </option>
                                    {candidates.map((item) => (
                                        <option key={item.id} value={item.id}>
                                            {item.name}
                                        </option>
                                    ))}
                                </Select>
                            </label>
                        )}
                        {!adding && (!draft.manage || choice) && (
                            <label className="mt-4">
                                Name
                                <input
                                    autoFocus={!draft.manage}
                                    value={name}
                                    disabled={busy}
                                    maxLength={80}
                                    required
                                    onChange={(e) => rename(e.target.value)}
                                />
                            </label>
                        )}
                        {choice && draft.smart && (
                            <small className="mt-2">
                                Saving replaces this smart folder’s search and location.
                            </small>
                        )}
                        {chosen?.search && draft.manage && (
                            <small className="mt-2">
                                To change the filters, run a search and save it to this smart folder.
                            </small>
                        )}
                        {failure && <p role="alert">{failure}</p>}
                        <div className="confirmation-actions">
                            {draft.manage && chosen && (
                                <Icon
                                    label={smart ? 'Delete smart folder' : 'Delete collection'}
                                    icon={Trash2}
                                    disabled={busy}
                                    className="destructive"
                                    onClick={() =>
                                        confirmation.ask({
                                            title: 'Delete ' + chosen.name + '?',
                                            action: 'Delete',
                                            children: 'The original files and folders will stay in place.',
                                            confirm: async () => {
                                                await api('/collections/' + chosen.id, undefined, 'DELETE');
                                                done('Deleted ' + chosen.name, chosen.id);
                                            },
                                        })
                                    }
                                />
                            )}
                            <Button tone="secondary" onClick={close} disabled={busy}>
                                Cancel
                            </Button>
                            <Button
                                type="submit"
                                disabled={busy || (!adding && !name.trim()) || (draft.manage && !choice)}
                            >
                                {busy ? 'Saving…' : adding ? 'Add' : choice ? 'Save' : 'Create'}
                            </Button>
                        </div>
                    </form>
                </div>
            </dialog>
            {confirmation.dialog}
        </>,
        document.body,
    );
}
