export const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const mod = apple ? '⌘ ' : 'Ctrl + ';
export const shortcuts: Record<string, string> = {
    Open: 'Enter',
    Play: 'Enter',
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
        'Go to folder': mod + (apple ? '⇧ L' : 'Shift + L'),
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
    Search: {
        'Clear search': 'Esc',
        'Focus first file result': '↓',
        'Search files or transfers': shortcuts.Search + ' or /',
    },
    'File markings': {
        'Pick / reject / unflag photos': 'P / X / U',
        'Red / yellow / green / blue / purple': '6 / 7 / 8 / 9 / 0',
        'Clear colour': '5',
    },
    Preview: { 'Previous or next file': '← / →', 'Close preview': 'Esc' },
    Playback: {
        'Play or pause': 'K',
        'Back or forward 10 seconds': 'J / L',
        'Mute or unmute': 'M',
        'Volume down or up': '− / +',
        'Previous or next track': apple ? '⇧ P / ⇧ N' : 'Shift + P / N',
        'Toggle shuffle': 'S',
        'Cycle repeat mode': 'R',
        'Show or hide queue': 'Q',
    },
    'Queue rows': {
        'Play track': 'Enter',
        'Pick up or drop track': 'Space',
        'Move up or down': '↑ / ↓',
        'Cancel move': 'Esc',
        'Remove from queue': 'Delete',
    },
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
