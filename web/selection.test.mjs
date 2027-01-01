import { exercise, scrollToEntry } from './testserver.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

await exercise('selection-drive-switch', async ({ p, url, vid, storage, volumes }) => {
    const home = volumes.find((v) => v.Personal).ID;
    await writeFile(join(storage, 'Shared.txt'), 'shared');
    await writeFile(join(storage, '.lunaris-homes', home, 'Personal.txt'), 'private');
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Select Shared.txt', { exact: true }).check();
    const button = (name) => p.getByRole('button', { name, exact: true });
    const select = button('Select all');
    const opacity = () => select.evaluate((el) => getComputedStyle(el).opacity);
    const ready = await opacity();

    // Hold the new listing so even a fast local response exposes the intermediate state.
    const { promise, resolve } = Promise.withResolvers();
    await p.route(
        (u) =>
            u.pathname === '/api/v1/files' &&
            u.searchParams.get('volume') === home &&
            !u.searchParams.has('dirs'),
        resolve,
        { times: 1 },
    );
    await button('Private files').click();
    const request = await promise;
    assert(await select.isDisabled());
    assert.equal(await opacity(), ready, 'Select all dimmed during navigation');
    await request.continue();
    await button('Personal.txt').waitFor();
    assert.equal(await opacity(), ready);
    await select.press('Enter');
    await button('All items').click();
    await p.locator('.chosen').getByText('Personal.txt', { exact: true }).waitFor();
});

await exercise('selection', async ({ p, url, storage, other, vid, volumes, shot, makePage }) => {
    const folder = 'Delivery/Final/Client proofs for review';
    await mkdir(join(storage, folder), { recursive: true });
    for (let n = 0; n < 252; n++)
        await writeFile(join(storage, folder, 'Frame-' + String(n).padStart(3, '0') + '.jpg'), 'proof');
    await writeFile(join(other, 'Delivery.txt'), 'test');
    const drive = url + '/drive/' + vid;
    const btn = (name, page = p) => page.getByRole('button', { name, exact: true });
    await p.setViewportSize({ width: 375, height: 664 });
    await p.goto(drive);
    for (const name of folder.split('/')) await btn(name, p.locator('.listing')).click();
    await btn('Load more').waitFor();
    await btn('Final', p.locator('.crumbs')).waitFor();
    await btn('Upload').click();
    await p
        .locator('.menu-heading')
        .getByText('Upload to Projects/' + folder)
        .waitFor();
    await shot(p, 'destination');
    await p.keyboard.press('Escape');
    const listing = p.locator('.listing');
    const bar = p.locator('.selection');
    const size = listing.locator('.row-size').first();
    await size.waitFor();
    await btn('View and sort').click();
    await p.getByRole('menuitem', { name: 'List columns' }).click();
    await p.getByText(/Date and Type are hidden/).waitFor();
    const column = p.locator('.folder-options').getByLabel('Size');
    await column.uncheck();
    await size.waitFor({ state: 'hidden' });
    await column.check();
    await size.waitFor();
    await btn('Close view options').click();
    const geometry = () =>
        listing.evaluate((el) => [
            el.offsetTop,
            el.clientWidth,
            el.clientHeight,
            el.scrollTop,
            el.closest('.body').scrollTop,
        ]);
    for (const width of [375, 1024, 1320]) {
        const height = width === 375 ? 664 : 812;
        await p.setViewportSize({ width, height });
        await p.emulateMedia({ colorScheme: width === 1024 ? 'light' : 'dark', reducedMotion: 'reduce' });
        for (const view of ['List', 'Grid']) {
            await btn(view + ' view').click();
            await listing.evaluate((el) => (el.scrollTop = 0));
            await shot(p, width + '-' + view);
            const before = await geometry();
            for (const name of ['New', 'Upload']) {
                const box = await btn(name).boundingBox();
                assert(box.y >= 0 && box.y + box.height <= height, name + ' clipped');
            }
            const first = listing.locator('input[type=checkbox]').first();
            await first.check();
            await bar.waitFor();
            await shot(p, width + '-' + view + '-one');
            assert.deepEqual(await geometry(), before);
            const rect = await bar.boundingBox();
            assert(rect.y + rect.height <= height - 8);
            const summary = bar.locator('.selection-summary');
            const verifyLines = async () => {
                if (width === 375) {
                    const bounds = await bar.boundingBox();
                    assert(bounds.height <= 76, 'Keep the mobile paging bar to two compact rows');
                    const all = bar.locator('.all-results');
                    if (await all.isVisible()) {
                        const link = await all.boundingBox();
                        const status = await summary.boundingBox();
                        assert(link.x + link.width <= status.x, 'Keep the summary beside Select all');
                        assert(link.width >= 44 && link.height >= 44);
                        for (const action of await bar.locator('button:visible:not(.all-results)').all()) {
                            const box = await action.boundingBox();
                            assert(box.height >= 44 && box.width >= 44);
                            assert(
                                box.x + box.width <= link.x || box.x >= link.x + link.width,
                                'The Select all tap target overlaps an action',
                            );
                        }
                    }
                    return;
                }
                const pane = await p.locator('.file-area').boundingBox();
                const bounds = await bar.boundingBox();
                assert(
                    Math.abs(bounds.x - pane.x) < 1 && Math.abs(bounds.width - pane.width) < 1,
                    'Bar must span the pane',
                );
                const center = ({ y, height }) => y + height / 2;
                for (const selector of ['.selection-count', '.selection-actions', '.icon-btn']) {
                    const box = await bar.locator(selector).boundingBox();
                    assert(Math.abs(center(box) - center(bounds)) < 1, 'Selection alignment of ' + selector);
                }
                assert(
                    await summary.evaluate(
                        (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
                    ),
                );
                const count = await bar.locator('b').boundingBox();
                const status = await summary.boundingBox();
                assert(status.y > count.y && status.y + status.height < count.y + count.height * 2.6);
                const all = bar.locator('.all-results');
                if (await all.isVisible()) {
                    const box = await all.boundingBox();
                    assert(Math.abs(box.y + box.height / 2 - status.y - status.height / 2) < 3);
                }
            };
            await verifyLines();
            await btn('Select all 252 items').click();
            await bar.getByText('252 selected', { exact: true }).waitFor();
            await shot(p, width + '-' + view + '-all');
            await verifyLines();
            assert.deepEqual(await geometry(), before);
            await btn('Clear selection').click();
            assert.deepEqual(await geometry(), before);
            await listing.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 320));
            await p.locator('.listing[data-loaded="252"]').waitFor();
            await scrollToEntry(listing, 251);
            const last = listing.locator('[data-file-index="251"]');
            await last.locator('input[type=checkbox]').check();
            await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
            const row = await last.boundingBox();
            assert(row.y + row.height <= (await bar.boundingBox()).y + 1, 'Last item obscured by selection');
            await btn('Clear selection').click();
            await p.reload();
            await btn('Load more').waitFor();
        }
    }
    const phone = await makePage({
        viewport: { width: 812, height: 375 },
        hasTouch: true,
        storageState: await p.context().storageState(),
    });
    await phone.goto(drive);
    await btn('Split view', phone).click();
    await phone.getByLabel('Second drive').selectOption(volumes.find((v) => v.Name === 'Second').ID);
    await btn('Delivery.txt', phone).waitFor();
    await shot(phone, 'landscape-split');
    for (const file of ['Delivery', 'Delivery.txt']) {
        const box = await btn(file, phone.locator('.listing')).boundingBox();
        assert(box.y + box.height <= 375, 'Hidden row ' + file + ' at ' + box.y);
    }
    // A 13 mini loses another 110px to Safari's landscape tab and address bars.
    await phone.setViewportSize({ width: 812, height: 265 });
    const tools = btn('Folder tools', phone);
    await tools.click();
    await btn('New', phone).waitFor();
    await tools.click();
    // Wait for the final display change on both toolbars before comparing row positions.
    await phone.waitForFunction(() =>
        [
            ...document.querySelectorAll(
                '.body > .titlebar, .second-pane .other-path, .second-pane .other-sort:not(:has(.btn:not(.icon-btn)))',
            ),
        ].every((el) => getComputedStyle(el).display === 'none'),
    );
    const second = phone.locator('.second-pane');
    const file = btn('Delivery.txt', second);
    const before = await file.boundingBox();
    await second.getByLabel('Select Delivery.txt').check();
    await shot(phone, 'short-landscape');
    const after = await file.boundingBox();
    const popup = await second.locator('.selection').boundingBox();
    assert.equal(before.y, after.y);
    assert(after.y + after.height <= popup.y && popup.y + popup.height <= 265);
});
