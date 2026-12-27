import { useMemo, useState } from 'react';
import { colours, type BrowseDefaults } from './api';
import { Select } from './controls';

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

function savedChoices(key: string, uid: string): Choices {
    const saved = localStorage.getItem(key);
    if (saved === null) {
        // Before drive defaults, a user's RAW choice applied to every drive.
        const raw = localStorage.getItem('hideRaw:' + uid);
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

export function useBrowsing(uid: string, id: string, defaults: BrowseDefaults, read: boolean, path = '') {
    const legacy = 'browsing:' + uid + ':' + id;
    const key = legacy + ':' + path;
    const [revision, changed] = useState(0);
    const personal = useMemo(
        () => savedChoices(localStorage.getItem(key) === null ? legacy : key, uid),
        [key, uid, revision],
    );
    function save(patch?: Choices) {
        // An explicit empty record unsets the old account-wide RAW preference on this drive.
        try {
            localStorage.setItem(key, JSON.stringify(patch ? { ...personal, ...patch } : {}));
        } catch {
            return;
        }
        changed((n) => n + 1);
    }
    const field = personal.sort ?? defaults.Sort;
    const fallback = !read && field === 'captured';
    const summary = [
        defaults.Extensions,
        read && defaults.Flag && flags[defaults.Flag],
        read && defaults.Colour && 'Colour · ' + defaults.Colour,
        read && defaults.Tag && 'Tag contains ' + defaults.Tag,
    ]
        .filter(Boolean)
        .join(' · ');
    return {
        save,
        grid: personal.grid ?? localStorage.view === 'grid',
        density: personal.density ?? 100,
        columns: personal.columns ?? 7,
        overridden: !!Object.keys(personal).length,
        sort: fallback ? 'name' : field,
        desc: !fallback && (personal.desc ?? defaults.Desc),
        hideRaw: read && (personal.hideRaw ?? defaults.HideRaw),
        summary: personal.skipFilters ? '' : summary,
    };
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
            <div className="field-pair">
                <label>
                    {browseLabels.Flag}
                    <Select
                        value={value.Flag}
                        onChange={(e) => change({ ...value, Flag: e.target.value as BrowseDefaults['Flag'] })}
                    >
                        {flagOptions}
                    </Select>
                </label>
                <label>
                    {browseLabels.Colour}
                    <Select
                        value={value.Colour}
                        onChange={(e) =>
                            change({ ...value, Colour: e.target.value as BrowseDefaults['Colour'] })
                        }
                    >
                        {colourOptions}
                    </Select>
                </label>
            </div>
            <div className="field-pair">
                <label>
                    {browseLabels.Tag}
                    <input
                        value={value.Tag}
                        maxLength={80}
                        placeholder="Any tag"
                        onChange={(e) => change({ ...value, Tag: e.target.value })}
                    />
                </label>
                <label>
                    {browseLabels.Extensions}
                    <input
                        value={value.Extensions}
                        autoCapitalize="none"
                        placeholder="jpg, jpeg, png"
                        onChange={(e) => change({ ...value, Extensions: e.target.value })}
                    />
                </label>
            </div>
            <small>These filters keep folders visible. Search uses its own filters.</small>
        </>
    );
}
