import { exercise } from './testserver.mjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile, readFile } from 'node:fs/promises';
await exercise('upload-review', async ({ p, api, storage, vid, url }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const files = ['A.txt', 'B.txt'].map((name) => ({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from('new text'),
    }));
    for (const f of files) await writeFile(join(storage, f.name), 'old');
    const prefs = (await api('me')).preferences.transfers;
    await api('preferences/transfers', { ...prefs, policy: 'ask' }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    await p.locator('.body > input[type=file]').first().setInputFiles(files);
    await button('Replace').click();
    await button('Next').click();
    await button('Skip').click();
    await button('Confirm replacement').click();
    await p.getByText('Uploaded', { exact: true }).waitFor();
    assert.equal(await readFile(join(storage, 'A.txt'), 'utf8'), 'new text');
    assert.equal(await readFile(join(storage, 'B.txt'), 'utf8'), 'old');
});

await exercise('upload-sharing', async ({ p, api, storage, volumes, url }) => {
    const home = volumes.find((v) => v.Personal).ID;
    const folder = join(storage, '.lunaris-homes', home, 'Album');
    await mkdir(folder);
    const { folderID } = await api('files?volume=' + home + '&path=Album');
    const { id } = await api('admin/user', { name: 'reader', password: 'reader-secret' });
    const files = ['A.NEF', 'B.NEF', 'C.JPG', 'D.JPG'].map((name) => ({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(name),
    }));
    await p.goto(url + '/drive/' + home);
    await p.locator('.listing').getByRole('button', { name: 'Album', exact: true }).click();
    await p.getByText('Album', { exact: true }).first().waitFor();
    const finish = Promise.withResolvers();
    await p.route('**/uploads/*/finish', async (route) => {
        await finish.promise;
        await route.continue();
    });
    try {
        await p.locator('.body > input[type=file]').first().setInputFiles(files);
        await p.getByRole('link', { name: 'Transfers', exact: true }).first().click();
        await p
            .getByText(/Verifying ·/)
            .nth(1)
            .waitFor();
        await p
            .getByText(/Queued ·/)
            .nth(1)
            .waitFor();
        await api('direct-shares', { ids: [folderID], recipients: [id] });
    } finally {
        finish.resolve();
    }
    await p.getByText('4 uploads completed').waitFor();
    assert.deepEqual(
        (await readdir(folder)).sort(),
        files.map((f) => f.name),
    );
    for (const file of files) assert.deepEqual(await readFile(join(folder, file.name)), file.buffer);
});
