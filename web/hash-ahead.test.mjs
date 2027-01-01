import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, setUploadConcurrency } from './testserver.mjs';

const files = Array.from({ length: 9 }, (_, i) => ({
    name: 'photo-' + (i + 1) + '.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(1024, i + 1),
}));

// Observe the actual local digests, independently of progress labels and
// network requests. Keep Web Crypto and the server's verification intact.
async function observeHashes(page) {
    await page.addInitScript(() => {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        window.hashed = [];
        crypto.subtle.digest = async (algorithm, data) => {
            const result = await digest(algorithm, data);
            if (data.byteLength === 1024) window.hashed.push(new Uint8Array(data)[0]);
            return result;
        };
    });
}

await exercise('hash-ahead', async ({ p, api, vid, url, storage }) => {
    await setUploadConcurrency(api, { Hashing: 1, RegisterAhead: 1, Verifying: 1 });
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, parallel: 1 }, 'PUT');
    await observeHashes(p);
    await p.goto(url + '/drive/' + vid);
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    let puts = 0;
    await p.route('**/uploads/*/0', async (route) => {
        puts++;
        if (puts === 1) await first.promise;
        else if (puts === 2) await second.promise;
        await route.continue();
    });
    const starts = [];
    p.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/uploads')) starts.push(r.postDataJSON().path);
    });
    try {
        const sending = p.waitForRequest('**/uploads/*/0');
        await p.locator('.body > input[type=file]').first().setInputFiles(files);
        await sending;
        await p.waitForFunction(() => window.hashed.includes(3));
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        const row = (n) => p.locator('.transfer-row').filter({ hasText: files[n - 1].name });
        await row(1)
            .getByText(/Uploading ·/)
            .waitFor();
        const ready = (n) =>
            row(n)
                .getByText(/Ready ·/)
                .waitFor();
        await ready(2);
        await row(3)
            .getByText(/Queued ·/)
            .waitFor();
        assert.deepEqual(starts, [files[0].name, files[1].name]);
        assert.equal((await api('usage')).reserved, 2048);
        assert.equal(puts, 1);
        assert.match(await p.title(), /↑ 0%/);
        const ahead = await p.evaluate(() => window.hashed);
        assert(ahead.length < files.length, 'hashing ran through the whole folder');

        // Pause keeps the registration for resume. Discard releases it.
        await row(2).getByLabel('Pause', { exact: true }).click();
        await ready(3);
        await row(3).getByLabel('Cancel transfer').click();
        await p.getByRole('button', { name: 'Discard', exact: true }).click();
        await row(3).waitFor({ state: 'detached' });
        await ready(4);
        assert.deepEqual(
            starts,
            files.slice(0, 4).map((f) => f.name),
        );
        assert.equal((await api('usage')).reserved, 3072);
        assert.equal(puts, 1);
        const next = p.waitForRequest('**/uploads/*/0');
        first.resolve();
        await next;
        await row(4)
            .getByText(/Uploading ·/)
            .waitFor();
        await ready(5);
        assert.equal(puts, 2);
        await p.waitForFunction((count) => window.hashed.length > count, ahead.length);
        await row(2).getByLabel('Resume', { exact: true }).click();
    } finally {
        first.resolve();
        second.resolve();
    }
    await p.getByText('8 uploads completed').waitFor();
    const kept = files.filter((_, i) => i !== 2);
    assert.deepEqual(
        starts.sort(),
        files.map((file) => file.name),
    );
    assert.equal((await api('usage')).reserved, 0);
    const hashed = await p.evaluate(() => window.hashed);
    for (const file of kept) {
        if (file !== files[1])
            assert.equal(hashed.filter((id) => id === file.buffer[0]).length, 1, file.name);
        assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
    }
});

await exercise('cancel pending registration', async ({ p, api, vid, url }) => {
    await setUploadConcurrency(api, { Hashing: 1, RegisterAhead: 1, Verifying: 1 });
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, parallel: 1 }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    // Hold the next response after the server has already reserved space.
    // The browser must use the start key since it hasn't received the ID.
    const pending = Promise.withResolvers();
    await p.route('**/api/v1/uploads', async (route) => {
        const req = route.request();
        if (req.method() !== 'POST' || req.postDataJSON().path !== files[1].name) return route.continue();
        const response = await route.fetch();
        assert(response.ok());
        pending.resolve(route);
    });
    const puts = [];
    await p.route('**/uploads/*/0', (route) => {
        puts.push(route);
    });
    const registering = p.waitForRequest(
        (req) =>
            req.method() === 'POST' &&
            req.url().endsWith('/uploads') &&
            req.postDataJSON().path === files[1].name,
    );
    await p.locator('.body > input[type=file]').first().setInputFiles(files.slice(0, 3));
    await registering;
    const start = await pending.promise;
    await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    assert.equal((await api('usage')).reserved, 2048);
    assert.equal(puts.length, 1);
    await p.getByRole('button', { name: 'Cancel all' }).click();
    const cancelled = p.waitForResponse('**/uploads/cancel');
    await p.getByRole('button', { name: 'Cancel transfers' }).click();
    const response = await cancelled;
    assert(response.ok());
    const { ids, starts } = response.request().postDataJSON();
    assert.deepEqual(ids, [puts[0].request().url().split('/').at(-2)]);
    assert.deepEqual(starts, [start.request().headers()['x-lunaris-start']]);
    for (const route of [start, ...puts]) await route.abort().catch(() => {});
    await p.locator('.transfer-row').first().waitFor({ state: 'hidden' });
    assert.deepEqual(await api('uploads'), []);
    assert.equal((await api('usage')).reserved, 0);
    assert.equal(puts.length, 1);
});

await exercise('register during cancellation', async ({ p, api, vid, url, storage }) => {
    await setUploadConcurrency(api, { Hashing: 1, RegisterAhead: 1, Verifying: 1 });
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, parallel: 1, policy: 'rename' }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    const [first, same, other] = files;
    const send = Promise.withResolvers();
    const cancel = Promise.withResolvers();
    const register = Promise.withResolvers();
    const starts = [];
    await p.route('**/uploads/*/0', async (route) => {
        await send.promise;
        await route.continue();
    });
    await p.route('**/uploads/cancel', (route) => cancel.resolve(route));
    await p.route('**/api/v1/uploads', async (route) => {
        if (route.request().method() === 'POST') {
            starts.push(route.request().postDataJSON().path);
            if (starts.length === 3) await register.promise;
        }
        await route.continue();
    });
    try {
        await p.locator('.body > input[type=file]').first().setInputFiles([first, same, same, other]);
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        const ready = p.locator('.transfer-row').filter({ hasText: /Ready ·/ });
        await ready.filter({ hasText: same.name }).getByLabel('Cancel transfer').click();
        const next = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/uploads'));
        await p.getByRole('button', { name: 'Discard', exact: true }).click();
        const request = await next;
        // The second copy would resume the ID being cancelled. An unrelated
        // file can register even before cancellation reaches the server.
        assert.equal(request.postDataJSON().path, other.name);
        const cancelled = p.waitForResponse('**/uploads/cancel');
        await (await cancel.promise).continue();
        assert((await cancelled).ok());
        // The slot opens before the next registration returns. That request
        // must retain the slot without registering a second time.
        const finished = p.waitForResponse('**/uploads/*/finish');
        send.resolve();
        assert((await finished).ok());
        assert.deepEqual(starts, [first.name, same.name, other.name]);
    } finally {
        send.resolve();
        register.resolve();
    }
    await p.getByText('3 uploads completed').waitFor();
    assert.deepEqual(starts, [first.name, same.name, other.name, same.name]);
    assert.equal((await api('usage')).reserved, 0);
    for (const f of [first, same, other]) assert.deepEqual(await readFile(join(storage, f.name)), f.buffer);
});

await exercise('hash failure with both upload slots busy', async ({ p, api, vid, url, storage }) => {
    await setUploadConcurrency(api, { Parallel: 2, RegisterAhead: 1 });
    await p.addInitScript(() => {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        let failOnce = true;
        crypto.subtle.digest = async (algorithm, data) => {
            if (data.byteLength === 1024 && new Uint8Array(data)[0] === 3 && failOnce) {
                failOnce = false;
                throw new Error('Local check interrupted');
            }
            return digest(algorithm, data);
        };
    });
    await p.goto(url + '/drive/' + vid);
    const release = Promise.withResolvers();
    await p.route('**/uploads/*/0', async (route) => {
        await release.promise;
        await route.continue();
    });
    try {
        await p.locator('.body > input[type=file]').first().setInputFiles(files.slice(0, 4));
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        const failed = p.locator('.transfer-row').filter({ hasText: files[2].name });
        await failed.getByText(/File check failed/).waitFor();
        await p
            .getByText(/Uploading ·/)
            .nth(1)
            .waitFor();
        await p.getByText(/Ready ·/).waitFor();
        assert.equal((await api('uploads')).length, 3);
        await failed.getByLabel('Retry', { exact: true }).click();
        await failed.getByText(/Queued ·/).waitFor();
        assert.equal((await api('uploads')).length, 3);
    } finally {
        release.resolve();
    }
    await p.getByText('4 uploads completed').waitFor();
    for (const file of files.slice(0, 4))
        assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
});

await exercise('guest hash-ahead', async ({ api, vid, makePage, storage }) => {
    await api('files', { volume: vid, op: 'mkdir', paths: ['inbox'] });
    const { folderID } = await api('files?volume=' + vid + '&path=inbox');
    const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
    const guest = await makePage({ viewport: { width: 390, height: 830 }, colorScheme: 'dark' });
    await observeHashes(guest);
    await guest.goto(share.url);
    const release = Promise.withResolvers();
    const puts = [];
    await guest.route('**/uploads/*/0?*', async (route) => {
        puts.push(new URL(route.request().url()).searchParams.get('name'));
        await release.promise;
        await route.continue();
    });
    const requests = [];
    const cancellations = [];
    guest.on('request', (r) => {
        if (!r.url().includes('/uploads?')) return;
        const name = new URL(r.url()).searchParams.get('name');
        if (r.method() === 'POST') requests.push(name);
        if (r.method() === 'DELETE') cancellations.push(name);
    });
    try {
        const sending = guest.waitForRequest('**/uploads/*/0?*');
        await guest.locator('input[type=file]').setInputFiles(files.slice(0, 4));
        await sending;
        await guest.waitForFunction(() => window.hashed.includes(3));
        const ready = guest.getByText('Ready', { exact: true });
        await ready.waitFor();
        assert.deepEqual(requests, [files[0].name, files[1].name]);
        assert.equal((await api('usage')).reserved, 2048);
        // Withdraw a file before even its local hash pass has started.
        await guest.getByRole('button', { name: 'Cancel upload of photo-4.bin' }).click();
        await guest
            .locator('.guest-results li')
            .filter({ hasText: files[3].name })
            .getByText(/^Cancelled/)
            .waitFor();
        assert.deepEqual(cancellations, []);
        await guest.getByRole('button', { name: 'Cancel upload of photo-2.bin' }).click();
        await guest
            .getByText(/^Cancelled/)
            .nth(1)
            .waitFor();
        await ready.waitFor();
        assert.deepEqual(cancellations, [files[1].name]);
        assert.deepEqual(
            requests,
            files.slice(0, 3).map((f) => f.name),
        );
        assert.deepEqual(puts, [files[0].name]);
        assert.equal((await api('usage')).reserved, 2048);
    } finally {
        release.resolve();
    }
    await guest.getByText('2 of 4 uploaded').waitFor();
    assert.deepEqual(puts, [files[0].name, files[2].name]);
    assert.equal((await api('usage')).reserved, 0);
    assert.deepEqual(await guest.evaluate(() => window.hashed), [1, 2, 3]);
    for (const file of [files[0], files[2]]) {
        assert.deepEqual(await readFile(join(storage, 'inbox', file.name)), file.buffer);
    }
});
