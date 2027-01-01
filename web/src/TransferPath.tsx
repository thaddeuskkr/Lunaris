import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { FileLabel } from './FileLabel';

export function TransferPath({
    volume,
    path,
    size,
    children,
}: {
    volume: string;
    path: string;
    size?: number;
    children?: ReactNode;
}) {
    const cut = path.lastIndexOf('/');
    const name = path.slice(cut + 1);
    const location = cut < 0 ? volume : volume + ' / ' + path.slice(0, cut);
    const title = location + ' / ' + name;
    const label = (
        <>
            <FileLabel item={{ Name: name, Dir: false }} compact />
            <small className="transfer-location">
                <bdi>{location}</bdi>
            </small>
            {children}
        </>
    );
    if (size === undefined)
        return (
            <div className="transfer-path" title={title}>
                {label}
            </div>
        );
    return (
        <details className="transfer-path">
            <summary title={title}>
                {label}
                <ChevronRight aria-hidden="true" />
            </summary>
            <small>
                {size.toLocaleString()} {size === 1 ? 'byte' : 'bytes'}
            </small>
        </details>
    );
}
