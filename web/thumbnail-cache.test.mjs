import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('thumbnail-cache', async ({ p, url, storage, api, vid, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const cache = p.locator('.thumbnail-cache');
    const limit = p.getByLabel('Cache limit (MB)', { exact: true });
    const clear = button('Clear cache');
    const meter = cache.getByRole('progressbar');
    const save = async () => {
        const payload = p.waitForResponse(
            (r) => r.request().method() === 'PUT' && r.url().endsWith('/admin/settings'),
        );
        await button('Save').click();
        assert((await payload).ok());
        await button('Save').waitFor({ state: 'hidden' });
    };
    const center = () => cache.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const photo = await p.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const file = join(storage, 'Garden.jpg');
    await writeFile(file, photo, 'base64');
    await api('index', { volume: vid });
    await p.goto(url + '/admin/server');
    await p.getByRole('tab', { name: 'Thumbnails' }).click();
    await meter.waitFor();
    assert.equal(await limit.inputValue(), '512');
    await cache.getByText('2 thumbnails').waitFor();
    assert((await meter.evaluate((el) => el.value)) > 0);
    for (const value of ['', '-1', '1.5', '1048577']) {
        await limit.fill(value);
        assert.equal(await limit.evaluate((el) => el.validity.valid), false);
    }
    await limit.fill('1');
    await save();
    await cache.getByText(/of 1 MB used/).waitFor();
    await center();
    await shot(p, 'desktop');
    await p.reload();
    assert.equal(await limit.inputValue(), '1');
    await p.setViewportSize({ width: 375, height: 664 });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await center();
    await shot(p, 'mobile');
    await limit.fill('0');
    await save();
    await cache.getByText('Disk caching is off.').waitFor();
    await limit.fill('24');
    await center();
    await shot(p, 'draft');
    await clear.click();
    const dialog = p.getByRole('dialog', { name: 'Clear thumbnail cache?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.equal((await api('admin/thumbnail-cache')).entries, 2);
    await clear.click();
    await shot(p, 'confirm');
    await dialog.getByRole('button', { name: 'Clear cache' }).click();
    await cache.getByText('0 B used').waitFor();
    await cache.getByText('Thumbnail cache cleared').waitFor();
    await clear.getByText('Cleared', { exact: true }).waitFor();
    await cache.getByText('0 thumbnails').waitFor();
    await shot(p, 'cleared');
    assert.equal(await limit.inputValue(), '24');
    assert.equal((await api('admin/settings')).settings.ThumbnailCacheMB, 0, 'Clear saved unrelated changes');
    assert(await clear.isDisabled());
    assert.equal((await readFile(file)).toString('base64'), photo);
    await button('Discard').click();
    assert.equal(await limit.inputValue(), '0');
    await limit.fill('2');
    await save();
    await cache.getByText('2 thumbnails').waitFor();
    assert.equal(await meter.evaluate((el) => el.max), 2 * 1024 * 1024);
    await center();
    await shot(p, 'resumed');
    await clear.click();
    await dialog.getByRole('button', { name: 'Clear cache' }).click();
    await cache.getByText('0 B of 2 MB used').waitFor();
    assert.equal(await meter.evaluate((el) => el.value), 0);
    assert.equal(await limit.inputValue(), '2');

    // A second admin updates the limit while this tab has a different draft.
    await limit.fill('10');
    const { settings } = await api('admin/settings');
    await api('admin/settings', { ...settings, ThumbnailCacheMB: 0 }, 'PUT');
    await button('Save').click();
    const conflict = p.getByRole('group', { name: 'Thumbnail cache limit' });
    await conflict.getByRole('radio', { name: 'Latest saved Off' }).waitFor();
    await conflict.getByRole('radio', { name: 'My draft 10 MB' }).check();
    await button('Apply to draft').click();
    await cache.getByText('Disk caching is off.').waitFor();
    assert.equal(await limit.inputValue(), '10');
    await save();
    assert.equal((await api('admin/thumbnail-cache')).limit, 10 * 1024 * 1024);
    await cache.locator('summary').click();
    await cache.getByRole('combobox', { name: /Scan for/ }).selectOption(vid);
    const scan = p.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/admin/thumbnail-cache'),
    );
    await button('Generate missing').click();
    assert((await scan).ok());
    await center();
    await shot(p, 'scan');
});
