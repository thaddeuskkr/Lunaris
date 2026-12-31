import { preference, play, reducedMotion, surfaceMotion, finishMotion, stop } from './motion';

const pair = (on: boolean, off: string, active: string): [string, string] =>
    on ? [off, active] : [active, off];

function grip(el: HTMLElement, visible: boolean, held: boolean, releasing = false) {
    const resting = 'scaleY(0.6)';
    void play(
        el,
        {
            opacity: pair(visible, held || releasing ? '1' : '0', '1'),
            transform: held
                ? ['scaleY(0.83)', 'scaleY(1)']
                : releasing
                  ? ['scaleY(1.2)', visible ? 'scaleY(1)' : resting]
                  : pair(visible, resting, 'scaleY(1)'),
        },
        visible ? 0.165 : 0.13,
        { pseudoElement: '::after' },
    );
}

// Safari has ::details-content but cannot yet interpolate from zero to auto.
// Measure on both sides of the native toggle so repeated taps can reverse
// from the rendered height without replacing summary's keyboard behaviour.
function sizeDisclosure(e: MouseEvent) {
    if (reducedMotion() || !(e.target instanceof Element)) return;
    const el = e.target.closest('summary')?.parentElement;
    if (!(el instanceof HTMLDetailsElement)) return;
    const open = el.open;
    const before = el.getBoundingClientRect().height;
    const toggle = new MutationObserver(() => {
        toggle.disconnect();
        if (!el.isConnected || el.open === open || reducedMotion()) return;
        stop(el, 'height');
        delete el.dataset.closing;
        const after = el.getBoundingClientRect().height;
        if (before === after) return;
        if (!el.open) el.dataset.closing = '';
        void play(
            el,
            { height: [before + 'px', after + 'px'], overflow: ['clip', 'clip'] },
            el.open ? 0.22 : 0.18,
        )?.then(() => delete el.dataset.closing);
    });
    // The toggle event can arrive after the first paint. Watch just this
    // activation, and disconnect even when a click handler cancels it.
    toggle.observe(el, { attributes: true, attributeFilter: ['open'] });
    requestAnimationFrame(() => toggle.disconnect());
}

export function installInteractions() {
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    preference.addEventListener(
        'change',
        () => {
            if (preference.matches) {
                release();
                finishMotion();
            }
        },
        options,
    );
    let pressed: HTMLElement | null = null;
    function release() {
        if (!pressed) return;
        if (pressed.matches('.panel-resize')) grip(pressed, pressed.matches(':hover'), false, true);
        else {
            const el = pressed;
            if (reducedMotion()) {
                stop(el, 'scale');
                el.style.removeProperty('scale');
            } else void play(el, { scale: ['0.965', '1'] }, 0.165);
        }
        pressed = null;
    }
    function press(target: EventTarget | null) {
        if (reducedMotion() || !(target instanceof Element)) return;
        const el = target.closest<HTMLElement>('button:enabled, a.btn, .panel-resize');
        if (
            !el ||
            el.matches(
                '.filename, .skip, [aria-haspopup=menu], .nav > *, .person, .preview-file-rows button, .file-menu button, .transfer-views button, .editor-switch button',
            )
        )
            return;
        release();
        pressed = el;
        if (el.matches('.panel-resize')) grip(el, true, true);
        else void play(el, { scale: ['1', '0.965'] }, 0.085, { retain: true });
    }
    document.addEventListener(
        'pointerdown',
        (e) => {
            if (e.isPrimary && e.button === 0) press(e.target);
        },
        options,
    );
    document.addEventListener('pointerup', release, options);
    document.addEventListener('pointercancel', release, options);
    window.addEventListener('blur', release, { signal: events.signal });
    document.addEventListener(
        'keydown',
        (e) => {
            if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) press(e.target);
        },
        options,
    );
    document.addEventListener(
        'keyup',
        (e) => {
            if (e.key === 'Enter' || e.key === ' ') release();
        },
        options,
    );
    for (const type of ['pointerover', 'pointerout'] as const) {
        document.addEventListener(
            type,
            (e) => {
                if (reducedMotion() || e.pointerType === 'touch' || !(e.target instanceof Element)) return;
                const handle = e.target.closest<HTMLElement>('.panel-resize');
                if (
                    !handle ||
                    handle.hasAttribute('data-dragging') ||
                    (e.relatedTarget instanceof Node && handle.contains(e.relatedTarget))
                )
                    return;
                grip(
                    handle,
                    type === 'pointerover' ||
                        (handle.matches(':focus-visible') &&
                            !document.documentElement.hasAttribute('data-pointer')),
                    false,
                );
            },
            options,
        );
    }
    for (const type of ['focusin', 'focusout'] as const) {
        document.addEventListener(
            type,
            (e) => {
                const target = e.target;
                if (reducedMotion() || !(target instanceof HTMLElement)) return;
                const active = type === 'focusin';
                if (target.matches('.panel-resize') && !target.matches(':hover'))
                    grip(target, active && target.matches(':focus-visible'), false);
            },
            options,
        );
    }
    document.addEventListener(
        'change',
        (e) => {
            const target = e.target;
            if (target instanceof HTMLInputElement && target.type === 'checkbox')
                void play(target, { scale: ['0.86', '1'] }, 0.16);
        },
        options,
    );
    document.addEventListener(
        'beforetoggle',
        (e) => {
            const el = e.target;
            if (!(el instanceof HTMLElement) || !el.hasAttribute('popover')) return;
            if (reducedMotion()) {
                el.inert = false;
                el.removeAttribute('aria-hidden');
                return;
            }
            const open = (e as ToggleEvent).newState === 'open';
            const above = el.id === 'account-menu' || el.hasAttribute('data-above');
            const done = surfaceMotion(el, open, above ? 'translateY(5px)' : 'translateY(-5px)', 0.17);
            if (open) {
                el.inert = false;
                el.removeAttribute('aria-hidden');
            } else {
                el.inert = true;
                el.setAttribute('aria-hidden', 'true');
                void done?.then(() => {
                    el.inert = false;
                    el.removeAttribute('aria-hidden');
                });
            }
        },
        options,
    );
    const detailsContent = CSS.supports('selector(details::details-content)');
    if (detailsContent && !CSS.supports('interpolate-size: allow-keywords'))
        document.addEventListener('click', sizeDisclosure, options);
    document.addEventListener(
        'toggle',
        (e) => {
            const el = e.target;
            if (
                !(el instanceof HTMLDetailsElement) ||
                reducedMotion() ||
                el.hasAttribute('data-restore-focus')
            )
                return;
            const chevron = el.querySelector<SVGSVGElement>(':scope.transfer-path > summary > svg');
            if (chevron) void play(chevron, { rotate: pair(el.open, '0deg', '90deg') }, 0.17);
            if (!detailsContent && el.open) {
                for (const child of el.children)
                    if (child instanceof HTMLElement && child.tagName !== 'SUMMARY')
                        void play(child, { opacity: ['0', '1'] }, 0.165);
            }
        },
        options,
    );
    return () => events.abort();
}
