import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Eye, EyeOff, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import {
    accountBrowsing,
    colours,
    type BrowseDefaults,
    type BrowseFilters,
    type BrowsingPreferences,
    type DisplayDefaults,
    type Profile,
    type SharedDefaults,
} from './api';
import { Button, Icon, Select } from './controls';
import type { FileAction } from './FileMenu';
import { useTurn } from './motion';

export const sortFields = {
    name: 'Name',
    modified: 'Modified',
    captured: 'Capture date',
    size: 'Size',
    type: 'Type',
};

const flags = { '': 'Any flag', pick: 'Picked', reject: 'Rejected', unflagged: 'Unflagged' };
export const flagOptions = Object.entries(flags).map(([value, label]) => (
    <option key={value} value={value}>
        {label}
    </option>
));
export const colourOptions = (
    <>
        <option value="">Any colour</option>
        {colours.map((c) => (
            <option key={c} value={c}>
                {c[0].toUpperCase() + c.slice(1)}
            </option>
        ))}
    </>
);

export const browseLabels = {
    Grid: 'Default view',
    ShowHidden: 'Hidden files',
    ShowDescriptions: 'Folder descriptions',
    Columns: 'List columns',
    Density: 'Thumbnail size',
    Sort: 'Default sort',
    Desc: 'Sort direction',
    HideRaw: 'Hide paired RAWs',
    Flag: 'Photo flag',
    Colour: 'Colour label',
    Tag: 'Tag contains',
    Extensions: 'File extensions',
} satisfies Record<keyof BrowseDefaults, string>;

export type Choices = {
    grid?: boolean;
    density?: number;
    columns?: number;
    sort?: string;
    desc?: boolean;
    hideRaw?: boolean;
    skipFilters?: boolean;
};

function savedChoices(key: string, uid: string, legacyRaw: boolean): Choices {
    const saved = localStorage.getItem(key);
    if (saved === null) {
        // Before drive defaults, a user's RAW choice applied to every drive.
        const raw = legacyRaw ? localStorage.getItem('hideRaw:' + uid) : null;
        return raw === null ? {} : { hideRaw: raw === '1' };
    }
    const choices: Choices = {};
    try {
        const value = JSON.parse(saved);
        if (typeof value.sort === 'string' && Object.hasOwn(sortFields, value.sort)) {
            choices.sort = value.sort;
            choices.desc = value.desc === true;
        }
        if (typeof value.grid === 'boolean') choices.grid = value.grid;
        if (Number.isInteger(value.density) && value.density >= 75 && value.density <= 200)
            choices.density = value.density;
        if (Number.isInteger(value.columns) && value.columns >= 0 && value.columns <= 7)
            choices.columns = value.columns;
        if (typeof value.hideRaw === 'boolean') choices.hideRaw = value.hideRaw;
        if (value.skipFilters === true) choices.skipFilters = true;
    } catch {
        // An invalid browser preference should not block opening a drive.
    }
    return choices;
}

// Hidden files and descriptions are browser-wide switches, shared by both
// browsers. Keep older local choices until an account default replaces them.
function useVisibilitySetting(key: string, initial?: boolean) {
    const [override, set] = useState<{ initial?: boolean; value?: boolean }>();
    const saved = useMemo(() => localStorage.getItem(key), [key, initial]);
    // Only an explicit browser switch wins over the current folder's defaults.
    const value =
        override && override.initial === initial
            ? override.value
            : saved === 'show' || saved === 'hide'
              ? saved === 'show'
              : initial === undefined && saved !== null
                ? saved !== '0'
                : undefined;
    function update(next: boolean, remember = true, fallback = initial) {
        const reset = remember && next === fallback;
        if (remember) {
            if (reset) localStorage.removeItem(key);
            else
                localStorage.setItem(
                    key,
                    initial === undefined ? (next ? '1' : '0') : next ? 'show' : 'hide',
                );
        }
        set({ initial, value: reset ? undefined : next });
    }
    return [value, update] as const;
}

export function useVisibility(profile: Profile) {
    const {
        user,
        preferences: { browsing },
    } = profile;
    const [includeHidden, showDots] = useVisibilitySetting('hidden:' + user.ID, browsing.ShowHidden);
    const [showNotes, setNotes] = useVisibilitySetting('readme:' + user.ID, browsing.ShowDescriptions);
    return { includeHidden, showDots, showNotes, setNotes };
}

// A bookmark or Back navigation may lead into a dot folder while its
// siblings are hidden. Keep that folder usable until the viewer leaves it.
export function folderVisibility(
    visibility: ReturnType<typeof useVisibility>,
    path: string,
    locked: boolean | undefined,
    openRoot: () => void,
    defaults?: DisplayDefaults,
    reveal?: string,
) {
    const insideHidden = path.split('/').some((name) => name.startsWith('.'));
    const showHidden =
        !locked &&
        ((visibility.includeHidden ?? defaults?.ShowHidden ?? true) ||
            insideHidden ||
            !!reveal?.split('/').some((name) => name.startsWith('.')));
    function toggleDots() {
        if (insideHidden) openRoot();
        visibility.showDots(!showHidden, true, defaults?.ShowHidden);
    }
    return {
        showHidden,
        toggleDots: locked ? undefined : toggleDots,
        showNotes: visibility.showNotes ?? defaults?.ShowDescriptions ?? true,
        setNotes: (next: boolean) => visibility.setNotes(next, true, defaults?.ShowDescriptions),
    };
}

export function useBrowsing(
    profile: Profile,
    id: string,
    drive: { Browsing?: BrowseDefaults | SharedDefaults; OwnerBrowsing?: BrowsingPreferences } | undefined,
    read: boolean,
    path = '',
    account = true,
) {
    const uid = profile.user.ID;
    const preferences = account
        ? { ...accountBrowsing(profile.preferences.browsing), ...drive?.OwnerBrowsing }
        : {};
    const defaults = { ...(drive?.Browsing ?? profile.browsing), ...preferences };
    const legacy = 'browsing:' + uid + ':' + id;
    const key = legacy + ':' + path;
    const [revision, changed] = useState(0);
    function choicesFor(folderKey: string) {
        return savedChoices(
            localStorage.getItem(folderKey) === null ? legacy : folderKey,
            uid,
            preferences.HideRaw === undefined,
        );
    }
    const personal = useMemo(() => choicesFor(key), [key, uid, revision, preferences.HideRaw]);
    function save(patch?: Choices) {
        // An explicit empty record unsets the old account-wide RAW preference on this drive.
        try {
            localStorage.setItem(key, JSON.stringify(patch ? { ...personal, ...patch } : {}));
        } catch {
            return;
        }
        changed((n) => n + 1);
    }
    function order(choices: Choices) {
        const field = choices.sort ?? defaults.Sort;
        const fallback = !read && field === 'captured';
        return { sort: fallback ? 'name' : field, desc: !fallback && (choices.desc ?? defaults.Desc) };
    }
    const filters = 'filtered' in defaults ? preferences : defaults;
    const summary = [
        'filtered' in defaults && defaults.filtered && 'Drive defaults',
        filters.Extensions,
        read && filters.Flag && flags[filters.Flag],
        read && filters.Colour && 'Colour · ' + filters.Colour,
        read && filters.Tag && 'Tag contains ' + filters.Tag,
    ]
        .filter(Boolean)
        .join(' · ');
    return {
        save,
        defaults,
        grid: personal.grid ?? defaults.Grid ?? localStorage.view === 'grid',
        density: personal.density ?? defaults.Density ?? 100,
        columns: personal.columns ?? defaults.Columns ?? 7,
        overridden: !!Object.keys(personal).length,
        ...order(personal),
        // A folder action uses the destination's sort without inheriting the parent's search or filters.
        unfilteredQuery(folder: string, showHidden: boolean) {
            const { sort, desc } = order(choicesFor(legacy + ':' + folder));
            return folderQuery(sort, desc, showHidden, false, '');
        },
        hideRaw: read && (personal.hideRaw ?? defaults.HideRaw),
        summary: personal.skipFilters ? '' : summary,
    };
}

export function folderQuery(
    sort: string,
    desc: boolean,
    showHidden: boolean,
    hideRaw: boolean,
    filters: string,
) {
    return {
        sort,
        desc: desc ? '1' : '0',
        hidden: showHidden ? '1' : '0',
        hideRaw: hideRaw ? '1' : '0',
        ...(filters && { defaults: '1' }),
    };
}

export function sortLabel(sort: string, desc: boolean) {
    return (
        'Sorted by ' +
        (sort === 'captured' ? 'capture date' : sort) +
        ', ' +
        (desc ? 'descending' : 'ascending')
    );
}

export function ListingHeader({
    sort,
    desc,
    changeSort,
    all,
    partial,
    empty,
    toggle,
}: {
    sort: string;
    desc: boolean;
    changeSort: (field: string) => void;
    all: boolean;
    partial: boolean;
    empty: boolean;
    toggle: () => void;
}) {
    const arrow = useTurn(desc ? 180 : 0);
    return (
        <div className="row labels">
            <input
                type="checkbox"
                disabled={empty}
                checked={all}
                aria-label="Select loaded items"
                onChange={toggle}
                ref={(box) => {
                    if (box) box.indeterminate = partial && !all;
                }}
            />
            {['name', sort === 'captured' ? 'captured' : 'modified', 'size', 'type'].map((field) => (
                <button
                    key={field}
                    aria-description={
                        sort === field ? (desc ? 'Sorted descending' : 'Sorted ascending') : undefined
                    }
                    onClick={() => changeSort(field)}
                >
                    {field}
                    {sort === field && <ArrowUp ref={arrow} className={desc ? 'descending' : ''} />}
                </button>
            ))}
        </div>
    );
}

export function viewActions(
    browsing: ReturnType<typeof useBrowsing>,
    changeSort: (field: string) => void,
    options: () => void,
    folder?: {
        read: boolean;
        list: boolean;
        visibility: ReturnType<typeof folderVisibility>;
        hideRaw: boolean;
        revealing?: boolean;
        clearReveal?: () => void;
    },
): FileAction[] {
    const { grid, sort, desc, save } = browsing;
    const actions: FileAction[] = [
        [grid ? 'Thumbnail size' : 'List columns', SlidersHorizontal, options, true],
        ...Object.entries(sortFields).map(([k, label]): FileAction => [
            label,
            sort === k ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown,
            () => changeSort(k),
            k !== 'captured' || !!folder?.read,
            'order',
            k === sort ? sortLabel(sort, desc) : undefined,
        ]),
    ];
    if (folder) {
        const {
            read,
            list,
            hideRaw,
            visibility: { showHidden, toggleDots, showNotes, setNotes },
            clearReveal,
        } = folder;
        actions.push([
            hideRaw ? 'Show paired RAWs' : browseLabels.HideRaw,
            hideRaw ? Eye : EyeOff,
            () => {
                clearReveal?.();
                save({ hideRaw: !hideRaw });
            },
            read && list,
        ]);
        if (toggleDots)
            actions.push([
                showHidden ? 'Hide hidden files' : 'Show hidden files',
                showHidden ? EyeOff : Eye,
                () => {
                    clearReveal?.();
                    toggleDots();
                },
                list,
            ]);
        actions.push(
            [
                showNotes ? 'Hide folder descriptions' : 'Show folder descriptions',
                showNotes ? EyeOff : Eye,
                () => setNotes(!showNotes),
                read && list,
            ],
            [
                'Reset folder view',
                RotateCcw,
                () => {
                    clearReveal?.();
                    save();
                },
                list &&
                    (browsing.overridden ||
                        hideRaw !== browsing.hideRaw ||
                        !!(folder.revealing && browsing.summary)),
                undefined,
                'Restore the default layout, sort order, RAW visibility and filters for this folder.',
            ],
        );
    }
    return actions;
}

export function FolderFilterSummary({ summary, save }: { summary: string; save: (fields: Choices) => void }) {
    return (
        <div className="applied-filters">
            <span className="truncate pl-3" title={summary}>
                Folder filters · {summary}
            </span>
            <Icon label="Clear folder filters" icon={X} onClick={() => save({ skipFilters: true })} />
        </div>
    );
}

export function BrowseFields({
    value,
    change,
}: {
    value: BrowseDefaults;
    change: (next: BrowseDefaults) => void;
}) {
    return (
        <>
            <div className="field-pair">
                <label>
                    {browseLabels.Sort}
                    <Select value={value.Sort} onChange={(e) => change({ ...value, Sort: e.target.value })}>
                        {Object.entries(sortFields).map(([key, label]) => (
                            <option key={key} value={key}>
                                {label}
                            </option>
                        ))}
                    </Select>
                </label>
                <label>
                    {browseLabels.Desc}
                    <Select
                        value={value.Desc ? 'desc' : 'asc'}
                        onChange={(e) => change({ ...value, Desc: e.target.value === 'desc' })}
                    >
                        <option value="asc">Ascending</option>
                        <option value="desc">Descending</option>
                    </Select>
                </label>
            </div>
            <label>
                <input
                    type="checkbox"
                    checked={value.HideRaw}
                    onChange={(e) => change({ ...value, HideRaw: e.target.checked })}
                />
                {browseLabels.HideRaw}
            </label>
            <small>Paired originals stay available from their JPEG. Unpaired RAW files stay visible.</small>
            <FilterFields value={value} change={(next) => change({ ...value, ...next })} />
        </>
    );
}

export function FilterFields({
    value,
    change,
    inherit,
    defaults,
}: {
    value: Partial<BrowseFilters>;
    change: (next: Partial<BrowseFilters>) => void;
    inherit?: (key: keyof BrowseFilters) => string;
    defaults?: BrowseFilters;
}) {
    function select(key: 'Flag' | 'Colour', options: React.ReactNode) {
        const label = defaults && (key === 'Flag' ? flags[defaults.Flag] : defaults.Colour || 'Any colour');
        return (
            <label>
                {browseLabels[key]}
                <Select
                    value={value[key] ?? 'inherit'}
                    onChange={(e) =>
                        change({ [key]: e.target.value === 'inherit' ? undefined : e.target.value })
                    }
                >
                    {inherit && (
                        <option value="inherit">
                            {inherit(key)}
                            {label && ' · ' + label}
                        </option>
                    )}
                    {options}
                </Select>
            </label>
        );
    }
    function textField(key: 'Tag' | 'Extensions', unrestricted: string) {
        const custom = value[key] !== undefined;
        const action = custom ? inherit?.(key) : unrestricted;
        const hint = inherit && !custom ? defaults?.[key] || inherit(key) : unrestricted;
        return (
            <div className="min-w-0">
                <label>
                    {browseLabels[key]}
                    <input
                        value={value[key] ?? ''}
                        maxLength={key === 'Tag' ? 80 : undefined}
                        autoCapitalize={key === 'Extensions' ? 'none' : undefined}
                        placeholder={!inherit && key === 'Extensions' ? 'jpg, jpeg, png' : hint}
                        onChange={(e) => change({ [key]: e.target.value })}
                    />
                </label>
                {inherit && (
                    <Button
                        compact
                        tone="quiet"
                        aria-label={
                            custom ? inherit(key) + (key === 'Tag' ? ' for tags' : ' for extensions') : action
                        }
                        onClick={() => change({ [key]: custom ? undefined : '' })}
                    >
                        {action}
                    </Button>
                )}
            </div>
        );
    }
    return (
        <>
            <div className="field-pair">
                {select('Flag', flagOptions)}
                {select('Colour', colourOptions)}
            </div>
            <div className="field-pair">
                {textField('Tag', 'Any tag')}
                {textField('Extensions', 'Any extension')}
            </div>
            <small>These filters keep folders visible. Search uses its own filters.</small>
        </>
    );
}
