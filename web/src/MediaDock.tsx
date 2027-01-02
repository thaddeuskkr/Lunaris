import { usePresence } from './Reveal';
import { AnimatePresence, motion } from 'motion/react';
import { play as animate, ReducedMotion, useChangeMotion } from './motion';
import { useMediaKeys } from './mediaKeys';
import {
    memo,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type Dispatch,
    type SetStateAction,
} from 'react';
import {
    Pause,
    Play,
    Repeat,
    Repeat1,
    Shuffle,
    SkipBack,
    SkipForward,
    Volume1,
    Volume2,
    VolumeX,
    X,
} from 'lucide-react';
import { Button, Icon, Slider } from './controls';
import { base, fileURL, kind, type Item } from './api';
import { clock, useCover, useMedia, useMetadata } from './Media';
import { remainingTracks, shuffle, type Queue } from './audioQueue';

const Waveform = memo(function Waveform({ peaks }: { peaks: number[] }) {
    return (
        <svg viewBox="0 0 480 64" preserveAspectRatio="none" aria-hidden="true">
            {peaks.map((peak, i) => (
                <rect
                    key={i}
                    x={3 * i}
                    y={32 - Math.max(1, peak * 32)}
                    width="2"
                    height={Math.max(2, peak * 64)}
                    rx="1"
                />
            ))}
        </svg>
    );
});

type Playback = {
    queue: Queue;
    change: Dispatch<SetStateAction<Queue | undefined>>;
    onNowPlaying: (title: string) => void;
};
type Sound = { volume: number; muted: boolean };

export function restoreQueue(user: string): Queue | undefined {
    const key = 'audio-queue:' + user;
    try {
        const saved = sessionStorage.getItem(key);
        if (!saved) return;
        const { tracks, index, volume, converted, order, repeat } = JSON.parse(saved);
        if (
            !Array.isArray(tracks) ||
            !tracks.every((id) => typeof id === 'string' && /^[\w-]+$/.test(id)) ||
            !Number.isInteger(index) ||
            !tracks[index] ||
            typeof volume !== 'string'
        )
            return;
        const time = Number(sessionStorage.getItem(key + ':time'));
        return {
            tracks,
            index,
            volume,
            converted: converted === true,
            order:
                Array.isArray(order) &&
                order.length === tracks.length &&
                new Set(order).size === tracks.length &&
                order.every((i) => Number.isInteger(i) && i >= 0 && i < tracks.length)
                    ? order
                    : undefined,
            repeat: repeat === 'all' || repeat === 'one' ? repeat : undefined,
            request: 0,
            resumeAt: Number.isFinite(time) && time > 0 ? time : 0,
        };
    } catch {
        return;
    }
}

function readSound(key: string): Sound {
    try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        if (Number.isInteger(saved?.volume) && saved.volume > 0 && saved.volume <= 100)
            return { volume: saved.volume, muted: saved.muted === true };
    } catch {
        // Storage may be unavailable or contain invalid JSON.
    }
    return { volume: 100, muted: false };
}

export function MediaDock({
    user,
    queue,
    change,
    onNowPlaying,
}: {
    user: string;
    queue?: Queue;
    change: Playback['change'];
    onNowPlaying: Playback['onNowPlaying'];
}) {
    const key = 'audio-player:' + user;
    const [sound, updateSound] = useState(() => readSound(key));
    function setSound(next: Sound) {
        updateSound(next);
        try {
            localStorage.setItem(key, JSON.stringify(next));
        } catch {
            // Keep the controls working in this tab if storage is full or blocked.
        }
    }
    const queueKey = 'audio-queue:' + user;
    const timeKey = queueKey + ':time';
    const more = queue?.more;
    useEffect(() => {
        if (!more) return;
        const controller = new AbortController();
        remainingTracks(more, controller.signal)
            .catch(() => [])
            .then((extra) => {
                if (controller.signal.aborted) return;
                change((current) => {
                    if (!current || current.more !== more) return current;
                    const seen = new Set(
                        current.tracks.map((track) => (typeof track === 'string' ? track : track.ID)),
                    );
                    const tracks = [...current.tracks];
                    for (const item of extra) {
                        if (seen.has(item.ID)) continue;
                        seen.add(item.ID);
                        tracks.push(item);
                    }
                    return { ...current, tracks, more: undefined };
                });
            });
        return () => controller.abort();
    }, [more, change]);
    // Changing the repeat mode or order must not discard a paused position.
    useLayoutEffect(() => {
        if (queue?.resumeAt !== undefined) return;
        try {
            sessionStorage.removeItem(timeKey);
        } catch {
            // Storage can be disabled.
        }
    }, [timeKey, queue?.request, queue?.index, queue?.converted, queue?.resumeAt]);
    // Store the ID list once per track, separately from frequent position updates.
    useLayoutEffect(() => {
        try {
            sessionStorage.removeItem(queueKey);
            if (!queue || queue.volume === 'shared') return;
            const { index, volume, converted, order, repeat } = queue;
            const tracks = queue.tracks.map((track) => (typeof track === 'string' ? track : track.ID));
            sessionStorage.setItem(
                queueKey,
                JSON.stringify({ tracks, index, volume, converted, order, repeat }),
            );
        } catch {
            // Playback still works when session storage is unavailable.
        }
    }, [queue, queueKey]);
    const track = queue?.tracks[queue.index];
    const { data, error } = useMedia<{ volume: string; item: Item }>(
        typeof track === 'string' ? '/items/' + track : '',
    );
    const file = typeof track === 'string' ? data?.item : track;
    const type = file && kind(file.Name, true);
    const unavailable =
        error ||
        (data &&
            (data.volume !== queue?.volume ||
                data.item.Dir ||
                (type !== 'audio' && !(type === 'video' && queue?.converted))));
    useEffect(() => {
        if (unavailable) change(undefined);
    }, [unavailable, change]);
    const trackInfo = useMemo(
        () => (queue && file && !unavailable ? { queue, file } : undefined),
        [queue, file, unavailable],
    );
    const dock = usePresence(trackInfo);
    if (!dock.value) return null;
    const { request, index, converted } = dock.value.queue;
    return (
        <div className="folding-bar player-slot" {...dock.props}>
            <Track
                trackKey={request + '-' + index + '-' + converted}
                closing={dock.props.inert}
                {...dock.value}
                {...{ change, onNowPlaying, sound, setSound, timeKey }}
            />
        </div>
    );
}

function Track({
    trackKey,
    closing,
    queue,
    change,
    onNowPlaying,
    sound,
    setSound,
    file,
    timeKey,
}: Playback & {
    trackKey: string;
    closing: boolean;
    sound: Sound;
    setSound: (sound: Sound) => void;
    file: Item;
    timeKey: string;
}) {
    const { tracks, index, resumeAt, order, repeat } = queue;
    const { volume, muted } = sound;
    const audio = useRef<HTMLAudioElement>(null);
    const [running, playing] = useState(false);
    const [time, elapsed] = useState(resumeAt ?? 0);
    const [duration, length] = useState(0);
    const [error, fail] = useState('');
    const [current, setCurrent] = useState(trackKey);
    if (current !== trackKey) {
        setCurrent(trackKey);
        playing(false);
        elapsed(resumeAt ?? 0);
        length(0);
        fail('');
    }
    const { data: meta, error: metaError } = useMetadata(file);
    const cover = useCover(file, meta);
    const { data: wave } = useMedia<{ peaks: number[] }>(
        !cover.src && meta?.waveform ? fileURL(file, '/waveform?v=' + file.Modified) : '',
    );
    const total = duration || meta?.duration || 0;
    const native = kind(file.Name) === 'audio';
    const converted = queue.converted || (!native && !!meta?.transcode);
    const unsupported = !native && !converted;
    const problem = error || (unsupported && (meta || metaError) ? 'Conversion needed' : '');
    const offset = converted ? (resumeAt ?? 0) : 0;
    const start = offset ? '&startMs=' + Math.round(offset * 1000) : '';
    const src = base + fileURL(file, converted ? '/stream?audio=1' + start : '?preview');
    const position = useMemo(() => (order ? order.indexOf(index) : index), [order, index]);
    const wrap = repeat === 'all';
    const previous = position > 0 || wrap;
    const following = position < tracks.length - 1 || wrap;
    const canShuffle = tracks.length > 1 && !queue.more;
    function toggleShuffle() {
        change({ ...queue, order: order ? undefined : shuffle(tracks.length, index) });
    }
    function toggleRepeat() {
        change({
            ...queue,
            repeat: repeat === 'one' ? undefined : repeat || tracks.length === 1 ? 'one' : 'all',
        });
    }
    function next(by: number) {
        const n = (position + by + tracks.length) % tracks.length;
        change({ ...queue, index: order ? order[n] : n, converted: false, resumeAt: undefined });
    }
    function restart() {
        change({ ...queue, request: queue.request + 1, resumeAt: undefined });
    }
    function play() {
        const el = audio.current;
        if (!el) return;
        // Replaying a completed conversion needs the full stream again.
        if (offset && el.ended) return restart();
        el.play().catch((e) => {
            if (audio.current !== el) return;
            if (e.name !== 'AbortError' && e.name !== 'NotAllowedError') fail('Unable to play');
        });
    }
    // Some devices reserve output volume for the system. Keep mute available.
    const [adjustable] = useState(() => {
        const probe = new Audio();
        probe.volume = 0.5;
        return probe.volume === 0.5;
    });
    const [volumeHint, hint] = useState(0);
    const positionBar = useRef<HTMLDivElement>(null);
    function toggleMute() {
        setSound({ volume, muted: !muted });
    }
    function setVolume(level: number) {
        setSound({ volume: level || volume, muted: level === 0 });
    }
    function seek(value: number) {
        if (!audio.current) return;
        audio.current.currentTime = Math.min(total, Math.max(0, value));
        elapsed(audio.current.currentTime);
    }
    function togglePlayback() {
        if (audio.current?.paused) play();
        else audio.current?.pause();
    }
    useMediaKeys(audio, {
        toggle: () => {
            if (!problem && !unsupported) togglePlayback();
        },
        previous: tracks.length > 1 && previous ? () => next(-1) : undefined,
        next: tracks.length > 1 && following ? () => next(1) : undefined,
        shuffle: canShuffle ? toggleShuffle : undefined,
        repeat: toggleRepeat,
        mute: () => {
            toggleMute();
            hint((n) => n + 1);
        },
        volume: adjustable
            ? (delta) => {
                  setVolume(Math.min(100, Math.max(0, (muted ? 0 : volume) + delta)));
                  hint((n) => n + 1);
              }
            : undefined,
        seek:
            total && !converted && !problem
                ? (delta) => {
                      seek((audio.current?.currentTime ?? 0) + delta);
                      if (positionBar.current)
                          void animate(positionBar.current, { opacity: ['0.55', '1'] }, 0.18);
                  }
                : undefined,
    });
    useLayoutEffect(() => {
        if (audio.current && adjustable) audio.current.volume = volume / 100;
    }, [volume, adjustable, closing, trackKey]);
    useLayoutEffect(() => {
        if (!unsupported && resumeAt === undefined) play();
    }, [unsupported, resumeAt, closing, trackKey]);
    useEffect(() => {
        const el = audio.current;
        if (!el) return;
        const saveTime = () => {
            if (el.readyState < HTMLMediaElement.HAVE_METADATA) return;
            try {
                sessionStorage.setItem(timeKey, String(el.ended ? 0 : offset + el.currentTime));
            } catch {
                // Session storage may be disabled.
            }
        };
        window.addEventListener('pagehide', saveTime);
        document.addEventListener('visibilitychange', saveTime);
        el.addEventListener('pause', saveTime);
        el.addEventListener('seeked', saveTime);
        return () => {
            window.removeEventListener('pagehide', saveTime);
            document.removeEventListener('visibilitychange', saveTime);
            el.removeEventListener('pause', saveTime);
            el.removeEventListener('seeked', saveTime);
        };
    }, [timeKey, offset, closing, trackKey]);
    useEffect(() => {
        const el = audio.current;
        if (!el) return;
        return () => {
            el.pause();
            el.removeAttribute('src');
            el.load();
        };
    }, [closing, trackKey]);
    const title = meta?.title || file.Name;
    const artist = meta?.artist;
    const reduced = useContext(ReducedMotion);
    const info = useChangeMotion<HTMLDivElement>(file.ID + '\0' + title);
    useEffect(() => {
        if (closing || !running || problem) return;
        onNowPlaying(artist ? title + ' — ' + artist : title);
        return () => onNowPlaying('');
    }, [closing, running, problem, title, artist, onNowPlaying]);
    useEffect(() => {
        if (closing || !navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
        const session = navigator.mediaSession;
        session.metadata = new MediaMetadata({
            title,
            artist: artist || '',
            album: meta?.album || '',
            artwork: cover.src ? [{ src: cover.src, type: 'image/jpeg' }] : [],
        });
        function handle(action: MediaSessionAction, fn: MediaSessionActionHandler | null) {
            try {
                session.setActionHandler(action, fn);
            } catch {
                /* Support varies by device */
            }
        }
        handle('play', play);
        handle('pause', () => audio.current?.pause());
        if (tracks.length > 1 && previous) handle('previoustrack', () => next(-1));
        if (tracks.length > 1 && following) handle('nexttrack', () => next(1));
        return () => {
            session.metadata = null;
            handle('play', null);
            handle('pause', null);
            handle('previoustrack', null);
            handle('nexttrack', null);
        };
    }, [queue, meta, cover.src, closing]);
    return (
        <section className="media-dock" aria-label="Audio player">
            {!closing && (
                <audio
                    key={trackKey}
                    ref={audio}
                    muted={muted}
                    preload={converted ? 'none' : 'metadata'}
                    src={unsupported ? undefined : src}
                    onLoadedMetadata={(e) => {
                        const el = e.currentTarget;
                        if (!converted && resumeAt) {
                            el.currentTime = resumeAt < el.duration ? resumeAt : 0;
                            elapsed(el.currentTime);
                        }
                    }}
                    onPlaying={() => playing(true)}
                    onPause={() => playing(false)}
                    onEnded={() => {
                        playing(false);
                        if (repeat === 'one' || (wrap && tracks.length === 1)) restart();
                        else if (following) next(1);
                    }}
                    onDurationChange={(e) => {
                        if (Number.isFinite(e.currentTarget.duration))
                            length(offset + e.currentTarget.duration);
                    }}
                    onTimeUpdate={(e) => elapsed(offset + e.currentTarget.currentTime)}
                    onError={() => {
                        playing(false);
                        fail('Unable to play');
                    }}
                />
            )}
            <div className="media-transport">
                {tracks.length > 1 && (
                    <Icon
                        label="Previous track"
                        aria-keyshortcuts="Shift+P"
                        title="Previous track (Shift + P)"
                        icon={SkipBack}
                        disabled={!previous}
                        onClick={() => next(-1)}
                    />
                )}
                <Icon
                    label={running ? 'Pause audio' : 'Play audio'}
                    title={running ? 'Pause audio (K)' : 'Play audio (K)'}
                    aria-keyshortcuts="K"
                    icon={running ? Pause : Play}
                    disabled={!!problem || unsupported}
                    onClick={togglePlayback}
                />
                {tracks.length > 1 && (
                    <Icon
                        label="Next track"
                        title="Next track (Shift + N)"
                        aria-keyshortcuts="Shift+N"
                        icon={SkipForward}
                        disabled={!following}
                        onClick={() => next(1)}
                    />
                )}
            </div>
            <div className="track-info">
                {reduced ? cover.image : <AnimatePresence mode="popLayout">{cover.image}</AnimatePresence>}
                <motion.div
                    layout={reduced ? false : 'position'}
                    layoutDependency={cover.src}
                    transition={{ type: 'spring', visualDuration: 0.19, bounce: 0 }}
                    className="now-playing"
                    aria-live="polite"
                >
                    <div ref={info}>
                        <bdi className="truncate" title={file.Name}>
                            {title}
                        </bdi>
                        <small className="truncate">
                            {problem ||
                                [
                                    artist,
                                    meta?.album,
                                    tracks.length > 1 ? position + 1 + ' of ' + tracks.length : '',
                                    converted ? 'MP3' : '',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                        </small>
                    </div>
                </motion.div>
            </div>
            <div className="playback-modes">
                <Icon
                    label="Shuffle"
                    title="Shuffle (S)"
                    aria-keyshortcuts="S"
                    icon={Shuffle}
                    active={!!order}
                    aria-pressed={!!order}
                    disabled={!canShuffle}
                    onClick={toggleShuffle}
                />
                <Icon
                    label={repeat === 'one' ? 'Repeat one' : repeat ? 'Repeat all' : 'Repeat'}
                    aria-keyshortcuts="R"
                    title={
                        repeat === 'one'
                            ? 'Turn off repeat (R)'
                            : repeat || tracks.length === 1
                              ? 'Repeat one track (R)'
                              : 'Repeat all tracks (R)'
                    }
                    icon={repeat === 'one' ? Repeat1 : Repeat}
                    active={!!repeat}
                    aria-pressed={!!repeat}
                    onClick={toggleRepeat}
                />
            </div>
            {problem ? (
                <div className="media-retry">
                    {meta?.transcode && !converted ? (
                        <Button
                            compact
                            tone="secondary"
                            onClick={() => change({ ...queue, converted: true, resumeAt: undefined })}
                        >
                            Play as MP3
                        </Button>
                    ) : unsupported ? (
                        <small>Media conversion unavailable.</small>
                    ) : (
                        <Button
                            compact
                            tone="secondary"
                            onClick={() => {
                                fail('');
                                audio.current?.load();
                                play();
                            }}
                        >
                            Retry
                        </Button>
                    )}
                </div>
            ) : (
                <div className="media-position" ref={positionBar}>
                    <small>{clock(time)}</small>
                    <label
                        className={'media-seek' + (wave ? ' with-wave' : '')}
                        style={
                            {
                                '--played': Math.min(100, (time * 100) / (total || 1)) + '%',
                            } as React.CSSProperties
                        }
                    >
                        {wave && (
                            <>
                                <Waveform peaks={wave.peaks} />
                                <Waveform peaks={wave.peaks} />
                            </>
                        )}
                        <input
                            aria-label="Seek audio"
                            aria-keyshortcuts="J L"
                            type="range"
                            min={0}
                            max={total || 1}
                            step={1}
                            value={Math.min(total, time)}
                            disabled={!total || converted}
                            aria-valuetext={clock(time) + ' of ' + clock(total)}
                            onChange={(e) => seek(e.target.valueAsNumber)}
                        />
                    </label>
                    <small>{total ? clock(total) : '–:––'}</small>
                </div>
            )}
            <VolumeControl {...{ adjustable, sound, setVolume, toggleMute, volumeHint }} />
            <Icon label="Close player" icon={X} onClick={() => change(undefined)} />
        </section>
    );
}

function VolumeControl({
    adjustable,
    sound: { muted, volume },
    setVolume,
    toggleMute,
    volumeHint,
}: {
    adjustable: boolean;
    sound: Sound;
    setVolume: (level: number) => void;
    toggleMute: () => void;
    volumeHint: number;
}) {
    const panel = useRef<HTMLDivElement>(null);
    const [open, show] = useState(false);
    const [hinted, flash] = useState(false);
    const touch = useRef(false);
    useEffect(() => {
        if (!volumeHint) return;
        flash(true);
        const timer = window.setTimeout(() => flash(false), 1100);
        return () => window.clearTimeout(timer);
    }, [volumeHint]);
    useEffect(() => {
        if (!open) return;
        const outside = (e: PointerEvent) => {
            if (!panel.current?.contains(e.target as Node)) show(false);
        };
        document.addEventListener('pointerdown', outside);
        return () => document.removeEventListener('pointerdown', outside);
    }, [open]);
    return (
        <div
            className="media-volume"
            ref={panel}
            data-open={open || hinted || undefined}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) show(false);
            }}
            onKeyDown={(e) => {
                if (e.key === 'Escape' && (open || hinted)) {
                    e.preventDefault();
                    show(false);
                    flash(false);
                }
            }}
        >
            <Icon
                label={muted ? 'Unmute audio' : 'Mute audio'}
                aria-keyshortcuts="M"
                title={muted ? 'Unmute audio (M)' : 'Mute audio (M)'}
                icon={muted ? VolumeX : volume < 50 ? Volume1 : Volume2}
                onPointerDown={(e) => {
                    touch.current = e.pointerType === 'touch';
                }}
                onClick={(e) => {
                    if (adjustable && !open && e.detail && touch.current) show(true);
                    else {
                        toggleMute();
                        show(false);
                        flash(false);
                    }
                }}
            />
            {adjustable && (
                <div className="volume-popover">
                    <div>
                        <Slider
                            compact
                            label="Volume"
                            unit="%"
                            min={0}
                            max={100}
                            value={muted ? 0 : volume}
                            onChange={setVolume}
                        />
                        <small>{muted ? 0 : volume}%</small>
                    </div>
                </div>
            )}
        </div>
    );
}
