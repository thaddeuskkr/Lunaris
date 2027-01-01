import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise, scrollToEntry } from './testserver.mjs';

await exercise('workspace', async ({ p, api, vid, url, storage, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const item = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    const link = (name) => p.getByRole('link', { name, exact: true });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const title = (name) => p.getByRole('heading', { name, exact: true });
    const search = p.getByLabel('Search files', { exact: true });
    const listing = p.getByRole('region', { name: 'Files', exact: true });
    const nearEnd = async (panel) => {
        await panel.getByRole('button', { name: 'Load more', exact: true }).waitFor();
        await panel.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 350));
    };
    for (let i = 1; i <= 250; i++) await mkdir(join(storage, 'Job ' + String(i).padStart(3, '0')));
    await writeFile(join(storage, 'Job 235/Brief.txt'), 'Example');
    const drive = url + '/drive/' + vid;
    await p.goto(drive);
    await button('Load more').waitFor();
    await listing.press('Control+a');
    await button('Select all 250 items').click();
    await p.getByText('250 selected', { exact: true }).waitFor();
    await p.locator('.listing[data-loaded="200"] .entry.chosen').first().waitFor();
    assert.equal(await p.locator('.listing .entry:not(.chosen)').count(), 0);
    assert(await p.getByRole('checkbox', { name: 'Select loaded items' }).isChecked());
    await button('Clear selection').click();
    // Another tab can rename a displayed item into the next page.
    await api('files', { volume: vid, op: 'rename', paths: ['Job 001'], name: 'Job 251' });
    await nearEnd(listing);
    await p.locator('.listing[data-loaded="250"]').waitFor();
    await scrollToEntry(listing, 249);
    await item('Job 251').waitFor();
    await scrollToEntry(listing, 0);
    assert.equal(await item('Job 001').count(), 0);
    assert.equal(await listing.getAttribute('data-loaded'), '250');
    await api('files', { volume: vid, op: 'rename', paths: ['Job 251'], name: 'Job 001' });
    for (const width of [1320, 375]) {
        await p.setViewportSize({ width, height: width === 375 ? 812 : 840 });
        await p.goto(drive);
        await nearEnd(listing);
        await p.locator('.listing[data-loaded="250"]').waitFor();
        await scrollToEntry(listing, 234);
        await item('Job 235').evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const top = await listing.evaluate((el) => el.scrollTop);
        assert(top > 0);
        await item('Job 235').click();
        await item('Brief.txt').waitFor();
        await p.goBack();
        await item('Job 235').waitFor();
        await shot(p, 'back-' + width);
        assert.equal(await listing.evaluate((el) => el.scrollTop), top);
        assert(await item('Job 235').evaluate((el) => document.activeElement === el));
    }
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(drive);
    await button('Split view').click();
    const right = p.locator('.second-pane');
    await nearEnd(right.locator('.listing'));
    await right.locator('.listing[data-loaded="250"]').waitFor();
    await scrollToEntry(right.locator('.listing'), 234);
    assert.equal(await listing.getAttribute('data-loaded'), '200', 'Panes should page independently');
    await right.getByLabel('Select Job 235', { exact: true }).check();
    await right.getByRole('button', { name: 'Swap panes' }).click();
    await listing.locator('.chosen .filename').filter({ hasText: 'Job 235' }).waitFor();
    assert.equal(await listing.getAttribute('data-loaded'), '250');
    await button('Close second pane').click();
    await button('Clear selection').click();
    await search.fill('Job 235');
    await p
        .getByRole('region', { name: 'Search results' })
        .getByRole('button', { name: 'Job 235', exact: true })
        .waitFor();
    await button('Actions for Job 235').click();
    await menu('Show in folder').click();
    await p.locator('.entry.chosen .filename:focus').waitFor();
    await button('Clear selection').click();
    await button('Go to folder').click();
    const input = p.getByRole('combobox', { name: 'Folder path in Projects' });
    await input.fill('/wrong');
    await input.press('Enter');
    await p.getByRole('alert').filter({ hasText: '/wrong in Projects' }).waitFor();
    await input.fill('/job 23');
    await p.getByRole('option', { name: 'Job 235' }).waitFor();
    await shot(p, 'path');
    await p.getByRole('option', { name: 'Job 235' }).click();
    await item('Brief.txt').waitFor();
    await button('Grid view').click();
    await button('View and sort').click();
    await menu('Thumbnail size').click();
    await p.getByRole('slider', { name: 'Thumbnail size' }).press('End');
    await shot(p, 'grid');
    await button('Close view options').click();
    await button('Up a folder').click();
    await item('Job 235').waitFor();
    assert.equal(await button('List view').getAttribute('aria-pressed'), 'true');
    await item('Job 235').click();
    await item('Brief.txt').waitFor();
    await p.reload();
    await item('Brief.txt').waitFor();
    assert.equal(await button('Grid view').getAttribute('aria-pressed'), 'true');
    assert.equal(
        await listing.evaluate((el) => getComputedStyle(el).getPropertyValue('--density').trim()),
        '2',
    );
    await button('List view').click();
    await button('View and sort').click();
    await menu('List columns').click();
    await p.getByRole('checkbox', { name: 'Size', exact: true }).uncheck();
    await button('Close view options').click();
    assert.equal(await button('size').count(), 0);
    await button('Actions for Brief.txt').click();
    await menu('Add to collection').click();
    await p.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Shortlist');
    await button('Create').click();
    await link('Shortlist').click();
    await title('Shortlist').waitFor();
    await p.reload();
    await title('Shortlist').waitFor();
    await button('Remove from collection · Projects / Job 235/Brief.txt').click();
    await title('Empty collection').waitFor();
    await shot(p, 'collection-undo');
    await button('Undo').click();
    await item('Projects / Job 235/Brief.txt').click();
    await button('Back to Shortlist').click();
    await title('Shortlist').waitFor();
    await link('Recent').click();
    await title('Recent').waitFor();
    await item('Projects / Job 235/Brief.txt').waitFor();
    await shot(p, 'recent');
    await button('Projects').click();
    await search.fill('Brief');
    await item('Job 235/Brief.txt').waitFor();
    await button('Save smart folder').click();
    await p.getByRole('dialog').getByLabel('Modified within').selectOption('7');
    await p.getByRole('dialog').getByLabel('Name', { exact: true }).fill('All briefs');
    await button('Create').click();
    await button('All briefs').waitFor();
    await search.press('Escape');
    await api('files', { op: 'create', volume: vid, paths: ['Another Brief.txt'] });
    await button('All briefs').click();
    await item('Another Brief.txt').waitFor();
    await p
        .getByText(/Modified in the last 7 days/)
        .first()
        .waitFor();
    await shot(p, 'smart');
    await p.goBack();
    await button('Load more').waitFor();
    assert.equal(await search.inputValue(), '');
    await button('All briefs').click();
    await item('Another Brief.txt').waitFor();
    await button('Split view').click();
    await button('Swap panes').click();
    await p
        .locator('.other-filters')
        .getByText(/Modified in the last 7 days/)
        .waitFor();
    await button('Clear second pane filters').click();
    await p.locator('.other-filters').waitFor({ state: 'hidden' });
});

await exercise('path-touch', async ({ p, makePage, storage, vid, url, shot }) => {
    for (let i = 1; i <= 8; i++) await mkdir(join(storage, 'Folder ' + i));
    const phone = await makePage({
        viewport: { width: 375, height: 667 },
        hasTouch: true,
        isMobile: true,
        storageState: await p.context().storageState(),
    });
    await phone.goto(url + '/drive/' + vid);
    const btn = (name) => phone.getByRole('button', { name, exact: true });
    await btn('Go to folder').tap();
    const path = phone.getByRole('combobox', { name: 'Folder path in Projects' });
    await path.fill('/Folder 5');
    await phone.getByRole('option', { name: 'Folder 5' }).waitFor();
    await btn('Open path').tap();
    await phone.getByRole('heading', { name: 'Folder 5', exact: true }).waitFor();
    await btn('Up a folder').tap();
    await btn('Split view').tap();
    await btn('Go to folder in second pane').tap();
    const options = phone.getByRole('listbox', { name: 'Matching folders' });
    await phone.getByRole('option', { name: 'Folder 8' }).waitFor();
    for (const [width, height] of [
        [382, 580],
        [667, 375],
        [375, 812],
    ]) {
        await phone.setViewportSize({ width, height });
        await shot(phone, 'suggestions-' + width);
        const box = await options.boundingBox();
        assert(box.y >= 0 && box.y + box.height <= height + 1, 'Folder suggestions cut off at ' + width);
    }
    await phone.getByRole('option', { name: 'Folder 8' }).tap();
    await phone.locator('.other-path').getByText('Folder 8').waitFor();
});
