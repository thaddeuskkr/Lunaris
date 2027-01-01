import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('large-folders', async ({ p, vid, url, storage, other, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const listing = p.getByRole('region', { name: 'Files', exact: true });
    const entries = listing.locator('[data-file-index]');
    const row = (i) => listing.locator('[data-file-index="' + i + '"]');
    // Only the first and last files share a filename hint group.
    for (const version of ['aaa', 'zzz'])
        await writeFile(join(storage, 'Archive-client-' + version + '-review-copy.txt'), 'Lunaris');
    const note = (i) => 'Archive-client-note-' + String(i).padStart(4, '0') + '.txt';
    for (let i = 1; i < 1199; i++) await writeFile(join(storage, note(i)), 'Lunaris');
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
    await p.setViewportSize({ width: 375, height: 812 });
    async function checkPhoneWindow(columns) {
        await p.waitForFunction((columns) => {
            const pane = document.querySelector('.directory .listing');
            const rows = pane.querySelectorAll('[data-file-index]');
            if (rows.length <= columns || rows.length > 32) return false;
            // The phone's rows and spacers must agree before jumping halfway.
            const first = rows[0].getBoundingClientRect();
            const stride = rows[columns].getBoundingClientRect().top - first.top;
            const height = Math.ceil(Number(pane.dataset.loaded) / columns) * stride;
            const bounds = pane.getBoundingClientRect();
            return (
                Math.abs(pane.scrollHeight - height) < stride &&
                first.top <= bounds.top + 16 &&
                rows[rows.length - 1].getBoundingClientRect().bottom >= bounds.bottom - 16
            );
        }, columns);
        assert.equal(await row(0).locator('.version-label bdi').textContent(), 'aaa');
        await listing.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
        await row(600).waitFor();
        assert((await entries.count()) <= 32);
        await listing.evaluate((el) => (el.scrollTop = 0));
        await row(0).waitFor();
    }
    await checkPhoneWindow(1);
    await button('Grid view').click();
    await p.emulateMedia({ colorScheme: 'dark' });
    await checkPhoneWindow(2);
    await row(0).locator('.filename').focus();
    await p.keyboard.press('End');
    await row(1199).locator('.filename:focus').waitFor();
    assert.equal(await row(1199).locator('.version-label bdi').textContent(), 'zzz');
    assert(await row(1199).locator('input').first().isChecked());
    await shot(p, 'phone-end');
    await button('Clear selection').click();
    // Count transient mounts too. A refresh used to build the entire shortened
    // folder for one render when scrolled past its new end.
    const mounts = await listing.evaluateHandle((el) => {
        let peak = 0;
        const observer = new MutationObserver((records) => {
            let added = 0;
            for (const record of records)
                for (const node of record.addedNodes) if (node.matches?.('[data-file-index]')) added++;
            peak = Math.max(peak, added);
        });
        observer.observe(el, { childList: true });
        return () => {
            observer.disconnect();
            return peak;
        };
    });
    await Promise.all(
        Array.from({ length: 600 }, (_, i) => rename(join(storage, note(i + 1)), join(other, note(i + 1)))),
    );
    await p.locator('.listing[data-loaded="600"]').waitFor({ timeout: 14000 });
    await row(599).waitFor();
    const peak = await mounts.evaluate((finish) => finish());
    await mounts.dispose();
    assert(peak < 100, 'Folder shrink mounted ' + peak + ' entries at once');
    await p.keyboard.press('Home');
    await listing.evaluate((el) => (el.scrollTop = 0));
    await row(0).waitFor();
    await mkdir(join(storage, 'External'));
    await button('External').waitFor({ timeout: 14000 });
    await shot(p, 'live');
});

await exercise('windowed-selection', async ({ p, vid, url, storage, shot }) => {
    const name = (i) => 'Note-' + String(i).padStart(3, '0') + '.txt';
    for (let i = 0; i < 150; i++) await writeFile(join(storage, name(i)), 'Test');
    await p.goto(url + '/drive/' + vid);
    const listing = p.locator('.directory .listing[data-loaded="150"]');
    const row = (i) => listing.locator('[data-file-index="' + i + '"]');
    const selected = (n) =>
        p
            .locator('.selection-count')
            .getByText(n + ' selected', { exact: true })
            .waitFor();
    await row(1).locator('input').check();
    assert((await listing.locator('.entry').count()) < 60);
    // A previously unchanged row must see both the latest selection and its shift anchor.
    await row(3).locator('input').check();
    await selected(2);
    await row(6)
        .locator('.filename')
        .click({ modifiers: ['Shift'] });
    await selected(4);
    assert.deepEqual(
        await listing.locator('.chosen').evaluateAll((els) => els.map((el) => Number(el.dataset.fileIndex))),
        [3, 4, 5, 6],
    );
    await row(0).locator('.more').click();
    await p.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor();
    await p.keyboard.press('Escape');
    await selected(4);
    await p.getByRole('button', { name: 'Clear selection' }).click();
    await row(1).locator('input').check();
    await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await row(149).waitFor();
    assert.equal(await row(1).count(), 0);
    await listing.press('F2');
    const editor = listing.getByRole('form', { name: 'Rename' }).locator('input:focus');
    assert.equal(await editor.inputValue(), name(1));
    await editor.press('Escape');
    await row(1).locator('.filename:focus').waitFor();
    assert(await row(1).locator('input').isChecked());

    await p.getByRole('button', { name: 'Clear selection' }).click();
    await p.setViewportSize({ width: 375, height: 650 });
    await p.getByRole('button', { name: 'Split view', exact: true }).click();
    const secondary = p.locator('.second-pane');
    await secondary.locator('.listing[data-loaded="150"]').waitFor();
    for (const pane of [p.locator('.titlebar'), secondary])
        await pane.getByRole('button', { name: 'Grid view' }).click();
    const grids = p.locator('.directory .listing.grid-view');
    await grids.nth(1).waitFor();
    await shot(p, 'stacked');
    for (const pane of await grids.all()) {
        await pane.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
        await pane.locator('[data-file-index="75"]').waitFor();
        assert.equal(await pane.locator('[data-file-index="0"]').count(), 0);
    }
    await p.setViewportSize({ width: 382, height: 525 });
    await shot(p, 'stacked-scroll');
    assert.equal(await grids.count(), 2);
    for (const pane of await grids.all()) {
        assert(
            await pane.evaluate((el) => el.clientHeight >= el.querySelector('.entry').offsetHeight - 1),
            'Each pane must still fit a full tile after its first row leaves the window',
        );
    }
});
