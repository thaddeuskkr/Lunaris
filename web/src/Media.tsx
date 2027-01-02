import { useIsPresent } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ListMusic, Music, Play } from 'lucide-react';
import { scopedFile, fileURL, api, base, join, kind, message, type Item } from './api';
import { Button } from './controls';
import { engine } from './engine';
import type { Play as StartPlayback } from './audioQueue';
import './media.css';

type Metadata = {
    title?: string;
    album?: string;
    artist?: string;
    codec?: string;
    duration?: number;
    width?: number;
    height?: number;
    camera?: string;
    captured?: string;
    lens?: string;
    focalLength?: string;
    iso?: number;
    shutter?: string;
    aperture?: string;
    cover?: boolean;
    waveform?: boolean;
    transcode?: boolean;
};

export function clock(seconds: number) {
    const n = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
        .slice(n >= 3600 ? 0 : 1)
        .map((v, i) => String(v).padStart(i ? 2 : 1, '0'))
        .join(':');
}

export function useMedia<T>(url: string): { data?: T; error?: string } {
    const [state, set] = useState<{ url: string; data?: T; error?: string }>();
    useEffect(() => {
        if (!url) return;
        const controller = new AbortController();
        api<T>(url, undefined, 'GET', controller.signal).then(
            (data) => {
                if (!controller.signal.aborted) set({ url, data });
            },
            (error) => {
                if (!controller.signal.aborted) set({ url, error: message(error) });
            },
        );
        return () => controller.abort();
    }, [url]);
    return state?.url === url ? state : {};
}

export function useMetadata(file: Item) {
    return useMedia<Metadata>(fileURL(file, '/metadata?v=' + file.Modified));
}

export function useCover(file: Item, meta?: Metadata) {
    const [failed, setFailed] = useState('');
    const url = meta?.cover ? base + fileURL(file, '/thumbnail?v=' + file.Modified) : '';
    return { src: url !== failed ? url : '', onError: () => setFailed(url) };
}

export function createPlaylist(name: string, tracks: Item[], path: string, volume: string) {
    if (!/\.m3u8$/i.test(name)) name += '.m3u8';
    if (new TextEncoder().encode(name).length > 255) throw Error('Use a shorter playlist name.');
    const prefix = path ? path + '/' : '';
    if (!tracks.length || tracks.length > 5000 || tracks.some((track) => !track.Path.startsWith(prefix))) {
        throw Error('Choose up to 5,000 tracks in this folder or its subfolders.');
    }
    // Explicit relative paths keep leading spaces and names beginning with #.
    const body =
        '#EXTM3U\n' + tracks.map((track) => './' + track.Path.slice(prefix.length)).join('\n') + '\n';
    const file = new File([body], name, { type: 'application/vnd.apple.mpegurl' });
    if (file.size > 2 << 20) throw Error('The playlist exceeds 2 MB. Select fewer tracks.');
    engine.add(volume, [{ file, path: join(path, name), policy: 'fail', ttl: 0 }]);
}

export function MediaDetails({ file }: { file: Item }) {
    const { data: m, error } = useMetadata(file);
    if (error) return <p className="muted mt-3">Media details unavailable.</p>;
    if (!m) return null;
    const rows: [string, ReactNode][] = [
        ['Title', m.title],
        ['Artist', m.artist],
        ['Album', m.album],
        ['Duration', m.duration ? clock(m.duration) : null],
        ['Dimensions', m.width && m.height ? m.width + ' × ' + m.height : null],
        ['Codec', m.codec?.toUpperCase()],
        ['Captured', m.captured ? new Date(m.captured).toLocaleString() : null],
        ['Camera', m.camera],
        ['Lens', m.lens],
        ['Focal length', m.focalLength],
        ['Aperture', m.aperture],
        ['Shutter', m.shutter],
        ['ISO', m.iso],
    ];
    const values = rows.filter(([, v]) => !!v);
    if (!values.length) return null;
    return (
        <dl className="media-details">
            {values.map(([label, value]) => (
                <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                </div>
            ))}
        </dl>
    );
}

export function AudioPreview({ file, play }: { file: Item; play: StartPlayback }) {
    const { data: meta } = useMetadata(file);
    const cover = useCover(file, meta);
    const native = kind(file.Name) === 'audio';
    return (
        <div className="media-info">
            {cover.src ? (
                <img {...cover} className="album-cover" alt="Album cover" />
            ) : (
                <Music aria-hidden className="audio-symbol" />
            )}
            <h2>{meta?.title || file.Name}</h2>
            {(meta?.artist || meta?.album) && (
                <p className="muted">{[meta.artist, meta.album].filter(Boolean).join(' · ')}</p>
            )}
            {meta?.duration && <p className="muted">{clock(meta.duration)}</p>}
            <div className="playback-options">
                {native && (
                    <Button onClick={() => play(file)}>
                        <Play />
                        Play
                    </Button>
                )}
                {meta?.transcode && (
                    <Button tone={native ? 'secondary' : 'primary'} onClick={() => play(file, 0, true)}>
                        Play as MP3
                    </Button>
                )}
                {!native && meta && !meta.transcode && (
                    <p>Playback requires media conversion on the server.</p>
                )}
            </div>
        </div>
    );
}

function usePreviewVideo() {
    const video = useRef<HTMLVideoElement>(null);
    const present = useIsPresent();
    useLayoutEffect(() => {
        if (!present) video.current?.pause();
    }, [present]);
    return { video, present };
}

export function SharedVideo({ src, onError }: { src: string; onError: () => void }) {
    const { video } = usePreviewVideo();
    return <video ref={video} controls src={src} onError={onError} />;
}

export function VideoPreview({ file, play }: { file: Item; play: StartPlayback }) {
    const { data: meta, error } = useMetadata(file);
    const native = kind(file.Name) === 'video';
    const [converted, convert] = useState(false);
    const [failed, fail] = useState(false);
    const { video, present } = usePreviewVideo();
    return (
        <div className="video-preview">
            {failed || (!native && !converted) ? (
                <div className="media-info">
                    <p role={failed ? 'alert' : 'status'}>
                        {failed
                            ? 'This video could not play.'
                            : meta || error
                              ? 'This file needs conversion for playback.'
                              : 'Checking playback…'}
                    </p>
                    {meta && !meta.transcode && (
                        <p className="muted">Media conversion is disabled on this server.</p>
                    )}
                </div>
            ) : (
                <video
                    controls
                    ref={video}
                    preload="metadata"
                    autoPlay={converted && present}
                    src={base + fileURL(file, converted ? '/stream' : '?preview')}
                    onError={() => fail(true)}
                />
            )}
            {meta?.transcode && (
                <div className="playback-options">
                    {(!converted || native) && (
                        <Button
                            compact
                            tone="secondary"
                            onClick={() => {
                                fail(false);
                                convert((v) => !v);
                            }}
                        >
                            {converted ? 'Play original' : 'Convert and play'}
                        </Button>
                    )}
                    <Button
                        compact
                        tone="quiet"
                        onClick={() => {
                            // Conversion can still be buffering when audio playback takes over.
                            if (video.current) {
                                video.current.autoplay = false;
                                video.current.pause();
                            }
                            play([file], 0, true);
                        }}
                    >
                        <Music />
                        Audio only
                    </Button>
                </div>
            )}
        </div>
    );
}

export function PlaylistPreview({ file, play }: { file: Item; play: StartPlayback }) {
    const { data, error } = useMedia<{ tracks: Item[]; skipped: number }>(
        fileURL(file, '/playlist?v=' + file.Modified),
    );
    if (error) return <p role="alert">{error}</p>;
    if (!data) return <p role="status">Opening playlist…</p>;
    const { skipped } = data;
    const shared = file.shared;
    const tracks = shared ? data.tracks.map((item) => scopedFile(item, shared)) : data.tracks;
    return (
        <section className="playlist-preview" aria-label="Playlist">
            <div className="between">
                <h2>
                    <ListMusic />
                    {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                </h2>
                {!!tracks.length && (
                    <Button onClick={() => play(tracks)}>
                        <Play />
                        Play all
                    </Button>
                )}
            </div>
            {skipped > 0 && (
                <p className="muted">
                    Skipped {skipped} unavailable or unsupported {skipped === 1 ? 'entry' : 'entries'}.
                </p>
            )}
            {!tracks.length && <p>This playlist has no available local audio files.</p>}
            {tracks.map((track, i) => (
                <Button tone="quiet" key={i} onClick={() => play(tracks, i)} title={track.Path}>
                    <span>{i + 1}</span>
                    <bdi className="truncate">{track.Name}</bdi>
                    <Play />
                </Button>
            ))}
        </section>
    );
}
