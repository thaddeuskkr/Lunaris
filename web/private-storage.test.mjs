import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('private-storage', async ({ p, url, api, storage, other, volumes, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const tab = (name) => p.getByRole('tab', { name, exact: true });
    async function moveAndCheck(page) {
        const accepted = p.waitForResponse(
            (res) => res.status() === 202 && res.url().includes('/api/v1/admin/'),
        );
        await button('Move and save').click();
        const { job } = await (await accepted).json();
        await p.getByRole('heading', { name: 'Background jobs' }).waitFor();
        const row = p.locator('.server-jobs .line').filter({ hasText: '#' + job.slice(0, 8) });
        await row.getByText(/Completed · 1 drive moved · 7 B/).waitFor();
        assert.match(await row.innerText(), /Private storage move/);
        assert.equal(
            (await api('jobs')).some((j) => j.id === job),
            false,
        );
        const status = (await api('jobs?admin=1')).find((j) => j.id === job);
        assert.equal(status.verified, 14);
        assert.equal(status.size, 7);
        assert(!JSON.stringify(status).includes('note.txt'));
        if (page === 'volumes') {
            await p.reload();
            await row.waitFor();
        }
        await shot(p, 'jobs-' + page);
        await p.goBack();
        await p.waitForURL(url + '/admin/' + page);
    }
    const base = await realpath(storage);
    const next = await realpath(other);
    const home = volumes.find((v) => v.Personal).ID;
    const doc = (root) => join(root, '.lunaris-homes', home, 'note.txt');
    await writeFile(doc(base), 'private');
    await p.goto(url + '/admin/volumes');
    const location = p.getByLabel('Default private storage location');
    assert.equal(await location.inputValue(), base);
    await location.fill(next);
    await button('Discard').click();
    assert.equal(await location.inputValue(), base);
    await location.fill(next);
    await shot(p, 'volumes');
    await button('Save').click();
    await p.getByText('1 private drive', { exact: true }).waitFor();
    await shot(p, 'move-default');
    await moveAndCheck('volumes');
    assert.equal((await api('admin')).personalBase, next);
    assert.equal(await readFile(doc(next), 'utf8'), 'private');
    await p.reload();
    assert.equal(await location.inputValue(), next);
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await shot(p, 'volumes-mobile');
    await p.goto(url + '/admin/users');
    const row = (name) => p.locator('.admin-list button').filter({ hasText: name });
    const userPath = p.getByLabel('Private storage location', { exact: true });
    await row('admin').click();
    assert.equal(await userPath.inputValue(), '');
    await userPath.fill(base);
    await button('Save').click();
    await moveAndCheck('users');
    await row('admin').click();
    assert.equal(await userPath.inputValue(), base);
    await shot(p, 'override');
    await button('Use default').click();
    await button('Save').click();
    const move = p.getByRole('dialog', { name: 'Move private files?' });
    await move.waitFor();
    await shot(p, 'move');
    await button('Cancel').click();
    assert.equal(await readFile(doc(base), 'utf8'), 'private');
    await button('Save').click();
    await moveAndCheck('users');
    await row('admin').waitFor();
    assert.equal(await readFile(doc(next), 'utf8'), 'private');
    assert.equal((await api('me')).volumes.find((v) => v.Personal).ID, home);
    await button('Add user').click();
    await p.getByLabel('Name', { exact: true }).fill('Ada');
    await p.getByLabel('Password', { exact: true }).fill('a test account password');
    await userPath.fill(base);
    await button('Create user').click();
    await row('Ada').click();
    assert.equal(await userPath.inputValue(), base);
    await button('Use default').click();
    await button('Save').click();
    await row('Ada').waitFor();
    assert.equal((await api('admin')).users.find((u) => u.name === 'Ada').personalBase, '');
    await p.goto(url + '/admin/server');
    await tab('General').press('ArrowRight');
    await p.getByLabel('Cache limit (MB)', { exact: true }).fill('128');
    await tab('Thumbnails').press('ArrowRight');
    const raw = p.getByLabel('Timeout (seconds)', { exact: true });
    await raw.fill('900');
    await tab('RAW previews').press('End');
    await button('Save').click();
    await p.locator('.raw-limits input:focus').waitFor();
    assert.equal(await tab('RAW previews').getAttribute('aria-selected'), 'true');
    await raw.fill('25');
    await tab('RAW previews').press('Home');
    await p.getByLabel('Session lifetime in hours').fill('45');
    await shot(p, 'tabs');
    await button('Save').click();
    await button('Save').waitFor({ state: 'hidden' });
    const { settings } = await api('admin/settings');
    assert.equal(settings.ThumbnailCacheMB, 128);
    assert.equal(settings.SessionHours, 45);
    assert.equal(settings.RAWPreviews.TimeoutSeconds, 25);
});
