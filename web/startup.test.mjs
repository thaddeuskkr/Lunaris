import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise('startup', async ({ p, api, url, vid, makePage, shot }) => {
    const settings = (await api('admin/settings')).settings;
    settings.Appearance.Background = '#ce683a';
    settings.Appearance.Opacity = 86;
    await api('admin/settings', settings, 'PUT');
    await api('preferences/theme', JSON.stringify('dark'), 'PUT');
    await p.emulateMedia({ colorScheme: 'light' });
    const wallpaper = [];
    p.on('request', (r) => {
        if (r.url().endsWith('/dusk.svg')) wallpaper.push(r.url());
    });

    // Hold the actual response so we can inspect the loading state without
    // racing a local request or assuming how fast a particular device boots.
    async function pending(page, href, path, theme) {
        const { promise, resolve } = Promise.withResolvers();
        await page.route('**/api/v1/' + path, resolve, { times: 1 });
        await page.goto(href);
        const route = await promise;
        assert.equal(await page.locator('.login-card').count(), 0);
        const state = await page.evaluate(() => {
            const body = getComputedStyle(document.body);
            const status = getComputedStyle(document.querySelector('.startup'));
            return [
                document.querySelector('meta[name="color-scheme"]').content,
                body.backgroundImage,
                body.backgroundColor,
                status.opacity,
            ];
        });
        assert.deepEqual(state, [
            theme,
            'none',
            theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(25, 28, 37)',
            '0',
        ]);
        await page.waitForFunction(
            () => getComputedStyle(document.querySelector('.startup')).opacity === '1',
        );
        assert(await page.getByRole('status').filter({ hasText: 'Loading…' }).isVisible());
        return route;
    }
    let polls = 0;
    p.on('request', (r) => {
        if (r.url().endsWith('/api/v1/me')) polls++;
    });
    const me = await pending(p, url, 'me', 'dark');
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await shot(p, 'slow');
    assert.equal(polls, 1);
    await me.fulfill({ status: 503, json: { error: 'Server unavailable' } });
    await p.getByText('Server unavailable').waitFor();
    await p.getByRole('button', { name: 'Try again' }).press('Enter');
    await p.locator('.shell').waitFor();
    assert(await p.locator('.startup').isHidden());
    assert.equal(
        await p.evaluate(() => getComputedStyle(document.body).backgroundColor),
        'rgb(206, 104, 58)',
    );
    assert.deepEqual(wallpaper, []);

    await api('files', { volume: vid, op: 'mkdir', paths: ['Album'] });
    const { folderID } = await api('files?volume=' + vid + '&path=Album');
    await api('preferences/theme', JSON.stringify('light'), 'PUT');
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const item = await pending(p, url + '/item/' + folderID, 'items/' + folderID, 'light');
    assert.equal(await p.locator('.startup').evaluate((el) => el.getAnimations().length), 0);
    await item.continue();
    await p.locator('.shell').waitFor();
    assert(await p.locator('.startup').isHidden());

    // API redirects must stop at the original request. The normal
    // startup retry should still work once the proxy responds directly.
    const redirected = await makePage();
    const destination = url + '/settings/account';
    const forwarded = [];
    redirected.on('request', (request) => {
        if (request.url() === destination) forwarded.push(request.method());
    });
    await redirected.route('**/api/v1/me', (route) => route.continue({ url: url + '/settings/appearance' }), {
        times: 1,
    });
    await redirected.goto(url);
    await redirected.getByRole('button', { name: 'Try again' }).click();
    await redirected.locator('.login-card').waitFor();
    assert.deepEqual(forwarded, []);
    await redirected.close();

    const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
    const guest = await makePage({ viewport: { width: 375, height: 812 }, colorScheme: 'dark' });
    const link = await pending(guest, share.url, 'public/*', 'light dark');
    await shot(guest, 'mobile');
    await link.continue();
    await guest.locator('.guest-page').waitFor();
    assert(await guest.locator('.startup').isHidden());
});

await exercise('deferred-pages', async ({ p, url, vid, api, makePage }) => {
    const login = await makePage();
    await login.goto(url);
    await login.locator('.login-card').waitFor();
    const pages = await login.evaluate(() =>
        performance
            .getEntriesByType('resource')
            .map((entry) => entry.name)
            .filter((name) => /\/assets\/(Browser|Panels|Settings|Links)-.*\.js$/.test(name)),
    );
    assert.deepEqual(pages, []);
    await login.close();

    await api('files', { volume: vid, op: 'mkdir', paths: ['Album'] });
    const listings = [];
    p.on('request', (request) => {
        const { pathname, searchParams } = new URL(request.url());
        if (pathname === '/api/v1/files' && searchParams.has('watch')) listings.push(request.url());
    });
    // A stale bundle can lose a lazy chunk during deployment.
    await p.route('**/assets/Panels-*.js', (route) => route.abort());
    await p.goto(url + '/admin');
    const reload = p.getByRole('button', { name: 'Reload page' });
    await reload.waitFor();
    await p.unroute('**/assets/Panels-*.js');
    await reload.press('Enter');
    await p.getByRole('button', { name: 'Add user' }).waitFor();
    assert.deepEqual(listings, []);
    await p.getByLabel('Back to files', { exact: true }).press('Enter');
    await p.locator('.listing').getByText('Album', { exact: true }).waitFor();
    assert.equal(listings.length, 1);
});
