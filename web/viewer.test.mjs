import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, scrollToEntry } from './testserver.mjs';

async function checkImageZoom(page, shot, name) {
    const area = page.locator('.zoom-area');
    await area.locator('img').evaluate((img) => img.decode());
    await area.hover();
    const fit = await area.boundingBox();
    const x = Math.round(fit.x + fit.width * 0.57);
    const y = Math.round(fit.y + fit.height * 0.35);
    const reset = page.getByRole('button', { name: 'Fit image', exact: true });
    const wheel = async (delta, expected) => {
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, delta);
        await page.keyboard.up('Control');
        await reset.filter({ hasText: expected + '%' }).waitFor();
    };
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -100);
    await page.mouse.click(x, y, { button: 'middle' });
    assert.deepEqual(await area.boundingBox(), fit);
    await wheel(-100, 125);
    await wheel(-100, 150);
    const zoomed = await area.boundingBox();
    // The 3:2 photo is height-limited on desktop and width-limited on the phone.
    const scale = Math.min(fit.width / 3, fit.height / 2) * 1.5;
    assert(Math.abs(zoomed.width - Math.max(fit.width, scale * 3)) < 2);
    assert(Math.abs(zoomed.height - Math.max(fit.height, scale * 2)) < 2);
    const anchorX = zoomed.x + zoomed.width / 2 + (x - fit.x - fit.width / 2) * 1.5;
    const anchorY = zoomed.y + zoomed.height / 2 + (y - fit.y - fit.height / 2) * 1.5;
    assert(Math.abs(anchorX - x) < 2, 'Horizontal zoom anchor moved');
    if (zoomed.height > fit.height) assert(Math.abs(anchorY - y) < 2, 'Vertical zoom anchor moved');
    const cursor = () => area.evaluate((el) => getComputedStyle(el).cursor);
    assert.equal(await cursor(), 'grab');
    await page.mouse.down();
    await page.mouse.move(x + 32, y - 28, { steps: 4 });
    assert.equal(await cursor(), 'grabbing');
    await page.mouse.up();
    await page.mouse.move(x, y);
    assert.equal(await cursor(), 'grab');
    const moved = await area.boundingBox();
    assert(Math.abs(moved.x - zoomed.x - 32) < 2, 'Horizontal pan');
    assert(Math.abs(moved.y - zoomed.y + (zoomed.height > fit.height ? 28 : 0)) < 2, 'Vertical pan');
    await shot(page, name);
    await wheel(100, 125);
    await wheel(-8, 127);
    const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
    await zoomIn.click();
    assert.equal(await reset.textContent(), '150%');
    // A burst can arrive before React paints. At either limit the browser must
    // still leave the page scale alone while Ctrl is held over the photo.
    for (const [deltaY, limit, label] of [
        [-100, 400, 'Zoom in'],
        [100, 50, 'Zoom out'],
    ]) {
        const consumed = await area.evaluate((el, deltaY) => {
            const options = { deltaY, ctrlKey: true, bubbles: true, cancelable: true };
            for (let i = 0; i < 16; i++) {
                if (el.dispatchEvent(new WheelEvent('wheel', options))) return false;
            }
            return true;
        }, deltaY);
        assert(consumed);
        await reset.filter({ hasText: limit + '%' }).waitFor();
        assert(await page.getByRole('button', { name: label, exact: true }).isDisabled());
    }
    await reset.click();
    await area.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
    assert.deepEqual(await area.boundingBox(), fit);
}

await exercise('viewer', async ({ p, api, url, vid, storage, shot, makePage }) => {
    const folder = '2026-12-18';
    const names = ['KIOXIA SINGAPORE 26004286.pdf', 'Men I Trust – Show Me How.flac'];
    for (const name of names) await writeFile(join(storage, name), '');
    await mkdir(join(storage, folder));
    const images = await p.evaluate(() =>
        [false, true].map((portrait) => {
            const canvas = document.createElement('canvas');
            canvas.width = portrait ? 320 : 960;
            canvas.height = portrait ? 480 : 640;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = portrait ? 'teal' : 'indigo';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/jpeg').split(',')[1];
        }),
    );
    const frame = (i) => 'DSC_' + String(i).padStart(4, '0') + '.JPG';
    for (const name of ['A.jpg', 'B.jpg', 'C.jpg'])
        await writeFile(join(storage, name), Buffer.from(images[0], 'base64'));
    const shared = (await api('files?volume=' + vid)).items.find((item) => item.Name === 'A.jpg');
    const share = await api('shares', { id: shared.ID, permissions: 3 });
    const { id: reader } = await api('admin/user', { name: 'reader', password: 'temporary reader password' });
    await api('direct-shares', { ids: [shared.ID], recipients: [reader] });
    for (let i = 0; i < 202; i++)
        await writeFile(join(storage, folder, frame(i)), Buffer.from(images[i % 2], 'base64'));
    const button = (name) => p.getByRole('button', { name, exact: true });
    const tile = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    await button('Grid view').click();
    const icon = tile(folder).locator('.folder');
    await icon.waitFor();
    assert.equal(await icon.locator('img').count(), 0);
    for (const width of [1230, 390]) {
        await p.setViewportSize({ width, height: 800 });
        await tile(folder).hover();
        await shot(p, 'grid-' + width);
        for (const name of names) {
            const suffix = tile(name).locator('.file-label > span:nth-child(2)');
            assert(await suffix.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name + ' clipped');
            assert.equal(await tile(name).locator('.file-label').textContent(), name);
        }
    }
    // Only the height of the front flap changes. The tab and width stay fixed.
    if (await p.evaluate(() => matchMedia('(hover: hover)').matches)) {
        const scale = await icon.evaluate((el) => {
            const matrix = new DOMMatrix(getComputedStyle(el, '::after').transform);
            return [matrix.a, matrix.d];
        });
        assert.equal(scale[0], 1);
        assert(scale[1] >= 0.9 && scale[1] < 1);
    }
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await tile(folder).hover();
    assert.equal(await icon.evaluate((el) => getComputedStyle(el, '::after').transform), 'none');
    const photo = tile('A.jpg');
    await photo.getByRole('img', { name: /Shared directly/ }).waitFor();
    await photo.getByRole('img', { name: /Your public links/ }).waitFor();
    for (const [width, height, size] of [
        [1400, 840],
        [320, 568, 'Home'],
        [744, 375, 'End'],
    ]) {
        if (size) {
            await button('View and sort').click();
            await p.getByRole('menuitem', { name: 'Thumbnail size' }).click();
            await p.getByRole('slider', { name: 'Thumbnail size' }).press(size);
            await button('Close view options').click();
        }
        await p.setViewportSize({ width, height });
        await shot(p, 'spacing-' + width);
        const overlaps = await photo.evaluate((el) => {
            const artwork = el.querySelector('.thumb').getBoundingClientRect();
            return [
                ...el.closest('.entry').querySelectorAll('input, .more, .link-indicator svg, .file-label'),
            ]
                .filter((node) => {
                    const rect = node.getBoundingClientRect();
                    return (
                        rect.top < artwork.bottom &&
                        rect.bottom > artwork.top &&
                        rect.left < artwork.right &&
                        rect.right > artwork.left
                    );
                })
                .map((node) => node.outerHTML);
        });
        assert.deepEqual(overlaps, [], 'Thumbnail collision at ' + width);
        if (width === 320) {
            const sizes = p.locator('.grid-view .entry > span:nth-child(4)');
            assert(
                await sizes.evaluateAll((els) =>
                    els.every(
                        (el) =>
                            el.getBoundingClientRect().bottom <
                            el.parentElement.getBoundingClientRect().bottom,
                    ),
                ),
                'File size clipped in a scrolling grid',
            );
        }
    }
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.setViewportSize({ width: 402, height: 800 });
    await tile(folder).click();
    await p.locator('.heading .folder-count').getByText('200 of 202 items').waitFor();
    for (const width of [402, 390, 375, 320]) {
        await p.setViewportSize({ width, height: 800 });
        await shot(p, 'folder-' + width);
        const heading = p.getByRole('heading', { name: folder, exact: true });
        assert(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Clipped at ' + width);
    }
    await p.setViewportSize({ width: 1440, height: 840 });
    await tile(frame(0)).click();
    const current = async (i) => {
        await p.getByRole('heading', { name: frame(i) }).waitFor();
        const preview = p.locator('.viewer .preview');
        assert.equal(await preview.count(), 1);
        const image = preview.locator('img:not([aria-hidden])');
        await image.evaluate((el) => el.decode());
        assert.equal(await image.getAttribute('alt'), frame(i));
        assert(
            await image.evaluate(
                (el) =>
                    el.clientHeight === el.closest('.preview').clientHeight &&
                    el.clientWidth === el.closest('.preview').clientWidth,
            ),
        );
    };
    await current(0);
    await checkImageZoom(p, shot, 'zoom');
    const guest = await makePage({ reducedMotion: 'reduce', viewport: { width: 390, height: 800 } });
    await guest.goto(share.url);
    await checkImageZoom(guest, shot, 'guest-zoom');
    await guest.close();
    // The histogram and preview change together. Neither should leave behind
    // siblings when stepping, including while the histogram is still loading.
    await button('Histogram').click();
    await p.getByLabel('Histogram for ' + frame(0), { exact: true }).waitFor();
    await p.setViewportSize({ width: 750, height: 278 });
    await shot(p, 'landscape-histogram');
    const photoBox = await p.locator('.viewer .preview').boundingBox();
    const chart = await p.locator('.viewer .histogram').boundingBox();
    assert(photoBox.height >= 95 && photoBox.x + photoBox.width < chart.x);
    for (let i = 1; i <= 5; i++) await button('Next file').click();
    await current(5);
    await p.getByLabel('Histogram for ' + frame(5), { exact: true }).waitFor();
    assert.equal(await p.locator('.viewer .histogram').count(), 1);
    await button('Histogram').click();
    await current(5);
    await p.setViewportSize({ width: 1440, height: 840 });
    await button('Zoom in').click();
    // Use a fresh, uncached frame to simulate a slow image.
    const stalled = Promise.withResolvers();
    await p.route('**/files/*?preview', (route) => stalled.resolve(route), { times: 1 });
    await button('Next file').click();
    const timeout = setTimeout(() => stalled.reject(new Error('Missing preview request')), 9000);
    const request = await stalled.promise.finally(() => clearTimeout(timeout));
    try {
        for (let i = 7; i <= 12; i++) await p.keyboard.press('ArrowRight');
        await current(12);
    } finally {
        await request.continue();
    }
    await shot(p, 'desktop');
    await current(12);
    await p.setViewportSize({ width: 390, height: 800 });
    await p.emulateMedia({ colorScheme: 'light' });
    await button('Previous file').click();
    await current(11);
    await shot(p, 'mobile');
    await p.keyboard.press('ArrowLeft');
    await current(10);
    // WebKit rejects a history write for every image in a rapid burst.
    // A delayed recent-items write should not stall navigation or allow
    // hundreds of newer writes to race it.
    const held = Promise.withResolvers();
    const started = Promise.withResolvers();
    const writes = [];
    await p.route('**/api/v1/recent', async (route) => {
        const req = route.request();
        if (req.method() === 'POST') {
            writes.push(req.postDataJSON());
            if (writes.length === 1) {
                started.resolve();
                await held.promise;
            }
        }
        await route.continue();
    });
    try {
        // The recent-items queue batches for up to 250 ms. Hold the first
        // write before sending the burst, even on fast runners.
        await p.keyboard.press('ArrowRight');
        const deadline = setTimeout(() => started.reject(new Error('Missing recent write')), 9000);
        await started.promise.finally(() => clearTimeout(deadline));
        for (let i = 12; i <= 120; i++) await p.keyboard.press('ArrowRight');
        await current(120);
        assert.equal(writes.length, 1);
    } finally {
        held.resolve();
    }
    const path = async () => {
        const src = await p.locator('.viewer .preview img:not([aria-hidden])').getAttribute('src');
        return '/item/' + src.split('/').pop().split('?')[0];
    };
    await p.waitForURL(url + (await path()));
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('ArrowRight');
    await current(122);
    const last = await path();
    await p.goBack();
    await scrollToEntry(p.locator('.directory .listing'), 122);
    await tile(frame(122)).waitFor();
    await p.goForward();
    await current(122);
    assert.equal(new URL(p.url()).pathname, last);
    await p.keyboard.press('Escape');
    await p.route(
        (url) => url.pathname === '/api/v1/files' && !!url.searchParams.get('cursor'),
        (route) => route.fulfill({ status: 503, json: { error: 'Listing unavailable' } }),
        { times: 1 },
    );
    await scrollToEntry(p.locator('.directory .listing'), 199);
    await tile(frame(199)).click();
    await button('Retry loading files').click();
    await current(199);
    await button('Next file').click();
    await current(200);
    await button('Next file').click();
    await current(201);
    assert(await button('Next file').isDisabled());
    await p.setViewportSize({ width: 1440, height: 840 });
    await p.getByRole('link', { name: 'Recent', exact: true }).click();
    const recent = p.locator('.favourites .filename');
    await recent.first().waitFor();
    assert.equal(await recent.count(), 100);
    assert(writes.some(({ ids }) => ids?.length > 1));
    for (let i = 0; i < 3; i++)
        assert.equal(await recent.nth(i).locator('.file-label').textContent(), frame(201 - i));
    // Clearing while an open is still being recorded must leave Recent empty.
    const release = Promise.withResolvers();
    const methods = [];
    await p.route('**/api/v1/recent', async (route) => {
        const method = route.request().method();
        methods.push(method);
        if (method === 'POST') await release.promise;
        await route.continue();
    });
    try {
        const opening = p.waitForRequest((r) => r.url().endsWith('/recent') && r.method() === 'POST');
        await recent.first().click();
        await opening;
        await button('Back to Recent').click();
        await button('Clear recent items').click();
        const dialog = p.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Clear recent items' }).click();
        assert.equal(await dialog.getAttribute('aria-busy'), 'true');
        assert(!methods.includes('DELETE'));
    } finally {
        release.resolve();
    }
    await p.getByRole('heading', { name: 'No recent items' }).waitFor();
    assert(methods.includes('DELETE'));
    assert.deepEqual(await api('recent'), []);
});
