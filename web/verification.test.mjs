import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, setUploadConcurrency } from './testserver.mjs';

const file = (name, size = 1024) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: randomBytes(size),
});
const chunk = 2 * 1024 * 1024;
const part = /\/uploads\/([^/]+)\/(\d+|finish)(?:\?.*)?$/;

for (const guest of [false, true]) {
    await exercise(
        guest ? 'guest-verification' : 'upload-verification',
        async ({ p, api, url, vid, storage, makePage }) => {
            const page = guest ? await makePage() : p;
            if (guest) {
                await api('files', { volume: vid, op: 'mkdir', paths: ['inbox'] });
                const { folderID } = await api('files?volume=' + vid + '&path=inbox');
                const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
                await page.goto(share.url);
            } else {
                await setUploadConcurrency(api, { Hashing: 1, RegisterAhead: 1, Verifying: 1 });
                const prefs = (await api('me')).preferences.transfers;
                await api('preferences/transfers', { ...prefs, parallel: 1 }, 'PUT');
                await p.goto(url + '/drive/' + vid);
            }
            const files = [file('first.bin', chunk + 50), file('second.bin'), file('third.bin')];
            const check = Promise.withResolvers();
            const send = Promise.withResolvers();
            const secondCheck = Promise.withResolvers();
            const jobs = new Map();
            const indexOf = (id) => [...jobs.keys()].indexOf(id);
            page.on('request', (request) => {
                const match = part.exec(request.url());
                if (!match) return;
                const [, id, op] = match;
                if (!jobs.has(id)) jobs.set(id, []);
                jobs.get(id).push(op);
            });
            await page.route(part, async (route) => {
                const [, id, op] = part.exec(route.request().url());
                const index = indexOf(id);
                if (index === 0 && op === 'finish') await check.promise;
                if (index === 1) await (op === 'finish' ? secondCheck : send).promise;
                await route.continue();
            });
            const wait = (index, op) =>
                page.waitForRequest((r) => {
                    const match = part.exec(r.url());
                    return match && match[2] === op && indexOf(match[1]) === index;
                });
            try {
                const overlap = Promise.all([wait(0, 'finish'), wait(1, '0')]);
                const picker = page.locator(guest ? 'input[type=file]' : '.body > input[type=file]').first();
                await picker.setInputFiles(files);
                await overlap;
                if (!guest) await p.getByRole('link', { name: 'Transfers', exact: true }).click();
                await page.getByText(guest ? /^Ready$/ : /Ready ·/).waitFor();
                assert.equal(
                    (await api('usage')).reserved,
                    files.reduce((n, f) => n + f.buffer.length, 0),
                );

                // Damage just the tail after both real PUT acknowledgements. The
                // server must discover it and return a successful, incomplete finish.
                const [first, second] = jobs.keys();
                const stage = await open(join(storage, '.lunaris-part-' + first), 'r+');
                try {
                    await stage.write(Buffer.from([files[0].buffer[chunk] ^ 255]), 0, 1, chunk);
                } finally {
                    await stage.close();
                }
                const response = page.waitForResponse((r) =>
                    r.url().includes('/uploads/' + first + '/finish'),
                );
                check.resolve();
                const incomplete = await response;
                assert.equal(incomplete.status(), 200);
                assert.deepEqual((await incomplete.json()).missing, [1]);
                await page
                    .getByText(/Retrying file/)
                    .first()
                    .waitFor();
                // The second file still owns the only sending slot. A repair
                // must wait for it and take priority over the registered third file.
                if (!guest) {
                    const row = p.locator('.transfer-row').filter({ hasText: 'first.bin' });
                    await row.getByText(/Queued ·/).waitFor();
                }
                assert.deepEqual(jobs.get(first).slice().sort(), ['0', '1', 'finish']);
                assert.equal(jobs.size, 2);
                const swap = Promise.all([wait(1, 'finish'), wait(0, '1')]);
                send.resolve();
                await swap;
                assert.equal(jobs.size, 2);
                assert.deepEqual(jobs.get(second), ['0', 'finish']);
            } finally {
                check.resolve();
                send.resolve();
                secondCheck.resolve();
            }
            await page.getByText(guest ? '3 of 3 uploaded' : '3 uploads completed').waitFor();
            assert.equal(jobs.size, 3);
            const [first, second, third] = jobs.values();
            assert.deepEqual(first.slice(0, 2).sort(), ['0', '1']);
            assert.deepEqual(first.slice(2), ['finish', '1', 'finish']);
            assert.deepEqual(second, ['0', 'finish']);
            assert.deepEqual(third, ['0', 'finish']);
            for (const f of files) {
                assert.deepEqual(await readFile(join(storage, guest ? 'inbox' : '', f.name)), f.buffer);
            }
        },
    );
}

await exercise('bounded-verification', async ({ p, api, vid, url, storage }) => {
    await setUploadConcurrency(api, { Parallel: 2, RegisterAhead: 1 });
    const files = Array.from({ length: 6 }, (_, i) => file('queued-' + i + '.bin'));
    await p.goto(url + '/drive/' + vid);
    const held = [];
    let writes = 0;
    await p.route('**/uploads/*/finish', (route) => {
        held.push(route);
    });
    const sending = Promise.withResolvers();
    await p.route('**/uploads/*/0', async (route) => {
        if (++writes > 2) await sending.promise;
        await route.continue();
    });
    await p.locator('.body > input[type=file]').first().setInputFiles(files);
    await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    // Two files verifying, two sending, one registered, one still local.
    try {
        await p
            .getByText(/Verifying ·/)
            .nth(1)
            .waitFor();
        await p
            .getByText(/Uploading ·/)
            .nth(1)
            .waitFor();
        await p.getByText(/Ready ·/).waitFor();
    } finally {
        sending.resolve();
    }
    await p
        .getByText(/Verification pending/)
        .nth(1)
        .waitFor();
    assert.equal(held.length, 2);
    assert.equal(writes, 4);
    assert.equal((await api('uploads')).length, 5);
    await p.getByRole('button', { name: 'Pause all' }).click();
    await p
        .getByText(/Paused ·/)
        .nth(5)
        .waitFor();
    assert.equal(held.length, 2, 'pausing dispatched a waiting verification');
    for (const route of held) await route.abort().catch(() => {});
    await p.unroute('**/uploads/*/finish');
    await p.getByRole('button', { name: 'Resume all' }).click();
    await p.getByText('6 uploads completed').waitFor();
    assert.equal(writes, 6, 'resume resent acknowledged chunks');
    for (const f of files) assert.deepEqual(await readFile(join(storage, f.name)), f.buffer);
});

await exercise('verification-cancellation', async ({ p, api, url, vid, storage }) => {
    await setUploadConcurrency(api, { Hashing: 1, RegisterAhead: 1, Verifying: 1 });
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, parallel: 1, policy: 'rename' }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    const same = file('same.bin');
    const starts = [];
    p.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/uploads')) starts.push(r.postDataJSON().path);
    });
    const release = Promise.withResolvers();
    await p.route('**/uploads/*/finish', async (route) => {
        await release.promise;
        await route.continue();
    });
    try {
        // A second copy must wait for the first to publish. Otherwise
        // registration would resume the first job instead of keeping both.
        await p
            .locator('.body > input[type=file]')
            .first()
            .setInputFiles([same, same, file('other.bin')]);
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        const other = p.locator('.transfer-row').filter({ hasText: 'other.bin' });
        await other.getByText(/Verification pending/).waitFor();
        await other.getByLabel('Cancel transfer').click();
        await p.getByRole('button', { name: 'Discard', exact: true }).click();
        await other.waitFor({ state: 'detached' });
        assert.deepEqual(starts, ['same.bin', 'other.bin']);
        assert.equal((await api('usage')).reserved, same.buffer.length);
    } finally {
        release.resolve();
    }
    await p.getByText('2 uploads completed').waitFor();
    assert.deepEqual(starts, ['same.bin', 'other.bin', 'same.bin']);
    assert.deepEqual(await readFile(join(storage, 'same.bin')), same.buffer);
    assert.deepEqual(await readFile(join(storage, 'same (1).bin')), same.buffer);
    assert.equal((await api('uploads')).length, 2);
});
