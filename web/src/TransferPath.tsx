import { ChevronRight } from 'lucide-react';
import { FileLabel } from './FileLabel';

export function TransferPath({ volume, path, size }: { volume: string; path: string; size?: number }) {
    const cut = path.lastIndexOf('/');
    const name = path.slice(cut + 1);
    const location = cut < 0 ? volume : volume + ' / ' + path.slice(0, cut);
    return (
        <details className="transfer-path">
            <summary title={location + ' / ' + name}>
                <FileLabel item={{ Name: name, Dir: false }} compact />
                <small>
                    <bdi>{location}</bdi>
                </small>
                <ChevronRight aria-hidden="true" />
            </summary>
            {size !== undefined && (
                <small>
                    {size.toLocaleString()} {size === 1 ? 'byte' : 'bytes'}
                </small>
            )}
        </details>
    );
}
