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
    await p.getByText(/^(Preparing ZIP|Archive complete)$/).waitFor();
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
    assert.equal(own.length, 3);
    assert(own.some((j) => j.kind === 'move' && j.undo));
    assert(own.some((j) => j.id === id));
    const admin = await api('jobs?admin=1');
    assert.equal(admin.length, 3);
    assert(admin.every((j) => j.owner === 'admin' && !('label' in j) && !('error' in j) && !('undo' in j)));
    await p.setViewportSize({ width: 375, height: 812 });
    const jobsURL = /\/api\/v1\/jobs(?:\?admin=1)?$/;
    await p.route(jobsURL, async (route) => {
        const jobs = route.request().url().endsWith('?admin=1') ? admin : own;
        await route.fulfill({
            json: [
                ...jobs.map((job, i) =>
                    i === 0
                        ? {
                              ...job,
                              kind: 'move',
                              state: 'running',
                              phase: 'verifying',
                              verifying: 'original',
                              done: 0,
                              bytes: 200 * 2 ** 30,
                              size: 200 * 2 ** 30,
                              verified: 100 * 2 ** 30,
                              reused: 190 * 2 ** 30,
                              work: 600 * 2 ** 30,
                              processed: 300 * 2 ** 30,
                              rate: 110 * 2 ** 20,
                          }
                        : {
                              ...job,
                              state: 'queued',
                              waiting: i === 1 ? 'path' : 'capacity',
                              done: 0,
                              bytes: 0,
                          },
                ),
                {
                    ...jobs[0],
                    id: 'ab123456'.repeat(6),
                    kind: 'move',
                    state: 'running',
                    phase: 'checking',
                    size: 200 * 2 ** 30,
                    work: 600 * 2 ** 30,
                    processed: 160 * 2 ** 30,
                    bytes: 160 * 2 ** 30,
                    done: 0,
                    total: 1,
                },
            ],
        });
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
            if (view === 'transfers') assert.equal(await row.locator('.file-label').textContent(), j.label);
            else assert((await row.innerText()).includes('admin'));
        }
        await rows.getByText('50%', { exact: true }).waitFor();
        await rows.getByText('Verifying original', { exact: true }).waitFor();
        await rows.getByText(/190 GB reused/).waitFor();
        await rows.getByText('Checking partial copy', { exact: true }).waitFor();
        await rows.getByText('100 GB of 200 GB', { exact: true }).waitFor();
        await rows.getByText(/Waiting for another job/).waitFor();
        await rows.getByText(/Waiting for a transfer slot/).waitFor();
        if (view === 'transfers') {
            const job = rows.locator('.job-row').filter({ hasText: 'Checking partial copy' });
            const summary = job.locator('summary');
            const centered = async () => {
                const arrow = await summary.locator('svg').boundingBox();
                const controls = await job.locator('.transfer-controls').boundingBox();
                assert(Math.abs(arrow.y + arrow.height / 2 - controls.y - controls.height / 2) < 1);
            };
            await centered();
            await summary.press('Enter');
            await job.getByText(/bytes$/).waitFor();
            await job.evaluate((el) =>
                Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished)),
            );
            await centered();
            await summary.press('Enter');
        }
        await shot(p, view === 'transfers' ? 'pair' : 'admin-pair');
    }
    await p.unroute(jobsURL);
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(drive);
    await button('Actions for Grouped').click();
    await menu('Delete').click();
    assert.equal(await p.getByLabel('Run in background').count(), 0);
    await shot(p, 'delete');
    await p.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await p.getByText('Deleted', { exact: true }).waitFor();
    await p.goto(url + '/transfers');
    const deletion = p.locator('.server-jobs .line').filter({ hasText: 'Delete' });
    await deletion.getByText(/Completed/).waitFor();
    assert.equal(await deletion.locator('details').count(), 0, 'No empty disclosure for a deletion');
    assert.equal(
        (await deletion.locator('.file-label').boundingBox()).x,
        (await p.locator('.server-jobs h2').boundingBox()).x,
    );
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

await exercise('job-undo', async ({ p, url, storage, other, vid, api, volumes, shot }) => {
    await writeFile(join(storage, 'Original.txt'), 'my file');
    const operation = {
        op: 'move',
        paths: ['Original.txt'],
        volume: vid,
        toVolume: volumes.find((v) => v.Name === 'Second').ID,
    };
    const { proof } = await api('files/plan', operation);
    const { id } = await api('jobs', { operation: { ...operation, proof } });
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await p.goto(url + '/transfers');
    const undo = p.getByRole('button', { name: 'Undo job #' + id.slice(0, 8), exact: true });
    await undo.waitFor();
    await p.reload();
    await undo.waitFor();
    await shot(p, 'history');
    assert.equal(await readFile(join(other, 'Original.txt'), 'utf8'), 'my file');
    const reversal = p.waitForResponse((r) => r.url().includes('/undo/') && r.request().method() === 'POST');
    await undo.click();
    assert((await (await reversal).json()).job);
    await p.getByText('Undone', { exact: true }).waitFor();
    assert.equal(await readFile(join(storage, 'Original.txt'), 'utf8'), 'my file');
    await assert.rejects(readFile(join(other, 'Original.txt')), { code: 'ENOENT' });
    assert((await api('jobs')).every((job) => !job.undo));
});
