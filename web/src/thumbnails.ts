// Native lazy loading can queue dozens of full photo decodes during a flick.
// Keep a short lookahead per pane and choose visible images before nearby ones.
function thumbnailQueue(root: Element) {
    const limit = 4;
    const waiting = new Set<HTMLImageElement>();
    const active = new Set<HTMLImageElement>();
    function fill() {
        if (!waiting.size || active.size >= limit) return;
        const viewport = root.getBoundingClientRect();
        const visible: HTMLImageElement[] = [];
        const nearby: HTMLImageElement[] = [];
        for (const image of waiting) {
            const rect = image.getBoundingClientRect();
            (rect.bottom > viewport.top && rect.top < viewport.bottom ? visible : nearby).push(image);
        }
        for (const image of [...visible, ...nearby]) {
            if (active.size >= limit) break;
            waiting.delete(image);
            active.add(image);
            image.src = image.dataset.src!;
        }
    }
    const observer = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                const image = entry.target as HTMLImageElement;
                if (entry.isIntersecting && root.contains(image)) {
                    if (!image.hasAttribute('src')) waiting.add(image);
                } else {
                    waiting.delete(image);
                    // A slow row we passed should not block the new viewport.
                    // Keep observing so it can start again on the way back.
                    if (active.delete(image)) image.removeAttribute('src');
                }
            }
            fill();
        },
        { root, rootMargin: '240px 0px' },
    );
    return (image: HTMLImageElement) => {
        function remove() {
            observer.unobserve(image);
            waiting.delete(image);
            image.removeEventListener('load', finish);
            image.removeEventListener('error', finish);
            if (active.delete(image)) queueMicrotask(fill);
        }
        function finish() {
            if (image.hasAttribute('src')) remove();
        }
        image.addEventListener('load', finish);
        image.addEventListener('error', finish);
        observer.observe(image);
        return remove;
    };
}

const queues = new WeakMap<Element, ReturnType<typeof thumbnailQueue>>();

export function loadThumbnail(image: HTMLImageElement | null) {
    if (!image) return;
    const root = image.closest('.listing');
    if (!root || typeof IntersectionObserver === 'undefined') {
        image.loading = 'lazy';
        image.src = image.dataset.src!;
        return;
    }
    let queue = queues.get(root);
    if (!queue) {
        queue = thumbnailQueue(root);
        queues.set(root, queue);
    }
    return queue(image);
}
