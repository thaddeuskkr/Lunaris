import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';
await exercise('split', async ({ p, url, vid, other, storage, volumes, shot }) => {
    const second = volumes.find((v) => v.Name === 'Second');
    await mkdir(join(other, 'Exports'));
    await mkdir(join(storage, 'Imports'));
    await writeFile(join(storage, 'Sample.txt'), 'sample data');
    await writeFile(join(other, 'Readme.txt'), 'notes');
    await p.goto(url + '/drive/' + vid);
    const left = p.getByRole('region', { name: 'Files', exact: true });
    const right = p.getByRole('region', { name: 'Second pane', exact: true });
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    await btn('Split view').click();
    await right.getByLabel('Second drive').selectOption(second.ID);
    await btn('Exports', right).click();
    await right.getByText('Empty folder').waitFor();
    await left.getByLabel('Select Sample.txt').check();
    await p.keyboard.press('Control+c');
    await btn('Paste into Exports', right).click();
    await btn('Sample.txt', right).waitFor();
    assert.equal(await readFile(join(other, 'Exports/Sample.txt'), 'utf8'), 'sample data');
    await btn('Sample.txt', right).click();
    await btn('Back to second pane').click();
    await right.getByLabel('Select Exports/Sample.txt').check();
    await btn('Copy', right).click();
    await btn('Imports', left).click();
    await btn('Paste into Imports', p.locator('.clipboard')).click();
    await btn('Sample.txt', left).waitFor();
    await btn('Up in second pane', right).click();
    await btn('Readme.txt', right).waitFor();
    await shot(p, 'wide');
    const one = await left.boundingBox(),
        two = await right.boundingBox();
    assert(one.x + one.width <= two.x);
    await btn('Grid view', right).click();
    assert.equal(await left.locator('.row').count(), 1);
    await btn('Readme.txt', right).dragTo(left);
    await btn('Readme.txt', left).waitFor();
    assert.equal(await readFile(join(storage, 'Imports/Readme.txt'), 'utf8'), 'notes');
    await btn('Swap panes').click();
    await btn('Exports', left).waitFor();
    await btn('Readme.txt', right).waitFor();
    for (const width of [375, 382]) {
        await p.setViewportSize({ width, height: width === 382 ? 580 : 667 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await shot(p, 'phone-' + width);
        const a = await left.boundingBox(),
            b = await right.boundingBox();
        assert(a.y + a.height <= b.y);
        assert((await right.locator('.listing').boundingBox()).height >= 50);
    }
    await btn('Close second pane').click();
    await right.waitFor({ state: 'hidden' });
});

await exercise('pane-controls', async ({ p, api, url, vid, storage, other, volumes, makePage, shot }) => {
    const second = volumes.find((v) => v.Name === 'Second');
    await mkdir(join(other, 'Deliveries'));
    await writeFile(join(other, 'Project.txt'), 'Project');
    await writeFile(join(storage, 'Sample.txt'), 'Sample');
    const drive = url + '/drive/' + vid;
    await p.goto(drive);
    const left = p.getByRole('region', { name: 'Files', exact: true });
    const right = p.getByRole('region', { name: 'Second pane', exact: true });
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    await btn('Split view').click();
    await right.getByLabel('Second drive').selectOption(second.ID);
    await btn('Deliveries', right).press('Enter');
    await right.getByText('Empty folder').waitFor();
    await p.keyboard.press('Control+a');
    assert.equal(await left.locator('.chosen').count(), 0);
    await p.keyboard.press('Control+Shift+l');
    await right.getByRole('combobox', { name: 'Folder path in Second' }).waitFor();
    await p.keyboard.press('Escape');
    await btn('Up in second pane', right).click();
    await btn('Project.txt', right).press('/');
    const search = right.getByLabel('Search files in second pane');
    await search.waitFor();
    await btn('Project.txt', right).press('Control+k');
    assert(await search.evaluate((el) => el === document.activeElement));
    await btn('Project.txt', right).press('Escape');
    await search.waitFor({ state: 'hidden' });
    await right.getByLabel('Select Project.txt').check();
    await right.getByLabel('Sort second pane').selectOption('size');
    await right.locator('.chosen .filename').waitFor();
    assert(await right.getByLabel('Select Project.txt').isChecked());
    await left.getByLabel('Select Sample.txt').check();
    await btn('Swap panes').click();
    await left.locator('.chosen .filename').filter({ hasText: 'Project.txt' }).waitFor();
    await right.locator('.chosen .filename').filter({ hasText: 'Sample.txt' }).waitFor();
    await btn('Swap panes').click();
    await right.locator('.chosen .filename').filter({ hasText: 'Project.txt' }).waitFor();
    await btn('Clear second selection', right).click();
    await btn('Sample.txt', left).press('Control+c');
    await btn('Paste into Second', right).waitFor();
    assert(!(await p.locator('.clipboard').textContent()).includes('Open a different folder'));
    await btn('Deliveries', right).press('Enter');
    await btn('Paste into Deliveries', right).waitFor();
    await p.keyboard.press('Control+v');
    await btn('Sample.txt', right).waitFor();
    await btn('Up in second pane', right).click();
    const target = btn('Deliveries', right);
    const dataTransfer = await p.evaluateHandle(() => new DataTransfer());
    await btn('Sample.txt', left).dispatchEvent('dragstart', { dataTransfer });
    await target.dispatchEvent('dragover', { dataTransfer });
    await right.locator('[data-drop]').getByText('Deliveries').waitFor();
    await right.getByText('Move to Second/Deliveries').waitFor();
    await target.dispatchEvent('dragleave', { dataTransfer });
    await btn('Sample.txt', left).dispatchEvent('dragend', { dataTransfer });
    const phone = await makePage({
        hasTouch: true,
        viewport: { width: 375, height: 812 },
        storageState: await p.context().storageState(),
    });
    await phone.goto(drive);
    await btn('Split view', phone).click();
    const secondary = phone.locator('.second-pane');
    await secondary.getByLabel('Second drive').selectOption(second.ID);
    await btn('Search second pane', phone).click();
    await secondary.getByLabel('Select Project.txt').check();
    await btn('Copy', secondary).click();
    for (const [width, height] of [
        [375, 812],
        [382, 580],
        [667, 375],
    ]) {
        await phone.setViewportSize({ width, height });
        await btn('Copy', secondary).click();
        await shot(phone, 'selection-' + width);
        const a = await btn('Copy', secondary).boundingBox(),
            b = await btn('Cut', secondary).boundingBox();
        assert.equal(a.y, b.y);
        assert(b.y + b.height <= height + 1, 'Cut hidden at ' + width);
        const areas = await phone
            .locator('.directory>.file-area')
            .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
        assert(areas[0].bottom <= areas[1].top, 'Panes should stack');
        assert((await secondary.locator('.listing').boundingBox()).height >= 50);
    }
    await phone.setViewportSize({ width: 375, height: 667 });
    const feedback = secondary.locator('.pane-clipboard');
    await btn('Copy', secondary).tap();
    await feedback.getByText('Project.txt ready to copy').waitFor();
    await btn('Cancel', feedback).tap();
    await feedback.waitFor({ state: 'hidden' });
    assert.equal(await phone.getByRole('button', { name: 'Cancel paste' }).count(), 0);
    await phone.locator('.clipboard').waitFor({ state: 'detached' });
    await btn('Search second pane', phone).tap();
    await btn('Grid view', phone.locator('.titlebar')).tap();
    await btn('Grid view', secondary).tap();
    const grids = phone.locator('.directory .listing.grid-view');
    await grids.nth(1).locator('.entry').first().waitFor();
    await btn('Copy', secondary).tap();
    await shot(phone, 'grid-copy');
    for (const grid of await grids.all()) {
        assert(
            await grid.evaluate((el) => {
                const row = el.querySelector('.entry').getBoundingClientRect();
                return row.height > 0 && el.clientHeight >= row.height - 1;
            }),
            'Each pane must fit a complete tile row',
        );
    }
    assert(await feedback.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1));
    await btn('Go to Projects', feedback).tap();
    const paste = btn('Paste into Projects', phone.locator('.clipboard'));
    await shot(phone, 'grid-destination');
    assert(
        await paste.evaluate((el) => el === document.activeElement && el.getBoundingClientRect().top >= 0),
    );
    await paste.tap();
    await btn('Project.txt', phone.getByRole('region', { name: 'Files', exact: true })).waitFor();
    await phone.close();
    const reader = { name: 'viewer', password: 'test account password' };
    const { id: principal } = await api('admin/user', reader);
    await api('admin/grant', { id: vid, principal, rights: 1 });
    await api('login', reader);
    await p.goto(drive);
    await btn('Split view').click();
    await btn('Sample.txt', right).click();
    await p.getByText(/Reading files requires Read access/).waitFor();
});

await exercise('pane-actions', async ({ p, url, vid, storage, other, volumes, shot }) => {
    const right = p.locator('.second-pane');
    const left = p.getByRole('region', { name: 'Files', exact: true });
    const button = (name, root = p) => root.getByRole('button', { name, exact: true });
    const command = (name) => p.getByRole('menuitem', { name, exact: true });
    const second = volumes.find((v) => v.Name === 'Second');
    await mkdir(join(other, 'Final'));
    await writeFile(join(other, 'Final/Notes.txt'), 'second');
    await writeFile(join(storage, 'Notes.txt'), 'first');
    await p.goto(url + '/drive/' + vid);
    await button('Split view').click();
    await right.getByLabel('Second drive').selectOption(second.ID);
    await button('Final', right).click();
    await button('Notes.txt', right).waitFor();
    const upload = button('Upload to Second/Final');
    await upload.click();
    await p.getByText('Upload to Second/Final', { exact: true }).waitFor();
    const picker = p.waitForEvent('filechooser');
    await command('Upload files').click();
    await (
        await picker
    ).setFiles({ name: 'Proof.txt', mimeType: 'text/plain', buffer: Buffer.from('proof') });
    await button('Proof.txt', right).waitFor();
    assert.equal(await readFile(join(other, 'Final/Proof.txt'), 'utf8'), 'proof');
    const checked = left.getByLabel('Select Notes.txt');
    await checked.check();
    await button('Upload to Projects').waitFor();
    await button('Notes.txt', right).click({ button: 'right' });
    await command('Rename').waitFor();
    await shot(p, 'menu');
    await command('Rename').click();
    const name = right.getByRole('textbox', { name: 'File name' });
    await name.fill('Draft.txt');
    await name.press('Enter');
    await button('Draft.txt', right).waitFor();
    assert(await checked.isChecked());
    await button('Draft.txt', right).press('F2');
    await name.press('Escape');
    await button('Actions for Proof.txt', right).click();
    await p.keyboard.press('Escape');
    assert(await right.getByLabel('Select Final/Draft.txt').isChecked());
    await button('Actions for Draft.txt', right).click();
    await command('Details').click();
    await p.locator('.inspector').getByText('Draft.txt', { exact: true }).first().waitFor();
    await button('Back to second pane').click();
    await p.setViewportSize({ width: 375, height: 667 });
    await button('Actions for Draft.txt', right).click();
    await shot(p, 'phone');
    const sheet = await p.locator('.file-menu[data-side="sheet"]').boundingBox();
    assert(sheet.x >= 0 && sheet.y >= 0 && sheet.x + sheet.width <= 375 && sheet.y + sheet.height <= 667);
    const next = await p
        .locator('.menu-items')
        .evaluate(
            (list) =>
                Array.from(list.querySelectorAll('button')).find(
                    (el) => el.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom,
                )?.dataset.action,
        );
    assert(next);
    await command('Show more actions').click();
    assert(await command(next).evaluate((el) => el === document.activeElement));
    await p.keyboard.press('End');
    assert(await command('Delete').evaluate((el) => el === document.activeElement));
    await command('Delete').click();
    await p.getByRole('dialog').getByText('Second/Final/Draft.txt').waitFor();
    await button('Delete', p.getByRole('dialog')).click();
    await right.getByRole('region', { name: 'Second folder' }).locator('.entry').first().waitFor();
    await button('Draft.txt', right).waitFor({ state: 'hidden' });
    assert(await checked.isChecked());
    assert.equal(await readFile(join(storage, 'Notes.txt'), 'utf8'), 'first');
    await button('Clear selection').click();
    await button('Proof.txt', right).focus();
    await upload.waitFor();
    await button('Dismiss notification').click();
    await shot(p, 'destination');
    await button('New').click();
    await p.getByText('In Second/Final', { exact: true }).waitFor();
    await command('New folder').click();
    const folder = right.getByLabel('Folder name', { exact: true });
    await folder.fill('Uploaded');
    await folder.press('Enter');
    await button('Uploaded', right).waitFor();
});

await exercise('pane-access', async ({ p, api, vid, url, storage, shot }) => {
    const user = { name: 'Mina', password: randomBytes(18).toString('hex') };
    const { id: principal } = await api('admin/group', { name: 'Reviewers' });
    await api('admin/user', { ...user, groups: [principal] });
    await api('admin/grant', { id: vid, principal, rights: 63 });
    await mkdir(join(storage, 'Published'));
    await writeFile(join(storage, 'Published/Proof.txt'), 'Read only');
    await api(
        'rules?volume=' + vid,
        { Folders: [{ Path: 'Published', Principal: principal, Rights: 3 }] },
        'PUT',
    );
    await api('login', user);
    await p.goto(url + '/drive/' + vid);
    await p.getByRole('button', { name: 'Split view' }).click();
    const right = p.locator('.second-pane');
    await right.getByRole('button', { name: 'Published', exact: true }).click();
    await right.getByLabel('Actions for Proof.txt', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Download', exact: true }).waitFor();
    for (const name of ['Rename', 'Cut', 'Delete', 'Share publicly'])
        assert.equal(await p.getByRole('menuitem', { name, exact: true }).count(), 0);
    await p.keyboard.press('Escape');
    assert(await p.getByRole('button', { name: 'Upload to Projects/Published' }).isDisabled());
    assert(await p.getByRole('button', { name: 'New', exact: true }).isDisabled());
    await right.getByRole('button', { name: 'Proof.txt', exact: true }).press('F2');
    assert.equal(await right.locator('.name-editor').count(), 0);
    await shot(p, 'restricted');
});
