import { FieldReveal } from './Reveal';
import type { SidebarHint } from './SidebarTooltip';
import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { Progress, Button, ProgressRing, Select } from './controls';
import { pollResource, bytes, type Volume } from './api';

const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function storageDraft(bytes: number | null) {
    const unit = bytes ? units.reduce((best, _, i) => (bytes % 1024 ** i === 0 ? i : best), 0) : 3;
    return {
        mode: bytes === null ? 'inherit' : bytes === 0 ? 'unlimited' : 'custom',
        unit,
        amount: bytes ? String(bytes / 1024 ** unit) : '',
    };
}

type LimitDraft = ReturnType<typeof storageDraft>;

export function storageBytes({ mode, unit, amount }: LimitDraft) {
    if (mode === 'inherit') return null;
    if (mode === 'unlimited') return 0;
    const bytes = Number(amount) * 1024 ** unit;
    return bytes >= 1 && Number.isSafeInteger(Math.round(bytes)) && (unit !== 0 || Number.isInteger(bytes))
        ? Math.round(bytes)
        : NaN;
}

type LimitProps = {
    value: LimitDraft;
    inherit?: string;
    label?: string;
    change: (value: LimitDraft) => void;
};

export function StorageLimit({ value, inherit, label, change }: LimitProps) {
    const { mode, unit, amount } = value;
    const factor = 1024 ** unit;
    return (
        <div>
            <label>
                {label ?? (inherit ? 'Storage limit' : 'Default storage limit')}
                <Select value={mode} onChange={(e) => change({ ...value, mode: e.target.value })}>
                    {inherit && <option value="inherit">{inherit}</option>}
                    <option value="unlimited">Unlimited</option>
                    <option value="custom">Custom limit</option>
                </Select>
            </label>
            <FieldReveal>
                {mode === 'custom' && (
                    <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2 mt-2">
                        <input
                            aria-label="Storage amount"
                            required
                            type="number"
                            step={unit === 0 ? 1 : 'any'}
                            min={1 / factor}
                            max={Number.MAX_SAFE_INTEGER / factor}
                            placeholder="Amount"
                            value={amount}
                            onChange={(e) => change({ ...value, amount: e.target.value })}
                        />
                        <Select
                            aria-label="Storage unit"
                            value={unit}
                            onChange={(e) => change({ ...value, unit: +e.target.value })}
                        >
                            {units.map((name, i) => (
                                <option key={name} value={i}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    </div>
                )}
            </FieldReveal>
        </div>
    );
}

export function PrivateLocation({
    value,
    change,
    paths,
    fallback,
    mode,
    boundary,
}: {
    value: string;
    change: (path: string) => void;
    paths: string[];
    fallback?: string;
    mode: 'setup' | 'default' | 'user';
    boundary?: string;
}) {
    const account = mode === 'user';
    return (
        <div className="private-location">
            <label>
                {account ? 'Private storage location' : 'Default private storage location'}
                <input
                    name="personalBase"
                    value={value}
                    onChange={(e) => change(e.target.value)}
                    placeholder={account ? 'Use default' : fallback || '/srv/private'}
                    required={mode === 'default'}
                    spellCheck={false}
                    autoComplete="off"
                    list="private-paths"
                    aria-describedby="private-hint"
                />
            </label>
            <datalist id="private-paths">
                {[...new Set(paths.filter(Boolean))].map((path) => (
                    <option key={path} value={path} />
                ))}
            </datalist>
            {account && value && (
                <Button tone="quiet" onClick={() => change('')}>
                    Use default
                </Button>
            )}
            <small id="private-hint">
                {account ? (
                    <>
                        {value ? 'This location overrides the default.' : 'Uses the default location.'}
                        {fallback && (
                            <span className="block">
                                Default · <b>{fallback}</b>
                            </span>
                        )}
                    </>
                ) : mode === 'setup' ? (
                    <>
                        Leave blank to {fallback ? 'use the first volume' : 'keep the existing location'}.
                        Lunaris creates a folder per account under <code>.lunaris-homes</code>.
                    </>
                ) : (
                    <>Moves all private drives using the default. Set exceptions under Users.</>
                )}
                {boundary && !account && (
                    <span className="block">
                        Storage boundary · <b>{boundary}</b>
                    </span>
                )}
            </small>
        </div>
    );
}

type Usage = {
    reserved: number;
    used: number;
    privateUsed: number;
    total: number;
    limit: number;
    available?: number;
};

export function useStorageUsage(version: number, limit: number, active: boolean) {
    const [usage, set] = useState<Usage | null>();
    useEffect(() => {
        if (!active) return;
        return pollResource<Usage>('/usage', 60000, set, () => set(null));
    }, [version, limit, active]);
    return usage;
}

export function StorageUsage({
    usage,
    hint,
    volume,
}: {
    volume?: Volume;
    usage: Usage | null | undefined;
    hint?: SidebarHint;
}) {
    const title = 'Storage';
    const total = usage?.total ?? 0;
    let used: number | undefined;
    let space = '';
    if (usage?.limit === 0) {
        if (usage.available !== undefined && total > 0) {
            // Disk availability already reflects written chunks and other users' files.
            used = total - usage.available;
            space = bytes(usage.available, 2) + ' free of ' + bytes(total, 2);
        } else {
            space = 'Disk space unavailable';
        }
    } else if (usage) {
        // Shared files and reservations still consume account quota.
        used = Math.min(usage.used + usage.reserved, total);
        space = bytes(total - used, 2) + ' left of ' + bytes(total, 2);
    }
    const percent = used === undefined ? 0 : (used / total) * 100;
    const level =
        percent >= 100 ? 'full' : percent >= 90 ? 'critical' : percent >= 80 ? 'warning' : undefined;
    const privateUsage = usage
        ? bytes(usage.privateUsed, 2) + (usage.limit ? ' used in Private files' : ' used · No account limit')
        : usage === null
          ? 'Usage unavailable'
          : 'Checking storage…';
    const quota = volume?.Quota && !volume.Personal ? volume.Name + ' limit · ' + bytes(volume.Quota, 2) : '';
    const reserved =
        usage && usage.reserved > 0 ? bytes(usage.reserved, 2) + ' reserved for full uploads' : '';
    const warning =
        usage && usage.limit > 0 && usage.used >= usage.limit
            ? usage.used > usage.limit
                ? 'Storage limit exceeded'
                : 'Storage full'
            : '';
    const source = usage?.limit ? 'Account quota' : 'Private files disk';
    const details = [space && source, space, privateUsage, reserved].filter(Boolean).join('\n');
    return (
        <div
            className="storage"
            data-level={level}
            {...(hint && {
                ...hint(title, [details, quota, warning].filter(Boolean).join('\n')),
                tabIndex: 0,
                role: 'group',
                'aria-label': title,
                'aria-describedby': 'storage-info',
            })}
        >
            <div className="flex items-center">
                <HardDrive />
                {used !== undefined && <ProgressRing percent={percent} />}
                <span>{title}</span>
            </div>
            <div className="storage-info" id="storage-info">
                <div>
                    {used !== undefined && (
                        <Progress
                            aria-label="Storage used"
                            aria-valuetext={details}
                            value={used}
                            max={total}
                        />
                    )}
                    {space && (
                        <small className="disk-space" title={source}>
                            {space}
                        </small>
                    )}
                    <small>{privateUsage}</small>
                    {quota && <small>{quota}</small>}
                    {reserved && <small>{reserved}</small>}
                    {warning && <small className="font-semibold">{warning}</small>}
                </div>
            </div>
        </div>
    );
}
