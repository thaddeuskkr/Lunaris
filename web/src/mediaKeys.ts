import { useEffectEvent, useLayoutEffect, type RefObject } from 'react';

type Player = {
    toggle: () => void;
    mute: () => void;
    volume?: (delta: number) => void;
    seek?: (delta: number) => void;
    previous?: () => void;
    next?: () => void;
    shuffle?: () => void;
    repeat?: () => void;
};

const pausedForAudio = new WeakSet<HTMLVideoElement>();
const previewVideo = () => document.querySelector<HTMLVideoElement>('.preview video:not([inert] *)');
const dockAudio = () => document.querySelector<HTMLAudioElement>('.media-dock audio');

function activePlayer(target: Element) {
    const video = previewVideo();
    const audio = dockAudio();
    if (!video || target.closest('.media-dock')) return audio;
    if (!audio || target === video || !video.paused) return video;
    return !audio.paused || pausedForAudio.has(video) ? audio : video;
}

function videoControls(el: HTMLMediaElement): Player {
    return {
        toggle: () => (el.paused ? void el.play().catch(() => {}) : el.pause()),
        mute: () => {
            el.muted = !el.muted;
        },
        volume: (delta) => {
            const level = el.muted ? 0 : Math.round(el.volume * 100);
            el.volume = Math.max(0, Math.min(100, level + delta)) / 100;
            el.muted = el.volume === 0;
        },
        seek: (delta) => {
            if (Number.isFinite(el.duration) && el.seekable.length)
                el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + delta));
        },
    };
}

export function useMediaKeys(ref: RefObject<HTMLMediaElement | null>, player?: Player) {
    const started = useEffectEvent((event: Event) => {
        const el = ref.current;
        if (!el || el !== event.target || el.paused) return;
        if (el instanceof HTMLVideoElement) {
            pausedForAudio.delete(el);
            dockAudio()?.pause();
        } else {
            const video = previewVideo();
            if (video) {
                pausedForAudio.add(video);
                video.pause();
            }
        }
    });
    const handle = useEffectEvent((event: KeyboardEvent) => {
        const el = ref.current;
        const target = event.target;
        if (
            !el ||
            event.defaultPrevented ||
            event.isComposing ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            !(target instanceof Element) ||
            el.closest('[inert]') ||
            target.closest(
                'textarea,select,[contenteditable],[role="textbox"],input:not(.media-dock input[type=range])',
            ) ||
            document.querySelector('dialog[open],:popover-open:not(.queue-panel),.file-menu,.shell.switched')
        )
            return;

        let key = event.key.toLowerCase();
        let action: (() => void) | undefined;
        let continuous = false;
        if (key === 'mediatrackprevious' || (event.shiftKey && key === 'p')) {
            if (player) event.preventDefault();
            action = player?.previous;
        } else if (key === 'mediatracknext' || (event.shiftKey && key === 'n')) action = player?.next;
        else if (event.shiftKey && key !== '+') return;
        else if (key === 's') action = player?.shuffle;
        else if (key === 'r') action = player?.repeat;
        else if (key === 'q' && player) {
            const panel = el.closest('.media-dock')?.querySelector<HTMLElement>('.queue-panel');
            if (panel) action = () => panel.togglePopover();
        } else {
            if (target !== document.body && key === ' ' && !target.matches('.media-seek input')) return;
            if (el !== activePlayer(target)) return;
            const { toggle, mute, seek, volume } = player ?? videoControls(el);
            if (target.closest('.media-dock') && !target.closest('.queue-panel,input')) {
                if (key === 'arrowleft') key = 'j';
                if (key === 'arrowright') key = 'l';
                if (key === 'arrowup') key = '+';
                if (key === 'arrowdown') key = '-';
            }
            if (key === ' ' || key === 'k' || key === 'mediaplaypause') action = toggle;
            else if (key === 'm') action = mute;
            else if (seek && (key === 'j' || key === 'l')) {
                action = () => seek(key === 'j' ? -10 : 10);
                continuous = true;
            } else if (volume && (key === '-' || key === '=' || key === '+')) {
                action = () => volume(key === '-' ? -5 : 5);
                continuous = true;
            }
        }
        if (!action) return;
        event.preventDefault();
        if (!event.repeat || continuous) action();
    });
    useLayoutEffect(() => {
        document.addEventListener('keydown', handle);
        document.addEventListener('play', started, true);
        return () => {
            document.removeEventListener('keydown', handle);
            document.removeEventListener('play', started, true);
        };
    }, []);
}
