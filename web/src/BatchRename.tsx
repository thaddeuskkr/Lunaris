import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Pencil } from 'lucide-react';
import { api, request, ApiError, message } from './api';
import { Button, Select } from './controls';
import './BatchRename.css';

const presets = [
    ['Numbered names', '{name} {n}{ext}'],
    ['Find and replace', '{name}{ext}'],
    ['Date modified', '{date} {name}{ext}'],
    ['Date taken', '{taken} {n}{ext}'],
    ['Artist and title', '{artist} - {title}{ext}'],
    ['Image dimensions', '{name} {width}x{height}{ext}'],
    ['Folder sequence', '{folder} {n}{ext}'],
];

const defaults = {
    template: presets[0][1],
    start: '1',
    digits: '2',
    find: '',
    replace: '',
    regex: false,
};
type Pattern = typeof defaults;
type Preset = { name: string; value: Pattern };
function readPresets(key: string): Preset[] {
    try {
        const list = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(list)
            ? list
                  .filter(
                      (v) =>
                          typeof v?.name === 'string' &&
                          Object.entries(defaults).every(
                              ([key, val]) => typeof v?.value?.[key] === typeof val,
                          ),
                  )
                  .map((v) => ({
                      name: v.name,
                      value: Object.fromEntries(Object.keys(defaults).map((k) => [k, v.value[k]])) as Pattern,
                  }))
            : [];
    } catch {
        return [];
    }
}

type Preview = {
    accessWarning: boolean;
    proof: string;
    changes: number;
    issues: number;
    rows: { before: string; after: string; error?: string }[];
};

export function BatchRename({
    user,
    volume,
    paths,
    close,
    changed,
}: {
    user: string;
    volume: string;
    paths: string[];
    close: () => void;
    changed: (count: number, undo?: string | null) => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const [settings, edit] = useState(defaults);
    const key = 'rename-presets:' + user;
    const [saved, setSaved] = useState(() => readPresets(key));
    const [saving, showSave] = useState(false);
    const [label, name] = useState('');
    const [saveError, warn] = useState('');
    const match = saved.findIndex((entry) =>
        Object.keys(defaults).every((k) => entry.value[k as keyof Pattern] === settings[k as keyof Pattern]),
    );
    const preset =
        match >= 0
            ? 'saved-' + match
            : presets.some(([, template]) => settings.template === template)
              ? settings.template
              : '';
    function persist(next: Preset[]) {
        try {
            localStorage.setItem(key, JSON.stringify(next));
            setSaved(next);
            name('');
            showSave(false);
            warn('');
        } catch {
            warn('Couldn’t save presets in this browser.');
        }
    }
    function storePreset() {
        const title = label.trim();
        if (!title) return;
        if (saved.some((v) => v.name === title)) return warn('Choose a different preset name.');
        persist([...saved, { name: title, value: settings }]);
    }
    const [result, show] = useState<Preview>();
    const [count, limit] = useState(100);
    const [busy, save] = useState(false);
    const [error, fail] = useState('');
    const numbered = settings.template.includes('{n}');
    const replace = settings.template.includes('{name}');
    const body = {
        ...settings,
        volume,
        paths,
        start: numbered ? Number(settings.start) : 1,
        digits: numbered ? Number(settings.digits) : 1,
        find: replace ? settings.find : '',
    };
    function change(next: Partial<typeof settings>) {
        edit({ ...settings, ...next });
        fail('');
        show(undefined);
        limit(100);
    }
    useLayoutEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    useEffect(() => {
        if (!settings.template.trim() || (numbered && (!settings.start || !settings.digits))) return;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const plan = await api<Preview>('/rename', body, 'POST', controller.signal);
                if (!controller.signal.aborted) show(plan);
            } catch (e) {
                if (!controller.signal.aborted) fail(message(e));
            }
        }, 230);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [settings, volume, paths]);
    async function apply() {
        if (!result || busy || !result.changes || result.issues) return;
        save(true);
        try {
            const response = await request('/rename', { ...body, apply: result.proof });
            changed(result.changes, response.headers.get('X-Lunaris-Undo'));
            close();
        } catch (e) {
            const i = e instanceof ApiError ? e.failedIndex : undefined;
            changed(0);
            fail(
                i === undefined
                    ? message(e)
                    : 'Stopped at ' + paths[i] + '. Earlier changes were kept. ' + message(e),
            );
            show(undefined);
            save(false);
        }
    }
    return createPortal(
        <dialog
            ref={ref}
            className="confirmation batch-rename"
            aria-labelledby="rename-title"
            aria-busy={busy}
            onCancel={(e) => {
                e.preventDefault();
                if (!busy) close();
            }}
            onClick={(e) => {
                if (!busy && e.target === e.currentTarget) close();
            }}
        >
            <div>
                <div className="confirmation-title">
                    <Pencil />
                    <h2 id="rename-title">Batch rename</h2>
                </div>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        apply();
                    }}
                >
                    <fieldset disabled={busy}>
                        <div className="rename-template">
                            <label>
                                Preset
                                <Select
                                    value={preset}
                                    onChange={(e) => {
                                        const value = e.target.value;
                                        const selected = value.startsWith('saved-')
                                            ? saved[Number(value.slice(6))].value
                                            : { ...defaults, template: value };
                                        change(selected);
                                        showSave(false);
                                        warn('');
                                    }}
                                >
                                    {saved.length > 0 && (
                                        <optgroup label="Saved in this browser">
                                            {saved.map((entry, i) => (
                                                <option value={'saved-' + i} key={entry.name}>
                                                    {entry.name}
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                    {presets.map(([name, value]) => (
                                        <option key={value} value={value}>
                                            {name}
                                        </option>
                                    ))}
                                    <option value="" disabled>
                                        Custom
                                    </option>
                                </Select>
                            </label>
                            <label>
                                Name pattern
                                <input
                                    value={settings.template}
                                    required
                                    maxLength={255}
                                    onChange={(e) => change({ template: e.target.value })}
                                />
                            </label>
                        </div>
                        <div className="rename-help">
                            <details className="rename-tokens">
                                <summary>Pattern fields</summary>
                                <p>
                                    <code>{'{name}'}</code> uses the name after replacement.{' '}
                                    <code>{'{ext}'}</code> keeps the extension, including its dot.{' '}
                                    <code>{'{n}'}</code> numbers items in selection order.
                                </p>
                                <p>
                                    <code>{'{folder}'}</code> uses the parent folder. <code>{'{date}'}</code>{' '}
                                    uses the modified date in UTC.
                                </p>
                                <p>
                                    From the media index ·{' '}
                                    <code>
                                        {'{taken} {artist} {album} {title} {camera} {width} {height}'}
                                    </code>
                                </p>
                            </details>
                            {match >= 0 ? (
                                <Button
                                    compact
                                    tone="quiet"
                                    onClick={() => persist(saved.filter((_, i) => i !== match))}
                                >
                                    Remove preset
                                </Button>
                            ) : (
                                <Button
                                    tone="quiet"
                                    compact
                                    onClick={() => {
                                        showSave(!saving);
                                        warn('');
                                    }}
                                >
                                    {saving ? 'Cancel save' : 'Save preset'}
                                </Button>
                            )}
                        </div>
                        {saving && match < 0 && (
                            <div className="rename-save">
                                <label>
                                    Preset name
                                    <input
                                        maxLength={64}
                                        value={label}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                storePreset();
                                            }
                                        }}
                                        onChange={(e) => {
                                            name(e.target.value);
                                            warn('');
                                        }}
                                    />
                                </label>
                                <Button tone="secondary" disabled={!label.trim()} onClick={storePreset}>
                                    Save in this browser
                                </Button>
                            </div>
                        )}
                        {saveError && <small role="alert">{saveError}</small>}
                        {numbered && (
                            <div className="rename-pair">
                                <label>
                                    Start at
                                    <input
                                        type="number"
                                        min={0}
                                        max={999999999}
                                        required
                                        value={settings.start}
                                        onChange={(e) => change({ start: e.target.value })}
                                    />
                                </label>
                                <label>
                                    Minimum digits
                                    <input
                                        type="number"
                                        min={1}
                                        max={9}
                                        required
                                        value={settings.digits}
                                        onChange={(e) => change({ digits: e.target.value })}
                                    />
                                </label>
                            </div>
                        )}
                        {replace && (
                            <>
                                <div className="rename-pair">
                                    <label>
                                        Find
                                        <input
                                            value={settings.find}
                                            maxLength={255}
                                            placeholder="Text"
                                            onChange={(e) => change({ find: e.target.value })}
                                        />
                                    </label>
                                    <label>
                                        Replace with
                                        <input
                                            value={settings.replace}
                                            maxLength={255}
                                            onChange={(e) => change({ replace: e.target.value })}
                                        />
                                    </label>
                                </div>
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={settings.regex}
                                        onChange={(e) => change({ regex: e.target.checked })}
                                    />
                                    Regular expression
                                </label>
                                {settings.regex && (
                                    <small>
                                        Use $1, $2 and so on for captured groups. The extension is excluded.
                                    </small>
                                )}
                            </>
                        )}
                    </fieldset>
                    <div className="rename-status" role="status">
                        <strong>Preview</strong>
                        <span>
                            {result
                                ? result.changes + ' of ' + paths.length + ' will change'
                                : !error && 'Waiting for preview…'}
                        </span>
                    </div>
                    {result?.accessWarning && (
                        <p className="review-warning" role="note">
                            These names change which access rules apply. People may gain or lose access.
                        </p>
                    )}
                    {result && !!result.issues && (
                        <p role="alert">
                            Resolve {result.issues} {result.issues === 1 ? 'issue' : 'issues'} before
                            renaming.
                        </p>
                    )}
                    {error && <p role="alert">{error}</p>}
                    {result && (
                        <div
                            className="rename-results"
                            role="region"
                            aria-label="Rename preview"
                            tabIndex={0}
                        >
                            {result.rows.slice(0, count).map((row) => (
                                <div key={row.before}>
                                    <bdi>{row.before}</bdi>
                                    <ArrowRight aria-hidden="true" />
                                    <bdi
                                        className={
                                            row.error
                                                ? 'rename-error'
                                                : row.before === row.after
                                                  ? 'muted'
                                                  : ''
                                        }
                                    >
                                        {row.error || (row.before === row.after ? 'Unchanged' : row.after)}
                                    </bdi>
                                </div>
                            ))}
                            {count < result.rows.length && (
                                <Button tone="quiet" compact onClick={() => limit(count + 100)}>
                                    Show more
                                </Button>
                            )}
                        </div>
                    )}
                    <div className="confirmation-actions">
                        <Button tone="secondary" disabled={busy} onClick={close}>
                            Cancel
                        </Button>
                        <Button type="submit" disabled={busy || !result?.changes || !!result.issues}>
                            {busy ? 'Renaming…' : 'Rename items'}
                        </Button>
                    </div>
                </form>
            </div>
        </dialog>,
        document.body,
    );
}
