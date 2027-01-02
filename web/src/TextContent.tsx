import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { fadeIn, play, useChangeMotion } from './motion';
import type { MarkedToken, Token, Tokens } from 'marked';
import type { Run } from './text.worker';

// Only construct elements listed here. Raw HTML remains inert text, images
// use alt text and no link target is ever fetched during rendering.
function markdown(tokens: Token[], depth = 0): ReactNode {
    if (depth >= 30) return null;
    const nested = (tokens: Token[]) => markdown(tokens, depth + 1);
    function render(t: MarkedToken): ReactNode {
        switch (t.type) {
            case 'heading': {
                const Heading = (['h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const)[t.depth - 1];
                return <Heading>{nested(t.tokens)}</Heading>;
            }
            case 'paragraph':
                return <p>{nested(t.tokens)}</p>;
            case 'br':
                return <br />;
            case 'hr':
                return <hr />;
            case 'list':
                return t.ordered ? (
                    <ol start={Number(t.start)}>{nested(t.items)}</ol>
                ) : (
                    <ul>{nested(t.items)}</ul>
                );
            case 'list_item':
                return <li>{nested(t.tokens)}</li>;
            case 'checkbox':
                return <input type="checkbox" aria-label="Task" checked={t.checked} disabled />;
            case 'blockquote':
                return <blockquote>{nested(t.tokens)}</blockquote>;
            case 'strong':
                return <strong>{nested(t.tokens)}</strong>;
            case 'em':
                return <em>{nested(t.tokens)}</em>;
            case 'del':
                return <del>{nested(t.tokens)}</del>;
            case 'code':
                return (
                    <pre>
                        <code>{t.text}</code>
                    </pre>
                );
            case 'codespan':
                return <code>{t.text}</code>;
            case 'image':
                return t.text || '[image]';
            case 'link': {
                let url: URL;
                try {
                    url = new URL(t.href);
                } catch {
                    return nested(t.tokens);
                }
                if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
                    return nested(t.tokens);
                return (
                    <a href={url.href} target="_blank" rel="noopener noreferrer nofollow">
                        {nested(t.tokens)}
                    </a>
                );
            }
            case 'table': {
                function row(cells: Tokens.TableCell[], index: number) {
                    return (
                        <tr key={index}>
                            {cells.map((cell, i) => {
                                const Cell = cell.header ? 'th' : 'td';
                                return <Cell key={i}>{nested(cell.tokens)}</Cell>;
                            })}
                        </tr>
                    );
                }
                return (
                    <table>
                        <thead>{row(t.header, 0)}</thead>
                        <tbody>{t.rows.map(row)}</tbody>
                    </table>
                );
            }
            case 'html':
            case 'escape':
                return t.text;
            case 'text':
                return t.tokens ? nested(t.tokens) : t.text;
            default:
                return null;
        }
    }
    return tokens.map((t, i) => <Fragment key={i}>{render(t as MarkedToken)}</Fragment>);
}

type Result = { tokens?: Token[]; runs?: Run[]; text: string; render: boolean };

export function TextContent({
    text,
    name,
    render = false,
}: {
    text: string;
    name: string;
    render?: boolean;
}) {
    const [result, set] = useState<Result>();
    const extension = name.split('.').at(-1)?.toLowerCase() || '';
    const plain = !render && ['readme', 'license', 'changelog'].includes(extension);
    useEffect(() => {
        if (!text || plain || text.length > 262144) return;
        const worker = new Worker(new URL('./text.worker.ts', import.meta.url), { type: 'module' });
        const stop = () => {
            worker.terminate();
            clearTimeout(timer);
        };
        const timer = setTimeout(() => {
            stop();
            set({ text, render });
        }, 4000);
        worker.onmessage = ({ data }) => {
            stop();
            set({ ...data, text, render });
        };
        worker.onerror = () => {
            stop();
            set({ text, render });
        };
        worker.postMessage({ text, extension, render });
        return stop;
    }, [text, extension, render, plain]);
    const active = result?.text === text && result.render === render ? result : undefined;
    const source = useChangeMotion<HTMLPreElement>(active?.runs, (el) => {
        if (el && active?.runs) void play(el, { opacity: ['0.74', '1'] }, 0.18);
    });
    if (active?.tokens)
        return (
            <article className="markdown-body" ref={fadeIn}>
                {markdown(active.tokens)}
            </article>
        );
    return (
        <>
            {render && (active || text.length > 262144) && (
                <small className="muted">Showing the source for this large or complex document.</small>
            )}
            <pre ref={source} className="text-source" tabIndex={0}>
                {active?.runs?.map(([css, value], i) =>
                    css ? (
                        <span className={css} key={i}>
                            {value}
                        </span>
                    ) : (
                        value
                    ),
                ) ?? text}
            </pre>
        </>
    );
}
