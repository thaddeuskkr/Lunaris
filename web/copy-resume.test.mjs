import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { exercise } from './testserver.mjs';

const mib = 2 ** 20;
async function checksum(path) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest('hex');
}

await exercise('copy-resume', async ({ api, p, vid, volumes, url, storage, other, restart, shot }) => {
    const name = 'Footage.mov';
    const from = join(storage, name);
    const source = await open(from, 'wx');
    await source.truncate(256 * mib);
    for (let i = 0; i < 256; i++) await source.write(Buffer.from([i]), 0, 1, i * mib);
    await source.close();
    const expected = await checksum(from);
    // Retention forces a verified copy even when both test drives share a disk.
    await api('rules?volume=' + vid, { Retention: 7 }, 'PUT');
    const operation = {
        op: 'move',
        volume: vid,
        toVolume: volumes.find((v) => v.Name === 'Second').ID,
        paths: [name],
    };
    const { proof } = await api('files/plan', operation);
    const { id } = await api('jobs', { operation: { ...operation, proof } });
    const status = async () => (await api('jobs')).find((job) => job.id === id);
    let part;
    for (const end = Date.now() + 30000; Date.now() < end;) {
        const entry = (await readdir(other)).find((x) => x.startsWith('.lunaris-part-'));
        if (entry && (await stat(join(other, entry))).size >= 128 * mib) {
            part = join(other, entry);
            break;
        }
        await wait(5);
    }
    assert(part, 'missing partial move');
    let stopped;
    await restart(async () => {
        // Damage one committed block. All later intact bytes must survive.
        stopped = await stat(part);
        const file = await open(part, 'r+');
        await file.write(Buffer.from('broken'), 0, 6, 12 * mib);
        await file.close();
    });
    for (const end = Date.now() + 60000; Date.now() < end;) {
        const job = await status();
        if (job.state === 'done') break;
        assert(['queued', 'running'].includes(job.state), JSON.stringify(job));
        await wait(100);
    }
    const result = await status();
    assert.equal(result.state, 'done');
    assert.equal(result.reused, stopped.size - 8 * mib);
    assert(result.undo);
    const target = join(other, name);
    assert.equal((await stat(target)).ino, stopped.ino);
    assert.equal(await checksum(target), expected);
    await assert.rejects(stat(from), { code: 'ENOENT' });
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await p.goto(url + '/transfers');
    await p
        .locator('#transfer-' + id)
        .getByText(/reused/)
        .waitFor();
    await shot(p, 'history');
});
