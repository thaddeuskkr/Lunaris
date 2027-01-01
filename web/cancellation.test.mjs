import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, setUploadConcurrency } from './testserver.mjs';

await exercise('cancellation', async ({ p, api, vid, url, storage }) => {
    await setUploadConcurrency(api, { Parallel: 2 });
    const button = (name) => p.getByRole('button', { name, exact: true });
    const create = (path) =>
        api('uploads', {
            volume: vid,
            path,
            size: 4,
            chunk: 1048576,
            hashes: [createHash('sha256').update('keep').digest('hex')],
            policy: 'fail',
        });
    const other = await create('Other device.txt');
    await api('uploads/' + other.id + '/0', Buffer.from('keep'), 'PUT');
    await p.goto(url + '/drive/' + vid);
    // Leave one creation response in flight and one chunk stalled. The
    // remainder of this large folder should never get past the local queue.
    p.setDefaultTimeout(25000);
    const creating = Promise.withResolvers();
    let first = true;
    await p.route('**/api/v1/uploads', async (route) => {
        if (!first || route.request().method() !== 'POST') return route.continue();
        first = false;
        const response = await route.fetch();
        assert(response.ok());
        creating.resolve(route);
    });
    const chunk = Promise.withResolvers();
    await p.route('**/uploads/*/0', (route) => chunk.resolve(route), { times: 1 });
    const sending = p.waitForRequest('**/uploads/*/0');
    await p
        .locator('.body > input[type=file]')
        .first()
        .setInputFiles(
            Array.from({ length: 667 }, (_, i) => ({
                name: 'cancel-' + i + '.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('x'),
            })),
        );
    await sending;
    const start = await creating.promise;
    const put = await chunk.promise;
    await p.getByRole('link', { name: 'Transfers', exact: true }).click();
    await button('Cancel all').click();
    await p.getByRole('dialog').getByText('667 transfers', { exact: true }).waitFor();
    const held = Promise.withResolvers();
    await p.route('**/uploads/cancel', (route) => held.resolve(route), { times: 1 });
    await button('Cancel transfers').click();
    await button('Working…').waitFor();
    const cancel = await held.promise;
    const body = cancel.request().postDataJSON();
    assert.deepEqual(body.ids, [put.request().url().split('/').at(-2)]);
    assert.deepEqual(body.starts, [start.request().headers()['x-lunaris-start']]);
    assert.equal((await api('usage')).reserved, 6);

    // Reload before even the first cancellation reaches the server. The
    // replacement page must resubmit the same selection without the files.
    const replay = p.waitForResponse('**/uploads/cancel');
    await p.reload();
    const response = await replay;
    assert(response.ok());
    assert.deepEqual(response.request().postDataJSON(), { ...body, versions: { [body.ids[0]]: 1 } });
    for (const route of [cancel, start, put]) await route.abort().catch(() => {});
    await p.getByText('Unfinished uploads · 1').waitFor();
    assert.deepEqual(
        (await api('uploads')).map((h) => h.id),
        [other.id],
    );
    assert.equal((await api('usage')).reserved, 4);
    assert.deepEqual(
        (await readdir(storage)).filter((s) => s.startsWith('.lunaris-part-')),
        ['.lunaris-part-' + other.id],
    );
    assert.equal(
        await p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('lunaris-cancel:'))),
        false,
    );

    // Lose the reply after commit. A stale selection must keep a sibling
    // that finished during confirmation and a new upload at the same path.
    const saved = await create('Saved one.txt');
    const done = await create('Saved two.txt');
    await api('uploads/' + done.id + '/0', Buffer.from('keep'), 'PUT');
    await p.reload();
    await p.getByText('Unfinished uploads · 3').waitFor();
    await p.getByLabel('Search transfers').fill('Saved');
    await button('Unfinished upload actions').click();
    await p.getByRole('menuitem', { name: 'Cancel 2 waiting uploads' }).click();
    await api('uploads/' + done.id + '/finish', {});
    const committed = Promise.withResolvers();
    await p.route(
        '**/uploads/cancel',
        async (route) => {
            const result = await route.fetch();
            assert.deepEqual(await result.json(), { failed: {} });
            committed.resolve(route);
        },
        { times: 1 },
    );
    await button('Cancel uploads').click();
    const lost = await committed.promise;
    const replacement = await create('Saved one.txt');
    assert.notEqual(replacement.id, saved.id);
    const repeated = p.waitForResponse('**/uploads/cancel');
    await p.reload();
    assert((await repeated).ok());
    await lost.abort().catch(() => {});
    await p.getByText('Unfinished uploads · 2').waitFor();
    assert.deepEqual(
        new Set((await api('uploads')).map((h) => h.id)),
        new Set([other.id, replacement.id, done.id]),
    );
    assert.equal(await readFile(join(storage, 'Saved two.txt'), 'utf8'), 'keep');
    assert.equal((await api('usage')).reserved, 8);

    // Single-row cancellation must be just as durable as a batch.
    const single = Promise.withResolvers();
    await p.route('**/uploads/cancel', (route) => single.resolve(route), { times: 1 });
    await p.locator('.transfer-row').filter({ hasText: 'Saved one.txt' }).getByLabel('Cancel upload').click();
    await button('Discard').click();
    await button('Working…').waitFor();
    const heldSingle = await single.promise;
    // Confirm another selection while the first is still being recovered.
    // A second reload must retain both, even when neither request arrived.
    const extra = await create('Second selection.txt');
    const resuming = Promise.withResolvers();
    await p.route('**/uploads/cancel', (route) => resuming.resolve(route), { times: 1 });
    await p.reload();
    await p.getByText('Unfinished uploads · 3').waitFor();
    const firstReplay = await resuming.promise;
    assert.deepEqual(firstReplay.request().postDataJSON(), {
        ids: [replacement.id],
        starts: [],
        versions: { [replacement.id]: 1 },
    });
    const second = Promise.withResolvers();
    await p.route('**/uploads/cancel', (route) => second.resolve(route), { times: 1 });
    await p
        .locator('.transfer-row')
        .filter({ hasText: 'Second selection.txt' })
        .getByLabel('Cancel upload')
        .click();
    await button('Discard').click();
    await button('Working…').waitFor();
    const heldSecond = await second.promise;
    const savedCount = () =>
        p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lunaris-cancel:')).length);
    assert.equal(await savedCount(), 2);
    const confirmed = [replacement.id, extra.id].map((id) =>
        p.waitForResponse(
            (r) => r.url().endsWith('/uploads/cancel') && r.request().postDataJSON().ids.includes(id),
        ),
    );
    await p.reload();
    for (const r of await Promise.all(confirmed)) assert(r.ok());
    for (const r of [heldSingle, firstReplay, heldSecond]) await r.abort().catch(() => {});
    await p.getByText('Unfinished uploads · 1').waitFor();
    assert.equal((await api('usage')).reserved, 4);
    assert.deepEqual(new Set((await api('uploads')).map((h) => h.id)), new Set([other.id, done.id]));
    assert.equal(await savedCount(), 0);
});
