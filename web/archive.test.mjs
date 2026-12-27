import { exercise } from './testserver.mjs';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
await exercise('archive', async ({ p, url, vid, storage, shot }) => {
    await mkdir(join(storage, 'Images'));
    const long = 'Original delivery with colour adjustments and the complete publishing checklist.pdf';
    for (const f of [long, 'Second.txt']) await writeFile(join(storage, 'Images', f), f);
    await mkdir(join(storage, 'Documents'));
    for (let i = 0; i < 151; i++)
        await writeFile(join(storage, 'Documents', 'Record ' + i + '.txt'), 'Record');
    const r = await p.request.post(url + '/api/v1/archive', {
        headers: { 'X-Lunaris': '1' },
        data: { volume: vid, paths: ['Images', 'Documents'] },
    });
    assert(r.ok());
    await writeFile(join(storage, 'Exports.zip'), await r.body());
    await p.goto(url + '/drive/' + vid);
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    await btn('Exports.zip').click();
    await p.getByRole('checkbox', { name: /Select all \d+ entries including folder contents/ }).waitFor();
    for (const [width, height] of [
        [594, 368],
        [667, 375],
        [382, 580],
    ]) {
        await p.setViewportSize({ width, height });
        await shot(p, 'contents-' + width);
        const list = await p.locator('.archive-rows').boundingBox();
        const row = await p.locator('.archive-row').first().boundingBox();
        assert(list.height >= row.height, 'Cannot see a single archive entry at ' + width);
    }

    await btn('Documents', p.locator('.archive-rows')).click();
    await btn('Show more').waitFor();
    assert.equal(await p.locator('.archive-row').count(), 150);
    await p.getByLabel('Select all 151 entries', { exact: true }).check();
    await p.getByText(/151 selected/).waitFor();
    await btn('Clear').click();
    await btn('Up in archive').click();
    await btn('Images', p.locator('.archive-rows')).click();
    await p.locator('.archive-row').getByText('Second.txt', { exact: true }).click();
    assert(await p.getByLabel('Select Second.txt').isChecked());
    await p.setViewportSize({ width: 1320, height: 840 });
    await shot(p, 'wide');
    await p.setViewportSize({ width: 375, height: 667 });
    await shot(p, 'phone');
    const rows = p.locator('.archive-row');
    const colors = await rows.evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
    assert.notEqual(colors[0], colors[1]);
    assert.equal(
        await rows.filter({ hasText: 'Original delivery' }).locator('.file-label').textContent(),
        long,
    );
    await p.getByLabel('Search archive').fill('checklist');
    await p.getByLabel('Select Second.txt').waitFor({ state: 'hidden' });
    await btn('Extract…').click();
    await p.locator('.extract-selection').getByText('Images/Second.txt', { exact: true }).waitFor();
    await shot(p, 'confirm');
    await btn('Extract').click();
    await btn('Open folder').click();
    await btn('Images', p.locator('.listing')).waitFor();
    assert.deepEqual(await readdir(join(storage, 'Exports', 'Images')), ['Second.txt']);
    assert.equal(await readFile(join(storage, 'Exports', 'Images', 'Second.txt'), 'utf8'), 'Second.txt');
});
