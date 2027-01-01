import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('file-actions', async ({ p, storage, vid, url, shot }) => {
    const names = ['v1', 'v2'].map(
        (v) => 'Project X – 2026 marketing campaign overview - ' + v + ' - Distribution.xlsx',
    );
    const longFolder = 'Projects for the annual international marketing conference';
    const archive = join(storage, 'Archives');
    await mkdir(join(archive, 'Nested', 'Deep'), { recursive: true });
    await mkdir(join(storage, longFolder));
    await mkdir(join(storage, 'Winter selections'));
    for (const name of names) await writeFile(join(archive, name), 'source');
    await writeFile(join(storage, names[0]), 'existing');
    const button = (name) => p.getByRole('button', { name, exact: true });
    const file = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    const copy = async (name) => {
        await p.getByLabel('Select ' + name, { exact: true }).check();
        await p.keyboard.press('Control+c');
        await p.getByText('Open a different folder to paste.').waitFor();
        assert.equal(await button('Paste here').count(), 0);
    };
    const trail = button('Full folder path');
    const up = button('Up a folder');
    await p.setViewportSize({ width: 375, height: 812 });
    await p.goto(url + '/drive/' + vid);
    await file('Winter selections').click();
    const title = p.getByRole('heading', { name: 'Winter selections', exact: true });
    assert(
        await title.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    );
    assert.equal(await p.getByLabel('Search files', { exact: true }).getAttribute('placeholder'), 'Search');
    await up.click();
    await p.setViewportSize({ width: 390, height: 844 });
    await file(longFolder).click();
    await trail.click();
    await p.locator('.crumbs.expanded').getByText(longFolder).waitFor();
    await up.click();
    await copy('Archives');
    await file('Archives').click();
    const outside = p.getByText('Choose a destination outside the selected folder.');
    await outside.waitFor();
    assert.equal(await button('Paste here').count(), 0);
    await p.locator('.folder-count').getByText('3 items').waitFor();
    assert.equal(await trail.count(), 0);
    await file('Nested').click();
    await file('Deep').waitFor();
    await outside.waitFor();
    await trail.click();
    await p.locator('.crumbs.expanded').getByText('Archives').waitFor();
    await button('Cancel paste').click();
    await up.click();
    for (const [mode, width] of [
        ['Grid', 390],
        ['List', 320],
    ]) {
        await p.setViewportSize({ width, height: 740 });
        await button(mode + ' view').click();
        for (const [i, name] of names.entries()) {
            const label = file(name).locator('.file-label');
            await label.waitFor();
            assert.equal(await label.textContent(), name);
            const revision = label.locator('.version-label bdi');
            assert.equal(await revision.textContent(), 'v' + (i + 1));
            assert(
                await revision.evaluate((el) => {
                    const rect = el.getBoundingClientRect();
                    const box = el.parentElement.getBoundingClientRect();
                    return rect.width > 0 && rect.left >= box.left - 1 && rect.right <= box.right + 1;
                }),
            );
        }
        await shot(p, mode);
    }
    const search = p.getByLabel('Search files', { exact: true });
    await search.fill('Distribution');
    await p.locator('.folder-count').getByText('2 items').waitFor();
    await trail.waitFor();
    await search.press('Escape');
    await file('Nested').waitFor();
    await copy(names[0]);
    await up.click();
    const summary = p.locator('.clip-name summary');
    await button('Paste here').waitFor();
    for (const width of [390, 320]) {
        await p.setViewportSize({ width, height: 740 });
        const paste = await button('Paste here').boundingBox();
        const cancel = await button('Cancel paste').boundingBox();
        assert(cancel.y + cancel.height <= paste.y);
        const label = await summary.boundingBox();
        assert(
            Math.abs(cancel.y + cancel.height / 2 - (label.y + label.height / 2)) < 1,
            'Cancel paste should be centred alongside the filename',
        );
        const suffix = summary.locator('.file-label > span:last-child');
        assert(await suffix.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        await shot(p, 'clipboard-' + width);
    }
    await summary.click();
    await p.locator('.clip-name > bdi').getByText(names[0], { exact: true }).waitFor();
    await shot(p, 'expanded');
    await summary.click();
    await button('Paste here').click();
    const review = p.getByRole('dialog', { name: 'Name already in use' });
    await review.getByText('Archives/' + names[0], { exact: true }).waitFor();
    await review.getByText('Copy · Projects').waitFor();
    assert.equal(await button('Keep both').getAttribute('aria-pressed'), 'true');
    await shot(p, 'conflict');
    assert.equal(await readFile(join(storage, names[0]), 'utf8'), 'existing');
    assert.equal(await readFile(join(archive, names[0]), 'utf8'), 'source');
    await button('Cancel').click();
    await button('Cancel paste').click();
});
