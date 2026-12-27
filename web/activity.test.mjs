import { exercise } from './testserver.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
await exercise('incoming', async ({ p, api, url, shot, makePage, vid }) => {
    const password = randomBytes(18).toString('hex');
    const { id: principal } = await api('admin/user', { name: 'reader', password });
    await api('admin/grant', { id: vid, principal, rights: 3 });
    await api('rules?volume=' + vid, { Live: true }, 'PUT');
    const reader = await makePage();
    assert(
        (
            await reader.request.post(url + '/api/v1/login', {
                headers: { 'X-Lunaris': '1' },
                data: { name: 'reader', password },
            })
        ).ok(),
    );
    const chunks = [randomBytes(1048576), randomBytes(543)];
    const { id } = await api('uploads', {
        volume: vid,
        path: 'presentation.pdf',
        policy: 'fail',
        mtime: Date.now(),
        size: 1048576 + 543,
        chunk: 1048576,
        hashes: chunks.map((b) => createHash('sha256').update(b).digest('hex')),
    });
    await api('uploads/' + id + '/0', chunks[0], 'PUT');
    await reader.goto(url + '/transfers');
    const live = reader.getByRole('button', { name: 'Download live' });
    await live.waitFor();
    await reader.getByText(/543 B remaining/).waitFor();
    await shot(reader, 'desktop');
    await reader.setViewportSize({ width: 360, height: 750 });
    await reader.emulateMedia({ colorScheme: 'dark' });
    await shot(reader, 'mobile');
    const event = reader.waitForEvent('download');
    await live.click();
    const download = await event;
    await api('uploads/' + id + '/1', chunks[1], 'PUT');
    await api('uploads/' + id + '/finish', {}, 'POST');
    assert.deepEqual(await readFile(await download.path()), Buffer.concat(chunks));
    await live.waitFor({ state: 'hidden' });
    await p.goto(url + '/admin/volumes');
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    await p.getByText('Recent uploads', { exact: true }).click();
    await p.locator('details.drive-rules').getByText('presentation.pdf', { exact: true }).waitFor();
    await shot(p, 'activity');
});
