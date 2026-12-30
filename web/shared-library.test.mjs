import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('shared-library', async ({ api, url, vid, storage, makePage, shot }) => {
    const password = 'temporary reader password';
    const { id } = await api('admin/user', { name: 'reader', password });
    for (const folder of ['Winter proofs', 'Winter proofs/Print', 'Submissions'])
        await mkdir(join(storage, folder));
    await writeFile(join(storage, 'Production notes.md'), '# Production notes');
    await writeFile(join(storage, 'Winter proofs', 'Print', 'Notes.txt'), 'Final prints');
    await writeFile(join(storage, 'Winter proofs', 'Overview.txt'), 'Proofing notes');
    const { items } = await api('files?volume=' + vid);
    for (const item of items)
        await api('direct-shares', {
            ids: [item.ID],
            recipients: [id],
            rights: { [id]: item.Name === 'Submissions' ? 32 : 1 },
        });
    const review = await api('shares', {
        id: items.find((it) => it.Name === 'Winter proofs').ID,
        permissions: 17,
        password,
    });
    const p = await makePage({ viewport: { width: 375, height: 710 }, hasTouch: true, colorScheme: 'dark' });
    const button = (name) => p.getByRole('button', { name, exact: true });
    const link = (name) => p.getByRole('link', { name, exact: true });
    const dialog = p.getByRole('dialog');
    const saved = p.locator('.favourites');
    const inbox = (name) => p.locator('.received-item').filter({ hasText: name });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const create = async (name) => {
        await dialog.getByLabel('Name', { exact: true }).fill(name);
        await button('Create').click();
        await dialog.waitFor({ state: 'hidden' });
    };
    const add = async () => {
        await dialog.getByRole('combobox').selectOption({ label: 'Shortlist' });
        await dialog.getByRole('button', { name: 'Add', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
    };
    const home = 'Shared with me / Winter proofs';
    const sub = 'Shared with me/Winter proofs / Print';
    const notes = sub + '/Notes.txt';
    const production = 'Shared with me / Production notes.md';
    const login = await p.request.post(url + '/api/v1/login', {
        headers: { 'X-Lunaris': '1' },
        data: { name: 'reader', password },
    });
    assert(login.ok());
    await p.goto(url + '/shared');
    await inbox('Submissions').click();
    await link('Back to Shared with me').waitFor();
    assert.equal(await button('Add to collection').count(), 0);
    await link('Back to Shared with me').click();
    await inbox('Production notes.md').click();
    await p.getByRole('heading', { name: 'Production notes', exact: true }).first().waitFor();
    await shot(p, 'preview');
    await button('Add to collection').tap();
    await create('Shortlist');
    await button('Back to files').click();
    await link('Back to Shared with me').click();
    await inbox('Winter proofs').click();
    await button('Actions for Winter proofs').click();
    await menu('Add to collection').click();
    await add();
    for (const name of ['Print', 'Overview.txt'])
        await p.getByLabel('Select ' + name, { exact: true }).check();
    await p.getByRole('group', { name: 'Selection actions' }).waitFor();
    await shot(p, 'selection');
    await button('Add to collection').tap();
    await dialog.getByText(/2 items/).waitFor();
    await shot(p, 'dialog');
    await add();
    await button('Clear selection').click();
    await button('Print').click();
    await button('Notes.txt').click();
    await p.getByText('Final prints', { exact: true }).waitFor();
    await button('Add to collection').tap();
    await add();
    await button('Toggle sidebar').click();
    await link('Recent').click();
    await button(notes).waitFor();
    assert.deepEqual(
        await saved.locator('.filename').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))),
        [notes, sub, home, production],
    );
    await shot(p, 'recent');
    await button(production).click();
    await button('Back to files').click();
    await link('Back to Recent').click();
    await button('Remove from recent · ' + production).click();
    await button(production).waitFor({ state: 'hidden' });
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.emulateMedia({ colorScheme: 'light' });
    await link('Shortlist').click();
    await button(production).waitFor();
    assert.equal(await saved.locator('.entry').count(), 5);
    await shot(p, 'collection');
    await button(home).click();
    await link('Back to Shortlist').click();
    await button('Show in folder · ' + notes).click();
    await p.locator('.entry.chosen .filename:focus').waitFor();
    await link('Shortlist').click();
    await button('Remove from collection · ' + sub).click();
    await button(sub).waitFor({ state: 'hidden' });
    await link('Recent').click();
    await button(sub).waitFor();
    await button('Clear recent items').click();
    await dialog.getByRole('button', { name: 'Clear recent items' }).click();
    await p.getByRole('heading', { name: 'No recent items' }).waitFor();
    await p.reload();
    await p.getByRole('heading', { name: 'No recent items' }).waitFor();
    await link('Shortlist').click();
    await button(notes).waitFor();
    await p.goto(review.url);
    const unlock = async () => {
        await p.getByLabel('Link password').fill(password);
        await button('Unlock').click();
    };
    await unlock();
    await button('Actions for Overview.txt').click();
    await menu('Add to collection').click();
    await add();
    await button('Overview.txt').click();
    await p.getByText('Proofing notes', { exact: true }).waitFor();
    await link('Recent').click();
    await button('Public link / Overview.txt').click();
    await unlock();
    await p.getByText('Proofing notes', { exact: true }).waitFor();
    assert.equal(await button('Download').count(), 0);
    await link('Shortlist').click();
    await button('Public link / Overview.txt').click();
    await unlock();
    await p.getByText('Proofing notes', { exact: true }).waitFor();
    assert.deepEqual(await api('recent'), []);
    assert.deepEqual(await api('collections'), []);
});
