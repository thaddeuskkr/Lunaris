import { exercise } from './testserver.mjs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

await exercise('bulk-restore', async ({ p, url, vid, storage, api, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    await mkdir(join(storage, 'Research'));
    await mkdir(join(storage, 'Uninspected'));
    const files = ['Research/Notes.txt', 'Research/Plan.md'];
    for (const name of files) await writeFile(join(storage, name), 'content');
    await api('rules?volume=' + vid, { Retention: 14 }, 'PUT');
    const measured = [];
    p.on('request', (request) => {
        const target = new URL(request.url());
        if (target.pathname === '/api/v1/size') measured.push(target.searchParams.get('path'));
    });
    await p.goto(url + '/drive/' + vid);
    const size = (name) => p.locator('[data-destination="' + name + '"] > span:nth-of-type(2)');
    await api('index', { volume: vid });
    await size('Research').filter({ hasText: '14 B' }).waitFor();
    assert.equal(await size('Uninspected').textContent(), '0 B');
    assert.deepEqual(measured, []);
    await p.getByLabel('Select Research', { exact: true }).check();
    await p.locator('.floating.selection').getByRole('button', { name: 'Details', exact: true }).click();
    await p.getByText('14 B · 2 files', { exact: true }).waitFor();
    assert.equal(await size('Research').textContent(), '14 B');
    await writeFile(join(storage, files[0]), 'changed bytes');
    await button('Recalculate size').click();
    await p.getByText('20 B · 2 files', { exact: true }).waitFor();
    assert.equal(await size('Research').textContent(), '20 B');
    await shot(p, 'size');
    await p.reload();
    await size('Research').waitFor();
    assert.equal(await size('Research').textContent(), '20 B');
    assert.equal(await size('Uninspected').textContent(), '0 B');
    const order = p.locator('.row.labels').getByRole('button', { name: /^size$/i });
    for (const first of ['Uninspected', 'Research']) {
        await order.click();
        await p
            .locator('.listing .entry')
            .first()
            .and(p.locator('[data-destination="' + first + '"]'))
            .waitFor();
    }
    assert.deepEqual(measured, ['Research', 'Research']);
    await api('files', { volume: vid, op: 'delete', paths: files });
    await p.setViewportSize({ width: 375, height: 812 });
    await p.goto(url + '/history?volume=' + vid);
    const actions = p.getByRole('group', { name: 'History actions' });
    const bulk = (name) => actions.getByRole('button', { name, exact: true });
    const rows = p.locator('[data-history-row]');
    const master = p.locator('.history-columns input');
    const toggle = (i) => rows.nth(i).getByRole('checkbox').click();
    await bulk('Restore all').waitFor();
    await bulk('Delete all').waitFor();
    await toggle(0);
    assert(await master.evaluate((el) => el.indeterminate));
    await bulk('Restore').waitFor();
    await bulk('Delete').waitFor();
    await shot(p, 'partial');
    await p.getByRole('checkbox', { name: 'Select all', exact: true }).press('Space');
    assert(await master.isChecked());
    assert.equal(await rows.locator(':checked').count(), 2);
    await shot(p, 'mobile');
    await bulk('Restore all').click();
    await p.getByText('Restored 2 of 2 items.').waitFor();
    assert.equal(String(await readFile(join(storage, files[0]))), 'changed bytes');
    assert.equal(String(await readFile(join(storage, files[1]))), 'content');

    const trash = async (paths) => {
        await Promise.all(paths.map((path) => writeFile(join(storage, path), path)));
        await api('files', { volume: vid, op: 'delete', paths });
        await button('Refresh history').click();
        await rows.first().waitFor();
    };
    const history = async () => (await api('history?volume=' + vid)).items;
    await trash(['Report.txt', 'Notes.txt', 'Expenses.csv', 'Archive.zip']);
    const entries = await history();
    await toggle(0);
    await toggle(2);
    await bulk('Delete').click();
    const dialog = p.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: 'Delete permanently', exact: true });
    await dialog.getByText('Permanently delete 2 items?').waitFor();
    assert((await dialog.innerText()).includes(entries[0].path));
    assert(!(await dialog.innerText()).includes(entries[1].path));
    await shot(p, 'confirm');
    await button('Cancel').click();
    assert.equal((await history()).length, 4);
    assert.equal(await rows.locator(':checked').count(), 2);
    await p.setViewportSize({ width: 1320, height: 840 });
    await shot(p, 'selected');
    await bulk('Delete').click();
    await confirm.click();
    await p.getByText('Permanently deleted 2 of 2 items.').waitFor();
    assert.deepEqual(await history(), [entries[1], entries[3]]);
    await toggle(0);
    await bulk('Restore').click();
    await p.getByText('Restored 1 of 1 item.').waitFor();
    assert.deepEqual(await history(), [entries[3]]);
    assert.equal(await readFile(join(storage, entries[1].path), 'utf8'), entries[1].path);

    // All includes later pages, but only for the current search. The confirmation
    // must not expand to include a matching file deleted after the review.
    const paths = Array.from({ length: 103 }, (_, i) => 'batch-' + i + '.txt');
    await trash(paths);
    const filtered = p.waitForResponse(
        (r) => new URL(r.url()).searchParams.get('q') === 'batch-' && r.url().includes('/api/v1/history?'),
    );
    await p.getByLabel('Search trash and versions').fill('batch-');
    await filtered;
    await rows
        .nth(99)
        .getByText(/^batch-/)
        .waitFor();
    await button('Load more').waitFor();
    await master.click();
    await p.getByText('103 selected').waitFor();
    assert.equal(await rows.count(), 100);
    await button('Load more').click();
    await rows.nth(102).waitFor();
    assert.equal(await rows.locator(':checked').count(), 103);
    await button('Clear selection').click();
    assert.equal(await rows.locator(':checked').count(), 0);
    await button('Refresh history').click();
    await rows.nth(102).waitFor({ state: 'detached' });
    await bulk('Delete all').click();
    await dialog.getByText('Permanently delete 103 items?').waitFor();
    const [expired] = await history();
    await api('history/' + expired.id, { op: 'purge' });
    const late = 'batch-late.txt';
    await writeFile(join(storage, late), 'late');
    await api('files', { volume: vid, op: 'delete', paths: [late] });
    await confirm.click();
    await p.getByText(/Permanently deleted 102 of 103 items/).waitFor();
    assert.equal(await rows.count(), 1);
    assert(await rows.first().getByRole('checkbox').isChecked());
    assert(await rows.first().getByRole('alert').isVisible());
    assert.deepEqual(
        (await history()).map((x) => x.path),
        [late, entries[3].path],
    );
    // Restore all works without selecting rows and keeps the current file intact.
    await writeFile(join(storage, late), 'current');
    await button('Refresh history').click();
    await rows.getByText(late, { exact: true }).waitFor();
    assert.equal(await rows.locator(':checked').count(), 0);
    await bulk('Restore all').click();
    await p.getByText('Restored 1 of 1 item.').waitFor();
    assert.equal(await readFile(join(storage, late), 'utf8'), 'current');
    assert.equal(await readFile(join(storage, 'batch-late (restored 1).txt'), 'utf8'), 'late');
    assert.deepEqual(await history(), [entries[3]]);
});
