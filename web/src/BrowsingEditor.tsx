import type { BrowseDefaults, BrowsingPreferences } from './api';
import { browseLabels, FilterFields, sortFields } from './Browsing';
import { Button, Select, Slider } from './controls';
import { ColumnFields } from './FolderTools';

export function browsingChanges(a: BrowsingPreferences, b: BrowsingPreferences) {
    const keys = Object.keys({ ...a, ...b }) as (keyof BrowsingPreferences)[];
    return keys.filter((key) => a[key] !== b[key]).length;
}

// Account choices follow the drive being viewed. Drive editors can also
// show the current inherited value without writing it into the draft.
export function BrowsingEditor({
    value,
    defaults,
    account,
    change,
}: {
    value: BrowsingPreferences;
    defaults?: BrowseDefaults;
    account?: BrowsingPreferences;
    change: (value: BrowsingPreferences) => void;
}) {
    function inherit(key: keyof BrowseDefaults) {
        if (account?.[key] !== undefined) return 'Use account default';
        return defaults ? 'Use server default' : 'Use drive default';
    }
    function patch(fields: BrowsingPreferences) {
        change({ ...value, ...fields });
    }
    function choice(
        key: 'Desc' | 'HideRaw' | 'ShowHidden' | 'ShowDescriptions' | 'Grid',
        yes: string,
        no: string,
    ) {
        const base = defaults?.[key];
        return (
            <label>
                {key === 'HideRaw' ? 'Paired RAWs' : browseLabels[key]}
                <Select
                    value={String(value[key] ?? '')}
                    onChange={(e) =>
                        patch({ [key]: e.target.value === '' ? undefined : e.target.value === 'true' })
                    }
                >
                    <option value="">
                        {inherit(key)}
                        {base !== undefined && ' · ' + (base ? yes : no)}
                    </option>
                    <option value="false">{no}</option>
                    <option value="true">{yes}</option>
                </Select>
            </label>
        );
    }
    function reset(key: 'Columns' | 'Density') {
        return (
            value[key] !== undefined && (
                <Button
                    compact
                    tone="quiet"
                    aria-label={inherit(key) + ' for ' + browseLabels[key].toLowerCase()}
                    onClick={() => patch({ [key]: undefined })}
                >
                    {inherit(key)}
                </Button>
            )
        );
    }
    const filters = <FilterFields value={value} change={patch} inherit={inherit} defaults={defaults} />;
    const layout = (
        <>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <span>List columns</span>
                <ColumnFields
                    columns={value.Columns ?? defaults?.Columns ?? 7}
                    change={(Columns) => patch({ Columns })}
                />
                {reset('Columns')}
            </div>
            <Slider
                label="Thumbnail size"
                unit="%"
                min={75}
                max={200}
                value={value.Density ?? defaults?.Density ?? 100}
                onChange={(Density) => patch({ Density })}
            />
            {reset('Density')}
        </>
    );
    return (
        <>
            <h2>File browsing defaults</h2>
            <small>
                {defaults
                    ? 'Choose only the settings you want to override. The rest follow changes to the inherited defaults.'
                    : 'These choices follow your account across devices. Saved folder views and your Private files overrides take priority.'}
            </small>
            <div className="field-pair">
                <label>
                    {browseLabels.Sort}
                    <Select
                        value={value.Sort ?? ''}
                        onChange={(e) => patch({ Sort: e.target.value || undefined })}
                    >
                        <option value="">
                            {inherit('Sort')}
                            {defaults && ' · ' + sortFields[defaults.Sort as keyof typeof sortFields]}
                        </option>
                        {Object.entries(sortFields).map(([key, label]) => (
                            <option key={key} value={key}>
                                {label}
                            </option>
                        ))}
                    </Select>
                </label>
                {choice('Desc', 'Descending', 'Ascending')}
            </div>
            <div className="field-pair">
                {choice('Grid', 'Grid', 'List')}
                {choice('HideRaw', 'Hide', 'Show')}
            </div>
            <div className="field-pair">
                {choice('ShowHidden', 'Show', 'Hide')}
                {choice('ShowDescriptions', 'Show', 'Hide')}
            </div>
            {defaults ? (
                <>
                    <details>
                        <summary>Folder filters</summary>
                        <div className="stack mt-3">{filters}</div>
                    </details>
                    <details>
                        <summary>List and grid</summary>
                        <div className="stack mt-3">{layout}</div>
                    </details>
                </>
            ) : (
                <>
                    <small>
                        Drive restrictions always apply. You can toggle hidden files and descriptions for this
                        browser in View and sort.
                    </small>
                    <h2>Folder filters</h2>
                    {filters}
                    <h2>List and grid</h2>
                    {layout}
                </>
            )}
            <Button
                tone="secondary"
                compact
                disabled={!browsingChanges(value, {})}
                onClick={() => change({})}
            >
                {defaults ? 'Reset browsing overrides' : 'Reset account defaults'}
            </Button>
        </>
    );
}
