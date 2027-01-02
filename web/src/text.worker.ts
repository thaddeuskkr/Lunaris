// Keep parsers off the UI thread. The host terminates the worker if an
// unfamiliar file needs too much parsing time or its preview is dismissed.
import { marked } from 'marked';
import core from 'highlight.js/lib/core';
import js from 'highlight.js/lib/languages/javascript';
import ts from 'highlight.js/lib/languages/typescript';
import go from 'highlight.js/lib/languages/go';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import ini from 'highlight.js/lib/languages/ini';
import rust from 'highlight.js/lib/languages/rust';
import swift from 'highlight.js/lib/languages/swift';
import java from 'highlight.js/lib/languages/java';
import cpp from 'highlight.js/lib/languages/cpp';
import markdown from 'highlight.js/lib/languages/markdown';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import makefile from 'highlight.js/lib/languages/makefile';
import ruby from 'highlight.js/lib/languages/ruby';
import diff from 'highlight.js/lib/languages/diff';
import php from 'highlight.js/lib/languages/php';
import lua from 'highlight.js/lib/languages/lua';
import kotlin from 'highlight.js/lib/languages/kotlin';
import csharp from 'highlight.js/lib/languages/csharp';
import scss from 'highlight.js/lib/languages/scss';
import properties from 'highlight.js/lib/languages/properties';

for (const [key, grammar] of Object.entries({
    javascript: js,
    typescript: ts,
    go,
    python,
    json,
    xml,
    css,
    bash,
    sql,
    yaml,
    ini,
    rust,
    swift,
    java,
    cpp,
    markdown,
    dockerfile,
    makefile,
    ruby,
    diff,
    php,
    lua,
    kotlin,
    csharp,
    scss,
    properties,
}))
    core.registerLanguage(key, grammar);

export type Run = [string, string];
const aliases: Record<string, string> = {
    jsx: 'js',
    tsx: 'ts',
    vue: 'xml',
    svelte: 'xml',
    zsh: 'bash',
    patch: 'diff',
    mjs: 'js',
    cjs: 'js',
    jsonl: 'json',
    cc: 'cpp',
    h: 'cpp',
    hpp: 'cpp',
    c: 'cpp',
    env: 'ini',
    conf: 'ini',
};
const escapes: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#x27;': "'",
};

// Consume only styled text spans, never HTML. Verify the concatenation
// against the input so a parser disagreement cannot hide or change text.
function highlight(text: string, extension: string) {
    let language = Object.hasOwn(aliases, extension) ? aliases[extension] : extension;
    if (!core.getLanguage(language)) {
        // Detect on a small sample and avoid colouring prose on weak matches.
        const sample = text.slice(0, 8192);
        if (/^\s*(?:\[\s*)?\{\s*"[^"]+"\s*:/.test(sample)) language = 'json';
        else if (/^#!.*\bpython[\d.]*\b|^\s*(?:def\s+\w+|print)\s*\(/.test(sample)) language = 'python';
        else if (/^#!.*\b(ba|z|k)?sh\b/.test(sample)) language = 'bash';
        else if (/^#!.*\bnode\b|^\s*(?:(?:const|let|var)\s+[$\w]+\s*=|console\.\w+\()/.test(sample))
            language = 'javascript';
        else if (/^\s*select\s+\S.*\bfrom\s+\S/i.test(sample)) language = 'sql';
        else if (/^\s*<(?:[a-z][\w:-]*\b|\?xml|!doctype)/i.test(sample)) language = 'xml';
        else {
            // Common words in prose can score as keywords in several grammars.
            if (!/[{}[\]()=<>:#;$]/.test(sample)) return;
            const detected = core.highlightAuto(sample);
            if (!detected.language || detected.relevance < 3) return;
            language = detected.language;
        }
    }
    const { value } = core.highlight(text, { language, ignoreIllegals: true });
    const stack: string[] = [];
    const runs: Run[] = [];
    for (const [match, css] of value.matchAll(/<span class="([\w -]+)">|<\/span>|[^<]+/g)) {
        if (css) stack.push(css);
        else if (match === '</span>') stack.pop();
        else
            runs.push([
                stack.at(-1) || '',
                match.replace(/&(?:amp|lt|gt|quot|#x27);/g, (key) => escapes[key]),
            ]);
        if (runs.length > 12000 || stack.length > 50) return;
    }
    if (!stack.length && runs.map(([, v]) => v).join('') === text) return runs;
}

self.onmessage = ({
    data: { text, extension, render },
}: MessageEvent<{ text: string; extension: string; render: boolean }>) => {
    try {
        if (render) {
            const tokens = marked.lexer(text);
            let count = 0;
            marked.walkTokens(tokens, () => {
                if (++count > 8000) throw new Error('Too many nodes');
            });
            self.postMessage({ tokens });
        } else self.postMessage({ runs: highlight(text, extension) });
    } catch {
        self.postMessage({});
    }
};
