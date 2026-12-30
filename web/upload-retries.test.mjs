import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

const input = (p) => p.locator('.body > input[type=file]').first();
const file = (name, size = 1024) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: randomBytes(size),
});
const button = (p, name) => p.getByRole('button', { name, exact: true });
const transfers = (p) => p.getByRole('link', { name: 'Transfers', exact: true }).first().click();
const fail = (route, status, error) => route.fulfill({ status, json: { error } });

await exercise('upload-retries', async ({ p, api, url, vid, storage, shot }) => {
    p.setDefaultTimeout(16000);
    const field = p.getByRole('spinbutton', { name: 'Automatic upload retries' });
    const save = async () => {
        await button(p, 'Save').click();
        await button(p, 'Save').waitFor({ state: 'hidden' });
    };
    await p.goto(url + '/admin/server');
    assert.equal(await field.inputValue(), '6');
    for (const value of ['', '-1', '1.5', '11']) {
        await field.fill(value);
        assert.equal(await field.evaluate((el) => el.validity.valid), false);
    }
    await field.fill('0');
    await save();
    await p.reload();
    assert.equal(await field.inputValue(), '0');
    assert.equal((await api('me')).uploadRetries, 0);
    await field.fill('2');
    await shot(p, 'desktop');
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await field.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot(p, 'mobile');
    const { settings } = await api('admin/settings');
    await api('admin/settings', { ...settings, UploadRetries: 1, SessionHours: 100 }, 'PUT');
    await button(p, 'Save').click();
    await p
        .getByRole('group', { name: 'Automatic upload retries' })
        .getByRole('radio', { name: 'My draft 2 retries' })
        .check();
    await button(p, 'Apply to draft').click();
    await save();
    assert.equal((await api('me')).uploadRetries, 2);
    assert.equal((await api('admin/settings')).settings.SessionHours, 100);
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(url + '/drive/' + vid);
    const source = file('delayed.bin', 2097152 + 88);
    const starts = [],
        attempts = [0, 0];
    let plans = 0,
        finishes = 0;
    await p.route('**/uploads/plan', (route) =>
        ++plans === 1 ? fail(route, 503, 'Unavailable') : route.continue(),
    );
    await p.route('**/uploads', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        starts.push(route.request().headers()['x-lunaris-start']);
        if (starts.length > 1) return route.continue();
        assert.equal((await (await route.fetch()).json()).state, 'active');
        await fail(route, 502, 'Registration reply lost');
    });
    await p.route(/\/uploads\/[^/]+\/[01]$/, (route) => {
        const n = Number(route.request().url().at(-1));
        if (++attempts[n] > 1) return route.continue();
        return n === 0 ? fail(route, 422, 'Corrupt chunk') : route.fulfill({ json: false });
    });
    await p.route('**/uploads/*/finish', async (route) => {
        if (++finishes > 1) return route.continue();
        assert.equal((await (await route.fetch()).json()).state, 'done');
        await fail(route, 503, 'Published reply lost');
    });
    await input(p).setInputFiles(source);
    await transfers(p);
    await p.getByText('Retrying file · 2 of 2').waitFor();
    await p.getByText('1 upload completed').waitFor();
    assert.equal(plans, 2);
    assert.equal(starts.length, 2);
    assert.match(starts[0], /^[a-f0-9]{48}$/);
    assert.equal(starts[0], starts[1]);
    assert.deepEqual(attempts, [2, 2]);
    assert.equal(finishes, 2);
    assert.equal((await api('uploads')).length, 1);
    assert.deepEqual(await readFile(join(storage, source.name)), source.buffer);
    assert.equal((await api('transfers/stats')).sent, source.buffer.length);
});

await exercise('retry-limits', async ({ p, api, url, vid, storage, makePage }) => {
    const limit = async (UploadRetries) => {
        const { settings } = await api('admin/settings');
        await api('admin/settings', { ...settings, UploadRetries }, 'PUT');
        await p.goto(url + '/drive/' + vid);
    };
    const part = /\/uploads\/[^/]+\/0$/;
    let puts = 0;
    await limit(1);
    await p.route(part, (route) => {
        puts++;
        return fail(route, 503, 'Connection lost');
    });
    const source = file('bounded.bin');
    await input(p).setInputFiles(source);
    await transfers(p);
    await p.locator('.transfer-row').getByText('Connection lost').waitFor();
    assert.equal(puts, 2);
    await p.unroute(part);
    await button(p, 'Retry').click();
    await p.getByText('1 upload completed').waitFor();
    assert.deepEqual(await readFile(join(storage, source.name)), source.buffer);

    // A 200 response can still report missing chunks. Do not reset
    // the file's retry count each time final verification runs.
    await limit(1);
    let finishes = 0;
    await p.route('**/uploads/*/finish', (route) => {
        finishes++;
        return route.fulfill({
            json: { id: route.request().url().split('/').at(-2), state: 'active', missing: [0] },
        });
    });
    await input(p).setInputFiles(file('missing.bin'));
    await transfers(p);
    await p.locator('.transfer-row').getByText('File verification failed').waitFor();
    assert.equal(finishes, 2);
    // A failed PUT and a subsequent request to repair the same offset
    // must still fit within the original limit.
    await limit(1);
    let attempts = 0;
    await p.route(part, (route) => (++attempts === 1 ? fail(route, 422, 'Damaged') : route.continue()));
    await input(p).setInputFiles(file('both.bin'));
    await transfers(p);
    await p.locator('.transfer-row').getByText('Chunk 1 failed verification').waitFor();
    assert.equal(attempts, 2);
    assert.equal(finishes, 3);
    await p.unroute(part);
    await p.unroute('**/uploads/*/finish');

    for (const [retries, status] of [
        [0, 503],
        [2, 403],
        [2, 507],
    ]) {
        await limit(retries);
        let sends = 0;
        const message = 'Rejected ' + status;
        await p.route(part, (route) => {
            sends++;
            return fail(route, status, message);
        });
        await input(p).setInputFiles(file('error-' + status + '.bin'));
        await transfers(p);
        await p.locator('.transfer-row').getByText(message).waitFor();
        assert.equal(sends, 1);
        await p.unroute(part);
    }

    await limit(1);
    await api('files', { volume: vid, op: 'mkdir', paths: ['guest'] });
    const { folderID } = await api('files?volume=' + vid + '&path=guest');
    const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
    const guest = await makePage();
    await guest.goto(share.url);
    const drop = file('guest.bin');
    const keys = [];
    await guest.route('**/uploads/*/0?*', (route) => {
        keys.push(route.request().headers()['x-lunaris-resume']);
        return fail(route, 503, 'Guest connection lost');
    });
    await guest.locator('input[type=file]').setInputFiles(drop);
    await guest.getByText('Guest connection lost').waitFor();
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    await guest.unroute('**/uploads/*/0?*');
    await guest.getByRole('button', { name: /^Retry guest\.bin in / }).click();
    await guest.getByText('1 of 1 uploaded').waitFor();
    assert.deepEqual(await readdir(join(storage, 'guest')), ['guest.bin']);
    assert.deepEqual(await readFile(join(storage, 'guest', drop.name)), drop.buffer);

    // Lose the acknowledgement after the guest PUT commits. The status
    // check must authenticate with the same receipt and avoid another PUT.
    await guest.evaluate(() => {
        const timeout = window.setTimeout.bind(window);
        window.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 20_000 ? 300 : ms, ...args);
        // Let the browser transmit the real Blob. Suppress only the first
        // successful response, which the status probe should recover.
        const send = window.fetch;
        let lost = false;
        window.fetch = async (path, init) => {
            const response = await send(path, init);
            if (!lost && response.ok && init?.method === 'PUT' && path.includes('/uploads/')) {
                lost = true;
                return new Promise((_, reject) => {
                    init.signal.throwIfAborted();
                    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
                });
            }
            return response;
        };
    });
    const photo = file('receipt.bin');
    const reads = [],
        writes = [];
    guest.on('request', (request) => {
        if (/\/uploads\/[^/]+\/0\?/.test(request.url())) {
            const key = request.headers()['x-lunaris-resume'];
            (request.method() === 'GET' ? reads : writes).push(key);
        }
    });
    await guest.locator('input[type=file]').setInputFiles(photo);
    await guest.getByText('2 of 2 uploaded').waitFor();
    assert.equal(writes.length, 1);
    assert.match(writes[0], /^[a-f0-9]{48}$/);
    assert(reads.length > 0 && reads.every((key) => key === writes[0]));
    assert.deepEqual(await readFile(join(storage, 'guest', photo.name)), photo.buffer);
});

await exercise('pause-retry', async ({ p, vid, url, storage }) => {
    await p.goto(url + '/drive/' + vid);
    const source = file('paused.bin');
    let puts = 0;
    await p.route(/\/uploads\/[^/]+\/0$/, (route) => {
        if (++puts === 1) return fail(route, 503, 'Unavailable');
        return route.continue();
    });
    // Hold backoff open until the user has paused the task.
    await p.evaluate(() => {
        const timeout = window.setTimeout.bind(window);
        window.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 400 ? 3000 : ms, ...args);
    });
    await input(p).setInputFiles(source);
    await transfers(p);
    await p.getByText('Retrying chunk 1 · 1 of 6').waitFor();
    await button(p, 'Pause').click();
    await p.getByText(/Paused ·/).waitFor();
    await p.getByText(/Retrying chunk/).waitFor({ state: 'hidden' });
    assert.equal(puts, 1);
    await button(p, 'Resume').click();
    await p.getByText('1 upload completed').waitFor();
    assert.equal(puts, 2);
    assert.deepEqual(await readFile(join(storage, source.name)), source.buffer);
});
