import { FoldingBar } from './Reveal';
import { useBuildCommit } from './BuildCommit';
import { MotionConfig } from 'motion/react';
import { fadeIn, play, preference, ReducedMotion, reducedMotion } from './motion';
import { installInteractions } from './interactions';
import { paletteStyle, wallpaperStyle } from './palette';
import { LoginHeading, applyMetadata, branding, ProviderLabel, SchemeProvider, useScheme } from './Branding';
import { Button, Icon, ActionLink, LoadError, useMediaQuery } from './controls';
import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { Eye, EyeOff, ArrowRight, LockKeyhole, UserRound } from 'lucide-react';
import { Themes, fontFamily } from './ui';
import { api, ApiError, type Profile, type Item, message, base } from './api';
import { lazyPage } from './LazyPage';
import { engine } from './engine';
import '@fontsource-variable/dm-sans/wght.css';
import '@fontsource-variable/fraunces/wght.css';
import '@fontsource-variable/inter/index.css';
import './style.css';

const Browser = lazyPage(async () => (await import('./Browser')).default);
const Setup = lazyPage(async () => (await import('./Settings')).Setup);
const PublicLink = lazyPage(async () => (await import('./Links')).PublicLink);
const DownloadLink = lazyPage(async () => (await import('./Links')).DownloadLink);
const LinkNotice = lazyPage(async () => (await import('./Links')).LinkNotice);

function Login({
    initialName,
    profile,
    refresh,
}: {
    initialName?: string;
    profile: Profile;
    refresh: () => void;
}) {
    const brand = branding(profile.appearance, useScheme());
    const [version] = useBuildCommit(profile.buildCommit);
    const oidc =
        base +
        '/oidc' +
        (/^\/(item|drive|download|shared)\//.test(location.pathname) || location.pathname === '/shared'
            ? '?return=' + encodeURIComponent(location.pathname)
            : '');
    const [show, toggle] = useState(false),
        [error, set] = useState(''),
        [busy, setBusy] = useState(false);
    useEffect(() => {
        if (profile.oidc && profile.redirect && !location.search.includes('logout')) location.replace(oidc);
    }, [profile]);
    return (
        <main className="login">
            <div className="absolute top-6 right-6">
                <Themes />
            </div>
            <div ref={fadeIn} className="glass login-card">
                <LoginHeading brand={brand} />
                {initialName !== undefined && (
                    <p role="status" className="setup-complete">
                        Setup complete.
                    </p>
                )}
                {!profile.only && (
                    <form
                        className="stack"
                        onSubmit={async (e) => {
                            e.preventDefault();
                            setBusy(true);
                            set('');
                            try {
                                await api('/login', Object.fromEntries(new FormData(e.currentTarget)));
                                history.replaceState(null, '', location.pathname);
                                refresh();
                            } catch (err) {
                                set(message(err));
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        <label>
                            Username
                            <div className="input-wrap">
                                <UserRound />
                                <input
                                    required
                                    name="name"
                                    defaultValue={initialName}
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    autoComplete="username"
                                />
                            </div>
                        </label>
                        <div>
                            <label htmlFor="password">Password</label>
                            <div className="input-wrap">
                                <LockKeyhole />
                                <input
                                    required
                                    name="password"
                                    id="password"
                                    spellCheck={false}
                                    type={show ? 'text' : 'password'}
                                    autoComplete="current-password"
                                />
                                <Icon
                                    label={show ? 'Hide password' : 'Show password'}
                                    icon={show ? EyeOff : Eye}
                                    onClick={() => toggle(!show)}
                                />
                            </div>
                        </div>
                        <FoldingBar>{error && <p role="alert">{error}</p>}</FoldingBar>
                        <Button type="submit" className="login-action" disabled={busy}>
                            {busy ? 'Signing in…' : 'Sign in'}
                            <ArrowRight />
                        </Button>
                    </form>
                )}
                {profile.oidc && !profile.only && <div className="login-divider">or</div>}
                {profile.oidc && (
                    <ActionLink
                        href={oidc}
                        className="login-action"
                        tone={profile.only ? 'primary' : 'secondary'}
                    >
                        <ProviderLabel name={profile.providerName} icon={brand.providerIcon} />
                    </ActionLink>
                )}
            </div>
            {version && <div className="login-version">{version}</div>}
        </main>
    );
}
function App() {
    useLayoutEffect(installInteractions, []);
    // Native fields and script-driven focus can match :focus-visible after a click.
    // Capture before focus moves, including in dialogs and menus outside the workspace.
    useEffect(() => {
        const root = document.documentElement;
        function pointer() {
            root.toggleAttribute('data-pointer', true);
        }
        function keyboard(e: KeyboardEvent) {
            if (e.isComposing || ['Shift', 'Control', 'Alt', 'Meta', 'Unidentified'].includes(e.key)) return;
            // Typing in a field reached by pointer shouldn't bring back its ring.
            if (
                (e.target instanceof HTMLTextAreaElement ||
                    (e.target instanceof HTMLInputElement && e.target.selectionStart !== null)) &&
                !e.ctrlKey &&
                !e.metaKey &&
                (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete')
            )
                return;
            root.removeAttribute('data-pointer');
        }
        document.addEventListener('pointerdown', pointer, true);
        document.addEventListener('keydown', keyboard, true);
        return () => {
            document.removeEventListener('pointerdown', pointer, true);
            document.removeEventListener('keydown', keyboard, true);
        };
    }, []);
    const [initialName, setupComplete] = useState<string>();
    const [p, set] = useState<Profile>(),
        [error, fail] = useState('');
    const scheme = useScheme();
    useLayoutEffect(() => {
        if (p) applyMetadata(p.appearance, !p.user.ID, scheme);
    }, [p, scheme]);
    const pending = useRef<AbortController | null>(null);
    const user = useRef('');
    const previous = useRef('');
    const load = useCallback(() => {
        pending.current?.abort();
        const controller = new AbortController();
        pending.current = controller;
        const { signal } = controller;
        const timeout = window.setTimeout(() => {
            controller.abort();
            fail('The server took too long to respond.');
        }, 30000);
        return api<Profile>('/me', undefined, 'GET', signal)
            .then((p) => {
                if (signal.aborted) return;
                // A local administrator signing in alongside OIDC needs the authenticated
                // page's image policy before opening the Users list.
                const adminLogin = previous.current && !user.current && p.user.Admin && p.oidc;
                if (
                    (user.current && p.user.ID !== user.current) ||
                    (adminLogin && !location.pathname.startsWith('/download/'))
                ) {
                    location.reload();
                    return;
                }
                // Polling often returns the same profile. Avoid reapplying every theme
                // variable and rerendering the workspace when nothing has changed.
                const snapshot = JSON.stringify(p);
                if (snapshot === previous.current) return;
                previous.current = snapshot;
                user.current = p.user.ID;
                const a = p.appearance,
                    s = document.documentElement.style;
                if (p.user.ID) {
                    document.documentElement.dataset.theme = p.preferences.theme;
                    engine.configure(p.preferences.transfers, p.uploadRetries, p.uploadConcurrency);
                }
                for (const key of ['--font', '--heading-font']) s.removeProperty(key);
                for (const [key, value] of Object.entries(paletteStyle(a))) s.setProperty(key, value);
                if (a.Font) s.setProperty('--font', fontFamily(a.Font));
                if (a.HeadingFont) s.setProperty('--heading-font', fontFamily(a.HeadingFont));
                s.setProperty('--wall', wallpaperStyle(a));
                s.setProperty('--opacity', Math.min(100, Math.max(80, a.Opacity)) + '%');
                s.setProperty('--blur', a.Blur + 'px');
                set(p);
            })
            .catch((e) => {
                if (!signal.aborted) fail(message(e));
            })
            .finally(() => {
                clearTimeout(timeout);
                if (pending.current === controller) pending.current = null;
            });
    }, []);
    useEffect(() => {
        load();
        function sync() {
            if (!document.hidden && !pending.current) load();
        }
        const timer = setInterval(sync, 15000);
        document.addEventListener('visibilitychange', sync);
        return () => {
            pending.current?.abort();
            clearInterval(timer);
            document.removeEventListener('visibilitychange', sync);
        };
    }, [load]);
    // An empty root keeps the same startup surface through route resolution.
    if (!p && !error) return null;
    if (!p)
        return (
            <main className="p-6">
                <LoadError
                    retry={() => {
                        fail('');
                        load();
                    }}
                >
                    {error}
                </LoadError>
            </main>
        );
    if (p.setup)
        return (
            <Setup
                profile={p}
                onComplete={(name) => {
                    setupComplete(name);
                    load();
                }}
            />
        );
    if (!p.user.ID && location.pathname.startsWith('/s/')) return <PublicLink profile={p} />;
    if (!p.user.ID) return <Login initialName={initialName} profile={p} refresh={load} />;
    return <Workspace profile={p} reload={load} />;
}

// Resolve a bookmark once at startup. Subsequent navigation stays in Browser
// so transfers, selection and listing state survive page changes.
function Workspace({ profile, reload }: { profile: Profile; reload: () => void }) {
    const [{ start, volumes }] = useState(() => ({ start: location.pathname, volumes: profile.volumes }));
    const [target, setTarget] = useState<{ volume: string; item: Item }>();
    const [unavailable, fail] = useState<'missing' | 'retry'>();
    const [attempt, retry] = useState(0);
    useEffect(() => {
        if (!start.startsWith('/item/')) return;
        const controller = new AbortController();
        api<{ volume: string; item: Item }>('/items/' + start.slice(6), undefined, 'GET', controller.signal)
            .then(setTarget)
            .catch((e) => {
                if (!controller.signal.aborted)
                    fail(e instanceof ApiError && [403, 404, 400].includes(e.status) ? 'missing' : 'retry');
            });
        return () => controller.abort();
    }, [start, attempt]);
    if (unavailable === 'retry')
        return (
            <LinkNotice back>
                <LoadError
                    retry={() => {
                        fail(undefined);
                        retry(attempt + 1);
                    }}
                >
                    Couldn’t reach this item. Check your connection and try again.
                </LoadError>
            </LinkNotice>
        );
    if (start.startsWith('/download/')) return <DownloadLink id={start.slice(10)} />;
    if (start.startsWith('/item/') && !target && !unavailable) return null;
    const volume = start.startsWith('/drive/') ? start.slice(7) : target?.volume;
    if (unavailable || (volume && !volumes?.some((v) => v.ID === volume)))
        return <LinkNotice back>That item is unavailable or you don’t have access.</LinkNotice>;
    return <Browser profile={profile} reload={reload} initialVolume={volume} initialItem={target?.item} />;
}
window.setTimeout(() => {
    const status = document.querySelector<HTMLElement>('#root:empty + .startup');
    if (!status) return;
    if (reducedMotion()) status.style.opacity = '1';
    else void play(status, { opacity: ['0', '1'] }, 0.16, { retain: true });
}, 450);

function Root() {
    const reduced = useMediaQuery(preference.media);
    return (
        <MotionConfig reducedMotion="user">
            <ReducedMotion value={reduced}>
                <SchemeProvider>
                    <App />
                </SchemeProvider>
            </ReducedMotion>
        </MotionConfig>
    );
}

createRoot(document.getElementById('root')!).render(<Root />);
