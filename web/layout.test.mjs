import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('layout', async ({ p, api, url, storage, vid, makePage }) => {
    await mkdir(join(storage, 'Album'));
    await writeFile(join(storage, 'notes.txt'), 'Notes');
    const { id: second, root } = (await api('admin')).volumes.find((v) => v.name === 'Second');
    const archive = 'Studio archive with original photographs and client deliveries from previous years';
    await api('admin/volume', { id: second, name: archive, root });
    for (const id of [vid, second]) {
        const path = 'rules?volume=' + id;
        await api(path, { ...(await api(path)), Retention: 14 }, 'PUT');
    }
    const touch = await makePage({ hasTouch: true, storageState: await p.context().storageState() });
    for (const [page, width, height, font] of [
        [p, 1320, 840],
        [touch, 1024, 768],
        [touch, 740, 335],
        [touch, 480, 844],
        [touch, 390, 844],
        [touch, 320, 568, '20px'],
    ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width <= 800 ? 'dark' : 'light' });
        async function position(name) {
            const title = page.getByRole('heading', { name, exact: true, level: 1 });
            await title.waitFor();
            await page.evaluate(async (font) => {
                document.documentElement.style.fontSize = font || '';
                await document.fonts.ready;
            }, font);
            const { y } = await title.boundingBox();
            const { x } = await page.locator('.heading:visible').boundingBox();
            const search = await page.locator('header .finder').evaluate((field) => {
                const { x, y, width, height } = field.getBoundingClientRect();
                const icon = field.querySelector('svg').getBoundingClientRect();
                const input = field.querySelector('input').getBoundingClientRect();
                return { x, y, width, height, iconRight: icon.right, textStart: input.left };
            });
            return { x, y, search };
        }
        await page.goto(url + '/drive/' + vid);
        const folder = await position('Projects');
        async function compare(name) {
            const current = await position(name);
            assert.deepEqual(current.search, folder.search, name + ' search at ' + width);
            assert.equal(current.x, folder.x, name + ' gutter at ' + width);
            assert(Math.abs(current.y - folder.y) < 1, name + ' title height at ' + width);
        }
        const actions = page.getByLabel('Actions for notes.txt', { exact: true });
        await actions.waitFor();
        const upload = page.getByRole('button', { name: 'Upload', exact: true });
        const create = page.getByRole('button', { name: 'New', exact: true });
        const gap = (button) => button.evaluate((el) => getComputedStyle(el).columnGap);
        const actionGap = await gap(upload);
        assert.equal(await gap(create), actionGap);
        assert(
            await upload.evaluate((el) => {
                const style = getComputedStyle(el);
                return style.borderWidth === '0px' && !style.boxShadow.includes('inset');
            }),
            'Primary actions should have a solid fill without a permanent ring',
        );
        assert(await create.evaluate((el) => parseFloat(getComputedStyle(el).borderWidth) > 0));
        await create.press('Tab');
        // WebKit on macOS can require Option-Tab to include buttons.
        if (process.platform === 'darwin' && !(await upload.evaluate((el) => el === document.activeElement)))
            await create.press('Alt+Tab');
        assert(
            await upload.evaluate((el) => {
                const style = getComputedStyle(el);
                return (
                    el.matches(':focus-visible') &&
                    style.outlineStyle === 'solid' &&
                    parseFloat(style.outlineWidth) >= 2
                );
            }),
            'Keyboard focus on Upload must remain visible',
        );
        await page.getByLabel('Select notes.txt', { exact: true }).check();
        assert.equal(await gap(page.getByRole('button', { name: 'Download', exact: true })), actionGap);
        await page.getByLabel('Clear selection').click();
        const menu = await actions.boundingBox();
        const list = await page.locator('.list-view:visible').boundingBox();
        assert(menu.x + menu.width <= list.x + list.width);
        if (page === touch) {
            assert(menu.width >= 44 && menu.height >= 44);
            await page.getByLabel('Grid view').tap();
            const box = page.getByLabel('Select notes.txt', { exact: true });
            const hit = await box.boundingBox();
            assert(hit.width >= 44 && hit.height >= 44);
            await box.tap({ position: { x: 4, y: 4 } });
            assert(await box.isChecked());
            await page.getByLabel('Clear selection').tap();
            await page.getByLabel('List view').tap();
        }
        await page.locator('.filename').filter({ hasText: 'Album' }).click();
        await compare('Album');
        const album = await page.locator('h1[title="Album"]').boundingBox();
        assert(album.width >= 56, 'The folder title needs room beside navigation at ' + width);
        await page.getByLabel('Up a folder').click();
        await actions.click();
        await page.getByRole('menuitem', { name: 'File history' }).click();
        await compare('File history');
        await page.getByRole('button', { name: 'All history' }).click();
        await compare('Trash and versions');
        const filters = page.getByRole('group', { name: 'History type' });
        const filterWidths = () =>
            filters.locator('button').evaluateAll((els) => els.map((el) => el.offsetWidth));
        await filters.waitFor();
        const widths = await filterWidths();
        await filters.getByRole('button', { name: 'Versions' }).click();
        assert.deepEqual(await filterWidths(), widths, 'Selecting a filter must not move its neighbours');
        const selector = page.getByLabel('History drive');
        await selector.selectOption(second);
        await page.locator('#history-drive').filter({ hasText: archive }).waitFor();
        await compare('Trash and versions');
        const drive = await selector.boundingBox();
        const refresh = await page.getByLabel('Refresh history').boundingBox();
        if (page === touch) assert(drive.height >= 44);
        assert(drive.x + drive.width <= refresh.x && refresh.x + refresh.width <= width);
        assert(Math.abs(drive.y + drive.height / 2 - refresh.y - refresh.height / 2) < 1);
        assert(await page.locator('.drive-history').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await page.goto(url + '/favourites');
        await compare('Favourites');
        await page.goto(url + '/shared');
        await compare('Shared with me');
        await page.goto(url + '/transfers');
        await compare('Transfers');
    }
    await p.setViewportSize({ width: 810, height: 700 });
    await p.goto(url + '/settings/transfers');
    const policy = p.getByRole('combobox', { name: 'Name conflicts' });
    await policy.waitFor();
    await p.evaluate(() => document.fonts.ready);
    const name = await policy.boundingBox();
    const expiry = await p.getByRole('combobox', { name: 'Expire new uploads' }).boundingBox();
    assert(Math.abs(name.y - expiry.y) < 1 && Math.abs(name.height - expiry.height) < 1);
});
