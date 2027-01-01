import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export async function copyText(value: string) {
    try {
        await navigator.clipboard.writeText(value);
        return true;
    } catch {
        return false;
    }
}

export function useCopy(value: string, manual: () => string, saved?: () => void) {
    const [result, setResult] = useState<{ copied: true } | { copied: false; fallback: string }>();
    const request = useRef(0);
    function reset() {
        request.current++;
        setResult(undefined);
    }
    useLayoutEffect(() => {
        setResult(undefined);
        return () => {
            request.current++;
        };
    }, [value]);
    useEffect(() => {
        if (!result?.copied) return;
        const timer = window.setTimeout(() => setResult(undefined), 1000);
        return () => clearTimeout(timer);
    }, [result]);
    async function copy() {
        const id = ++request.current;
        const copied = await copyText(value);
        if (copied) saved?.();
        if (id !== request.current) return;
        setResult(copied ? { copied } : { copied, fallback: manual() });
    }
    return { copy, reset, copied: !!result?.copied, fallback: result?.copied ? undefined : result?.fallback };
}
