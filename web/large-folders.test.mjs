import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('large-folders', async ({ p, vid, url, storage, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const listing = p.getByRole('region', { name: 'Files', exact: true });
    const entries = listing.locator('[data-file-index]');
    const row = (i) => listing.locator('[data-file-index="' + i + '"]');
    for (let i = 0; i < 1200; i++)
        await writeFile(join(storage, 'Note-' + String(i).padStart(4, '0') + '.txt'), 'Lunaris');
    await p.goto(url + '/drive/' + vid);
    await row(0).waitFor();
    assert((await entries.count()) < 120);
    const a = await row(0).boundingBox(),
        b = await row(3).boundingBox();
    await p.mouse.move(a.x + a.width * 0.78, a.y + 6);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width * 0.7, b.y + b.height - 8, { steps: 10 });
    await shot(p, 'band');
    await p.mouse.up();
    await p.locator('.selection-count').getByText('4 selected', { exact: true }).waitFor();
    await button('Clear selection').click();
    await row(0).locator('.filename').focus();
    await p.keyboard.press('End');
    await row(199).locator('.filename:focus').waitFor();
    for (let n = 400; n <= 1200; n += 200) {
        await p.locator('.listing[data-loaded="' + n + '"]').waitFor();
        await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
    }
    await row(1199).waitFor();
    assert((await entries.count()) < 120);
    await row(1199).locator('input').first().check();
    await shot(p, 'end');
    await listing.evaluate((el) => (el.scrollTop = 0));
    await row(0).waitFor();
    await button('Grid view').click();
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await row(0).locator('.filename').focus();
    await p.keyboard.press('End');
    await row(1199).locator('.filename:focus').waitFor();
    assert(await row(1199).locator('input').first().isChecked());
    await shot(p, 'phone-end');
    await button('Clear selection').click();
    await p.keyboard.press('Home');
    await listing.evaluate((el) => (el.scrollTop = 0));
    await row(0).waitFor();
    await mkdir(join(storage, 'External'));
    await button('External').waitFor({ timeout: 14000 });
    await shot(p, 'live');
});
