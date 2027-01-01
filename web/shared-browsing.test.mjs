import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('shared-browsing', async ({ api, storage, url, vid, shot, makePage }) => {
    const reader = { name: 'reader', password: 'a temporary test password' };
    const { id } = await api('admin/user', reader);
    const signIn = async (options) => {
        const page = await makePage(options);
        assert(
            (
                await page.request.post(url + '/api/v1/login', {
                    headers: { 'X-Lunaris': '1' },
                    data: reader,
                })
            ).ok(),
        );
        return page;
    };
    const p = await signIn();
    const profile = async () => (await p.request.get(url + '/api/v1/me')).json();
    const home = (await profile()).volumes.find((v) => v.Personal).ID;
    const folder = join(storage, 'Proofs');
    await mkdir(join(folder, 'Nested'), { recursive: true });
    const notes = '# Shared album\n\n' + 'An album description.\n\n'.repeat(15);
    const files = ['Frame.jpg', 'Frame.NEF', 'Lone.NEF', '.hidden.jpg', 'Notes.txt', 'README.md'];
    for (const dir of [folder, join(folder, 'Nested'), join(storage, '.lunaris-homes', home)])
        for (const file of files) await writeFile(join(dir, file), file === 'README.md' ? notes : 'one');
    const settings = (await api('admin/settings')).settings;
    settings.Browsing = {
        ...settings.Browsing,
        HideRaw: true,
        Sort: 'captured',
        Desc: true,
        Extensions: 'jpg,nef',
    };
    await api('admin/settings', settings, 'PUT');
    const proof = (await api('files?volume=' + vid)).items.find((it) => it.Name === 'Proofs');
    await api('direct-shares', { ids: [proof.ID], recipients: [id] });
    const [share] = await api('direct-shares?sent=1');
    const location = url + '/shared/' + share.id;
    const button = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    const entry = (name, page = p) => button(name, page.locator('.listing'));
    const menu = (name, page = p) => page.getByRole('menuitem', { name, exact: true });
    const sort = async (name, page = p) => {
        await button('View and sort', page).click();
        await menu(name, page).click();
    };
    const absent = async (name, page = p) => entry(name, page).waitFor({ state: 'hidden' });
    const desc = p.getByRole('region', { name: 'Folder description' });
    const order = async (expected, page = p) => {
        const control = button('View and sort', page);
        await control.waitFor();
        assert.equal(await control.getAttribute('aria-description'), 'Sorted by ' + expected);
    };
    await p.goto(location);
    await entry('Lone.NEF').waitFor();
    await order('capture date, descending');
    await p
        .locator('.shared-browser .labels')
        .getByRole('button', { name: /^captured$/i })
        .waitFor();
    await absent('Frame.NEF');
    await absent('Notes.txt');
    await button('Read full README', desc).click();
    await p.locator('.viewer .markdown-body').waitFor();
    await button('Back to files').click();
    await entry('Frame.jpg').click();
    await button('View RAW').click();
    await button('View JPEG').waitFor();
    await button('Back to files').click();
    await sort('Hide folder descriptions');
    await desc.waitFor({ state: 'hidden' });
    await sort('Hide hidden files');
    await absent('.hidden.jpg');
    await p.keyboard.press('Control+Shift+Period');
    await entry('.hidden.jpg').waitFor();
    await button('Clear folder filters').click();
    await entry('Notes.txt').waitFor();
    await sort('Show paired RAWs');
    await entry('Frame.NEF').waitFor();
    await sort('Name');
    await p.reload();
    await entry('Frame.NEF').waitFor();
    await order('name, ascending');
    await sort('Name');
    await order('name, descending');
    await sort('Name');
    await order('name, ascending');
    assert.equal(await desc.count(), 0);
    await sort('Show folder descriptions');
    await desc.waitFor();
    await entry('Nested').click();
    await entry('Lone.NEF').waitFor();
    await absent('Frame.NEF');
    await order('capture date, descending');
    await button('Up a folder').click();
    await entry('Frame.NEF').waitFor();
    await sort('Reset folder view');
    await absent('Frame.NEF');
    await order('capture date, descending');
    await shot(p, 'desktop');

    const rules = await api('rules?volume=' + vid);
    await api(
        'rules?volume=' + vid,
        {
            ...rules,
            HideHidden: true,
            Browsing: { ...settings.Browsing, Sort: 'size', HideRaw: false, Extensions: 'txt' },
        },
        'PUT',
    );
    await p.reload();
    await entry('Notes.txt').waitFor();
    await absent('Frame.jpg');
    await order('size, descending');
    await button('View and sort').click();
    await menu('Hide paired RAWs').waitFor();
    assert.equal(await p.getByRole('menuitem', { name: /^(Ascending|Descending)$/ }).count(), 0);
    assert.equal(await p.getByRole('menuitem', { name: /hidden files/ }).count(), 0);
    await p.keyboard.press('Escape');

    await p.goto(url + '/settings/account');
    await p.getByRole('link', { name: 'Browsing', exact: true }).click();
    await p.waitForURL(url + '/settings/browsing');
    const select = (name) => p.getByRole('combobox', { name, exact: true });
    const bar = p.locator('.save-bar:not([inert])');
    const commit = async (name = 'Save') => {
        await button(name, bar).click();
        await bar.waitFor({ state: 'hidden' });
    };
    await select('Default sort').selectOption('type');
    await commit('Discard');
    assert.equal(await select('Default sort').inputValue(), '');
    await select('Default sort').selectOption('name');
    await select('Sort direction').selectOption({ label: 'Ascending' });
    await select('Default view').selectOption({ label: 'Grid' });
    await select('Paired RAWs').selectOption({ label: 'Hide' });
    await select('Hidden files').selectOption({ label: 'Hide' });
    await select('Folder descriptions').selectOption({ label: 'Hide' });
    await p.getByLabel('File extensions', { exact: true }).fill('jpg, nef');
    await p.getByRole('checkbox', { name: 'Size', exact: true }).uncheck();
    await p.getByRole('slider', { name: 'Thumbnail size' }).press('ArrowRight');
    await commit();
    const prefs = (await profile()).preferences.browsing;
    assert.equal(prefs.Density, 101);
    assert.equal(prefs.Columns, 5);
    assert.equal(prefs.Extensions, 'jpg, nef');
    assert.deepEqual((await api('me')).preferences.browsing, {});
    await p.reload();
    await select('Default view').waitFor();
    assert.equal(await select('Default view').inputValue(), 'true');
    await shot(p, 'settings');
    await p.goto(url + '/drive/' + home);
    await entry('Frame.jpg').waitFor();
    await p.locator('.listing.grid-view').waitFor();
    await absent('Frame.NEF');
    await absent('.hidden.jpg');
    assert.equal(await desc.count(), 0);
    await order('name, ascending');

    const phone = await signIn({ viewport: { width: 375, height: 780 }, colorScheme: 'dark' });
    await phone.goto(location);
    await entry('Frame.jpg', phone).waitFor();
    await phone.locator('.shared-browser .listing.grid-view').waitFor();
    await absent('Frame.NEF', phone);
    await absent('Notes.txt', phone);
    await order('name, ascending', phone);
    await sort('Name', phone);
    await order('name, descending', phone);
    assert.equal(await phone.locator('.shared-browser .folder-readme').count(), 0);
    await sort('Show folder descriptions', phone);
    await phone.locator('.shared-browser .folder-readme').waitFor();
    await shot(phone, 'mobile');
    await phone.goto(url + '/settings/browsing');
    await button('Reset account defaults', phone).waitFor();
    await shot(phone, 'mobile-settings');
    await button('Reset account defaults', phone).click();
    await button('Save', phone.locator('.save-bar:not([inert])')).click();
    await phone.locator('.save-bar:not([inert])').waitFor({ state: 'hidden' });
    assert.deepEqual((await profile()).preferences.browsing, {});
});

await exercise('shared-selection', async ({ api, storage, url, vid, makePage, shot }) => {
    const reader = { name: 'reader', password: 'a temporary test password' };
    const { id } = await api('admin/user', reader);
    const p = await makePage();
    assert(
        (await p.request.post(url + '/api/v1/login', { headers: { 'X-Lunaris': '1' }, data: reader })).ok(),
    );
    const dir = join(storage, 'Album');
    await mkdir(join(dir, 'Nested'), { recursive: true });
    const paths = Array.from({ length: 205 }, (_, i) => 'Frame-' + String(i).padStart(3, '0') + '.jpg');
    const jpeg = Buffer.from(
        await p.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]),
        'base64',
    );
    for (const name of [...paths, 'Nested/Frame-extra.jpg', '.hidden.jpg', 'Frame-000.NEF', 'notes.txt'])
        await writeFile(join(dir, name), jpeg);
    const { folderID } = await api('files?volume=' + vid + '&path=Album');
    await api('direct-shares', { ids: [folderID], recipients: [id] });
    const [share] = await api('direct-shares?sent=1');
    const root = url + '/api/v1/direct-shares/' + share.id + '/browser/';
    const mark = async (paths, changes) => {
        const res = await p.request.put(root + 'markings', {
            headers: { 'X-Lunaris': '1' },
            data: { paths, ...changes },
        });
        assert(res.ok(), await res.text());
    };
    await mark(paths.slice(0, 202), { flag: 'pick', addTags: ['Print'] });
    await mark(paths.slice(202), { colour: 'blue' });
    const button = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    const panel = p.getByRole('dialog', { name: 'Select all' });
    const option = (name) => button(name, panel);
    const bar = p.getByRole('group', { name: 'Selection actions' });
    const count = (n) => bar.getByText(n + ' selected', { exact: true }).waitFor();
    const open = async () => {
        await button('Select all').click();
        await option('Picked').waitFor();
    };
    const view = async (name) => {
        await button('View and sort').click();
        await p.getByRole('menuitem', { name, exact: true }).click();
    };
    await p.goto(url + '/shared/' + share.id);
    await button('Nested').waitFor();
    await view('Hide hidden files');
    await view('Hide paired RAWs');
    await open();
    assert.equal(await option('All items').getAttribute('aria-description'), '207 items');
    assert.equal(await option('Picked').getAttribute('aria-description'), '202 photos');
    await shot(p, 'menu');
    await option('Print').click();
    await count(202);
    await bar.getByText(/3 outside this page/).waitFor();
    await button('Select all 207 items', bar).click();
    await count(207);
    await p.locator('.listing[data-loaded="200"] .entry.chosen').first().waitFor();
    assert.equal(await p.locator('.listing .entry:not(.chosen)').count(), 0);
    assert(await p.getByRole('checkbox', { name: 'Select loaded items' }).isChecked());
    await p.keyboard.press('Control+a');
    await count(7);
    await p.getByRole('checkbox', { name: 'Select loaded items' }).check();
    await count(207);
    await open();
    await option('Blue').click();
    await count(3);
    await bar.getByText(/3 outside this page/).waitFor();
    await button('Add to favourites', bar).click();
    await button('Remove from favourites', bar).waitFor();
    const marked = await (await p.request.get(root + 'list?photoSelect=colour&value=blue')).json();
    assert.deepEqual(
        marked.items.filter((it) => it.Favourite).map((it) => it.Path),
        paths.slice(202),
    );
    await p.setViewportSize({ width: 320, height: 665 });
    await shot(p, 'narrow-actions');
    assert(
        await bar
            .locator('.selection-main b')
            .evaluate((el) => el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),
        'Keep the shared selection count on one line',
    );
    await p.setViewportSize({ width: 1320, height: 840 });
    await button('Compare photos', bar).click();
    await p.locator('.compare-grid[data-count="3"]').waitFor();
    await button('Close comparison').click();
    await p.route(
        (u) =>
            u.pathname.endsWith('/browser/list') &&
            u.searchParams.get('photoSelect') === 'flag' &&
            !!u.searchParams.get('cursor'),
        (route) => route.fulfill({ status: 503, json: { error: 'Selection interrupted' } }),
        { times: 1 },
    );
    await open();
    await option('Picked').click();
    await panel.getByText(/Selection interrupted/).waitFor();
    await count(3);
    await p.keyboard.press('Escape');
    await view('Name');
    await p.locator('.entry.chosen').nth(2).waitFor();
    await count(3);
    await button('Clear selection').click();
    await p.locator('header input[name=search]').fill('extra');
    await button('Nested/Frame-extra.jpg').waitFor();
    await open();
    assert.equal(await option('All items').getAttribute('aria-description'), '1 item');
    await option('All items').click();
    await count(1);
    await p.locator('header input[name=search]').fill('');
    await button('Nested').waitFor();
    await bar.waitFor({ state: 'hidden' });
    await p.setViewportSize({ width: 375, height: 780 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await button('Grid view').click();
    await open();
    await shot(p, 'mobile-menu');
    await option('All items').click();
    await count(207);
    await shot(p, 'mobile-selection');
});

await exercise('private-defaults', async ({ p, api, storage, volumes, url, vid, makePage, shot }) => {
    const home = volumes.find((v) => v.Personal).ID;
    const reader = { name: 'viewer', password: 'a temporary test password' };
    const { id } = await api('admin/user', reader);
    const select = (page, name) => page.getByRole('combobox', { name, exact: true });
    const item = (page, name) => page.locator('.listing').getByRole('button', { name, exact: true });
    const save = async (page) => {
        const bar = page.locator('.save-bar:not([inert])');
        await bar.getByRole('button', { name: 'Save', exact: true }).click();
        await bar.waitFor({ state: 'hidden' });
    };
    const dir = join(storage, '.lunaris-homes', home, 'Event');
    await mkdir(dir);
    for (const name of ['Frame.jpg', 'Frame.NEF', 'README.md', '.hidden.jpg'])
        await writeFile(join(dir, name), 'sample');
    await writeFile(join(storage, 'Frame.jpg'), 'test');
    await writeFile(join(storage, 'Frame.NEF'), 'test');
    await writeFile(join(storage, '.shared.jpg'), 'test');
    const album = (await api('files?volume=' + home)).items[0];
    await api('direct-shares', { ids: [album.ID], recipients: [id] });
    const [share] = await api('direct-shares?sent=1');
    const shared = url + '/shared/' + share.id;
    const viewer = await makePage({ viewport: { width: 375, height: 780 }, colorScheme: 'dark' });
    assert(
        (
            await viewer.request.post(url + '/api/v1/login', { headers: { 'X-Lunaris': '1' }, data: reader })
        ).ok(),
    );

    await p.goto(url + '/admin/volumes');
    await p.getByText('Private file defaults', { exact: true }).click();
    await p.getByLabel('Keep deleted files').selectOption('30');
    await select(p, 'Paired RAWs').selectOption('true');
    await select(p, 'Default sort').selectOption('size');
    await select(p, 'Folder descriptions').selectOption('false');
    await select(p, 'Hidden files').selectOption('false');
    await select(p, 'Default view').selectOption('true');
    await shot(p, 'volumes');
    await save(p);
    const drives = (await api('me')).volumes;
    assert.equal(drives.find((v) => v.Personal).Retention, 30);
    assert.equal(drives.find((v) => v.ID === vid).Browsing, undefined);
    await p.goto(url + '/drive/' + vid);
    await item(p, 'Frame.NEF').waitFor();
    await viewer.goto(shared);
    await item(viewer, 'Frame.jpg').waitFor();
    await viewer.locator('.shared-browser .listing.grid-view').waitFor();
    assert.equal(await item(viewer, 'Frame.NEF').count(), 0);
    assert.equal(await item(viewer, '.hidden.jpg').count(), 0);
    const description = viewer.getByRole('region', { name: 'Folder description' });
    assert.equal(await description.count(), 0);

    await p.goto(url + '/settings/private-files');
    const by = select(p, 'Default sort');
    assert.equal(await by.inputValue(), '');
    assert.match(await by.locator('option:checked').textContent(), /Size/);
    await by.selectOption('type');
    await p.locator('.save-bar').getByText('1 unsaved change').waitFor();
    await save(p);
    const privateRules = () => api('rules?volume=' + home);
    assert.deepEqual((await privateRules()).Browsing, { Sort: 'type' });
    const initial = await api('admin/private-rules');
    const latest = await api(
        'admin/private-rules',
        {
            ...initial,
            Browsing: {
                ...initial.Browsing,
                Sort: 'modified',
                Desc: true,
                HideRaw: false,
                ShowHidden: true,
                ShowDescriptions: true,
                Grid: false,
            },
        },
        'PUT',
    );
    await viewer.reload();
    await item(viewer, 'Frame.NEF').waitFor();
    await item(viewer, '.hidden.jpg').waitFor();
    await description.waitFor();
    const sortAction = viewer.getByRole('button', { name: 'View and sort', exact: true });
    assert.equal(await sortAction.getAttribute('aria-description'), 'Sorted by type, descending');
    assert.equal(await viewer.locator('.shared-browser .listing.grid-view').count(), 0);
    await p.reload();
    assert.equal(await by.inputValue(), 'type');
    assert.equal(await select(p, 'Sort direction').inputValue(), '');
    assert.match(await select(p, 'Sort direction').locator('option:checked').textContent(), /Descending/);
    await select(p, 'Sort direction').selectOption('false');
    await save(p);
    await by.selectOption('');
    await save(p);
    assert.deepEqual((await privateRules()).Browsing, { Desc: false });
    await api('admin/private-rules', { ...initial, Revision: latest.Revision }, 'PUT');
    await p.reload();
    await p.getByLabel('Keep deleted files').selectOption('0');
    await by.selectOption('type');
    await select(p, 'Sort direction').selectOption('');
    await select(p, 'Paired RAWs').selectOption('false');
    await select(p, 'Folder descriptions').selectOption('true');
    await select(p, 'Default view').selectOption('false');
    await shot(p, 'owner');
    await save(p);
    // Only settings explicitly chosen under Private files beat the owner's account.
    await api(
        'preferences/browsing',
        {
            Sort: 'name',
            Desc: true,
            HideRaw: true,
            ShowHidden: true,
            ShowDescriptions: false,
            Grid: true,
        },
        'PUT',
    );
    const openEvent = async () => {
        await p.goto(url + '/drive/' + home);
        await item(p, 'Event').click();
        await item(p, 'Frame.jpg').waitFor();
    };
    const ownerSort = p.getByRole('button', { name: 'View and sort', exact: true });
    const ownerDescription = p.getByRole('region', { name: 'Folder description' });
    const changeView = async (name) => {
        await ownerSort.click();
        await p.getByRole('menuitem', { name, exact: true }).click();
    };
    await openEvent();
    await item(p, '.hidden.jpg').waitFor();
    await item(p, 'Frame.NEF').waitFor();
    await ownerDescription.waitFor();
    assert.equal(await ownerSort.getAttribute('aria-description'), 'Sorted by type, descending');
    assert.equal(await p.locator('.listing.grid-view').count(), 0);
    await changeView('Hide paired RAWs');
    await item(p, 'Frame.NEF').waitFor({ state: 'hidden' });
    await changeView('Reset folder view');
    await item(p, 'Frame.NEF').waitFor();
    await changeView('Hide folder descriptions');
    await ownerDescription.waitFor({ state: 'hidden' });
    await p.reload();
    await item(p, 'Frame.NEF').waitFor();
    await changeView('Show folder descriptions');
    await ownerDescription.waitFor();
    await viewer.reload();
    await item(viewer, 'Frame.NEF').waitFor();
    await description.waitFor();
    assert.equal(await item(viewer, '.hidden.jpg').count(), 0);
    assert.equal(await viewer.locator('.shared-browser .listing.grid-view').count(), 0);
    assert.equal(await sortAction.getAttribute('aria-description'), 'Sorted by type, ascending');

    await p.goto(url + '/settings/private-files');
    await by.selectOption('');
    assert.match(await by.locator('option:checked').textContent(), /Use account default · Name/);
    await select(p, 'Hidden files').selectOption('false');
    await shot(p, 'inherited');
    await save(p);
    assert.deepEqual((await privateRules()).Browsing, {
        HideRaw: false,
        ShowDescriptions: true,
        ShowHidden: false,
        Grid: false,
    });
    await openEvent();
    assert.equal(await ownerSort.getAttribute('aria-description'), 'Sorted by name, descending');
    assert.equal(await item(p, '.hidden.jpg').count(), 0);
    await item(p, 'Frame.NEF').waitFor();
    await ownerDescription.waitFor();

    // In split view each pane follows its own drive while sharing the same account.
    await p.getByRole('button', { name: 'Split view', exact: true }).click();
    const second = p.locator('.second-pane');
    await item(second, 'Frame.NEF').waitFor();
    assert.equal(await item(second, '.hidden.jpg').count(), 0);
    await p.getByLabel('Second drive').selectOption(vid);
    await item(second, '.shared.jpg').waitFor();
    await second.locator('.listing.grid-view').waitFor();
    assert.equal(await item(second, 'Frame.NEF').count(), 0);
    await p.getByRole('button', { name: 'Close second pane' }).click();

    await viewer.goto(url + '/settings/private-files');
    await viewer.getByLabel('Keep deleted files').waitFor();
    const rows = await viewer
        .locator('.admin-tabs a')
        .evaluateAll((links) => links.map((link) => link.offsetTop));
    assert.equal(new Set(rows).size, 2);
    await shot(viewer, 'mobile');
    await viewer.locator('.admin-tabs').getByRole('link', { name: 'Browsing', exact: true }).click();
    await select(viewer, 'Paired RAWs').selectOption('true');
    await select(viewer, 'Hidden files').selectOption('true');
    await save(viewer);
    await viewer.goto(shared);
    await item(viewer, '.hidden.jpg').waitFor();
    await description.waitFor();
    assert.equal(await item(viewer, 'Frame.NEF').count(), 0);

    await p.goto(url + '/settings/private-files');
    await p.getByRole('button', { name: 'Reset browsing overrides' }).click();
    await p.getByLabel('Keep deleted files').selectOption('inherit');
    await save(p);
    assert.equal((await privateRules()).Retention, 30);
    assert.equal((await privateRules()).Browsing, null);
    await openEvent();
    await item(p, '.hidden.jpg').waitFor();
    await p.locator('.listing.grid-view').waitFor();
    assert.equal(await item(p, 'Frame.NEF').count(), 0);
    assert.equal(await ownerDescription.count(), 0);
    await viewer.reload();
    await item(viewer, '.hidden.jpg').waitFor();
    await viewer.locator('.shared-browser .listing.grid-view').waitFor();
    assert.equal(await description.count(), 0);
});
