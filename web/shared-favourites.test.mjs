import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('shared-favourites', async ({ api, url, vid, storage, makePage, shot }) => {
    const password = 'test reader password';
    const { id } = await api('admin/user', { name: 'reader', password });
    await mkdir(join(storage, 'Winter proofs', 'Print'), { recursive: true });
    await mkdir(join(storage, 'Submissions'));
    await writeFile(join(storage, 'Winter proofs', 'Print', 'Notes.txt'), 'Print notes');
    await writeFile(join(storage, 'Production notes.md'), '# Review');
    const { items } = await api('files?volume=' + vid);
    for (const item of items)
        await api('direct-shares', {
            ids: [item.ID],
            recipients: [id],
            rights: { [id]: item.Name === 'Submissions' ? 32 : 1 },
        });
    const link = await api('shares', {
        id: items.find((it) => it.Name === 'Winter proofs').ID,
        permissions: 17,
        password,
    });
    const p = await makePage({ viewport: { width: 375, height: 710 }, colorScheme: 'dark' });
    assert(
        (
            await p.request.post(url + '/api/v1/login', {
                headers: { 'X-Lunaris': '1' },
                data: { name: 'reader', password },
            })
        ).ok(),
    );
    const button = (name) => p.getByRole('button', { name, exact: true });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const star = async (name) => {
        await button('Actions for ' + name).click();
        await menu('Add to favourites').click();
        await p.getByText('Added to favourites', { exact: true }).waitFor();
    };
    const inbox = (name) => p.locator('.received-item').filter({ hasText: name });
    await p.goto(url + '/shared');
    await button('Add to favourites · Winter proofs').click();
    await button('Remove from favourites · Winter proofs').waitFor();
    assert.equal(await button('Add to favourites · Submissions').count(), 0);
    assert(
        await inbox('Production notes.md')
            .locator('small')
            .evaluate(
                (el) =>
                    el.children[0].offsetTop === el.children[1].offsetTop && el.scrollWidth <= el.clientWidth,
            ),
    );
    await shot(p, 'inbox');
    await inbox('Production notes.md').click();
    await button('Add to favourites').click();
    await button('Remove from favourites').waitFor();
    await shot(p, 'preview');
    await button('Back to files').click();
    await p.getByRole('link', { name: 'Back to Shared with me' }).click();
    await inbox('Winter proofs').click();
    await star('Print');
    await button('Print').click();
    await button('Notes.txt').click();
    await button('Add to favourites').click();
    await button('Remove from favourites').waitFor();
    await p.goto(url + '/favourites');
    const fav = p.locator('.favourites');
    const saved = (name) => fav.getByRole('button', { name, exact: true });
    const notes = 'Shared with me/Winter proofs / Print/Notes.txt';
    await saved(notes).waitFor();
    assert.equal(await fav.locator('.entry').count(), 4);
    await shot(p, 'mobile');
    await saved('Grid view').click();
    await fav.locator('.grid-view').waitFor();
    await shot(p, 'grid');
    await saved('Show in folder · ' + notes).click();
    await button('Notes.txt').waitFor();
    assert.equal(await p.locator('.viewer').count(), 0);
    await p.locator('.entry.chosen .filename:focus').waitFor();
    assert(await p.getByLabel('Select Notes.txt', { exact: true }).isChecked());
    await p.goBack();
    await saved('List view').click();
    await saved('Show in folder · Shared with me / Winter proofs').click();
    await p.locator('.received-item:focus').filter({ hasText: 'Winter proofs' }).waitFor();
    await p.goBack();
    await saved(notes).click();
    await p.getByText('Print notes', { exact: true }).waitFor();
    await button('Remove from favourites').waitFor();
    await p.goBack();
    await saved('Shared with me / Production notes.md').click();
    await p.getByRole('heading', { name: 'Review', exact: true }).waitFor();
    await button('Back to files').click();
    await p.getByRole('link', { name: 'Back to favourites' }).click();
    await saved('Shared with me/Winter proofs / Print').click();
    await button('Notes.txt').waitFor();
    await p.goBack();
    await saved('Remove from favourites · ' + notes).click();
    await saved(notes).waitFor({ state: 'hidden' });
    await p.reload();
    await saved('Shared with me / Winter proofs').click();
    await button('Actions for Winter proofs').click();
    await menu('Remove from favourites').waitFor();
    await p.keyboard.press('Escape');
    const unlock = async () => {
        await p.getByLabel('Link password').fill(password);
        await button('Unlock').click();
    };
    await p.goto(link.url);
    await unlock();
    await button('Print').click();
    await button('Notes.txt').click();
    await button('Add to favourites').click();
    await button('Remove from favourites').waitFor();
    assert.deepEqual(await api('favourites'), []);
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url + '/favourites');
    await saved('Public link / Notes.txt').waitFor();
    await shot(p, 'desktop');
    await saved('Public link / Notes.txt').click();
    await unlock();
    await p.getByText('Print notes', { exact: true }).waitFor();
    assert.equal(await button('Download').count(), 0);
    await button('Remove from favourites').click();
    await fav.getByText('3 items', { exact: true }).waitFor();
});
