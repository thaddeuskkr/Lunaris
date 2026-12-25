import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
    Eye,
    EyeOff,
    ChevronDown,
    CircleAlert,
    CircleCheck,
    Info,
    TriangleAlert,
    type LucideIcon,
} from 'lucide-react';

const noticeIcons = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleAlert };
export type NoticeStatus = keyof typeof noticeIcons;

export function NoticeIcon({ status }: { status: NoticeStatus }) {
    const Glyph = noticeIcons[status];
    return <Glyph className="notice-icon" data-status={status} aria-hidden="true" />;
}

export function ProgressRing({ percent }: { percent: number }) {
    return (
        <svg className="progress-ring" viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="16" />
            <circle cx="18" cy="18" r="16" pathLength="100" strokeDasharray={percent + ' 100'} />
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

type ActionStyle = {
    tone?: 'primary' | 'secondary' | 'quiet' | 'danger';
    compact?: boolean;
    className?: string;
};

function actionStyle({ tone = 'primary', compact, className }: ActionStyle) {
    return ['btn', tone, compact && 'compact', className].filter(Boolean).join(' ');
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

export function PasswordInput({ onChange, value, ...props }: ComponentProps<'input'>) {
    const [show, reveal] = useState(false);
    const [invalid, warn] = useState(false);
    const [length, setLength] = useState(0);
    const field = useRef<HTMLInputElement>(null);
    const hint = useId();
    function validate(input: HTMLInputElement) {
        const bytes = new TextEncoder().encode(input.value).length;
        setLength(bytes);
        const problem = bytes > 72 || (bytes > 0 && bytes < 12);
        input.setCustomValidity(problem ? 'Password must contain 12–72 bytes.' : '');
        if (!problem) warn(false);
    }
    useLayoutEffect(() => {
        const input = field.current!;
        validate(input);
        const form = input.form;
        const clear = () => {
            reveal(false);
            warn(false);
            setLength(0);
            input.setCustomValidity('');
        };
        form?.addEventListener('reset', clear);
        return () => form?.removeEventListener('reset', clear);
    }, [value]);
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
                {length === 0 ? (
                    'Use 12–72 bytes. Some characters use multiple bytes.'
                ) : (
                    <>
                        {length} of 72 bytes.{' '}
                        {length < 12
                            ? 'Add at least ' + (12 - length) + (length === 11 ? ' byte.' : ' bytes.')
                            : length > 72
                              ? 'Remove at least ' + (length - 72) + (length === 73 ? ' byte.' : ' bytes.')
                              : 'Length accepted.'}
                    </>
                )}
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

export function Icon({ label, icon: Glyph, active, ...props }: IconProps) {
    return (
        <Button
            tone="quiet"
            title={label}
            aria-label={label}
            className={active ? 'icon-btn active' : 'icon-btn'}
            {...props}
        >
            <Glyph />
        </Button>
    );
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
    return (
        <div role="group" className="segments" aria-label={label}>
            <span aria-hidden="true" style={{ transform: 'translateX(' + index * 100 + '%)' }} />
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
    min: number;
    max: number;
    value: number;
    onChange: (value: number) => void;
};

export function Slider({ label, unit, min, max, value, onChange }: SliderProps) {
    const fill = ((value - min) / (max - min)) * 100 + '%';
    return (
        <label className="slider">
            <span className="between">
                {label}
                <span>
                    {value}
                    {unit}
                </span>
            </span>
            <input
                type="range"
                aria-label={label}
                aria-valuetext={value + unit}
                min={min}
                max={max}
                value={value}
                style={{
                    backgroundImage:
                        'linear-gradient(to right, var(--control) ' + fill + ', var(--edge) ' + fill + ')',
                }}
                onChange={(e) => onChange(e.target.valueAsNumber)}
            />
        </label>
    );
}
