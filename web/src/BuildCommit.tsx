import { Check } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { lunarisIcon, useScheme } from './Branding';
import { useCopy } from './clipboard';
import { reducedMotion } from './motion';

const shown = { opacity: 1, y: 0, transition: { duration: 0.19, delay: 0.06, ease: 'easeOut' } } as const;

export function useBuildCommit(commit?: string) {
    const feedback = useCopy(commit ?? '', () => 'Copy SHA manually');
    const version = commit && <BuildCommit commit={commit} feedback={feedback} />;
    return [version, feedback.reset] as const;
}

function BuildCommit({ commit, feedback }: { commit: string; feedback: ReturnType<typeof useCopy> }) {
    const scheme = useScheme();
    const short = commit.slice(0, 7);
    const { copy, copied, fallback } = feedback;
    const label = (
        <span className="inline-flex items-center gap-1.5 align-middle">
            <img src={lunarisIcon(scheme)} className="size-4" alt="" />
            <span>
                Lunaris <code>{short}</code>
            </span>
        </span>
    );
    if (commit.length !== 40 && commit.length !== 64) return <small className="build-commit">{label}</small>;
    if (fallback)
        return (
            <label className="build-commit">
                {fallback}
                <input
                    autoFocus
                    readOnly
                    aria-label="Full commit SHA"
                    value={commit}
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.currentTarget.select()}
                />
            </label>
        );
    const away = {
        opacity: 0,
        y: reducedMotion() ? 0 : 5,
        transition: { duration: 0.12, ease: 'easeIn' },
    } as const;
    return (
        <>
            <button
                className="build-commit"
                type="button"
                title="Copy full commit SHA"
                aria-label={`Lunaris ${short}, copy full commit SHA`}
                onClick={copy}
            >
                <span className="grid place-items-center" aria-hidden="true">
                    <motion.span
                        className="[grid-area:1/1]"
                        initial={false}
                        animate={copied ? { ...away, y: -away.y } : shown}
                    >
                        {label}
                    </motion.span>
                    <AnimatePresence>
                        {copied && (
                            <motion.span
                                key="copied"
                                className="pointer-events-none flex items-center gap-1.5 [grid-area:1/1]"
                                initial={away}
                                animate={shown}
                                exit={away}
                            >
                                <Check /> Copied
                            </motion.span>
                        )}
                    </AnimatePresence>
                </span>
            </button>
            <span className="sr-only" role="status">
                {copied && 'Full commit SHA copied'}
            </span>
        </>
    );
}
