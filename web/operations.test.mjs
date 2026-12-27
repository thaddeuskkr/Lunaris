import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('operations', async ({ p, storage, vid, url, api, shot }) => {
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const dialog = p.getByRole('dialog');
    const file = (name) => btn(name, p.locator('.listing'));
    await mkdir(join(storage, 'Output'));
    for (const f of ['File A.txt', 'File B.txt']) {
        await writeFile(join(storage, f), 'New contents');
        await writeFile(join(storage, 'Output', f), 'Old');
    }
    const rules = 'rules?volume=' + vid;
    await api(rules, { ...(await api(rules)), Retention: 7 }, 'PUT');
    const dest = (await api('files?volume=' + vid)).items.find((i) => i.Name === 'Output');
    await api('shares', { id: dest.ID, permissions: 3 });
    await p.goto(url + '/drive/' + vid);
    for (const f of ['File A.txt', 'File B.txt']) await p.getByLabel('Select ' + f, { exact: true }).check();
    await p.keyboard.press('Control+c');
    await file('Output').click();
    await btn('Paste here').click();
    await dialog.getByText(/public folder link/).waitFor();
    await dialog.getByLabel('Apply to all conflicts').check();
    await btn('Replace').click();
    await dialog.getByText('Replace 2', { exact: true }).waitFor();
    await shot(p, 'replace');
    await p.setViewportSize({ width: 360, height: 780 });
    await btn('Next').click();
    await shot(p, 'phone');
    await btn('Confirm replacement').click();
    await p.locator('.toast').getByText('Copied').waitFor();
    for (const f of ['File A.txt', 'File B.txt'])
        assert.equal(await readFile(join(storage, 'Output', f), 'utf8'), 'New contents');
    await btn('Up a folder').click();
    await btn('Actions for File A.txt').click();
    await menu('Rename').click();
    const field = p.getByRole('form', { name: 'Rename' }).locator('input');
    await field.fill('Renamed.txt');
    await field.press('Enter');
    await file('Renamed.txt').waitFor();
    await p.goto(url + '/transfers');
    await p.getByRole('heading', { name: 'Transfers', exact: true }).waitFor();
    await p.waitForLoadState('networkidle');
    await p.goBack();
    await btn('Recent actions').click();
    await p.getByText(/left to undo/).waitFor();
    await shot(p, 'recent-actions');
    await btn('Undo Renamed · File A.txt').click();
    await file('File A.txt').waitFor();
    await btn('Actions for File A.txt').click();
    await menu('Delete').click();
    await dialog.getByRole('button', { name: /Move to Trash|Delete/ }).click();
    await btn('Undo').click();
    await file('File A.txt').waitFor();
    assert.equal(await readFile(join(storage, 'File A.txt'), 'utf8'), 'New contents');
});

await exercise('partial-skip', async ({ p, url, storage, api, vid, shot }) => {
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    const dest = join(storage, 'Output');
    await mkdir(dest);
    for (const n of ['A', 'B', 'C', 'D'])
        await writeFile(join(storage, n + '.txt'), n === 'B' ? 'Exceeds test limit' : n);
    for (const n of ['A', 'C']) await writeFile(join(dest, n + '.txt'), 'original');
    const rules = 'rules?volume=' + vid;
    await api(rules, { ...(await api(rules)), MaxSize: 10 }, 'PUT');
    await p.goto(url + '/drive/' + vid);
    for (const n of ['A', 'B', 'C', 'D']) await p.getByLabel('Select ' + n + '.txt', { exact: true }).check();
    await p.keyboard.press('Control+c');
    await btn('Output', p.locator('.listing')).click();
    await btn('Paste here').click();
    await p.getByLabel('Apply to all conflicts').check();
    await btn('Skip').click();
    await btn('Apply choices').click();
    const result = p.locator('.batch-result');
    await result.getByText(/0 of 4 completed · 2 skipped · 1 failed · 1 not attempted/).waitFor();
    await result.locator('summary').click();
    await result.getByText('Skipped · C.txt').waitFor();
    await shot(p, 'outcome');
    await api(rules, { ...(await api(rules)), MaxSize: 0 }, 'PUT');
    await btn('Retry remaining').click();
    await p.getByLabel('Select D.txt').waitFor();
    for (const n of ['A', 'C']) assert.equal(await readFile(join(dest, n + '.txt'), 'utf8'), 'original');
});
