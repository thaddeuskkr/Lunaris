import { useState, type ReactNode, type DragEvent } from 'react';
import type { Volume } from './api';
import type { useFileMenu } from './FileMenu';
import {
    ArrowDownWideNarrow,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    HardDrive,
    Info,
    LayoutGrid,
    List,
    Lock,
    Plus,
    RefreshCw,
    Upload,
} from 'lucide-react';
import { Button, Icon, Segments } from './controls';

type LocationProps = {
    volume?: Volume;
    parts: string[];
    open: (path: string) => void;
    drop: (event: DragEvent, path: string) => void;
};

function Breadcrumbs({ volume, parts, open, drop, searching }: LocationProps & { searching: boolean }) {
    const [expanded, expand] = useState(false);
    const RootIcon = volume?.Personal ? Lock : HardDrive;
    return (
        <nav
            className={'crumbs' + (expanded ? ' expanded' : '')}
            data-search={searching || undefined}
            aria-label="Folder path"
        >
            {parts.length > 0 && (
                <button
                    className="trail-toggle"
                    aria-label="Full folder path"
                    aria-expanded={expanded}
                    onClick={() => expand(!expanded)}
                >
                    …
                </button>
            )}
            {[volume?.Name, ...parts].map((name, i) => {
                const destination = parts.slice(0, i).join('/');
                return (
                    <button
                        key={destination}
                        title={name}
                        aria-current={i === parts.length ? 'location' : undefined}
                        onClick={() => open(destination)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => drop(e, destination)}
                    >
                        {i ? <ChevronRight /> : <RootIcon />}
                        <span className="truncate">{name}</span>
                    </button>
                );
            })}
        </nav>
    );
}

type ToolbarProps = LocationProps & {
    inspecting: boolean;
    toggleDetails?: () => void;
    write: boolean;
    storageFull: boolean;
    sortDescription: string;
    itemCount: string;
    q: string;
    grid: boolean;
    view: (grid: boolean) => void;
    status?: ReactNode;
    refresh: () => void;
    trigger: ReturnType<typeof useFileMenu>['trigger'];
};

export function FileToolbar({
    parts,
    volume,
    open,
    drop,
    q,
    grid,
    view,
    inspecting,
    toggleDetails,
    write,
    storageFull,
    sortDescription,
    itemCount,
    status,
    refresh,
    trigger,
}: ToolbarProps) {
    const path = parts.join('/');
    return (
        <div className="titlebar">
            <div className="heading">
                {path && (
                    <Icon
                        label="Up a folder"
                        icon={ChevronLeft}
                        onClick={() => open(parts.slice(0, -1).join('/'))}
                    />
                )}
                <h1 title={q ? 'Search results' : path || volume?.Name} key={path + ':' + q}>
                    {q ? 'Search results' : parts.at(-1) || volume?.Name || 'Files'}
                </h1>
                {status}
            </div>

            {toggleDetails && (
                <div className="file-tools">
                    {path || q ? (
                        <Breadcrumbs key={path} {...{ parts, open, drop, volume }} searching={!!q} />
                    ) : (
                        <span className="root-count" role="status">
                            {itemCount}
                        </span>
                    )}
                    <div className="view-actions">
                        {toggleDetails && (
                            <Icon
                                label="Toggle details"
                                icon={Info}
                                active={inspecting}
                                aria-pressed={inspecting}
                                onClick={toggleDetails}
                            />
                        )}
                        <Icon label="Refresh" icon={RefreshCw} onClick={refresh} />
                        <button
                            className="sort"
                            aria-label="Sort"
                            aria-description={sortDescription}
                            title={sortDescription}
                            {...trigger('sort')}
                        >
                            <ArrowDownWideNarrow />
                            <span>Sort</span>
                        </button>
                        <Segments
                            label="File view"
                            choices={[
                                { value: 'list', label: 'List view', icon: List },
                                { value: 'grid', label: 'Grid view', icon: LayoutGrid },
                            ]}
                            value={grid ? 'grid' : 'list'}
                            onChange={(mode) => {
                                view(mode === 'grid');
                                localStorage.view = mode;
                            }}
                        />
                    </div>
                </div>
            )}
            {write && (
                <div className="create-actions">
                    {storageFull && (
                        <small className="capacity-message">Storage full. Free up space to upload.</small>
                    )}
                    <Button tone="secondary" title="New" aria-label="New" {...trigger('new')}>
                        <Plus />
                        <span>New</span>
                        <ChevronDown />
                    </Button>
                    <Button
                        disabled={storageFull}
                        title={storageFull ? 'Storage full. Free up space before uploading.' : 'Upload'}
                        aria-label="Upload"
                        {...trigger('upload')}
                    >
                        <Upload />
                        <span>Upload</span>
                    </Button>
                </div>
            )}
        </div>
    );
}
