import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('browsing', async ({ p, api, storage, other, url, vid, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    // The folder description can have the same button name as its source file.
    const readme = p.locator('.listing').getByRole('button', { name: 'README.txt', exact: true });
    const field = (name) => p.getByLabel(name, { exact: true });
    const select = (name) => p.getByRole('combobox', { name, exact: true });
    const bar = p.locator('.save-bar:not([inert])');
    const save = async (name = 'Save') => {
        await bar.getByRole('button', { name, exact: true }).press('Enter');
        await bar.waitFor({ state: 'hidden' });
    };
    const sort = async (name) => {
        await button('View and sort').click();
        await p.getByRole('menuitem', { name, exact: true }).click();
    };
    const order = async (expected) => {
        await button('View and sort').waitFor();
        assert.equal(await button('View and sort').getAttribute('aria-description'), 'Sorted by ' + expected);
    };
    const listed = async (names) => {
        await p.locator('.listing').getByRole('button', { name: names[0], exact: true }).waitFor();
        assert.deepEqual(
            await p
                .locator('.listing .entry .filename')
                .evaluateAll((items) => items.map((el) => el.getAttribute('aria-label'))),
            names,
        );
    };
    const sortAndReload = async (choice, names) => {
        // Wait for the new rows' link checks before unloading the page in WebKit.
        const status = p.waitForResponse(
            (r) =>
                r.url().endsWith('/shares/status') &&
                r.request().postDataJSON().paths.join('|') === ['', ...names].join('|'),
        );
        await sort(choice);
        await (await status).finished();
        await listed(names);
        await p.reload();
        await listed(names);
    };
    await mkdir(join(storage, 'Album'));
    for (const name of ['A.jpg', 'A.NEF', 'B.jpg', 'README.txt', 'Album/Inside.jpg'])
        await writeFile(join(storage, name), 'file');
    await writeFile(join(other, 'Second.jpg'), 'image');
    await writeFile(join(other, 'Second.NEF'), 'raw');
    const current = await api('me');
    const drive = url + '/drive/' + vid;
    await p.goto(url + '/admin/server');
    await p.getByRole('tab', { name: 'Browsing' }).click();
    const by = select('Default sort');
    const direction = select('Sort direction');
    const raw = field('Hide paired RAWs');
    const ext = field('File extensions');
    assert.equal(await by.inputValue(), 'name');
    assert.equal(await direction.inputValue(), 'asc');
    assert.equal(await raw.isChecked(), false);
    await by.selectOption('captured');
    await direction.selectOption('desc');
    await raw.check();
    await select('Photo flag').selectOption('unflagged');
    await ext.fill('jpg, NEF');
    await bar.getByText('5 unsaved changes').waitFor();
    await shot(p, 'server');
    await save();
    assert.equal((await api('me')).browsing.Sort, 'captured');
    await p.goto(drive);
    await order('capture date, descending');
    await listed(['Album', 'B.jpg', 'A.jpg']);
    await shot(p, 'folder');
    await p.locator('.listing').getByRole('button', { name: 'Album', exact: true }).click();
    await listed(['Inside.jpg']);
    await field('Projects').click();
    await listed(['Album', 'B.jpg', 'A.jpg']);
    await field('Search files').fill('readme');
    await readme.waitFor();
    await button('Actions for README.txt').click();
    await p.getByRole('menuitem', { name: 'Show in folder' }).click();
    await p.locator('.entry.chosen .filename:focus').waitFor();
    await listed(['Album', 'README.txt', 'B.jpg', 'A.jpg']);
    await p.goBack();
    await field('Search files').waitFor();
    assert.equal(await field('Search files').inputValue(), 'readme');
    await field('Search files').press('Escape');
    await listed(['Album', 'B.jpg', 'A.jpg']);
    await button('Clear folder filters').click();
    await readme.waitFor();
    await sort('Show paired RAWs');
    await button('A.NEF').waitFor();
    await sortAndReload('Name', ['Album', 'A.jpg', 'A.NEF', 'B.jpg', 'README.txt']);
    await order('name, ascending');
    await field('Second').click();
    await listed(['Second.jpg']);
    await order('capture date, descending');
    await field('Projects').click();
    await button('A.NEF').waitFor();
    await sort('Reset folder view');
    await button('Clear folder filters').waitFor();
    await order('capture date, descending');
    await listed(['Album', 'B.jpg', 'A.jpg']);
    await p.setViewportSize({ width: 375, height: 790 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await shot(p, 'mobile');
    assert(
        await button('A.jpg')
            .locator('.file-label')
            .evaluate((el) =>
                Array.from(el.children).every((part) => part.scrollWidth <= part.clientWidth + 1),
            ),
        'Short paired filenames should fit on mobile',
    );
    await p.goto(url + '/admin/volumes');
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    await p.locator('summary').filter({ hasText: 'Drive rules' }).click();
    assert.equal(await by.inputValue(), '');
    assert.match(await by.locator('option:checked').textContent(), /Capture date/);
    await by.selectOption('size');
    await select('Paired RAWs').selectOption('false');
    await p.getByText('Folder filters', { exact: true }).click();
    await select('Photo flag').selectOption('');
    await ext.fill('txt');
    await ext.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(p, 'drive');
    await save('Save details');
    assert.deepEqual((await api('rules?volume=' + vid)).Browsing, {
        Sort: 'size',
        HideRaw: false,
        Flag: '',
        Extensions: 'txt',
    });
    await p.goto(drive);
    await listed(['Album', 'README.txt']);
    await order('size, descending');
    await p.locator('.listing').getByRole('button', { name: 'Album', exact: true }).click();
    await p.getByText('No matches', { exact: true }).waitFor();
    await button('Show all files').click();
    await button('Inside.jpg').waitFor();
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.evaluate((uid) => localStorage.setItem('hideRaw:' + uid, '0'), current.user.ID);
    await p.goto(url + '/drive/' + current.volumes.find((v) => v.Name === 'Second').ID);
    await button('Second.NEF').waitFor();
    await sortAndReload('Reset folder view', ['Second.jpg']);
    await p.goto(url + '/admin/server');
    await p.getByRole('tab', { name: 'Browsing' }).click();
    await field('Tag contains').fill('Landscapes');
    const latest = (await api('admin/settings')).settings;
    latest.Browsing.Colour = 'red';
    await api('admin/settings', latest, 'PUT');
    await bar.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText(/Review your merged draft/).waitFor();
    assert.equal(await select('Colour label').inputValue(), 'red');
    assert.equal(await field('Tag contains').inputValue(), 'Landscapes');
    await save();
    const reader = { name: 'reader', password: 'a temporary test password' };
    const { id: principal } = await api('admin/user', reader);
    await api('admin/grant', { id: vid, principal, rights: 3 });
    await api('login', reader);
    await p.goto(drive);
    // The drive overrode extensions and flag only. Its new tag and colour
    // defaults must follow the instance until the viewer clears those fields.
    await listed(['Album']);
    await p
        .locator('.applied-filters')
        .getByText(/Landscapes/)
        .waitFor();
    await order('size, descending');
    await p.goto(url + '/settings/browsing');
    await select('Default sort').selectOption('name');
    await select('Colour label').selectOption('');
    await button('Any tag').click();
    await save();
    assert.deepEqual((await api('me')).preferences.browsing, { Sort: 'name', Tag: '', Colour: '' });
    await p.goto(drive);
    await listed(['Album', 'README.txt']);
    await order('name, descending');
});
