import type { SidebarHint } from './SidebarTooltip';
import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { ProgressRing, Select } from './controls';
import { api, bytes, type Volume } from './api';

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
        </div>
    );
}

type Usage = { reserved: number; used: number; total: number; limit: number };

export function useStorageUsage(version: number, limit: number, active: boolean) {
    const [usage, set] = useState<Usage | null>();
    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const { signal } = controller;
        let timer: number;
        let pending = false;
        async function load() {
            if (pending) return;
            clearTimeout(timer);
            pending = true;
            if (!document.hidden) {
                try {
                    const next = await api<Usage>('/usage', undefined, 'GET', signal);
                    if (!signal.aborted) set(next);
                } catch {
                    if (!signal.aborted) set(null);
                }
            }
            pending = false;
            if (!signal.aborted) timer = window.setTimeout(load, 60000);
        }
        load();
        document.addEventListener('visibilitychange', load);
        return () => {
            document.removeEventListener('visibilitychange', load);
            controller.abort();
            clearTimeout(timer);
        };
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
    const used = usage ? Math.min(usage.used + usage.reserved, usage.total) : 0;
    const percent = usage && usage.total > 0 ? (used / usage.total) * 100 : 0;
    const level =
        percent >= 100 ? 'full' : percent >= 90 ? 'critical' : percent >= 80 ? 'warning' : undefined;
    const label = usage
        ? bytes(usage.used, 2) +
          (usage.limit ? ' of ' + bytes(usage.limit, 2) + ' used' : ' used · No account limit')
        : usage === null
          ? 'Usage unavailable'
          : 'Checking storage…';
    const capacity = usage && !usage.limit ? 'Disk capacity · ' + bytes(usage.total, 2) : '';
    const quota = volume?.Quota ? volume.Name + ' limit · ' + bytes(volume.Quota, 2) : '';
    const reserved =
        usage && usage.reserved > 0 ? bytes(usage.reserved, 2) + ' reserved for full uploads' : '';
    const warning =
        usage && usage.limit > 0 && usage.used >= usage.limit
            ? usage.used > usage.limit
                ? 'Storage limit exceeded'
                : 'Storage full'
            : '';
    return (
        <div
            className="storage"
            data-level={level}
            {...(hint && {
                ...hint(title, [label, capacity, reserved, quota, warning].filter(Boolean).join('\n')),
                tabIndex: 0,
                role: 'group',
                'aria-label': title,
                'aria-describedby': 'storage-info',
            })}
        >
            <div className="flex gap-2 items-center">
                <HardDrive />
                {usage && usage.total > 0 && <ProgressRing percent={percent} />}
                <span>{title}</span>
            </div>
            <div className="storage-info" id="storage-info">
                <div>
                    {usage && (
                        <progress
                            aria-label="Storage used"
                            aria-valuetext={[label, capacity, reserved].filter(Boolean).join('\n')}
                            value={used}
                            max={usage.total}
                        />
                    )}
                    <small>{label}</small>
                    {capacity && <small>{capacity}</small>}
                    {quota && <small>{quota}</small>}
                    {reserved && <small>{reserved}</small>}
                    {warning && <small className="font-semibold">{warning}</small>}
                </div>
            </div>
        </div>
    );
}
