import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

type Operation = 'upload' | 'download' | 'save' | 'job' | 'move storage';

function recovery(reason: string, operation: Operation) {
    if (operation === 'save')
        return 'Check free space and write access on this device. Retry to save from the beginning.';
    if (operation === 'move storage')
        return reason.includes('Review the location')
            ? ''
            : 'Review the storage location in Administration before starting a new move.';
    switch (reason) {
        case 'Storage limit exceeded':
            return 'Free up account storage or cancel unused uploads to release reserved space. Then retry.';
        case 'Volume quota exceeded':
            return 'Free up space on this drive or ask an administrator to raise its limit. Then retry.';
        case 'Drive file limit reached':
            return 'Choose another drive or ask an administrator to raise the file limit.';
        case 'Drive free-space reserve reached':
        case 'Insufficient space on the server data disk':
        case 'Server storage is full':
            return 'Ask an administrator to free up space on the server before retrying.';
        case 'Server storage is read-only':
        case 'Storage disconnected':
        case 'Personal storage unavailable':
            return 'Ask an administrator to reconnect the storage and check write access.';
        case 'Hourly upload limit reached':
            return 'Wait for earlier uploads to fall outside the hourly limit, then retry.';
        case 'Maximum upload size exceeded':
        case 'File below the minimum upload size':
        case 'File outside destination size limits':
            return 'Choose a drive that accepts this file size.';
        case 'Permission denied':
        case 'Folder permission denied':
        case 'Destination permission denied':
        case 'Drive access changed':
        case 'Folder contains restricted paths':
            if (operation === 'download') return 'Ask the drive owner for read access, then retry.';
            if (operation === 'upload')
                return 'Check write access to the destination folder before retrying.';
            return 'Ask the drive owner to check your access to all selected files and folders.';
        case 'Delete permission required':
        case 'Delete access required for replace or expiration':
            return 'Ask for Delete access or start a new upload without replacement or expiry.';
        case 'Not found':
            if (operation === 'download')
                return 'Check whether the file moved or was deleted, then select it again.';
            if (operation === 'upload')
                return 'Check the destination and Unfinished uploads. If the saved upload is gone, select the file again.';
            return 'Check whether a selected item or its destination moved or was deleted.';
        case 'Upload unavailable':
        case 'Unexpected chunk':
        case 'Staging file changed':
            return 'Check History for a completed copy before starting a new upload.';
        case 'Destination exists':
        case 'Name already in use':
        case 'Already exists':
        case 'Cannot replace a folder':
            return 'Rename the item or choose another destination and start again.';
        case 'Copy verification failed. Original kept.':
        case 'Copy incomplete. Original kept.':
        case 'Copy changed. Original kept.':
        case 'Item changed. Original kept.':
        case 'File changed. Original kept.':
            return 'Check both locations before starting a new job.';
        case 'File verification failed':
        case 'Server did not confirm chunk':
            return 'Check that the original file has not changed, then retry. The server checks which parts it still needs.';
        case 'Download range no longer available':
        case 'Invalid download response':
        case 'Download exceeded the expected size':
        case 'File changed before download':
            return 'Refresh the folder and download the current file again.';
        case 'Operation failed':
            return 'Check for partial changes before retrying. If this happens again, ask an administrator to check the server logs.';
        case 'Could not reach the server':
        case 'The server stopped responding.':
        case 'Incomplete download':
        case 'Connection lost':
            return 'Check your connection to the server, then retry.';
    }
    if (/^Chunk \d+ failed verification$/.test(reason))
        return 'Check that the original file has not changed, then retry the upload.';
    if (/^Request failed \(5\d\d\)$/.test(reason))
        return 'The server could not handle the request. Try again shortly.';
    if (reason.startsWith('Request failed ('))
        return 'Check your access and the selected files before trying again.';
    // Some server messages already include a specific recovery instruction.
    if (/\b(try again|retry|choose|review|select|reopen|resolve|check the destination)\b/i.test(reason))
        return '';
    if (operation === 'job') return 'Review the affected files before retrying this job.';
    return operation === 'download'
        ? 'Check that the source is still available, then retry.'
        : 'Check the original file and destination before retrying.';
}

export function TransferIssue({
    reason,
    operation,
    children,
}: {
    reason: string;
    operation?: Operation;
    children?: ReactNode;
}) {
    if (
        ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'].includes(reason)
    )
        reason = 'Could not reach the server';
    const help = operation && recovery(reason, operation);
    return (
        <div className="transfer-issue" role="alert">
            <CircleAlert aria-hidden="true" />
            <div>
                {children}
                <span>{reason}</span>
                {help && (
                    <>
                        {/[.!?]$/.test(reason) ? ' ' : '. '}
                        <span>{help}</span>
                    </>
                )}
            </div>
        </div>
    );
}
