import { useMemo } from 'react';
import { LockKeyhole } from 'lucide-react';
import type { Item } from './api';

type Marker = { start: number; end: number };
export type NameHint = Marker & { second?: Marker };

function difference(a: string, b: string) {
    let offset = 0;
    for (const ch of a) {
        if (!b.startsWith(ch, offset)) break;
        offset += ch.length;
    }
    return offset;
}

function marker(name: string, offset: number): Marker {
    let limit = name.length;
    for (const word of name.matchAll(/[\p{L}\p{N}]+/gu)) {
        if (word.index > offset) break;
        const end = word.index + word[0].length;
        if (end < offset) continue;
        if (word[0].length <= 10) return { start: word.index, end };
        limit = end;
        break;
    }
    // Long uninterrupted IDs need a few characters around the difference.
    const before = Array.from(name.slice(0, offset)).slice(-3).join('');
    const after = Array.from(name.slice(offset, limit)).slice(0, 3).join('');
    return { start: offset - before.length, end: offset + after.length };
}

const groupKey = (name: string) => name.slice(0, 8) + name.slice(-8);

function nameGroups(names: string[]) {
    const groups = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const name of names) {
        if (name.length <= 24 || seen.has(name)) continue;
        seen.add(name);
        const key = groupKey(name);
        const group = groups.get(key);
        if (group) group.push(name);
        else groups.set(key, [name]);
    }
    for (const [key, group] of groups) {
        if (group.length < 2) groups.delete(key);
        else group.sort();
    }
    return groups;
}

// Keep the first difference across the group and the closest neighbour's
// distinguishing word (for example, both the revision and approval status).
function makeHint(name: string, first: number, closest: number) {
    const a = marker(name, first);
    const b = closest > first ? marker(name, closest) : a;
    if (a.end <= b.start) return { ...a, second: b };
    if (name.length - b.end > 6) return b;
}

export function nameHints(names: string[]) {
    const hints = new Map<string, NameHint>();
    for (const group of nameGroups(names).values()) {
        const first = difference(group[0], group[group.length - 1]);
        let previous = first;
        for (const [i, name] of group.entries()) {
            const next = i + 1 < group.length ? difference(name, group[i + 1]) : first;
            const hint = makeHint(name, first, Math.max(previous, next));
            if (hint) hints.set(name, hint);
            previous = next;
        }
    }
    return hints;
}

// A windowed listing only needs markers for mounted names. Retain sorted
// string references so a version on another page still disambiguates its peers.
export function useListingHints(items: Item[]) {
    return useMemo(() => {
        const names = items.map((item) => item.Name);
        if (names.length <= 500) return nameHints(names);
        const groups = nameGroups(names);
        return {
            get(name: string) {
                if (name.length <= 24 || !groups.size) return;
                const group = groups.get(groupKey(name));
                if (!group) return;
                let lo = 0,
                    hi = group.length;
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1;
                    if (group[mid] < name) lo = mid + 1;
                    else hi = mid;
                }
                if (group[lo] !== name) return;
                const first = difference(group[0], group[group.length - 1]);
                const previous = lo ? difference(group[lo - 1], name) : first;
                const next = lo + 1 < group.length ? difference(name, group[lo + 1]) : first;
                return makeHint(name, first, Math.max(previous, next));
            },
        };
    }, [items]);
}

export function FileLabel({
    item: { Name, Dir, WebDAVLocked },
    compact = false,
    hint,
}: {
    item: Pick<Item, 'Name' | 'Dir' | 'WebDAVLocked'>;
    compact?: boolean;
    hint?: NameHint;
}) {
    const dot = Dir ? -1 : Name.lastIndexOf('.');
    const stem = dot > 0 ? Name.slice(0, dot) : Name;
    const version = hint
        ? null
        : stem.match(/(?:^|[\s_.-])((?:v|ver|version|rev|revision)[ ._-]?\d+(?:\.\d+)*)(?=[\s_.-].{5,}$)/iu);
    const keep =
        hint ??
        (version && {
            start: version.index! + version[0].length - version[1].length,
            end: version.index! + version[0].length,
        });
    const sequence = !keep && !Dir && stem.match(/\d{3,8}$/);
    let split = keep?.end ?? stem.length;
    if (sequence) split -= sequence[0].length;
    else if (!keep && stem.length > 12) {
        // Prefer a whole trailing phrase, shorter in tiles and beside the Size column.
        const end = stem.slice(compact ? -12 : -18);
        const tail =
            end.match(/[\s_.-]([\p{L}\p{N}].{3,}|\p{S}\S*)$/u)?.[1] ??
            Array.from(stem)
                .slice(compact ? -5 : -8)
                .join('');
        split -= tail.length;
    }
    return (
        <span className="file-label">
            {keep ? (
                <span className="version-label">
                    <span>{Name.slice(0, keep.start)}</span>
                    <bdi>{Name.slice(keep.start, split)}</bdi>
                </span>
            ) : (
                <span>{Name.slice(0, split)}</span>
            )}
            {hint?.second ? (
                <span className="version-label">
                    <span>{Name.slice(split, hint.second.start)}</span>
                    <bdi>{Name.slice(hint.second.start, hint.second.end)}</bdi>
                    <span className="version-tail">
                        <bdi>{Name.slice(hint.second.end)}</bdi>
                    </span>
                </span>
            ) : (
                split < Name.length && (
                    <span>
                        <bdi>{Name.slice(split)}</bdi>
                    </span>
                )
            )}
            {WebDAVLocked && (
                <LockKeyhole
                    className="ml-1 size-3.5 shrink-0 self-center muted"
                    role="img"
                    aria-label="Locked by WebDAV"
                />
            )}
        </span>
    );
}
