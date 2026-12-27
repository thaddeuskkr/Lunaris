let audio: AudioContext | undefined;
function chime() {
    if (!window.AudioContext) return;
    audio ??= new AudioContext();
    void audio.resume().catch(() => {});
    const sound = audio.createOscillator(),
        volume = audio.createGain();
    const start = audio.currentTime;
    sound.frequency.value = 780;
    volume.gain.setValueAtTime(0.001, start);
    volume.gain.linearRampToValueAtTime(0.06, start + 0.008);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.2);
    sound.connect(volume).connect(audio.destination);
    sound.start(start);
    sound.stop(start + 0.21);
}

function enabled(id: string, kind: string) {
    try {
        const stored = localStorage.getItem('transfer-alerts:' + id);
        return stored
            ? JSON.parse(stored)[kind] === true
            : localStorage.getItem('transfer-' + kind + ':' + id) === '1';
    } catch {
        return false;
    }
}

export function notifyTransfers(id: string, app: string, failed: boolean) {
    // Optional OS integrations must never turn a successful transfer into a failure.
    const message = failed ? 'Some transfers need attention' : 'Transfers complete';
    try {
        if (enabled(id, 'desktop') && 'Notification' in window && Notification.permission === 'granted') {
            const alert = new Notification(app || 'Lunaris', {
                body: message,
                tag: 'lunaris-transfers',
                silent: true,
            });
            alert.onclick = () => {
                window.focus();
                alert.close();
            };
        }
    } catch {
        /* OS notifications can be unavailable despite permission. */
    }
    try {
        if (enabled(id, 'sound')) chime();
    } catch {
        /* No sound output. */
    }
}
type Alerts = { desktop: boolean; sound: boolean };
const supported = 'Notification' in window && window.isSecureContext;
export function readAlerts(id: string): Alerts {
    return {
        desktop: enabled(id, 'desktop'),
        sound: enabled(id, 'sound'),
    };
}
export async function prepareAlerts(value: Alerts) {
    if (
        value.desktop &&
        (!supported ||
            (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted'))
    )
        throw new Error('Allow notifications in your browser settings to receive desktop alerts.');
}
export function saveAlerts(id: string, value: Alerts) {
    const old = readAlerts(id);
    localStorage.setItem('transfer-alerts:' + id, JSON.stringify(value));
    if (value.sound && !old.sound) {
        try {
            chime();
        } catch {
            /* Device may have no audio output. */
        }
    }
}
export function TransferAlerts({ value, change }: { value: Alerts; change: (value: Alerts) => void }) {
    const { desktop, sound } = value;
    const hint = !supported
        ? 'Desktop notifications require a supported browser on a secure connection.'
        : desktop && Notification.permission === 'denied'
          ? 'Desktop alerts are blocked. Allow notifications in browser settings to receive them.'
          : '';
    return (
        <div className="stack settings">
            <h2>Completion alerts</h2>
            <small>Notify me when the queue finishes. These alerts apply to this browser.</small>
            <label className="flex items-center gap-3">
                <input
                    type="checkbox"
                    checked={desktop}
                    aria-describedby={hint ? 'notification-hint' : undefined}
                    disabled={!supported && !desktop}
                    onChange={(e) => change({ ...value, desktop: e.target.checked })}
                />{' '}
                Desktop notification
            </label>
            {hint && <small id="notification-hint">{hint}</small>}
            <label className="flex items-center gap-3">
                <input
                    type="checkbox"
                    checked={sound}
                    disabled={!window.AudioContext}
                    onChange={(e) => change({ ...value, sound: e.target.checked })}
                />{' '}
                Play a sound
            </label>
        </div>
    );
}
