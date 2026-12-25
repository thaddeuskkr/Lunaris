export const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const mod = apple ? '⌘ ' : 'Ctrl + ';
export const shortcuts: Record<string, string> = {
    Open: 'Enter',
    Rename: 'F2',
    Delete: apple ? '⌘ ⌫' : 'Delete',
    'New folder': mod + (apple ? '⇧ N' : 'Shift + N'),
    Copy: mod + 'C',
    Cut: mod + 'X',
    'Paste here': mod + 'V',
    Search: mod + 'K',
};
const groups = {
    Navigation: {
        'Move between items': 'Arrow keys',
        'First or last item': 'Home / End',
        Open: shortcuts.Open,
        'Go up a folder': apple ? '⌫' : 'Backspace',
    },
    Selection: {
        'Toggle focused item': 'Space',
        'Select all loaded items': mod + 'A',
        'Select a range': 'Shift + click',
        'Clear selection': 'Esc',
    },
    'File management': {
        'New folder': shortcuts['New folder'],
        Rename: 'F2',
        'Review deletion': shortcuts.Delete,
        'Save name': 'Enter',
        'Cancel editing or deletion': 'Esc',
    },
    Clipboard: { Copy: shortcuts.Copy, Cut: shortcuts.Cut, Paste: shortcuts['Paste here'] },
    Search: { 'Clear search': 'Esc', 'Search files or transfers': shortcuts.Search + ' or /' },
    Preview: { 'Previous or next file': '← / →', 'Back to files': 'Esc' },
};

export function Shortcuts() {
    return (
        <div className="shortcuts">
            {Object.entries(groups).map(([group, commands]) => (
                <section key={group}>
                    <h2>{group}</h2>
                    {Object.entries(commands).map(([action, keys]) => (
                        <div key={action} className="between">
                            {action}
                            <kbd>{keys}</kbd>
                        </div>
                    ))}
                </section>
            ))}
        </div>
    );
}
