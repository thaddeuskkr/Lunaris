import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Button } from './controls';

// A cached tab can outlive its server's bundle. Keep the rest of the workspace usable.
function PageUnavailable() {
    return (
        <div className="load-error" role="alert">
            <p>Couldn’t load this page. Check your connection and reload when transfers have finished.</p>
            <Button tone="secondary" onClick={() => location.reload()}>
                Reload page
            </Button>
        </div>
    );
}

export function lazyPage<Props extends object>(
    load: () => Promise<ComponentType<Props>>,
    fallback: ReactNode = null,
) {
    const Page = lazy(async () => {
        try {
            return { default: await load() };
        } catch {
            return { default: PageUnavailable };
        }
    });
    return function LazyPage(props: Props) {
        return (
            <Suspense fallback={fallback}>
                <Page {...props} />
            </Suspense>
        );
    };
}
