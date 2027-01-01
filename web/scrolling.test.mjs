import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, scrollToEntry } from './testserver.mjs';

await exercise('scrolling', async ({ p, storage, vid, url, api, makePage, shot }) => {
    const viewport = { width: 375, height: 664 };
    const photo = await p.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const folder = join(storage, 'Album');
    await mkdir(folder);
    for (let i = 0; i < 405; i++)
        await writeFile(join(folder, String(i).padStart(3, '0') + '.jpg'), photo, 'base64');
    const album = (await api('files?volume=' + vid)).items[0];
    const share = await api('shares', { id: album.ID, permissions: 1 });
    const list = p.locator('.listing');
    const entries = list.locator('.entry');
    const nearEnd = (panel) =>
        panel.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 280));
    const more = (page) => page.getByRole('button', { name: 'Load more', exact: true });
    const stalled = Promise.withResolvers();
    await p.route(
        '**/thumbnail?*',
        async (route) => {
            await stalled.promise;
            await route.continue();
        },
        { times: 4 },
    );
    let pages = 0;
    const release = Promise.withResolvers();
    await p.route(
        (u) =>
            u.pathname === '/api/v1/files' && !!u.searchParams.get('cursor') && !u.searchParams.has('dirs'),
        async (route) => {
            pages++;
            if (pages === 1) return route.fulfill({ status: 503, json: { error: 'Temporary error' } });
            if (pages === 2) await release.promise;
            await route.continue();
        },
    );
    await p.setViewportSize(viewport);
    await p.goto(url + '/drive/' + vid);
    await list.getByRole('button', { name: 'Album', exact: true }).click();
    await more(p).waitFor();
    const albumURL = p.url();
    const entry = (i) => list.locator('[data-file-index="' + i + '"]');
    const image = (i) => entry(i).locator('img');
    const width = (i) =>
        image(i).evaluate(async (el) => {
            await el.decode();
            return el.naturalWidth;
        });
    try {
        await list.locator('img[src]').nth(3).waitFor();
        assert.equal(await list.locator('img[src]').count(), 4, 'Limit in-flight thumbnails');
        assert.equal(await entry(100).count(), 0, 'Distant thumbnails should wait');
        await entries.first().locator('input[type=checkbox]').check();
        await scrollToEntry(list, 100);
        await entry(100).locator('img[src]').waitFor();
        assert.equal(await width(100), 128, 'Visible images must bypass stalled requests');
        assert.equal(await entry(70).count(), 0, 'Skipped rows should not queue');
        assert.equal(await entry(0).count(), 0, 'Release requests that scrolled away');
    } finally {
        stalled.resolve();
    }
    await list.evaluate((el) => (el.scrollTop = 0));
    await entry(0).locator('img[src]').waitFor();
    assert.equal(await width(0), 128, 'Retry unfinished thumbnails when scrolling back');
    assert.equal(pages, 0);
    await nearEnd(list);
    const retry = list.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await shot(p, 'retry');
    assert.equal(pages, 1, 'A failed page must not loop');
    assert.equal(await list.getAttribute('data-loaded'), '200');
    await retry.click();
    await list.getByRole('button', { name: 'Loading…' }).waitFor();
    await nearEnd(list);
    await shot(p, 'pending');
    const top = await list.evaluate((el) => el.scrollTop);
    assert.equal(pages, 2);
    release.resolve();
    await p.locator('.listing[data-loaded="400"]').waitFor();
    assert.equal(await list.evaluate((el) => el.scrollTop), top);
    await scrollToEntry(list, 0);
    assert(await entry(0).locator('input[type=checkbox]').isChecked());
    await nearEnd(list);
    await p.locator('.listing[data-loaded="405"]').waitFor();
    await scrollToEntry(list, 404);
    assert((await entries.count()) < 40);
    assert.equal(pages, 3);
    assert.equal(await more(p).count(), 0);
    await p.getByRole('button', { name: 'Clear selection' }).click();
    await list.evaluate((el) => (el.scrollTop = 0));
    await p.getByRole('button', { name: 'Grid view' }).click();
    await entry(0).locator('img[src]').waitFor();
    assert.equal(await width(0), 320);

    const guest = await makePage({ viewport });
    await guest.goto(share.url);
    await more(guest).waitFor();
    await nearEnd(guest.locator('.guest-page'));
    await guest.getByRole('link', { name: '399.jpg', exact: true }).waitFor();
    assert.equal(await guest.locator('.guest-name').count(), 400);

    const manual = await makePage({ viewport, storageState: await p.context().storageState() });
    await manual.addInitScript(() => {
        delete window.IntersectionObserver;
    });
    await manual.goto(albumURL);
    await more(manual).press('Enter');
    await manual.locator('.listing[data-loaded="400"]').waitFor();
    await scrollToEntry(manual.locator('.listing'), 399);
});
