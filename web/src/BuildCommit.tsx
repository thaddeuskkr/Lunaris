import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { lunarisIcon, useScheme } from './Branding';
import { reducedMotion } from './motion';

type CopyStatus = 'copied' | 'manual';

const shown = { opacity: 1, y: 0, transition: { duration: 0.19, delay: 0.06, ease: 'easeOut' } } as const;

export function useBuildCommit(commit?: string) {
    const [status, setStatus] = useState<CopyStatus>();
    useEffect(() => {
        if (status !== 'copied') return;
        const timer = window.setTimeout(() => setStatus(undefined), 2200);
        return () => clearTimeout(timer);
    }, [status]);
    const version = commit && <BuildCommit commit={commit} status={status} onStatus={setStatus} />;
    return [version, () => setStatus(undefined)] as const;
}

function BuildCommit({
    commit,
    status,
    onStatus,
}: {
    commit: string;
    status?: CopyStatus;
    onStatus: (status: CopyStatus) => void;
}) {
    const scheme = useScheme();
    const short = commit.slice(0, 7);
    const copied = status === 'copied';
    const label = (
        <span className="inline-flex items-center gap-1.5 align-middle">
            <img src={lunarisIcon(scheme)} className="size-4" alt="" />
            <span>
                Lunaris <code>{short}</code>
            </span>
        </span>
    );
    if (commit.length !== 40 && commit.length !== 64) return <small className="build-commit">{label}</small>;
    if (status === 'manual')
        return (
            <label className="build-commit">
                Copy SHA manually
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
    async function copy() {
        try {
            await navigator.clipboard.writeText(commit);
            onStatus('copied');
        } catch {
            onStatus('manual');
        }
    }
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
