import { exercise, setUploadConcurrency } from './testserver.mjs';
import { randomBytes } from 'node:crypto';
import { open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const chunk = 2 * 1024 * 1024;
const upload = (i, n) => ({
    name: 'file-' + i + '.bin',
    mimeType: 'application/octet-stream',
    buffer: randomBytes(n),
});
async function setup({ p, url, api, vid }) {
    p.setDefaultTimeout(18000);
    await setUploadConcurrency(api, { Hashing: 4, RegisterAhead: 4, Parallel: 4, Verifying: 4 });
    const pref = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...pref, parallel: 4, chunks: 3, policy: 'rename' }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    return async (files) => {
        await p.locator('.body > input[type=file]').first().setInputFiles(files);
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    };
}
await exercise('upload-concurrency', async ({ p, api, url, vid, shot }) => {
    const field = (name) => p.getByRole('combobox', { name, exact: true });
    const save = p.getByRole('button', { name: 'Save', exact: true });
    await p.goto(url + '/admin/server');
    const ahead = field('Files to register ahead');
    const hashing = field('Files hashing at once');
    const parallel = field('Default files in parallel');
    const verifying = field('Files verifying per tab');
    assert.equal(await hashing.inputValue(), '2');
    assert.equal(await ahead.inputValue(), '2');
    assert.equal(await parallel.inputValue(), '4');
    assert.equal(await verifying.inputValue(), '2');
    await field('Default chunks per file').waitFor();
    await p.getByText(/4 files × 3 chunks · up to 12 requests per tab/).waitFor();
    await p.getByText('Account and server limits', { exact: true }).click();
    await hashing.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot(p, 'desktop');
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await verifying.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot(p, 'mobile');
    await hashing.selectOption('4');
    await ahead.selectOption('0');
    await verifying.selectOption('1');
    await field('Maximum files in parallel').selectOption('2');
    await field('Maximum chunks per file').selectOption('2');
    assert.equal(await parallel.inputValue(), '2');
    assert.equal(await field('Default chunks per file').inputValue(), '2');
    await p.getByText(/2 files × 2 chunks · up to 4 requests per tab/).waitFor();
    // Merge independent changes and explicitly resolve the one conflicting field.
    await setUploadConcurrency(api, { RegisterAhead: 3, ServerVerifications: 1 });
    await save.click();
    await p
        .getByRole('group', { name: 'Files to register ahead' })
        .getByRole('radio', { name: 'My draft 0' })
        .check();
    await p.getByRole('button', { name: 'Apply to draft' }).click();
    await save.click();
    await save.waitFor({ state: 'hidden' });
    await p.reload();
    assert.equal(await ahead.inputValue(), '0');
    const me = await api('me');
    assert.deepEqual(me.uploadConcurrency, {
        Hashing: 4,
        RegisterAhead: 0,
        Parallel: 2,
        Verifying: 1,
        MaxParallel: 2,
        MaxChunks: 2,
        Chunks: 2,
        ServerVerifications: 1,
    });
    await p.goto(url + '/settings/transfers');
    await p.getByText('Advanced transfer settings').click();
    const files = field('Files in parallel');
    await files.waitFor();
    assert.equal(await files.locator('option').count(), 2);
    assert.equal(await field('Chunks per file').locator('option').count(), 2);
    await files.selectOption('1');
    await p.getByText('Restore speed defaults').click();
    assert.equal(await files.inputValue(), '2');
    await p.setViewportSize({ width: 1320, height: 840 });
    // Keep local hashing and server admission independently observable.
    await p.addInitScript(() => {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const blocked = Promise.withResolvers();
        window.releaseChecks = blocked.resolve;
        window.checking = 0;
        crypto.subtle.digest = async (algorithm, bytes) => {
            if (bytes.byteLength === 1024) {
                window.checking++;
                await blocked.promise;
            }
            return digest(algorithm, bytes);
        };
    });
    await p.goto(url + '/drive/' + vid);
    const gate = Promise.withResolvers();
    let writes = 0;
    await p.route('**/uploads/*/0', async (route) => {
        writes++;
        await gate.promise;
        await route.continue();
    });
    try {
        await p
            .locator('.body > input[type=file]')
            .first()
            .setInputFiles(Array.from({ length: 8 }, (_, i) => upload(i, 1024)));
        await p.waitForFunction(() => window.checking === 4);
        assert.equal((await api('usage')).reserved, 0);
        await p.evaluate(() => window.releaseChecks());
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        await p
            .getByText(/Uploading ·/)
            .nth(1)
            .waitFor();
        await p
            .getByText(/Queued ·/)
            .nth(3)
            .waitFor();
        assert.equal((await api('usage')).reserved, 2048);
        assert.equal(writes, 2);
    } finally {
        gate.resolve();
    }
    await p.getByText('8 uploads completed').waitFor();
});

await exercise('linked upload settings', async ({ p, api, url }) => {
    await p.setViewportSize({ width: 375, height: 812 });
    const field = (name) => p.getByRole('combobox', { name, exact: true });
    const save = p.getByRole('button', { name: 'Save', exact: true });
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, parallel: 6, chunks: 8 }, 'PUT');
    await p.goto(url + '/admin/server');
    await p.getByText('Account and server limits', { exact: true }).click();
    await field('Default files in parallel').selectOption('6');
    await field('Default chunks per file').selectOption('8');
    // One explicit conflict and one otherwise silent invalid combination.
    await setUploadConcurrency(api, { Parallel: 1, MaxParallel: 1, MaxChunks: 4 });
    await save.click();
    await p
        .getByRole('group', { name: 'Files in parallel' })
        .getByRole('radio', { name: /My draft Default 6.*Maximum 6/ })
        .check();
    await p
        .getByRole('group', { name: 'Chunks per file' })
        .getByRole('radio', { name: /Latest saved Default 3.*Maximum 4/ })
        .check();
    await p.getByRole('button', { name: 'Apply to draft' }).click();
    await save.click();
    await save.waitFor({ state: 'hidden' });
    const settings = (await api('me')).uploadConcurrency;
    assert.deepEqual(
        [settings.Parallel, settings.MaxParallel, settings.Chunks, settings.MaxChunks],
        [6, 6, 3, 4],
    );

    await setUploadConcurrency(api, { Parallel: 2, MaxParallel: 2, Chunks: 2, MaxChunks: 2 });
    await p.goto(url + '/settings/transfers');
    await field('Name conflicts').selectOption('rename');
    await save.click();
    await save.waitFor({ state: 'hidden' });
    await setUploadConcurrency(api, { MaxParallel: 6, MaxChunks: 8 });
    assert.deepEqual((await api('me')).preferences.transfers, {
        ...prefs,
        policy: 'rename',
        parallel: 6,
        chunks: 8,
    });
});

await exercise('paused duplicate', async ({ p, api, url, vid, storage }) => {
    await p.goto(url + '/drive/' + vid);
    const picker = p.locator('.body > input[type=file]').first();
    const file = upload(1, 1024);
    const gate = Promise.withResolvers();
    const starts = [];
    p.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/uploads')) starts.push(r.postDataJSON().path);
    });
    await p.route('**/uploads/*/0', async (r) => {
        await gate.promise;
        await r.continue().catch(() => {});
    });
    try {
        const first = p.waitForRequest('**/uploads/*/0');
        await picker.setInputFiles([file]);
        await first;
        // Duplicates must not fill the preparation queue or resume the paused job.
        await picker.setInputFiles([file, file, file, file, upload(2, 1024)]);
        await p.getByRole('link', { name: 'Transfers', exact: true }).click();
        const rows = p.locator('.transfer-row');
        const original = rows.filter({ hasText: file.name }).first();
        await rows
            .filter({ hasText: 'file-2.bin' })
            .getByText(/Uploading ·/)
            .waitFor();
        await p.getByRole('button', { name: 'Pause all' }).click();
        await p.getByText('2 of 6 uploads can resume after closing this tab.').waitFor();
        assert.equal(await rows.filter({ hasText: 'Only in this tab' }).count(), 4);
        await p.getByRole('button', { name: 'Resume all' }).click();
        await original.getByText(/Uploading ·/).waitFor();
        await original.getByLabel('Pause', { exact: true }).click();
        await original.getByText(/Paused ·/).waitFor();
        assert.equal(await rows.filter({ hasText: 'Waiting for earlier upload' }).count(), 4);
        assert.deepEqual(starts, [file.name, 'file-2.bin']);
        assert.equal((await api('usage')).reserved, 2048);
        await original.getByLabel('Cancel transfer').click();
        const fresh = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/uploads'));
        await p.getByRole('button', { name: 'Discard', exact: true }).click();
        assert.equal((await fresh).postDataJSON().path, file.name);
    } finally {
        gate.resolve();
    }
    await p.getByText('2 uploads completed').waitFor();
    await p
        .locator('.transfer-summary')
        .getByText(/3 skipped/)
        .waitFor();
    assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
    assert.equal((await api('usage')).reserved, 0);
});

await exercise('wide-cancel', async (context) => {
    const { p, api, storage } = context,
        send = await setup(context);
    const files = Array.from({ length: 20 }, (_, i) => upload(i, 1024));
    // Stall four uploads. Of four registrations ahead, withhold two IDs
    // after the server has already made the reservations.
    let starts = 0;
    const pending = [],
        puts = [];
    await p.route('**/api/v1/uploads', async (route) => {
        if (route.request().method() !== 'POST' || ++starts <= 6) return route.continue();
        const r = await route.fetch();
        assert.ok(r.ok());
        pending.push(route);
    });
    await p.route('**/uploads/*/0', (route) => {
        puts.push(route);
    });
    await send(files);
    await p
        .getByText(/Uploading ·/)
        .nth(3)
        .waitFor();
    await p
        .getByText(/Ready ·/)
        .nth(1)
        .waitFor();
    for (let i = 0; pending.length < 2 && i < 100; i++) await wait(50);
    assert.equal(starts, 8);
    assert.equal(puts.length, 4);
    assert.equal(pending.length, 2);
    assert.equal((await api('usage')).reserved, 8192);
    await p.getByRole('button', { name: 'Cancel all' }).click();
    const cancel = p.waitForResponse('**/uploads/cancel');
    await p.getByRole('button', { name: 'Cancel transfers' }).click();
    const response = await cancel;
    assert(response.ok());
    const req = response.request().postDataJSON();
    assert.equal(req.ids.length, 6);
    assert.equal(req.starts.length, 2);
    for (const route of [...pending, ...puts]) await route.abort().catch(() => {});
    await p.locator('.transfer-row').first().waitFor({ state: 'hidden' });
    assert.equal(starts, 8);
    assert.equal(puts.length, 4);
    assert.equal((await api('usage')).reserved, 0);
    assert.deepEqual(await api('uploads'), []);
    assert.deepEqual(
        (await readdir(storage)).filter((s) => s.startsWith('.lunaris-part-')),
        [],
    );
});
await exercise('wide-repair', async (context) => {
    const { p, api, storage } = context,
        send = await setup(context);
    const files = Array.from({ length: 16 }, (_, i) => upload(i, chunk + 123));
    const puts = new Map(),
        finishes = new Map();
    const checking = Promise.withResolvers(),
        next = Promise.withResolvers();
    const first = new Set();
    await p.route(/\/uploads\/[^/]+\/(0|1|finish)$/, async (route) => {
        const [id, op] = route.request().url().split('/').slice(-2);
        if (op === 'finish') {
            finishes.set(id, (finishes.get(id) ?? 0) + 1);
            if (first.has(id)) await checking.promise;
        } else {
            if (first.size < 4) first.add(id);
            if (!puts.has(id)) puts.set(id, []);
            puts.get(id).push(+op);
            if (!first.has(id)) await next.promise;
        }
        await route.continue();
    });
    try {
        await send(files);
        await p
            .getByText(/Verifying ·/)
            .nth(3)
            .waitFor();
        await p
            .getByText(/Uploading ·/)
            .nth(3)
            .waitFor();
        await p
            .getByText(/Ready ·/)
            .nth(3)
            .waitFor();
        const jobs = await api('uploads');
        assert.equal(jobs.length, 12);
        assert.equal((await api('usage')).reserved, (chunk + 123) * 12);
        // Damage a single acknowledged offset in each of the four staged files.
        const responses = [];
        for (const id of first) {
            const stage = await open(join(storage, '.lunaris-part-' + id), 'r+');
            const b = Buffer.alloc(1);
            await stage.read(b, 0, 1, chunk);
            b[0] ^= 255;
            await stage.write(b, 0, 1, chunk);
            await stage.close();
            responses.push(p.waitForResponse('**/uploads/' + id + '/finish'));
        }
        checking.resolve();
        for (const resp of await Promise.all(responses)) {
            assert.equal(resp.status(), 200);
            assert.deepEqual((await resp.json()).missing, [1]);
        }
        // Allow the 400 ms repair backoff to expire while all senders are occupied.
        await wait(600);
        for (const id of first) assert.deepEqual(puts.get(id).slice().sort(), [0, 1]);
    } finally {
        checking.resolve();
        next.resolve();
    }
    await p.getByText('16 uploads completed').waitFor();
    assert.equal(finishes.size, 16);
    assert.equal(puts.size, 16);
    for (const [id, seq] of puts) {
        assert.deepEqual(seq.slice().sort(), first.has(id) ? [0, 1, 1] : [0, 1]);
        assert.equal(finishes.get(id), first.has(id) ? 2 : 1);
    }
    for (const file of files) assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
    assert.equal((await api('usage')).reserved, 0);
});

await exercise('wide-resume', async (context) => {
    const { p, api, restart, storage } = context,
        send = await setup(context);
    const files = Array.from({ length: 15 }, (_, i) => upload(i, 65536));
    const blocked = [];
    await p.route('**/uploads/*/0', (route) => {
        blocked.push(route);
    });
    await send([files[0], ...files]);
    await p
        .getByText(/Uploading ·/)
        .nth(3)
        .waitFor();
    await p
        .getByText(/Ready ·/)
        .nth(3)
        .waitFor();
    const pending = await api('uploads');
    assert.equal(pending.length, 8);
    assert.equal(new Set(pending.map((job) => job.path)).size, 8);
    assert.equal(blocked.length, 4);
    await p.getByRole('button', { name: 'Pause all' }).click();
    await p
        .getByText(/Paused ·/)
        .nth(15)
        .waitFor();
    for (const route of blocked) await route.abort().catch(() => {});
    await p.unroute('**/uploads/*/0');
    await restart();
    assert.equal((await api('usage')).reserved, 8 * 65536);
    await p.getByRole('button', { name: 'Resume all' }).click();
    await p.getByText('16 uploads completed').waitFor();
    assert.equal((await api('usage')).reserved, 0);
    for (const file of files) assert.deepEqual(await readFile(join(storage, file.name)), file.buffer);
    assert.deepEqual(await readFile(join(storage, 'file-0 (1).bin')), files[0].buffer);
});
