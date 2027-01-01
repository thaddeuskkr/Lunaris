import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('file-markings', async ({ p, url, vid, storage, other, volumes, shot, api }) => {
    const button = (name, root = p) => root.getByRole('button', { name, exact: true });
    const menu = p.getByRole('dialog', { name: 'Select all', exact: true });
    const open = async () => {
        await button('Select all').click();
        await menu.getByRole('group', { name: 'Colour' }).waitFor();
    };
    const bar = p.getByRole('group', { name: 'Selection actions' });
    const count = (n) => bar.getByText(n + ' selected', { exact: true }).waitFor();
    const add = async (tag) => {
        const input = p.getByPlaceholder('Add tags', { exact: true });
        await input.fill(tag);
        await input.press('Enter');
        await button('Remove tag ' + tag).waitFor();
    };
    const noFlags = async () => {
        assert.equal(await p.getByRole('group', { name: /Photo flag/ }).count(), 0);
    };

    await mkdir(join(storage, 'Documents'));
    for (const name of [
        'Documents/Notes.txt',
        'Documents/Invoice.pdf',
        'Documents/README',
        'Brief.txt',
        'Cover.jpg',
    ])
        await writeFile(join(storage, name), 'example');
    await writeFile(join(other, 'Budget.csv'), 'Item,Cost');
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Select Brief.txt', { exact: true }).check();
    await p.getByLabel('Select Cover.jpg', { exact: true }).check();
    await button('Toggle details').click();
    await button('Blue label').click();
    await add('Final');
    await noFlags();
    await shot(p, 'mixed-details');
    await button('Close details').click();
    await open();
    assert.equal(await button('Unflagged', menu).getAttribute('aria-description'), '1 photo');
    assert.equal(await button('Final', menu).getAttribute('aria-description'), '2 files');
    await shot(p, 'mixed');
    await button('Unflagged', menu).click();
    await count(1);
    assert.equal(await p.locator('.chosen .filename').getAttribute('aria-label'), 'Cover.jpg');
    await open();
    await button('Final', menu).click();
    await count(2);
    await open();
    await button('All items', menu).click();
    await count(3);
    await button('Toggle details').click();
    await p.getByText(/Folders are skipped/).waitFor();
    await p.keyboard.press('6');
    await p.locator('.inspector [aria-label="Red label"][aria-pressed=true]').waitFor();
    await button('Close details').click();
    await button('Clear selection').click();
    await button('Documents', p.locator('.listing')).click();
    await button('Notes.txt').click();
    await button('Colour and tags').click();
    await noFlags();
    await p.keyboard.press('8');
    await p.locator('.viewer [aria-label="Green label"][aria-pressed=true]').waitFor();
    await add('Draft');
    await shot(p, 'viewer');
    await p.setViewportSize({ width: 375, height: 812 });
    assert.equal(await button('Green label').innerText(), '');
    await shot(p, 'mobile-viewer');
    await p.keyboard.press('Escape');
    await button('Close markings').waitFor({ state: 'hidden' });
    await button('Back to files').click();
    await p.emulateMedia({ colorScheme: 'dark' });
    await button('Grid view').click();
    await button('Notes.txt').locator('[data-colour=green]').waitFor();
    await open();
    await noFlags();
    assert.match(await button('Green', menu).innerText(), /Green\s*1/);
    assert.equal(await button('Draft', menu).getAttribute('aria-description'), '1 file');
    await shot(p, 'mobile');
    await button('Green', menu).click();
    await count(1);
    await button('Toggle details').click();
    await button('Remove tag Draft').waitFor();
    await noFlags();
    await shot(p, 'mobile-details');
    await button('Close details').click();
    await open();
    await button('All items', menu).click();
    await count(3);
    await button('Toggle details').click();
    await add('Planning');
    await button('Close details').click();
    await button('Clear selection').click();
    await open();
    await button('Planning', menu).click();
    await count(3);
    await p.keyboard.press('9');
    await p.waitForFunction(
        () => document.querySelectorAll('.chosen .colour-dot[data-colour=blue]').length === 3,
    );
    await button('Clear selection').click();
    const docs = await api('files?volume=' + vid + '&path=Documents');
    assert(
        docs.items.every(
            (it) => it.Marks?.Tags.includes('Planning') && it.Marks.Colour === 'blue' && !it.Photo,
        ),
    );
    await p.setViewportSize({ width: 1320, height: 840 });
    await button('Split view').click();
    await p.getByLabel('Second drive').selectOption(volumes.find((v) => v.Name === 'Second').ID);
    await button('Budget.csv').waitFor();
    await button('Select all in second pane').click();
    const second = p.getByRole('dialog', { name: 'Select all in second pane' });
    await second.getByText('No colours or tags.').waitFor();
    assert.equal(await second.getByRole('group', { name: 'Colour' }).count(), 0);
    await noFlags();
    await shot(p, 'second');
    await p.setViewportSize({ width: 375, height: 812 });
    await shot(p, 'mobile-second');
    await button('All items', second).click();
    await p.locator('.second-pane .chosen').waitFor();
});
