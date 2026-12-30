import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('upload-stall', async ({ p, api, url, vid, storage }) => {
    await p.goto(url + '/drive/' + vid);
    const input = p.locator('.body > input[type=file]').first();
    const chunk = 2 * 1024 * 1024;
    const buffer = randomBytes(3 * chunk + 123);
    const file = { name: 'delayed.jpg', mimeType: 'image/jpeg', buffer };
    // Accelerate only the delayed PUT check. Network requests, retry backoff
    // and the server's chunk verification still run in real time.
    await p.evaluate(() => {
        const timeout = window.setTimeout.bind(window);
        window.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 20_000 ? 200 : ms, ...args);
    });
    const attempts = [0, 0, 0, 0];
    const held = [];
    const unanswered = [];
    let waiting = 0;
    await p.route(/\/uploads\/[^/]+\/[0123]$/, async (route) => {
        const path = route.request().url().split('/api/v1/')[1];
        const n = Number(path.at(-1));
        if (++attempts[n] > 1) return route.continue();
        held[n] = route;
        // Lose the reply for chunk 0 after commit. Chunk 1 never reaches
        // the server. Chunk 2 stays in progress across several checks.
        // Neither chunk 3 nor its status checks get a reply.
        if (n === 0) await api(path, buffer.subarray(0, chunk), 'PUT');
    });
    await p.route(/\/uploads\/[^/]+\?chunk=2$/, async (route) => {
        const response = await route.fetch();
        const state = await response.json();
        await route.fulfill({ json: { ...state, writing: true } });
        if (++waiting === 3) await held[2].continue();
    });
    await p.route(/\/uploads\/[^/]+\?chunk=3$/, (route) => {
        unanswered.push(route);
    });
    await input.setInputFiles(file);
    await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    await p.getByText('1 upload completed').waitFor();
    assert.deepEqual(attempts, [1, 2, 1, 2]);
    assert.equal(unanswered.length, 3);
    assert.deepEqual(await readFile(join(storage, file.name)), buffer);
    assert.equal((await api('transfers/stats')).sent, buffer.length);
    for (const route of [held[0], held[1], held[3], ...unanswered]) await route.abort().catch(() => {});
});

await exercise('upload-slots', async ({ p, url, vid, storage }) => {
    await p.goto(url + '/drive/' + vid);
    const files = [1, 2].map((i) => ({
        name: 'photo-' + i + '.jpg',
        mimeType: 'image/jpeg',
        buffer: randomBytes(5 * 1024 * 1024),
    }));
    const held = [];
    const puts = /\/uploads\/[^/]+\/\d+$/;
    let count = 0;
    const full = p.waitForRequest((request) => puts.test(request.url()) && ++count === 5);
    await p.route(puts, (route) => {
        held.push(route);
    });
    await p.locator('.body > input[type=file]').first().setInputFiles(files);
    await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    await full;
    await p
        .getByText(/Uploading ·/)
        .nth(1)
        .waitFor();
    await p.getByRole('button', { name: 'Pause all' }).click();
    await p
        .getByText(/Paused ·/)
        .nth(1)
        .waitFor();
    // The sixth worker was queued locally. Pausing must drop that waiter
    // before the other five workers give up their HTTP/1 connections.
    assert.equal(held.length, 5);
    await p.unroute(puts);
    for (const route of held) await route.abort().catch(() => {});
    await p.getByRole('button', { name: 'Resume all' }).click();
    await p.getByText('2 uploads completed').waitFor();
    for (const file of files) assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
});
