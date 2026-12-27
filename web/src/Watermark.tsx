import { useEffect, useState } from 'react';
import { api, message, params, type Watermark } from './api';
import { Select, Slider } from './controls';

const choices = [
    ['camera', 'Camera'],
    ['lens', 'Lens'],
    ['exposure', 'Exposure settings'],
    ['date', 'Date taken'],
] as const;
const endpoint = '/preferences/watermark';

export function WatermarkFields({ value, change }: { value: Watermark; change: (next: Watermark) => void }) {
    const example = [
        value.credit.trim(),
        value.camera && 'Nikon Z 6',
        value.lens && 'NIKKOR Z 50mm f/1.8 S',
        value.exposure && '50 mm f/2 1/250 s ISO 100',
        value.date && '2026-05-18',
    ]
        .filter(Boolean)
        .join('\n');
    return (
        <>
            <label>
                Name or credit
                <input
                    value={value.credit}
                    maxLength={80}
                    placeholder="Your name or studio"
                    onChange={(e) => change({ ...value, credit: e.target.value })}
                />
            </label>
            <div className="mark-fields">
                {choices.map(([key, name]) => (
                    <label key={key}>
                        <input
                            type="checkbox"
                            checked={value[key]}
                            onChange={(e) => change({ ...value, [key]: e.target.checked })}
                        />
                        {name}
                    </label>
                ))}
            </div>
            <small>
                Guests see these details on the image. Missing fields are skipped. An empty watermark reads
                “Preview”.
            </small>
            <label>
                Position
                <Select
                    value={value.position}
                    onChange={(e) => change({ ...value, position: e.target.value })}
                >
                    <option value="bottom-right">Bottom right</option>
                    <option value="bottom-left">Bottom left</option>
                    <option value="center">Centre</option>
                    <option value="top-right">Top right</option>
                    <option value="top-left">Top left</option>
                </Select>
            </label>
            <Slider
                label="Opacity"
                unit="%"
                min={35}
                max={100}
                value={value.opacity}
                onChange={(opacity) => change({ ...value, opacity })}
            />
            <figure>
                <div className="mark-example" data-position={value.position}>
                    <span style={{ opacity: value.opacity / 100 }}>{example || 'Preview'}</span>
                </div>
                <figcaption>
                    <small>Watermark example · Sample camera data</small>
                </figcaption>
            </figure>
        </>
    );
}

export type MarkDraft = { watermark: Watermark; folderWatermark?: string };
export function LinkWatermark({
    folder,
    current,
    draft,
    change,
}: {
    folder?: string;
    current?: Watermark;
    draft?: MarkDraft;
    change: (data: MarkDraft) => void;
}) {
    const [defaults, set] = useState<{ watermark: Watermark; folder: boolean }>();
    const [error, fail] = useState('');
    useEffect(() => {
        const c = new AbortController();
        api<{ watermark: Watermark; folder: boolean }>(
            endpoint + (folder ? params({ folder }) : ''),
            undefined,
            'GET',
            c.signal,
        )
            .then(set)
            .catch((e) => {
                if (!c.signal.aborted) fail(message(e));
            });
        return () => c.abort();
    }, [folder]);
    const value = draft?.watermark ?? current ?? defaults?.watermark;
    return (
        <details className="mark-settings">
            <summary>
                Photo watermark
                {!current && !draft && defaults && (
                    <small> · {defaults.folder ? 'Folder default' : 'Account default'}</small>
                )}
            </summary>
            <div className="stack">
                <small>
                    Guests see resized, watermarked photos while downloads are off. Original files stay
                    unchanged.
                </small>
                {error && <small role="alert">Couldn’t load defaults. {error}</small>}
                {value ? (
                    <>
                        <WatermarkFields
                            value={value}
                            change={(watermark) => change({ ...draft, watermark })}
                        />
                        {folder && (
                            <label>
                                Use for
                                <Select
                                    value={draft?.folderWatermark ?? ''}
                                    onChange={async (e) => {
                                        const folderWatermark = e.target.value;
                                        if (folderWatermark === 'reset') {
                                            try {
                                                const result = await api<{ watermark: Watermark }>(endpoint);
                                                change({ watermark: result.watermark, folderWatermark });
                                            } catch (err) {
                                                fail(message(err));
                                            }
                                        } else change({ watermark: value, folderWatermark });
                                    }}
                                >
                                    <option value="">This link only</option>
                                    <option value="save">This link and future links to this folder</option>
                                    {defaults?.folder && (
                                        <option value="reset">Restore account default for this folder</option>
                                    )}
                                </Select>
                            </label>
                        )}
                    </>
                ) : (
                    !error && <small role="status">Loading watermark…</small>
                )}
            </div>
        </details>
    );
}
