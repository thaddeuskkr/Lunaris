import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise('administration', async ({ p, url, api, shot }) => {
    const link = (name) => p.getByRole('link', { name, exact: true });
    const button = (name) => p.getByRole('button', { name, exact: true });
    const nav = p.locator('aside .admin-links');
    const admin = url + '/admin/';
    const pages = ['Appearance', 'Branding', 'Sign-in', 'Server'];
    async function active(name) {
        await p.waitForURL(admin + name.toLowerCase());
        await p.getByRole('heading', { name, level: 1, exact: true }).waitFor();
        assert.equal(await link(name).getAttribute('aria-current'), 'page');
        await p.waitForFunction((name) => document.title.startsWith(name + ' · Administration · '), name);
    }
    await p.goto(admin + 'appearance');
    await active('Appearance');
    assert.deepEqual(await nav.locator('a span').allTextContents(), [
        'Overview',
        'Users',
        'Groups',
        'Volumes',
        'Audit log',
        'Email',
        ...pages,
    ]);
    await p.getByLabel('Heading font', { exact: true }).fill('Georgia');
    await link('Branding').press('Enter');
    await active('Branding');
    await p.getByLabel('Application name').fill('Projects');
    await p.goBack();
    await active('Appearance');
    assert.equal(await p.getByLabel('Heading font', { exact: true }).inputValue(), 'Georgia');
    await p.goForward();
    await active('Branding');
    assert.equal(await p.getByLabel('Application name').inputValue(), 'Projects');
    assert.equal(await nav.locator('[data-modified]').count(), 2);
    await shot(p, 'desktop');
    const dialogs = [];
    p.once('dialog', async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
    });
    await link('Volumes').click();
    assert.deepEqual(dialogs, ['Discard unsaved changes?']);
    await active('Branding');
    await button('Discard').click();
    await nav.locator('[data-modified]').waitFor({ state: 'detached' });
    await button('Collapse sidebar').click();
    await link('Sign-in').click();
    await active('Sign-in');
    await shot(p, 'compact');
    await button('Expand sidebar').click();
    await p.setViewportSize({ width: 320, height: 568 });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    for (const name of pages) {
        await p.goto(admin + name.toLowerCase());
        await active(name);
        await p.locator('#settings-form').waitFor();
        const bounds = await link(name).boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= 321 && bounds.height >= 44, name);
        assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    await shot(p, 'mobile');
    const tabs = p.locator('.admin-tabs');
    for (const size of ['120%', '']) {
        await p.evaluate((size) => (document.documentElement.style.fontSize = size), size);
        assert(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth));
        assert(
            await tabs
                .locator('a')
                .evaluateAll((links) =>
                    links.every((el) => el.clientHeight >= 44 && el.scrollWidth <= el.clientWidth),
                ),
        );
    }
    await p.getByLabel('Session lifetime in hours').fill('9000');
    await link('Appearance').click();
    await button('Save').click();
    await active('Server');
    await p.locator('input[name=hours]:focus').waitFor();
    await button('Discard').click();
    await p.setViewportSize({ width: 390, height: 450 });
    await p.goto(admin + 'volumes');
    await active('Volumes');
    await p.evaluate(() => (document.documentElement.style.fontSize = '21px'));
    const tabHeight = (await tabs.boundingBox()).height;
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    const name = p.getByLabel('Name', { exact: true });
    await name.fill('Project files');
    await button('Save details').waitFor();
    await shot(p, 'short-editor');
    assert.equal((await tabs.boundingBox()).height, tabHeight);
    const field = await name.boundingBox();
    assert(field.y >= (await tabs.boundingBox()).y + tabHeight);
    assert(field.y + field.height <= (await p.locator('.save-bar').boundingBox()).y);
    await button('Discard').click();
    await p.locator('.save-bar').waitFor({ state: 'detached' });
    const reader = { name: 'reader', password: 'test non-admin password' };
    await api('admin/user', reader);
    await api('login', reader);
    await p.goto(admin + 'server');
    await p.locator('.listing').waitFor();
    assert.equal(await p.locator('#settings-form').count(), 0);
    assert(!p.url().includes('/admin/'));
});
