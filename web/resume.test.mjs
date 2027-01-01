import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('resume', async ({ p, api, vid, url, storage, shot }) => {
    // A different API client started this upload. Its boundaries differ from
    // those the browser would choose, and its rounded totals look identical.
    const parts = [randomBytes(1048576), randomBytes(5392)];
    const path = 'Field notes.bin';
    const buffer = Buffer.concat(parts);
    const { id } = await api('uploads', {
        volume: vid,
        path,
        size: buffer.length,
        chunk: parts[0].length,
        hashes: parts.map((b) => createHash('sha256').update(b).digest('hex')),
        policy: 'fail',
        mtime: Date.now(),
    });
    await api('uploads/' + id + '/0', parts[0], 'PUT');
    assert.equal((await api('uploads')).find((row) => row.id === id).chunk, parts[0].length);
    const writes = [];
    p.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().includes('/uploads/')) writes.push(r.url());
    });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(url + '/transfers');
    await p.getByText(/5.3 KB remaining/).waitFor();
    await shot(p, 'partial');
    const picker = p.locator('.pick input');
    await picker.setInputFiles({
        name: path,
        mimeType: 'application/octet-stream',
        buffer: Buffer.alloc(buffer.length),
    });
    await p.getByText(/Could not match this file/).waitFor();
    await p.getByText(/5.3 KB remaining/).waitFor();
    assert.deepEqual(writes, []);
    // The server finishes, but the client only gets an error. Retrying
    // must confirm the same publication without another PUT or finish.
    let finishes = 0;
    await p.route('**/uploads/*/finish', async (route) => {
        finishes++;
        const published = await route.fetch();
        assert.equal((await published.json()).state, 'done');
        await route.fulfill({ status: 403, json: { error: 'Lost publication response' } });
    });
    await picker.setInputFiles({ name: path, mimeType: 'application/octet-stream', buffer });
    await p.getByRole('button', { name: 'Retry', exact: true }).click();
    await p.getByText('1 upload completed').waitFor();
    assert.equal(finishes, 1);
    assert.deepEqual(
        (await api('uploads')).map((row) => row.id),
        [id],
    );
    await p.getByText(/1 resumed/).waitFor();
    assert.equal(await p.getByText(/0 uploaded/).count(), 0);
    assert.deepEqual(writes, [url + '/api/v1/uploads/' + id + '/1']);
    assert.deepEqual(await readFile(join(storage, path)), buffer);
    await shot(p, 'done');
});

await exercise('cancelled elsewhere', async ({ p, url, api, vid }) => {
    const buffer = Buffer.from('saved');
    const path = 'removed.txt';
    const { id } = await api('uploads', {
        volume: vid,
        path,
        size: buffer.length,
        chunk: 1048576,
        hashes: [createHash('sha256').update(buffer).digest('hex')],
        policy: 'fail',
    });
    await p.goto(url + '/transfers');
    const picker = p.locator('.pick input');
    await picker.waitFor({ state: 'attached' });
    // Another tab removed the job after history was loaded.
    await api('uploads/cancel', { ids: [id] });
    await picker.setInputFiles({ name: path, mimeType: 'text/plain', buffer });
    await p
        .locator('.transfer-row')
        .getByText(/Saved upload unavailable/)
        .waitFor();
    assert.equal(await p.getByText('Choose original file').count(), 0);
    await p.getByRole('button', { name: 'Dismiss upload', exact: true }).click();
    await p.locator('.transfer-row').waitFor({ state: 'hidden' });
    assert.deepEqual(await api('uploads'), []);
});

await exercise('resume-repeated', async ({ p, url, api, vid, storage }) => {
    const block = randomBytes(1048576);
    const parts = [block, block, randomBytes(313)];
    const path = 'repeat.bin';
    const buffer = Buffer.concat(parts);
    const { id } = await api('uploads', {
        volume: vid,
        path,
        size: buffer.length,
        chunk: block.length,
        hashes: parts.map((b) => createHash('sha256').update(b).digest('hex')),
        policy: 'fail',
    });
    await api('uploads/' + id + '/0', block, 'PUT');
    const sent = [];
    p.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().includes('/uploads/')) sent.push(r.url());
    });
    await p.goto(url + '/transfers');
    await p
        .locator('.pick input')
        .setInputFiles({ name: path, mimeType: 'application/octet-stream', buffer });
    await p.getByText('1 upload completed').waitFor();
    assert.deepEqual(sent, [url + '/api/v1/uploads/' + id + '/2']);
    assert.deepEqual(await readFile(join(storage, path)), buffer);
});
