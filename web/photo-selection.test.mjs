import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('photo-selection', async ({ p, url, vid, storage, api, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const panel = p.getByRole('dialog', { name: 'Select all' });
    const option = (name) => panel.getByRole('button', { name, exact: true });
    const bar = p.getByRole('group', { name: 'Selection actions' });
    const open = async () => {
        await button('Select all').click();
        await option('Picked').waitFor();
    };
    await mkdir(join(storage, 'More'));
    await writeFile(join(storage, 'More/Other.jpg'), '');
    await writeFile(join(storage, 'Notes.txt'), '');
    for (let i = 0; i < 205; i++)
        await writeFile(join(storage, 'Frame-' + String(i).padStart(3, '0') + '.jpg'), '');
    const root = 'files?volume=' + vid;
    const page = await api(root);
    const next = await api(root + '&cursor=' + encodeURIComponent(page.cursor));
    const ids = [...page.items, ...next.items].filter((it) => it.Photo).map((it) => it.ID);
    const update = (ids, patch) => api('photos', { volume: vid, ids, ...patch }, 'PUT');
    await update(ids.slice(0, 203), { flag: 'pick', colour: 'green', addTags: ['Summer'] });
    await update(ids.slice(203), { flag: 'reject', colour: 'red', addTags: ['Summer trip'] });
    const nested = await api(root + '&path=More');
    await update([nested.items[0].ID], { flag: 'pick', colour: 'green', addTags: ['Summer'] });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url + '/drive/' + vid);
    await open();
    assert.equal(await option('Picked').getAttribute('aria-description'), '203 photos');
    assert.equal(await option('Blue').count(), 0);
    assert.match(await option('Green').innerText(), /Green\s*203/);
    await shot(p, 'desktop');
    await option('All items').click();
    await bar.getByText('207 selected', { exact: true }).waitFor();
    await p.locator('.listing[data-loaded="200"] .entry.chosen').first().waitFor();
    assert.equal(await p.locator('.listing .entry:not(.chosen)').count(), 0);
    assert(await p.getByRole('checkbox', { name: 'Select loaded items' }).isChecked());
    await button('Clear selection').click();
    await open();
    await option('Summer').click();
    await bar.getByText('203 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.listing .entry:not(.chosen)').count(), 1);
    assert.equal(
        await p.locator('.listing .entry:not(.chosen) .filename').getAttribute('aria-label'),
        'More',
    );
    await bar.getByText(/4 outside this page/).waitFor();
    await button('Grid view').click();
    await open();
    await panel.getByText('Replaces your selection.').waitFor();
    await option('Red').click();
    await bar.locator('.selection-origin').getByText('Red').waitFor();
    await bar.getByText('2 selected', { exact: true }).waitFor();
    await bar.getByText(/2 outside this page/).waitFor();
    assert.equal(await p.locator('.entry.chosen').count(), 0);

    // A failed second page must leave the previous selection in place.
    await p.route(
        (url) => url.searchParams.get('photoSelect') === 'flag' && !!url.searchParams.get('cursor'),
        (route) => route.fulfill({ status: 503, json: { error: 'Selection interrupted' } }),
        { times: 1 },
    );
    await open();
    await option('Picked').click();
    await panel.getByText(/Selection interrupted/).waitFor();
    assert(await bar.getByText('2 selected', { exact: true }).isVisible());
    await p.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert(await bar.getByText('2 selected', { exact: true }).isVisible());

    // Closing the picker cancels an in-flight request, even on a later page.
    const secondPage = (url) =>
        url.searchParams.get('photoSelect') === 'colour' && !!url.searchParams.get('cursor');
    const delayed = Promise.withResolvers();
    await p.route(secondPage, (route) => delayed.resolve(route), { times: 1 });
    await open();
    const sent = p.waitForRequest((req) => secondPage(new URL(req.url())));
    await option('Green').click();
    await sent;
    await button('Close selection menu').click();
    await panel.waitFor({ state: 'hidden' });
    await (await delayed.promise).continue();
    assert(await bar.getByText('2 selected', { exact: true }).isVisible());

    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await open();
    await shot(p, 'mobile');
    await option('Picked').click();
    await bar.getByText('203 selected', { exact: true }).waitFor();
    await bar.locator('.selection-origin').getByText('Picked').waitFor();
    await shot(p, 'picked');
    await p.locator('.listing').evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 320));
    await p.locator('.listing[data-loaded="207"]').waitFor();
    await p.locator('.listing').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await p.locator('[data-file-index="206"]').waitFor();
    await bar.getByText('203 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.listing .entry:not(.chosen)').count(), 3);
    assert.equal(await bar.getByText(/outside this page/).count(), 0);
    await button('Clear selection').click();
    await p.setViewportSize({ width: 382, height: 580 });
    await shot(p, 'narrow');
    await p.getByLabel('Search files', { exact: true }).fill('Frame-20');
    await p.getByRole('heading', { name: 'Search results' }).waitFor();
    await open();
    await shot(p, 'search');
    await option('Green').click();
    await bar.getByText('3 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.entry').count(), 5);
    await button('Clear selection').click();

    await update([ids[200]], { addTags: ['Blue', 'One', 'Two', 'Three', 'Four', 'Five'] });
    await p.setViewportSize({ width: 667, height: 375 });
    await button('Select all').press('Enter');
    const input = panel.getByRole('searchbox', { name: 'Find a tag' });
    await input.fill('bLuE');
    await input.press('Enter');
    await bar.getByText('1 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.entry.chosen .filename').getAttribute('aria-label'), 'Frame-200.jpg');
});
