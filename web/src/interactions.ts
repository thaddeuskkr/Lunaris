import { preference, play, reducedMotion, surfaceMotion, finishMotion, stop } from './motion';

const interactive = 'button:enabled, a.btn, .nav > a, .entry, .branch, .panel-resize, select:enabled';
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

function highlight(el: HTMLElement, on: boolean) {
    if (el.matches('.panel-resize')) {
        if (!el.hasAttribute('data-dragging'))
            grip(
                el,
                on ||
                    (el.matches(':focus-visible') && !document.documentElement.hasAttribute('data-pointer')),
                false,
            );
        return;
    }
    const folder = el.matches('.filename') && el.querySelector<HTMLElement>('.folder');
    if (folder)
        void play(folder, { transform: pair(on, 'scaleY(1)', 'scaleY(0.935)') }, 0.18, {
            pseudoElement: '::after',
        });
    const dot = el.closest('.photo-colours') && el.querySelector<HTMLElement>('.colour-dot');
    if (dot) void play(dot, { transform: pair(on, 'scale(1)', 'scale(1.1)') }, 0.165);
    if (
        el.matches('.grid-view .entry') &&
        matchMedia('(hover: hover) and (pointer: fine)').matches &&
        !el.matches('.chosen, :focus-within')
    ) {
        for (const button of el.querySelectorAll<HTMLElement>('input[type=checkbox], .more'))
            void play(button, { opacity: pair(on, '0', '1') }, 0.135);
    }
    if (
        el.matches(
            '.chosen,.selected,.active,[aria-current],[aria-expanded=true],[aria-pressed=true],.panel-resize,.segments > *',
        )
    )
        return;
    let normal = 'transparent';
    let hover = 'var(--hover)';
    if (el.matches('.primary,.danger')) {
        normal = 'var(--hue)';
        hover = 'var(--accent-hover)';
    } else if (el.matches('.secondary')) {
        normal = 'var(--inset)';
        hover = 'var(--tint)';
    } else if (el.matches('select')) {
        normal = 'var(--surface)';
    } else if (el.matches('.entry')) {
        hover = 'var(--surface)';
    } else if (
        !el.matches(
            '.quiet,.sort,.more,.file-menu button,.branch,.nav > :is(a,button),.person,button.line,.photo-colours button',
        )
    )
        return;
    void play(el, { 'background-color': pair(on, normal, hover) }, on ? 0.105 : 0.15);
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
                const control = e.target.closest<HTMLElement>(interactive);
                if (!control) return;
                const row = control.closest<HTMLElement>('.entry, .branch');
                const change = (el: HTMLElement) => {
                    if (!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget))
                        highlight(el, type === 'pointerover');
                };
                if (row && row !== control) change(row);
                change(control);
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
                if (
                    active &&
                    target.matches(
                        'input:not([type="checkbox"],[type="range"],[type="file"]),select,textarea',
                    )
                ) {
                    const field = target.closest<HTMLElement>('.input-wrap, .finder') ?? target;
                    void play(
                        field,
                        { 'border-color': ['var(--edge)', getComputedStyle(field).borderColor] },
                        0.145,
                    );
                }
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
            void surfaceMotion(el, open, above ? 'translateY(5px)' : 'translateY(-5px)', 0.17);
            if (open) {
                stop(el, 'display');
                el.inert = false;
                el.removeAttribute('aria-hidden');
            } else {
                el.inert = true;
                el.setAttribute('aria-hidden', 'true');
                const display = getComputedStyle(el).display;
                void play(el, { display: [display, display], overlay: ['auto', 'auto'] }, 0.155)?.then(() => {
                    el.inert = false;
                    el.removeAttribute('aria-hidden');
                });
            }
        },
        options,
    );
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
            if (CSS.supports('selector(details::details-content)')) {
                if (el.open && el.matches(':focus-within') && !el.querySelector(':scope > summary:focus'))
                    return;
                const resize =
                    CSS.supports('interpolate-size: allow-keywords') && !el.matches('.search-photos');
                void play(
                    el,
                    {
                        opacity: pair(el.open, '0', '1'),
                        'content-visibility': ['visible', 'visible'],
                        ...(resize ? { height: pair(el.open, '0px', 'auto') } : {}),
                    },
                    el.open ? 0.175 : 0.115,
                    { pseudoElement: '::details-content' },
                );
            } else if (el.open) {
                for (const child of el.children)
                    if (child instanceof HTMLElement && child.tagName !== 'SUMMARY')
                        void play(child, { opacity: ['0', '1'] }, 0.165);
            }
        },
        options,
    );
    return () => events.abort();
}
