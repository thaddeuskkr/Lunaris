import { exercise } from './testserver.mjs';
import { join } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

await exercise('guest recovery', async ({ api, makePage, storage, vid }) => {
    await api('files', { volume: vid, op: 'mkdir', paths: ['submission'] });
    const { folderID } = await api('files?volume=' + vid + '&path=submission');
    const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
    let guest = await makePage();
    guest.setDefaultTimeout(15000);
    await guest.goto(share.url);
    const select = (name, text) =>
        guest.locator('input[type=file]').setInputFiles({
            name,
            mimeType: 'text/plain',
            buffer: Buffer.from(text),
        });
    const folder = join(storage, 'submission');

    // Lose a small file's finish response after publication. On reload
    // reselecting must find the receipt without uploading another copy.
    await guest.route(
        '**/uploads/*/finish?*',
        async (route) => {
            const response = await route.fetch();
            assert.equal((await response.json()).state, 'done');
            await route.fulfill({ status: 403, json: { error: 'Lost finish response' } });
        },
        { times: 1 },
    );
    await select('short.txt', 'one copy');
    await guest.getByText('Lost finish response').waitFor();
    await guest.reload();
    await select('short.txt', 'one copy');
    await guest.getByText('1 of 1 uploaded').waitFor();
    assert.equal(await readFile(join(folder, 'short.txt'), 'utf8'), 'one copy');
    await select('empty.txt', '');
    await guest.getByText('2 of 2 uploaded').waitFor();
    assert.deepEqual((await readdir(folder)).sort(), ['empty.txt', 'short.txt']);

    // Neither the start reply nor the cancel request reaches its destination.
    const started = Promise.withResolvers();
    await guest.route(
        '**/uploads?*',
        async (route) => {
            const response = await route.fetch();
            assert(response.ok());
            started.resolve(route);
        },
        { times: 1 },
    );
    const creating = guest.waitForRequest('**/uploads?*');
    await select('cancel.txt', 'abcd');
    const key = (await creating).headers()['x-lunaris-resume'];
    const heldStart = await started.promise;
    assert.equal((await api('usage')).reserved, 4);
    const held = Promise.withResolvers();
    await guest.route('**/uploads?*', (route) => held.resolve(route), { times: 1 });
    const cancelling = guest.waitForRequest('**/uploads?*');
    await guest.getByRole('button', { name: 'Cancel upload of cancel.txt' }).click();
    assert.equal((await cancelling).method(), 'DELETE');
    const heldCancel = await held.promise;
    const stored = await guest.context().storageState();
    assert(stored.origins.some((o) => o.localStorage.some((row) => row.name.startsWith('guest-cancel:'))));
    await guest.close();
    for (const old of [heldStart, heldCancel]) await old.abort().catch(() => {});
    guest = await makePage({ storageState: stored });
    guest.setDefaultTimeout(15000);
    await guest.addInitScript(() => {
        const real = Date.now;
        Date.now = () => real() + 60 * 60_000;
    });
    const replay = Promise.withResolvers();
    await guest.route(
        '**/uploads?*',
        async (route) => {
            const response = await route.fetch();
            replay.resolve({ route, response });
        },
        { times: 1 },
    );
    const replayed = guest.waitForRequest('**/uploads?*');
    await guest.goto(share.url);
    await replayed;
    const { route, response } = await replay.promise;
    assert.equal(route.request().headers()['x-lunaris-resume'], key);
    assert.deepEqual(await response.json(), { state: 'cancelled' });
    assert.equal((await api('usage')).reserved, 0);
    assert.deepEqual(
        (await readdir(storage)).filter((name) => name.startsWith('.lunaris-part-')),
        [],
    );
    // Reselect while the cancellation reply is still travelling. A new
    // submission must never be sent with the old cancelled secret.
    const fresh = guest.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/uploads?'));
    await select('cancel.txt', 'abcd');
    await guest.getByText(/Checking 4 B/).waitFor();
    await route.fulfill({ response });
    assert.notEqual((await fresh).headers()['x-lunaris-resume'], key);
    await guest.getByText('1 of 1 uploaded').waitFor();
    assert.equal(await readFile(join(folder, 'cancel.txt'), 'utf8'), 'abcd');

    // If publication wins, cancelling must show the saved result.
    const published = Promise.withResolvers();
    await guest.route(
        '**/uploads/*/finish?*',
        async (route) => {
            const result = await route.fetch();
            assert.equal((await result.json()).state, 'done');
            published.resolve(route);
        },
        { times: 1 },
    );
    const finishing = guest.waitForRequest('**/uploads/*/finish?*');
    await select('kept.txt', 'published');
    await finishing;
    const finish = await published.promise;
    await guest.getByRole('button', { name: 'Cancel upload of kept.txt' }).click();
    await guest.getByText('2 of 2 uploaded').waitFor();
    await finish.abort().catch(() => {});
    assert.equal(await readFile(join(folder, 'kept.txt'), 'utf8'), 'published');
    assert.equal((await api('usage')).reserved, 0);
});
