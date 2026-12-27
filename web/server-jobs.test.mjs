import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('server-jobs', async ({ p, api, url, vid, storage, other, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const drive = url + '/drive/' + vid;
    await writeFile(join(storage, 'First-note.txt'), 'first');
    await writeFile(join(storage, 'Second-note.txt'), 'second');
    await writeFile(join(other, 'Outside-note.txt'), 'external');
    await p.goto(drive);
    await button('Search options').click();
    await button('All drives').click();
    await p.getByLabel('Search all drives').fill('-note');
    await p.getByText('3 results', { exact: true }).waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    await shot(p, 'search');
    await button('Show in folder · Second/Outside-note.txt').click();
    await button('Actions for Outside-note.txt').waitFor();
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(drive);
    await p.getByLabel('Select First-note.txt', { exact: true }).check();
    await p.getByLabel('Select Second-note.txt', { exact: true }).check();
    const bar = p.locator('.floating.selection');
    await bar.getByRole('button', { name: /More/ }).click();
    await menu('New folder with selection').click();
    await p.getByLabel('Folder name', { exact: true }).fill('Grouped');
    await button('Create').click();
    await button('Actions for Grouped').waitFor();
    assert.equal(String(await readFile(join(storage, 'Grouped', 'First-note.txt'))), 'first');
    await button('Actions for Grouped').click();
    await menu('Download archive').click();
    await menu('Prepare resumable ZIP').click();
    await p.getByText('Preparing ZIP', { exact: true }).waitFor();
    await p.goto(url + '/transfers');
    const download = p.locator('.server-jobs a[download]');
    await download.waitFor();
    const response = await p.request.get(await download.evaluate((el) => el.href), {
        headers: { Range: 'bytes=2-' },
    });
    assert.equal(response.status(), 206);
    await shot(p, 'ready');
    // Keep a pair of real submissions in the queued state for the duration
    // of the UI check. A tiny ZIP otherwise completes before the next poll.
    const { id } = await api('jobs', {
        operation: { volume: vid, op: 'archive', paths: ['Grouped'], format: 'zip' },
    });
    const own = await api('jobs');
    assert.equal(own.length, 2);
    assert(own.some((j) => j.id === id));
    const admin = await api('jobs?admin=1');
    assert.equal(admin.length, 2);
    assert(admin.every((j) => j.owner === 'admin' && !('label' in j) && !('error' in j)));
    await p.setViewportSize({ width: 375, height: 812 });
    const jobsURL = /\/api\/v1\/jobs(?:\?admin=1)?$/;
    await p.route(jobsURL, async (route) => {
        const jobs = route.request().url().endsWith('?admin=1') ? admin : own;
        await route.fulfill({ json: jobs.map((job) => ({ ...job, state: 'queued', done: 0, bytes: 0 })) });
    });
    for (const view of ['transfers', 'admin/overview']) {
        await p.goto(url + '/' + view);
        if (view === 'admin/overview') await p.getByRole('button', { name: /^Jobs\b/ }).click();
        const rows = p.locator('.server-jobs');
        for (const j of own) {
            const ref = '#' + j.id.slice(0, 8);
            const row = rows.locator('.line').filter({ hasText: ref });
            await row.getByRole('button', { name: 'Cancel job ' + ref, exact: true }).waitFor();
            assert.equal(
                await row.locator('time').getAttribute('datetime'),
                new Date(j.created * 1000).toISOString(),
            );
            assert((await row.innerText()).includes(view === 'transfers' ? j.label : 'admin'));
        }
        await shot(p, view === 'transfers' ? 'pair' : 'admin-pair');
    }
    await p.unroute(jobsURL);
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(drive);
    await button('Actions for Grouped').click();
    await menu('Delete').click();
    await p.getByLabel('Run in background').check();
    await p.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await p.getByText('Job queued', { exact: true }).waitFor();
    await p.goto(url + '/transfers');
    await p
        .locator('.server-jobs .line')
        .filter({ hasText: 'Delete' })
        .getByText(/Completed/)
        .waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    await shot(p, 'phone');
    assert((await api('jobs')).every((j) => j.state === 'done'));
    await p.goto(drive);
    await p.getByRole('region', { name: 'Files', exact: true }).waitFor();
    await p.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(new File(['test content'], 'Clipboard.txt', { type: 'text/plain' }));
        window.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
    });
    await button('Actions for Clipboard.txt').waitFor();
    assert.equal(String(await readFile(join(storage, 'Clipboard.txt'))), 'test content');
});
