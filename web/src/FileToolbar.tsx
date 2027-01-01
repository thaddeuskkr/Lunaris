import { useTurn, useChangeMotion, arrive } from './motion';
import { useLayoutEffect, useState, type ReactNode, type DragEvent } from 'react';
import type { Volume } from './api';
import type { useFileMenu } from './FileMenu';
import {
    ArrowDownWideNarrow,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Ellipsis,
    HardDrive,
    Info,
    LayoutGrid,
    List,
    Lock,
    Plus,
    RefreshCw,
    Upload,
} from 'lucide-react';
import { Button, Icon, loadingButton, Segments } from './controls';

type LocationProps = {
    volume?: Volume;
    parts: string[];
    open: (path: string) => void;
    drop: (event: DragEvent, path: string) => void;
};

function Breadcrumbs({
    volume,
    parts,
    open,
    drop,
    searching,
    clipped,
}: LocationProps & { searching: boolean; clipped: boolean }) {
    const [showAll, expand] = useState(false);
    const collapsible = parts.length > 1 || (parts.length === 1 && (searching || clipped));
    const expanded = collapsible && showAll;
    const RootIcon = volume?.Personal ? Lock : HardDrive;
    return (
        <nav
            className={'crumbs' + (expanded ? ' expanded' : '')}
            data-search={searching || undefined}
            aria-label="Folder path"
        >
            {collapsible && (
                <button
                    className="trail-toggle"
                    aria-label="Full folder path"
                    aria-expanded={expanded}
                    onClick={() => expand(!expanded)}
                >
                    <Ellipsis />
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
    canUpload: boolean;
    checkingUpload: boolean;
    uploadDestination?: string;
    storageFull: boolean;
    sortDescription: string;
    selectionMenu: ReactNode;
    navigation?: ReactNode;
    back?: ReactNode;
    uploadFiles?: () => void;
    itemCount: string;
    mobile: boolean;
    searching: boolean;
    grid: boolean;
    view: (grid: boolean) => void;
    status?: ReactNode;
    refresh: () => void;
    trigger: ReturnType<typeof useFileMenu>['trigger'];
    triggerNew: ReturnType<typeof useFileMenu>['trigger'];
};

export function FileToolbar({
    parts,
    volume,
    open,
    drop,
    searching,
    grid,
    view,
    inspecting,
    toggleDetails,
    write,
    canUpload,
    checkingUpload,
    uploadDestination,
    storageFull,
    sortDescription,
    selectionMenu,
    navigation,
    back,
    uploadFiles,
    itemCount,
    mobile,
    status,
    refresh,
    trigger,
    triggerNew,
}: ToolbarProps) {
    const newAction = triggerNew('new');
    const arrow = useTurn(newAction['aria-expanded'] ? 180 : 0);
    const uploadLabel = uploadDestination ? 'Upload to ' + uploadDestination : 'Upload';
    // Preserve only the layout while checking a destination. Never reuse its predecessor's grant.
    const layout = canUpload ? (write || !uploadFiles ? 'both' : 'upload') : write ? 'disabled' : 'hidden';
    const [lastLayout, rememberLayout] = useState(layout);
    if (!checkingUpload && lastLayout !== layout) rememberLayout(layout);
    const creation = checkingUpload ? lastLayout : layout;
    const readOnly = !checkingUpload && !canUpload;
    const unavailable = creation === 'disabled';
    const path = parts.join('/');
    const heading = useChangeMotion<HTMLHeadingElement>(
        JSON.stringify([volume?.ID, path, searching]),
        arrive,
    );
    const [clipped, setClipped] = useState(false);
    // The heading already shows the only folder unless the name is truncated.
    useLayoutEffect(() => {
        const title = heading.current;
        if (!title || searching || parts.length !== 1) return;
        const measure = () =>
            setClipped(title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(title);
        return () => observer.disconnect();
    }, [path, searching]);
    const count = toggleDetails && mobile && !searching && (
        <span role="status" className="folder-count">
            {itemCount}
        </span>
    );
    return (
        <div className="titlebar">
            <div className="heading">
                {!path && back}
                {path && (
                    <Icon
                        label="Up a folder"
                        icon={ChevronLeft}
                        onClick={() => open(parts.slice(0, -1).join('/'))}
                    />
                )}
                <h1
                    ref={heading}
                    title={searching ? 'Search results' : path || volume?.Name}
                    key={path + ':' + searching}
                >
                    {searching ? 'Search results' : parts.at(-1) || volume?.Name || 'Files'}
                </h1>
                {navigation}
                {count && (!write || uploadFiles) ? (
                    <div className="folder-access">
                        {status}
                        {count}
                    </div>
                ) : (
                    <>
                        {!(mobile && searching) && status}
                        {count}
                    </>
                )}
            </div>

            {toggleDetails && (
                <div className="file-tools">
                    {path || searching ? (
                        <Breadcrumbs
                            key={path + ':' + searching}
                            {...{ parts, open, drop, volume, searching, clipped }}
                        />
                    ) : mobile ? null : (
                        <span className="root-count" role="status">
                            {itemCount}
                        </span>
                    )}
                    {mobile && searching && (
                        <div className="mobile-search-status">
                            <span role="status" className="folder-count">
                                {itemCount}
                            </span>
                            {status}
                        </div>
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
                        {selectionMenu}
                        <button
                            className="sort"
                            aria-label="View and sort"
                            aria-description={sortDescription}
                            title={sortDescription}
                            {...trigger('sort')}
                        >
                            <ArrowDownWideNarrow />
                            <span>View and sort</span>
                        </button>
                        <ViewSwitch grid={grid} view={view} />
                    </div>
                </div>
            )}
            {creation !== 'hidden' && (
                <div className="create-actions" data-targeted={!!uploadDestination || undefined}>
                    {storageFull && (
                        <small className="capacity-message">Storage full. Free up space to upload.</small>
                    )}
                    {creation !== 'upload' && (
                        <Button
                            tone="secondary"
                            {...loadingButton(checkingUpload, unavailable)}
                            title={uploadDestination ? 'New in ' + uploadDestination : 'New'}
                            aria-label="New"
                            {...newAction}
                        >
                            <Plus />
                            <span>New</span>
                            <ChevronDown ref={arrow} />
                        </Button>
                    )}
                    <Button
                        {...loadingButton(checkingUpload, storageFull || unavailable)}
                        title={
                            readOnly
                                ? uploadDestination + ' is read-only'
                                : storageFull
                                  ? 'Storage full. Free up space before uploading.'
                                  : uploadLabel
                        }
                        aria-label={uploadLabel}
                        aria-description={readOnly ? 'This folder is read-only.' : undefined}
                        {...(uploadFiles ? { onClick: uploadFiles } : trigger('upload'))}
                    >
                        <Upload />
                        <span className="truncate">
                            {uploadDestination ? 'Upload to ' + uploadDestination.split('/').pop() : 'Upload'}
                        </span>
                    </Button>
                </div>
            )}
        </div>
    );
}

export function ViewSwitch({ grid, view }: Pick<ToolbarProps, 'grid' | 'view'>) {
    return (
        <Segments
            label="File view"
            choices={[
                { value: 'list', label: 'List view', icon: List },
                { value: 'grid', label: 'Grid view', icon: LayoutGrid },
            ]}
            value={grid ? 'grid' : 'list'}
            onChange={(mode) => {
                view(mode === 'grid');
            }}
        />
    );
}
