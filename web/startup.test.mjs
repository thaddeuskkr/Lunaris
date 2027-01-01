import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

async function checkBuildCommit(page, container, action, commit, icon) {
    await action.waitFor();
    const label = container.locator('.build-commit');
    if (!commit) {
        assert.equal(await label.count(), 0);
        return;
    }
    assert.match(commit, /^[0-9a-f]{7,64}$/);
    assert.equal(await label.textContent(), 'Lunaris ' + commit.slice(0, 7));
    const mark = label.locator('img');
    assert.equal(await mark.getAttribute('src'), icon);
    assert.equal(await mark.getAttribute('alt'), '');
    const image = await mark.boundingBox();
    const code = await label.locator('code').boundingBox();
    assert(image.width > 0 && image.x + image.width < code.x);
    assert(Math.abs(image.y + image.height / 2 - code.y - code.height / 2) < 3);
    const placement = await label.boundingBox();
    const row = await action.boundingBox();
    assert(placement.x >= row.x + row.width || placement.y >= row.y + row.height);
    const copy = container.getByRole('button', { name: /copy full commit SHA/i });
    if (commit.length !== 40 && commit.length !== 64) {
        assert.equal(await copy.count(), 0);
        return;
    }
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => (window.copiedSHA = text) },
        });
    });
    await label.locator('code').click();
    await container.getByText('Full commit SHA copied').waitFor();
    await label.getByText('Copied', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.copiedSHA), commit);
    assert(await container.isVisible());
    assert.equal(await page.getByRole('dialog').count(), 0);
    await label.getByText('Copied', { exact: true }).waitFor({ state: 'detached', timeout: 2000 });

    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await copy.press('Enter');
    const field = container.getByLabel('Full commit SHA', { exact: true });
    await field.waitFor();
    assert.equal(await field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), commit);
}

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

    // The public link request can start after the 450 ms loading delay on a busy runner.
    // Pause before navigation so the initial state is observable on every route.
    await p.clock.install();
    async function pending(page, href, path, theme) {
        await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
        const { promise, resolve } = Promise.withResolvers();
        await page.route('**/api/v1/' + path, resolve, { times: 1 });
        await page.goto(href);
        await page.clock.fastForward(449);
        const opacity = await page.locator('.startup').evaluate((el) => getComputedStyle(el).opacity);
        assert.equal(opacity, '0');
        await page.clock.resume();
        const route = await promise;
        assert.equal(await page.locator('.login-card').count(), 0);
        const state = await page.evaluate(() => {
            const body = getComputedStyle(document.body);
            return [
                document.querySelector('meta[name="color-scheme"]').content,
                body.backgroundImage,
                body.backgroundColor,
            ];
        });
        assert.deepEqual(state, [
            theme,
            'none',
            theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(25, 28, 37)',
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

    // Exercise the actual embedded build, including the Vite-generated gzip files.
    for (const selector of ['script[type=module]', 'link[rel=stylesheet]']) {
        const href = await p
            .locator(selector)
            .first()
            .evaluate((el) => el.src || el.href);
        const asset = (encoding) => p.request.get(href, { headers: { 'Accept-Encoding': encoding } });
        const [gzip, plain] = await Promise.all([asset('gzip'), asset('identity')]);
        assert.equal(gzip.headers()['content-encoding'], 'gzip');
        assert.equal(plain.headers()['content-encoding'], undefined);
        assert.equal(gzip.headers()['content-type'], plain.headers()['content-type']);
        assert.match(gzip.headers()['cache-control'], /immutable/);
        assert.match(plain.headers()['vary'], /Accept-Encoding/);
        // Playwright decodes the response bodies, but keeps the original wire lengths.
        assert(Number(gzip.headers()['content-length']) < Number(plain.headers()['content-length']));
        assert.deepEqual(await gzip.body(), await plain.body());
    }
    for (const path of ['/', '/api/v1/me']) {
        const response = await p.request.get(url + path);
        assert.match(response.headers()['cache-control'], /no-store/);
    }

    const { buildCommit } = await api('me');
    // CI exercises the binary copied out of the verification image.
    if (process.env.GITHUB_SHA) assert.equal(buildCommit, process.env.GITHUB_SHA);
    const menu = p.locator('#account-menu');
    await p.locator('.person').click();
    const signOut = menu.getByRole('button', { name: 'Sign out', exact: true });
    await checkBuildCommit(p, menu, signOut, buildCommit, '/moon-dark.svg');
    if (buildCommit) {
        // Leaving the manual copy field must not move the menu between pointer down and click.
        await menu.getByRole('button', { name: /^Appearance/ }).click();
        await menu.getByRole('group', { name: 'Colour theme' }).waitFor();
        await p.keyboard.press('Escape');
        await menu.locator('.build-commit code').waitFor();
    }
    await p.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });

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
    await guest.clock.install();
    const link = await pending(guest, share.url, 'public/*', 'light dark');
    await shot(guest, 'mobile');
    await link.continue();
    await guest.locator('.guest-page').waitFor();
    assert(await guest.locator('.startup').isHidden());
});

await exercise('deferred-pages', async ({ p, url, vid, api, makePage }) => {
    const login = await makePage({ colorScheme: 'light' });
    const signedOut = await (await login.request.get(url + '/api/v1/me')).json();
    assert.equal(signedOut.buildCommit, (await api('me')).buildCommit);
    await login.goto(url);
    const screen = login.locator('.login');
    if (signedOut.buildCommit) {
        const version = screen.locator('.build-commit');
        await version.waitFor();
        for (const viewport of [login.viewportSize(), { width: 375, height: 812 }]) {
            await login.setViewportSize(viewport);
            const box = await version.boundingBox();
            assert(Math.abs(viewport.width - box.x - box.width) < 32);
            assert(Math.abs(viewport.height - box.y - box.height) < 32);
            const card = await screen.locator('.login-card').boundingBox();
            assert(box.x >= card.x + card.width || box.y >= card.y + card.height);
        }
    }
    await checkBuildCommit(
        login,
        screen,
        screen.locator('.login-action').last(),
        signedOut.buildCommit,
        '/moon.svg',
    );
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
    await p.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    assert.deepEqual(listings, []);
    await p.getByLabel('Back to files', { exact: true }).press('Enter');
    await p.locator('.listing').getByText('Album', { exact: true }).waitFor();
    assert.equal(listings.length, 1);
});
