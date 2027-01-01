import { FieldReveal } from './Reveal';
import type { SidebarHint } from './SidebarTooltip';
import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { Progress, Button, ProgressRing, Select } from './controls';
import { pollResource, params, bytes, type Volume } from './api';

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
    total: number;
    limit: number;
    available?: number;
    volume?: string;
};

export function useStorageUsage(version: number, limit: number, active: boolean, volume?: Volume) {
    const shared = !limit && volume && !volume.Personal && volume.Rights & 1 ? volume.ID : '';
    const [result, set] = useState<{ shared: string; usage: Usage | null }>();
    useEffect(() => {
        if (!active) return;
        const receive = (usage: Usage | null) => set({ shared, usage });
        return pollResource<Usage>(
            '/usage' + (shared ? params({ volume: shared }) : ''),
            60000,
            receive,
            () => receive(null),
        );
    }, [version, limit, active, shared]);
    return result?.shared === shared ? result.usage : undefined;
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
    const drive = usage?.volume && usage.volume === volume?.ID && !volume.Personal ? volume.Name : '';
    const title = drive ? 'Storage · ' + drive : 'Storage';
    const diskName = drive || 'Private files disk';
    const total = usage?.total ?? 0;
    let used: number | undefined;
    let disk = '';
    if (usage?.limit === 0) {
        if (usage.available !== undefined && total > 0) {
            // Disk availability already reflects written chunks and other users' files.
            used = total - usage.available;
            disk = bytes(usage.available, 2) + ' free of ' + bytes(total, 2);
        } else {
            disk = 'Disk space unavailable';
        }
    } else if (usage) {
        used = Math.min(usage.used + usage.reserved, total);
    }
    const percent = used === undefined ? 0 : (used / total) * 100;
    const level =
        percent >= 100 ? 'full' : percent >= 90 ? 'critical' : percent >= 80 ? 'warning' : undefined;
    const account = usage
        ? bytes(usage.used, 2) +
          (usage.limit ? ' of ' + bytes(usage.limit, 2) + ' used' : ' used · No account limit')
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
    const details = [disk, account, reserved].filter(Boolean).join('\n');
    return (
        <div
            className="storage"
            data-level={level}
            {...(hint && {
                ...hint(
                    title,
                    [disk && !drive && diskName, details, quota, warning].filter(Boolean).join('\n'),
                ),
                tabIndex: 0,
                role: 'group',
                'aria-label': title,
                'aria-describedby': 'storage-info',
            })}
        >
            <div className="flex items-center">
                <HardDrive />
                {used !== undefined && <ProgressRing percent={percent} />}
                <span
                    className={drive ? 'truncate storage-drive' : 'truncate'}
                    title={drive && !hint ? title : undefined}
                >
                    {title}
                </span>
            </div>
            <div className="storage-info" id="storage-info">
                <div>
                    {used !== undefined && (
                        <Progress
                            aria-label="Storage used"
                            aria-valuetext={disk ? diskName + '\n' + details : details}
                            value={used}
                            max={total}
                        />
                    )}
                    {disk && (
                        <small className="disk-space" title={diskName}>
                            {disk}
                        </small>
                    )}
                    <small>{account}</small>
                    {quota && <small>{quota}</small>}
                    {reserved && <small>{reserved}</small>}
                    {warning && <small className="font-semibold">{warning}</small>}
                </div>
            </div>
        </div>
    );
}
