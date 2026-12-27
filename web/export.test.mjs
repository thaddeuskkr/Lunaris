// From web/, run node export.test.mjs against a freshly built ../lunaris.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('export', async ({ p, shot, storage, vid, url }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const item = (name) => p.getByRole('menuitem', { name, exact: true });
    const open = () => button('Actions for notes.txt').click();
    const more = item('Download archive');
    const folder = 'Updates & news';
    await mkdir(join(storage, folder));
    await writeFile(join(storage, folder, 'notes.txt'), 'Archive test');
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
    await p.goto(url);
    await button('Projects').click();
    await p.getByLabel(folder, { exact: true }).click();
    await button('notes.txt').waitFor();
    await p.evaluate(() => delete window.showSaveFilePicker);
    await open();
    await more.press('ArrowRight');
    await item('Download as TAR').waitFor();
    await shot(p, 'formats');
    assert(await item('Download as ZIP').evaluate((e) => e === document.activeElement));
    await p.keyboard.press('ArrowLeft');
    assert(await more.evaluate((e) => e === document.activeElement));
    for (const format of ['tar', 'tar.gz', 'tar.xz']) {
        await more.click();
        const captured = p.waitForEvent('download');
        await item('Download as ' + format.toUpperCase()).click();
        const download = await captured;
        assert.equal(download.suggestedFilename(), 'Lunaris.' + format);
        const file = await readFile(await download.path());
        if (format === 'tar') assert(file.includes(Buffer.from('Archive test')));
        if (format === 'tar.gz') assert.equal(file.subarray(0, 2).toString('hex'), '1f8b');
        if (format === 'tar.xz') assert.equal(file.subarray(0, 6).toString('hex'), 'fd377a585a00');
        await open();
    }
    await p.keyboard.press('Escape');
    await button('Clear selection').click();
    await button('Toggle details').click();
    await p
        .locator('.access-summary')
        .getByText(/read-only app password/)
        .waitFor();
    await shot(p, 'folder-feed');
    await button('Copy folder RSS link').click();
    await button('Toggle details').click();
    const feed = new URL(await p.evaluate(() => navigator.clipboard.readText()));
    assert.equal(feed.origin, url);
    assert.equal(feed.pathname, '/api/v1/feed');
    assert.equal(feed.searchParams.get('volume'), vid);
    assert.equal(feed.searchParams.get('path'), folder);
    assert.deepEqual([...feed.searchParams.keys()].sort(), ['hidden', 'path', 'volume']);
    const response = await p.request.get(feed.href);
    assert.equal(response.status(), 200);
    assert.match(await response.text(), /<title>notes.txt<\/title>/);
    await p.setViewportSize({ width: 390, height: 780 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await open();
    await more.click();
    await shot(p, 'formats-mobile');
    await item('Back').click();
    await shot(p, 'actions-mobile');
    await p.evaluate(() => {
        window.showSaveFilePicker = async ({ suggestedName }) => ({
            name: suggestedName,
            createWritable: async () => ({
                async truncate() {
                    window.savedBytes = [];
                },
                async seek() {},
                async write(bytes) {
                    window.savedBytes.push(...bytes);
                },
                async close() {
                    window.savedArchive = suggestedName;
                },
            }),
        });
    });
    await more.click();
    await item('Download as TAR.GZ').click();
    await p.waitForFunction(() => window.savedArchive === 'Lunaris.tar.gz');
    assert.deepEqual(await p.evaluate(() => window.savedBytes.slice(0, 2)), [31, 139]);
});
