import { useDialog, DialogLayer } from './DialogLayer';
import { useChangeMotion } from './motion';
import { FoldingBar } from './Reveal';

import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TriangleAlert } from 'lucide-react';
import { Button } from './controls';
import { bytes } from './api';
import './review.css';

type Version = { size: number; dir: boolean; modified: number };
export type Plan = {
    proof: string;
    conflicts: {
        index: number;
        incoming: Version;
        existing: Version;
        replace: boolean;
        pending: boolean;
        webdavLocked?: boolean;
    }[];
    warnings: string[];
};
type Question = { plan: Plan; paths: string[]; action: string; destination: string; retention?: number };
type Props = Question & { answer: (values?: string[]) => void };

export function useFileReview() {
    const [question, ask] = useState<Props>();
    const waiting = useRef<Props['answer'] | undefined>(undefined);
    useLayoutEffect(() => () => waiting.current?.(), []);
    function review(prompt: Question) {
        if (!prompt.plan.warnings.length && !prompt.plan.conflicts.length)
            return Promise.resolve<string[] | undefined>([]);
        if (waiting.current) return Promise.resolve(undefined);
        return new Promise<string[] | undefined>((resolve) => {
            waiting.current = resolve;
            ask({
                ...prompt,
                answer: (values) => {
                    waiting.current = undefined;
                    ask(undefined);
                    resolve(values);
                },
            });
        });
    }
    return { review, dialog: <DialogLayer>{question && <Review {...question} />}</DialogLayer> };
}

function Metadata({ label, entry }: { label: string; entry: Version }) {
    return (
        <div>
            <b>{label}</b>
            <div>{entry.dir ? 'Folder' : bytes(entry.size)}</div>
            <small className="muted">{new Date(entry.modified).toLocaleString()}</small>
        </div>
    );
}

function Review({ plan, paths, action, destination, retention, answer }: Props) {
    const ref = useRef<HTMLDialogElement>(null);
    const [choices, choose] = useState<string[]>(() => plan.conflicts.map(() => 'keep'));
    const [index, show] = useState(0);
    const total = choices.length;
    const conflict = plan.conflicts[index];
    const replacement = choices.includes('replace');
    const [applyAll, apply] = useState(false);
    const choice = choices[index];
    const name = useChangeMotion<HTMLParagraphElement>(index);
    const versions = useChangeMotion<HTMLDivElement>(index);
    const explanation = useChangeMotion<HTMLElement>(choice);
    function set(next: string, all = applyAll) {
        choose((values) =>
            values.map((old, i) =>
                i === index || all ? (next === 'replace' && !plan.conflicts[i].replace ? 'keep' : next) : old,
            ),
        );
    }
    useDialog(ref);
    const title = total
        ? total === 1
            ? 'Name already in use'
            : total + ' name conflicts'
        : 'Review sharing changes';
    return createPortal(
        <dialog
            className="confirmation file-review"
            aria-label={title}
            ref={ref}
            onCancel={(e) => {
                e.preventDefault();
                answer();
            }}
        >
            <div>
                <h2>{title}</h2>
                {destination && (
                    <p className="muted mt-2">
                        {action} · <bdi>{destination}</bdi>
                    </p>
                )}
                {plan.warnings.map((warning) => (
                    <p className="review-warning" key={warning}>
                        <TriangleAlert />
                        {warning}
                    </p>
                ))}
                {conflict && (
                    <>
                        {total > 1 && (
                            <div className="between mt-3">
                                <Button
                                    compact
                                    tone="quiet"
                                    disabled={!index}
                                    onClick={() => show(index - 1)}
                                >
                                    Previous
                                </Button>
                                <small>
                                    {index + 1} of {total}
                                </small>
                                <Button
                                    compact
                                    tone="quiet"
                                    disabled={index === total - 1}
                                    onClick={() => show(index + 1)}
                                >
                                    Next
                                </Button>
                            </div>
                        )}
                        <p className="review-name" ref={name}>
                            <bdi>{paths[conflict.index]}</bdi>
                        </p>
                        {conflict.webdavLocked && (
                            <p className="review-warning">The existing file is locked by WebDAV.</p>
                        )}
                        <div className="file-versions" ref={versions}>
                            <Metadata label="Incoming" entry={conflict.incoming} />
                            <Metadata
                                label={conflict.pending ? 'Also selected' : 'Existing'}
                                entry={conflict.existing}
                            />
                        </div>
                        <div role="group" aria-label="Resolve conflict" className="review-choices">
                            {['keep', 'skip', ...(conflict.replace ? ['replace'] : [])].map((value, i) => (
                                <Button
                                    key={value}
                                    tone="secondary"
                                    aria-pressed={choice === value}
                                    onClick={() => set(value)}
                                >
                                    {['Keep both', 'Skip', 'Replace'][i]}
                                </Button>
                            ))}
                        </div>
                        <small className="muted mt-2" ref={explanation}>
                            {choice === 'keep'
                                ? 'Add a number to the incoming name.'
                                : choice === 'skip'
                                  ? 'Leave the source and destination unchanged.'
                                  : 'Use the incoming file in place of the existing one.'}
                        </small>
                        {total > 1 && (
                            <>
                                <label className="line mt-3">
                                    <input
                                        type="checkbox"
                                        checked={applyAll}
                                        onChange={(e) => {
                                            apply(e.target.checked);
                                            if (e.target.checked) set(choice, true);
                                        }}
                                    />
                                    Apply to all conflicts
                                </label>
                                <small className="muted mt-2">
                                    {['keep', 'skip', 'replace']
                                        .map((v, i) => [
                                            choices.filter((x) => x === v).length,
                                            ['Keep both', 'Skip', 'Replace'][i],
                                        ])
                                        .filter(([n]) => n)
                                        .map(([count, label]) => label + ' ' + count)
                                        .join(' · ')}
                                </small>
                            </>
                        )}
                        <FoldingBar>
                            {replacement && (
                                <p className="review-warning">
                                    <TriangleAlert />
                                    {retention
                                        ? 'Previous versions will be kept for ' + retention + ' days.'
                                        : 'Replaced files will be permanently lost.'}{' '}
                                    This batch cannot be undone.
                                </p>
                            )}
                        </FoldingBar>
                    </>
                )}
                <div className="confirmation-actions">
                    <Button tone="secondary" onClick={() => answer()}>
                        Cancel
                    </Button>
                    <Button tone={replacement ? 'danger' : 'primary'} onClick={() => answer(choices)}>
                        {replacement ? 'Confirm replacement' : total ? 'Apply choices' : action}
                    </Button>
                </div>
            </div>
        </dialog>,
        document.body,
    );
}
