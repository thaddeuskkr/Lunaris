import { exercise } from './testserver.mjs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

await exercise('bulk-restore', async ({ p, url, vid, storage, api, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    await mkdir(join(storage, 'Research'));
    const files = ['Research/Notes.txt', 'Research/Plan.md'];
    for (const name of files) await writeFile(join(storage, name), 'content');
    await api('rules?volume=' + vid, { Retention: 14 }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Select Research', { exact: true }).check();
    await p.locator('.floating.selection').getByRole('button', { name: 'Details', exact: true }).click();
    await p.getByText('14 B · 2 files', { exact: true }).waitFor();
    await writeFile(join(storage, files[0]), 'changed bytes');
    await button('Recalculate size').click();
    await p.getByText('20 B · 2 files', { exact: true }).waitFor();
    await shot(p, 'size');
    await api('files', { volume: vid, op: 'delete', paths: files });
    await p.setViewportSize({ width: 375, height: 812 });
    await p.goto(url + '/history?volume=' + vid);
    await button('Select all').click();
    await shot(p, 'mobile');
    await button('Restore selected (2)').click();
    await p.getByText('Restored 2 of 2 items.').waitFor();
    assert.equal(String(await readFile(join(storage, files[0]))), 'changed bytes');
    assert.equal(String(await readFile(join(storage, files[1]))), 'content');
});
