import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('shared-browser', async ({ p, api, url, storage, vid, makePage, shot }) => {
    const mobile = { width: 375, height: 710 };
    const password = 'temporary reader password';
    const { id } = await api('admin/user', { name: 'reader', password });
    for (const folder of ['Proofs', 'Submissions', 'Proofs/Empty']) await mkdir(join(storage, folder));
    await writeFile(join(storage, 'Submissions', 'secret.txt'), 'original');
    await writeFile(join(storage, 'Notes.md'), '# Edit me');
    const jpeg = await p.evaluate(
        () => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1],
    );
    await writeFile(join(storage, 'Proofs', 'Blue hour.jpg'), Buffer.from(jpeg, 'base64'));
    const { items } = await api('files?volume=' + vid);
    const proof = items.find((it) => it.Name === 'Proofs');
    const review = await api('shares', { id: proof.ID, permissions: 17, password });
    for (const it of items.filter((it) => it.Name !== 'Submissions'))
        await api('direct-shares', {
            ids: [it.ID],
            recipients: [id],
            rights: { [id]: it.Name === 'Proofs' ? 1 : 3 },
        });
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    const menu = (page, name) => page.getByRole('menuitem', { name, exact: true });
    await p.goto(url + '/drive/' + vid);
    await button(p, 'Actions for Submissions').click();
    await menu(p, 'Share').click();
    const dialog = p.getByRole('dialog');
    await dialog.getByRole('combobox').fill('reader');
    await dialog.getByRole('option', { name: /reader/ }).click();
    await dialog.getByRole('button', { name: /Permissions for reader/ }).click();
    const permission = (name) => dialog.getByRole('checkbox', { name, exact: true });
    await permission('Upload').check();
    assert(!(await permission('Edit').isChecked()));
    await permission('View').uncheck();
    assert(await permission('Edit').isDisabled());
    assert(await permission('Upload').isChecked());
    assert.equal(await dialog.locator('.share-help').count(), 0);
    for (const [name, size] of [
        ['permission', p.viewportSize()],
        ['permission-phone', mobile],
    ]) {
        await p.setViewportSize(size);
        await shot(p, name);
        const bounds = await dialog.boundingBox();
        for (const label of ['Cancel', 'Share']) {
            const action = await button(dialog, label).boundingBox();
            assert(
                action.y >= bounds.y && action.y + action.height <= bounds.y + bounds.height,
                'clipped ' + label,
            );
        }
    }
    await p.setViewportSize({ width: 1320, height: 840 });
    await button(dialog, 'Share').click();
    await button(dialog, 'Remove access for reader').waitFor();
    const grants = await api('direct-shares?sent=1');
    const grant = (name) => grants.find((r) => r.name === name);
    assert.equal(grant('Submissions').rights, 32);
    const reader = await makePage();
    assert(
        (
            await reader.request.post(url + '/api/v1/login', {
                headers: { 'X-Lunaris': '1' },
                data: { name: 'reader', password },
            })
        ).ok(),
    );
    const browser = reader.locator('.shared-browser');
    const viewer = browser.locator('.viewer');
    const open = async (name) => {
        await reader.goto(url + '/shared');
        await reader.locator('.received-item').filter({ hasText: name }).click();
    };
    await open('Proofs');
    await button(browser, 'Empty').click();
    await browser.locator('.listing').getByText('This folder is empty.').waitFor();
    await button(browser, 'Up a folder').click();
    await browser.getByLabel('Select loaded items').check();
    const zip = reader.waitForEvent('download');
    await button(browser.getByRole('group', { name: 'Selection actions' }), 'Download ZIP').click();
    const archive = await zip;
    assert(archive.suggestedFilename().endsWith('.zip'));
    assert.equal(await archive.failure(), null);
    await button(browser, 'Clear selection').click();
    const search = reader.locator('header input[name=search]');
    await search.fill('Blue hour');
    await browser.getByRole('heading', { name: 'Search results' }).waitFor();
    await button(browser, 'Empty').waitFor({ state: 'hidden' });
    await search.fill('');
    await button(browser, 'Empty').waitFor();
    await button(browser, 'Blue hour.jpg').click();
    await button(viewer, 'Pick').click();
    const picked = viewer.locator('[aria-label=Pick][aria-pressed=true]');
    await picked.waitFor();
    await button(viewer, 'Tags').click();
    const field = viewer.getByPlaceholder('Add tags');
    await field.fill('My print');
    await field.press('Enter');
    await button(viewer, 'Remove tag My print').waitFor();
    await reader.reload();
    await picked.waitFor();
    assert.equal(await button(viewer, 'Actions for Blue hour.jpg').count(), 0);
    const senderPhoto = async () =>
        (await api('files?volume=' + vid + '&path=Proofs')).items.find((it) => it.Photo).Photo;
    assert(!(await senderPhoto()).Flag);
    await reader.goto(review.url);
    await reader.getByLabel('Link password').fill(password);
    await button(reader, 'Unlock').click();
    await button(browser, 'Blue hour.jpg').click();
    await button(viewer, 'Pick').waitFor();
    assert.equal(await picked.count(), 0);
    assert.equal(await button(viewer, 'Download').count(), 0);
    await reader.keyboard.press('x');
    await viewer.locator('[aria-label=Reject][aria-pressed=true]').waitFor();
    assert.equal((await senderPhoto()).Flag, 'reject');
    await shot(reader, 'public-review');
    await button(viewer, 'Back to files').click();
    await button(browser, 'Select all').click();
    await button(browser.getByRole('dialog', { name: 'Select all' }), 'Rejected').click();
    const bar = browser.getByRole('group', { name: 'Selection actions' });
    await bar.getByText('1 selected', { exact: true }).waitFor();
    assert.equal(await button(bar, 'Download').count(), 0);
    const guest = await makePage();
    await guest.goto(review.url);
    await guest.getByLabel('Link password').fill(password);
    await button(guest, 'Unlock').click();
    await guest.locator('.guest-page').waitFor();

    await reader.setViewportSize(mobile);
    await reader.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await open('Notes.md');
    await button(viewer, 'Edit').waitFor();
    await button(viewer, 'Actions for Notes.md').click();
    await menu(reader, 'Replace file').click();
    const replace = reader.getByRole('dialog');
    await replace
        .locator('input[type=file]')
        .setInputFiles({ name: 'New.md', mimeType: 'text/markdown', buffer: Buffer.from('# Replacement') });
    await button(replace, 'Replace file').click();
    await viewer.getByRole('heading', { name: 'Replacement' }).waitFor();
    assert.equal(await readFile(join(storage, 'Notes.md'), 'utf8'), '# Replacement');
    await button(viewer, 'Back to files').click();
    await button(browser, 'Notes.md').waitFor();
    assert.equal(await browser.locator('.entry').count(), 1);
    assert.equal(await button(browser, 'Upload').count(), 0);
    await open('Submissions');
    await browser.getByRole('heading', { name: 'Upload only' }).waitFor();
    assert.equal(await browser.locator('.entry,.listing').count(), 0);
    assert.equal(await button(browser, 'Select all').count(), 0);
    assert(!(await browser.innerText()).includes('secret.txt'));
    const denied = await reader.request.get(
        url + '/api/v1/direct-shares/' + grant('Submissions').id + '/browser/list',
    );
    assert.equal(denied.status(), 403);
    const chooser = reader.waitForEvent('filechooser');
    await button(browser, 'Upload').click();
    await (
        await chooser
    ).setFiles({ name: 'secret.txt', mimeType: 'text/plain', buffer: Buffer.from('new') });
    await browser.getByText('File uploaded').waitFor();
    assert.equal(await readFile(join(storage, 'Submissions', 'secret.txt'), 'utf8'), 'original');
    assert.equal(await readFile(join(storage, 'Submissions', 'secret (1).txt'), 'utf8'), 'new');
    assert(!(await browser.innerText()).includes('secret (1)'));
    await shot(reader, 'upload-only');
    await button(browser, 'New').click();
    await menu(reader, 'New folder').click();
    await reader.getByLabel('Folder name').fill('Print');
    await button(reader.getByRole('dialog'), 'Create folder').click();
    await browser.getByText('Folder created').waitFor();
});
