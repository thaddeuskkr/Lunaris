import { exercise } from './testserver.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

await exercise('planning', async ({ p, api, shot, url, vid, storage }) => {
    // Exercise manual recovery with automatic retries disabled.
    const { settings } = await api('admin/settings');
    await api('admin/settings', { ...settings, UploadRetries: 0 }, 'PUT');
    const previous = randomBytes(1048576);
    await api('uploads', {
        volume: vid,
        path: 'Older.bin',
        size: previous.length,
        chunk: previous.length,
        hashes: [createHash('sha256').update(previous).digest('hex')],
        policy: 'fail',
        mtime: Date.now(),
    });
    await p.setViewportSize({ width: 375, height: 664 });
    await p.goto(url + '/drive/' + vid);
    const indicator = p.locator('.transfer-indicator');
    await indicator.getByText('1 unfinished').waitFor();
    const file = { name: 'Proof.bin', mimeType: 'application/octet-stream', buffer: randomBytes(1048576) };
    const picker = p.locator('.body > input[type=file]').first();
    const plan = Promise.withResolvers();
    const upload = Promise.withResolvers();
    const button = (name) => p.getByRole('button', { name, exact: true });
    await p.route(
        '**/uploads/plan',
        async (route) => {
            await plan.promise;
            await route.abort();
        },
        { times: 1 },
    );
    await p.route(
        /\/uploads\/[^/]+\/0(\?|$)/,
        async (route) => {
            await upload.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        await picker.setInputFiles(file);
        await p.getByText(/Checking Proof.bin for Projects/).waitFor();
        await shot(p, 'waiting');
        plan.resolve();
        await p
            .locator('.toast')
            .getByText(/Upload not started/)
            .waitFor();
        await shot(p, 'failure');
        await button('View transfer').click();
        const row = p.getByRole('group', { name: 'Proof.bin', exact: true });
        await row.getByText('Projects', { exact: true }).waitFor();
        await row.getByText(/Check your connection/).waitFor();
        assert.equal((await api('uploads')).length, 1);
        await shot(p, 'retry');
        await row.getByRole('button', { name: 'Retry' }).click();
        await p.getByRole('link', { name: 'Back to files' }).click();
        await indicator.getByText('1 unfinished').waitFor();
        await indicator.locator('.transfer-compact').getByText(/%/).waitFor();
        await shot(p, 'mixed');
        assert(await p.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth));
    } finally {
        plan.resolve();
        upload.resolve();
    }
    await p.getByText('Uploaded', { exact: true }).waitFor();
    assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
    // Dismissing a failed check must not touch existing transfers.
    await p.route(
        '**/uploads/plan',
        (r) => r.fulfill({ status: 503, json: { error: 'Storage is offline' } }),
        { times: 1 },
    );
    await picker.setInputFiles(file);
    await p
        .locator('.toast')
        .getByText(/Storage is offline/)
        .waitFor();
    await button('View transfer').click();
    await button('Dismiss upload').click();
    await button('Dismiss upload').waitFor({ state: 'hidden' });
    assert.equal((await api('uploads')).length, 2);
});
