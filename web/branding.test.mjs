import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise('branding', async ({ p, url, api, makePage, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const icon = '.brand img';
    const preview = '.brand-preview .login-mark img';
    const touch = 'link[rel="apple-touch-icon"]';
    const tab = 'link[rel="icon"]';
    const expectImage = async (page, selector, src) =>
        page.waitForFunction(
            ([selector, src]) => {
                const el = document.querySelector(selector);
                return el?.getAttribute(el.tagName === 'LINK' ? 'href' : 'src') === src;
            },
            [selector, src],
        );
    async function publish(label, colour) {
        const picker = p.waitForEvent('filechooser');
        await button('Choose image for ' + label.toLowerCase()).click();
        await (
            await picker
        ).setFiles({
            name: 'icon.svg',
            mimeType: 'image/svg+xml',
            buffer: Buffer.from(
                `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="${colour}"/></svg>`,
            ),
        });
        await button('Publish image').click();
        await p.getByText(label + ' updated', { exact: true }).waitFor();
        return (await api('me')).appearance;
    }
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url + '/admin/branding');
    await expectImage(p, icon, '/moon.svg');
    await expectImage(p, preview, '/moon.svg');
    await shot(p, 'light');
    const headingInk = () => p.locator('.brand-preview h1').evaluate((el) => getComputedStyle(el).color);
    const lightInk = await headingInk();
    await button('Dark preview').press('Enter');
    await expectImage(p, preview, '/moon-dark.svg');
    await expectImage(p, icon, '/moon.svg');
    await shot(p, 'dark-preview');
    assert.notEqual(await headingInk(), lightInk);
    // The same SVG URL for both themes can leave Safari showing navy on dark.
    await p.emulateMedia({ colorScheme: 'dark' });
    for (const selector of [icon, tab, touch]) await expectImage(p, selector, '/moon-dark.svg');
    await p.emulateMedia({ colorScheme: 'light' });
    for (const selector of [icon, tab, touch]) await expectImage(p, selector, '/moon.svg');
    await p.getByLabel('Application name').fill('Draft name');
    const { DarkIcon } = await publish('Application icon (dark)', 'white');
    assert.match(DarkIcon, /^\/api\/v1\/dark-icon\?v=/);
    await button('Light preview').click();
    await expectImage(p, preview, DarkIcon);
    await expectImage(p, icon, DarkIcon);
    const { Icon } = await publish('Application icon (light)', 'navy');
    await expectImage(p, icon, Icon);
    await expectImage(p, tab, Icon);
    await button('Dark preview').click();
    await expectImage(p, preview, DarkIcon);
    await expectImage(p, icon, Icon);
    assert.equal(await p.getByLabel('Application name').inputValue(), 'Draft name');
    await p.emulateMedia({ colorScheme: 'dark' });
    await expectImage(p, icon, DarkIcon);
    await expectImage(p, tab, DarkIcon);
    await expectImage(p, touch, DarkIcon);
    await p.getByRole('link', { name: 'Sign-in', exact: true }).click();
    await p.getByLabel('Enable OpenID Connect').check();
    await button('Light preview').click();
    const { ProviderIcon } = await publish('Provider icon (light)', 'navy');
    await button('Dark preview').click();
    await expectImage(p, '.provider-preview img', ProviderIcon);
    const { DarkProviderIcon } = await publish('Provider icon (dark)', 'white');
    assert.match(DarkProviderIcon, /^\/api\/v1\/dark-provider-icon\?v=/);
    await expectImage(p, '.provider-preview img', DarkProviderIcon);
    await p.setViewportSize({ width: 375, height: 812 });
    await p.locator('.provider-preview').scrollIntoViewIfNeeded();
    await shot(p, 'provider-mobile');
    await button('Discard').click();
    const profile = await api('me');
    assert.equal(profile.appearance.AppName, '');
    assert.equal(profile.appearance.DarkProviderIcon, DarkProviderIcon);
    await api('preferences/theme', JSON.stringify('light'), 'PUT');
    const response = await p.goto(url + '/admin/branding');
    assert((await response.text()).includes(`rel="apple-touch-icon" href="${Icon}"`));
    await expectImage(p, icon, Icon);
    await shot(p, 'mobile');
    // Simulate an enabled provider without connecting to one.
    const guest = await makePage({ colorScheme: 'dark' });
    const publicProfile = await (await guest.request.get(url + '/api/v1/me')).json();
    await guest.route('**/api/v1/me', (route) => route.fulfill({ json: { ...publicProfile, oidc: true } }));
    await guest.goto(url);
    for (const [theme, app, provider] of [
        ['system', DarkIcon, DarkProviderIcon],
        ['light', Icon, ProviderIcon],
        ['dark', DarkIcon, DarkProviderIcon],
    ]) {
        await guest.getByLabel(theme + ' theme', { exact: true }).click();
        await expectImage(guest, '.login-mark img', app);
        await expectImage(guest, '.login-action img', provider);
        if (publicProfile.buildCommit)
            await expectImage(guest, '.build-commit img', theme === 'light' ? '/moon.svg' : '/moon-dark.svg');
        await expectImage(guest, touch, app);
    }
    await button('Reset application icon (light)').click();
    await button('Reset').click();
    await expectImage(p, icon, DarkIcon);
    await button('Dark preview').click();
    await button('Reset application icon (dark)').click();
    await button('Reset').click();
    await expectImage(p, icon, '/moon.svg');
    await expectImage(p, preview, '/moon-dark.svg');
    await guest.unroute('**/api/v1/me');
    await guest.reload();
    await expectImage(guest, '.login-mark img', '/moon-dark.svg');
    await guest.getByLabel('light theme', { exact: true }).click();
    await expectImage(guest, '.login-mark img', '/moon.svg');
});
