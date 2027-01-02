import { AnimatePresence, motion } from 'motion/react';
import { play, ReducedMotion } from './motion';
import { useCopy } from './clipboard';
import type { PasswordPolicy } from './api';
import {
    memo,
    useContext,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type ComponentProps,
    type ReactNode,
} from 'react';
import {
    Check,
    Copy,
    Eye,
    EyeOff,
    ChevronDown,
    CircleAlert,
    CircleCheck,
    Info,
    TriangleAlert,
    type LucideIcon,
} from 'lucide-react';

export function useMediaQuery(query: string) {
    const [matches, update] = useState(() => matchMedia(query).matches);
    useLayoutEffect(() => {
        const media = matchMedia(query);
        const resize = () => update(media.matches);
        resize();
        media.addEventListener('change', resize);
        return () => media.removeEventListener('change', resize);
    }, [query]);
    return matches;
}

const noticeIcons = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert };
export type NoticeStatus = keyof typeof noticeIcons;

export function NoticeIcon({ status }: { status: NoticeStatus }) {
    const Glyph = noticeIcons[status];
    return <Glyph className="notice-icon" data-status={status} aria-hidden="true" />;
}

export function Progress({
    value,
    max = 1,
    ...props
}: Omit<ComponentProps<'progress'>, 'value' | 'max'> & { value?: number; max?: number }) {
    const fill =
        value === undefined ? undefined : Math.min(100, Math.max(0, (100 * value) / (max || 1))) + '% 100%';
    const last = useRef(fill);
    const ref = useRef<HTMLProgressElement>(null);
    useLayoutEffect(() => {
        if (ref.current && fill && last.current && fill !== last.current)
            void play(ref.current, { backgroundSize: [last.current, fill] }, 0.14, {
                ease: 'linear',
                retain: true,
            });
        last.current = fill;
    }, [fill]);
    return <progress {...props} ref={ref} max={max} value={value} style={{ backgroundSize: fill }} />;
}

export function ProgressRing({ percent }: { percent: number }) {
    const circle = useRef<SVGCircleElement>(null);
    const previous = useRef(percent);
    useLayoutEffect(() => {
        if (circle.current && previous.current !== percent)
            void play(
                circle.current,
                { strokeDasharray: [previous.current + ' 100', percent + ' 100'] },
                0.14,
                { ease: 'linear' },
            );
        previous.current = percent;
    }, [percent]);
    return (
        <svg className="progress-ring" viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="16" />
            <circle ref={circle} cx="18" cy="18" r="16" pathLength="100" strokeDasharray={percent + ' 100'} />
        </svg>
    );
}

export function LoadError({ children, retry }: { children: ReactNode; retry: () => void }) {
    return (
        <div className="load-error" role="alert">
            <p>{children}</p>
            <Button tone="secondary" onClick={retry}>
                Try again
            </Button>
        </div>
    );
}

// Start the next page while there are still rows to read. Keep the button
// usable by keyboard and in browsers without IntersectionObserver.
export function MoreFiles({
    cursor,
    loading,
    load,
    className = 'my-1',
}: {
    cursor: string;
    loading: boolean;
    load: (cursor: string) => void;
    className?: string;
}) {
    const button = useRef<HTMLButtonElement>(null);
    const next = useRef(load);
    useLayoutEffect(() => {
        next.current = load;
    });
    useLayoutEffect(() => {
        const target = button.current;
        if (!target || loading || typeof IntersectionObserver === 'undefined') return;
        let active = true;
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!active || !entry.isIntersecting || !entry.boundingClientRect.height) return;
                active = false;
                observer.disconnect();
                next.current(cursor);
            },
            { root: target.closest('.listing, .guest-page'), rootMargin: '0px 0px 640px' },
        );
        observer.observe(target);
        return () => {
            active = false;
            observer.disconnect();
        };
    }, [loading, cursor]);
    return (
        <Button
            ref={button}
            tone="secondary"
            className={className}
            disabled={loading}
            onClick={() => load(cursor)}
        >
            {loading ? 'Loading…' : 'Load more'}
        </Button>
    );
}

type ActionStyle = {
    tone?: 'primary' | 'secondary' | 'quiet' | 'danger';
    compact?: boolean;
    className?: string;
};

function actionStyle({ tone = 'primary', compact, className }: ActionStyle) {
    return ['btn', tone, compact && 'compact', className].filter(Boolean).join(' ');
}

// A listing refresh blocks activation without dimming an otherwise available action.
export function loadingButton(loading: boolean, disabled = false) {
    return { disabled: disabled || loading, 'aria-busy': loading && !disabled };
}

export function Button({
    tone,
    compact,
    className,
    type = 'button',
    ...props
}: ActionStyle & ComponentProps<'button'>) {
    return <button type={type} className={actionStyle({ tone, compact, className })} {...props} />;
}

export function CopyIcon({ copied }: { copied: boolean }) {
    return <Swap state={copied ? 'copied' : 'copy'}>{copied ? <Check /> : <Copy />}</Swap>;
}

export function CopyButton({
    value,
    label,
    confirmation,
    manual,
    compact,
}: {
    value: string;
    label: string;
    confirmation: string;
    manual: () => string;
    compact?: boolean;
}) {
    const { copy, copied, fallback } = useCopy(value, manual);
    return (
        <>
            <Button
                tone="secondary"
                compact={compact}
                className="copy-icon"
                title={label}
                aria-label={label}
                data-success={copied || undefined}
                onClick={copy}
            >
                <CopyIcon copied={copied} />
            </Button>
            <small role="status" className={fallback ? 'order-last basis-full' : 'sr-only'}>
                {copied ? confirmation : fallback}
            </small>
        </>
    );
}

export function ResultButton({
    label,
    pending,
    notice,
    result,
    ...props
}: Pick<ComponentProps<typeof Button>, 'disabled' | 'tone' | 'onClick' | 'type'> & {
    label: string;
    pending?: string;
    notice: string;
    result: string;
}) {
    return (
        <>
            <Button
                {...props}
                className="result-button"
                aria-label={label}
                aria-busy={pending ? true : undefined}
                data-success={!!notice || undefined}
            >
                <Swap state={notice ? 'success' : pending ? 'pending' : 'idle'}>
                    {notice ? (
                        <span className="flex items-center gap-1.5">
                            <Check /> {result}
                        </span>
                    ) : (
                        pending || label
                    )}
                </Swap>
            </Button>
            <span role="status" className="sr-only">
                {notice || pending}
            </span>
        </>
    );
}

export const passwordRequirements = [
    ['Uppercase', 'an uppercase letter', /\p{Lu}/u],
    ['Lowercase', 'a lowercase letter', /\p{Ll}/u],
    ['Digit', 'a digit', /\p{Nd}/u],
    ['Symbol', 'a symbol or punctuation mark', /[\p{P}\p{S}]/u],
] as const;

const requirementList = new Intl.ListFormat('en');

function missingRequirements(policy: PasswordPolicy, value: string) {
    const missing = passwordRequirements
        .filter(([key, , pattern]) => policy[key] && !pattern.test(value))
        .map(([, text]) => text);
    return missing.length ? 'Include ' + requirementList.format(missing) + '.' : '';
}

export function PasswordInput({
    policy,
    onChange,
    value,
    ...props
}: ComponentProps<'input'> & { policy: PasswordPolicy }) {
    const [show, reveal] = useState(false);
    const [invalid, warn] = useState(false);
    const [feedback, describe] = useState('');
    const field = useRef<HTMLInputElement>(null);
    const hint = useId();
    function validate(input: HTMLInputElement) {
        const bytes = new TextEncoder().encode(input.value).length;
        const problems = [];
        if (bytes && bytes < policy.MinBytes) {
            const extra = policy.MinBytes - bytes;
            problems.push('Add at least ' + extra + (extra === 1 ? ' byte.' : ' bytes.'));
        }
        if (bytes > 72)
            problems.push('Remove at least ' + (bytes - 72) + (bytes === 73 ? ' byte.' : ' bytes.'));
        if (bytes) problems.push(missingRequirements(policy, input.value));
        const problem = problems.join(' ').trim();
        input.setCustomValidity(problem);
        describe(bytes ? bytes + ' of 72 bytes. ' + (problem || 'Requirements met.') : '');
        if (!problem) warn(false);
    }
    useLayoutEffect(() => {
        const input = field.current!;
        validate(input);
        const form = input.form;
        const clear = () => {
            reveal(false);
            warn(false);
            describe('');
            input.setCustomValidity('');
        };
        form?.addEventListener('reset', clear);
        return () => form?.removeEventListener('reset', clear);
    }, [value, policy]);
    return (
        <>
            <span className="password-field">
                <input
                    {...props}
                    value={value}
                    ref={field}
                    type={show ? 'text' : 'password'}
                    spellCheck={false}
                    aria-describedby={hint}
                    aria-invalid={invalid}
                    onChange={(e) => {
                        validate(e.currentTarget);
                        onChange?.(e);
                    }}
                    onInvalid={(e) => warn(e.currentTarget.validity.customError)}
                />
                <Icon
                    label={show ? 'Hide password' : 'Show password'}
                    icon={show ? EyeOff : Eye}
                    onClick={() => reveal(!show)}
                />
            </span>
            <small id={hint} role={invalid ? 'alert' : undefined}>
                {feedback ||
                    `Use ${policy.MinBytes === 72 ? 'exactly 72' : policy.MinBytes + '–72'} bytes. Some characters use multiple bytes. ${missingRequirements(policy, '')}`}
            </small>
        </>
    );
}

export function Select(props: ComponentProps<'select'>) {
    return (
        <span className="select-wrap">
            <select {...props} />
            <ChevronDown aria-hidden="true" />
        </span>
    );
}

export function ActionLink({ tone, compact, className, ...props }: ActionStyle & ComponentProps<'a'>) {
    return <a className={actionStyle({ tone, compact, className })} {...props} />;
}

type IconProps = Omit<ComponentProps<'button'>, 'children'> & {
    label: string;
    icon: LucideIcon;
    active?: boolean;
};

export function Swap({ state, children }: { state: string; children: ReactNode }) {
    const reduced = useContext(ReducedMotion);
    return (
        <i className="control-swap" data-state={state}>
            {reduced ? (
                children
            ) : (
                <AnimatePresence initial={false}>
                    <motion.i
                        key={state}
                        initial={{ opacity: 0, scale: 0.88 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.125 } }}
                        transition={{ duration: 0.18, ease: [0.22, 0.58, 0.26, 1] }}
                    >
                        {children}
                    </motion.i>
                </AnimatePresence>
            )}
        </i>
    );
}

const IconGlyph = memo(function IconGlyph({ icon: Glyph }: { icon: LucideIcon }) {
    return (
        <Swap state={Glyph.displayName ?? ''}>
            <Glyph />
        </Swap>
    );
});

export function Icon({ label, icon, active, ...props }: IconProps) {
    return (
        <Button
            tone="quiet"
            title={label}
            aria-label={label}
            className={active ? 'icon-btn active' : 'icon-btn'}
            {...props}
        >
            <IconGlyph icon={icon} />
        </Button>
    );
}

// Native popovers escape the clipping and scrolling of their owning pane.
export function useFilePopover(alignWith?: string) {
    const id = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [open, show] = useState(false);
    const close = () => panel.current?.hidePopover();
    useLayoutEffect(() => {
        if (!open) return;
        const el = panel.current!;
        const anchor = alignWith ? trigger.current!.closest(alignWith) : null;
        const position = () => {
            const rect = trigger.current!.getBoundingClientRect();
            const bounds = anchor?.getBoundingClientRect() ?? rect;
            // A second pane may be stacked below the main folder on phones.
            const above = bounds.top > innerHeight - bounds.bottom;
            el.toggleAttribute('data-above', above);
            const offset = above ? innerHeight - bounds.top : bounds.bottom;
            el.style.setProperty('--anchor', rect.right + 'px');
            el.style.setProperty('--offset', offset + 6 + 'px');
        };
        position();
        el.scrollTop = 0;
        el.querySelector<HTMLElement>('button, a[href]')?.focus({ preventScroll: true });
        window.addEventListener('resize', position);
        const observer = anchor && new ResizeObserver(position);
        if (observer && anchor) observer.observe(anchor);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', position);
        };
    }, [open, alignWith]);
    return { id, trigger, panel, open, show, close };
}

type Choice<T> = { value: T; label: string; icon: LucideIcon };
type SegmentProps<T> = {
    label: string;
    choices: Choice<T>[];
    value: T;
    onChange: (value: T) => void;
};

export function Segments<T extends string>({ label, choices, value, onChange }: SegmentProps<T>) {
    const index = Math.max(
        0,
        choices.findIndex((choice) => choice.value === value),
    );
    const indicator = useRef<HTMLSpanElement>(null);
    const position = 'translateX(' + index * 100 + '%)';
    const last = useRef(position);
    useLayoutEffect(() => {
        if (indicator.current && position !== last.current)
            void play(indicator.current, { transform: [last.current, position] }, 0.225, {
                retain: true,
                nextFrame: true,
            });
        last.current = position;
    }, [position]);
    return (
        <div role="group" className="segments" aria-label={label}>
            <span ref={indicator} aria-hidden="true" style={{ transform: position }} />
            {choices.map((choice) => (
                <Icon
                    key={choice.value}
                    label={choice.label}
                    icon={choice.icon}
                    aria-pressed={choice.value === value}
                    onClick={() => onChange(choice.value)}
                />
            ))}
        </div>
    );
}

type SliderProps = {
    label: string;
    unit: string;
    compact?: boolean;
    min: number;
    max: number;
    value: number;
    onChange: (value: number) => void;
};

export function Slider({ label, unit, compact, min, max, value, onChange }: SliderProps) {
    const fill = ((value - min) / (max - min)) * 100 + '%';
    const backgroundImage = `linear-gradient(to right, var(--control) ${fill}, var(--edge) ${fill})`;
    const input = (
        <input
            type="range"
            aria-label={label}
            aria-valuetext={value + unit}
            min={min}
            max={max}
            value={value}
            style={compact ? undefined : { backgroundImage }}
            onChange={(e) => onChange(e.target.valueAsNumber)}
        />
    );
    if (compact) return input;
    return (
        <label className="slider">
            <span className="between">
                {label}
                <span>
                    {value}
                    {unit}
                </span>
            </span>
            {input}
        </label>
    );
}
