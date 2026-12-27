import { exercise } from './testserver.mjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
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
