// Temporary shoot using the bundled artwork and synthetic camera metadata.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { exercise } from './testserver.mjs';

function jpeg(photo, day) {
    const exif = Buffer.alloc(64);
    exif.write('Exif\0\0II*\0\x08');
    exif.writeUInt16LE(1, 14);
    exif.writeUInt16LE(0x9003, 16);
    exif.writeUInt16LE(2, 18);
    exif.writeUInt32LE(20, 20);
    exif.writeUInt32LE(30, 24);
    exif.write('2026:07:' + day + ' 19:28:09', 36);
    const xmp = Buffer.from(
        `http://ns.adobe.com/xap/1.0/\0<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:subject><rdf:Bag><rdf:li>Landscape</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF>`,
    );
    const segment = (data) =>
        Buffer.concat([Buffer.from([255, 225, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
    return Buffer.concat([photo.subarray(0, 2), segment(exif), segment(xmp), photo.subarray(2)]);
}

await exercise('photos', async ({ p, url, vid, storage, api, shot }) => {
    const btn = (name) => p.getByRole('button', { name, exact: true });
    const menu = async (name) => {
        await btn('View and sort').click();
        await p.getByRole('menuitem', { name, exact: true }).click();
    };
    const capture = async (name) => {
        await shot(p, name);
        const actions = p.locator('.viewer-review .photo-actions');
        if (await actions.isVisible()) {
            const back = await btn('Back to files').boundingBox();
            const title = await p.locator('.viewer-heading h1').boundingBox();
            assert(back.x + back.width <= title.x && back.y + back.height > title.y, name + ' preview back');
            const aligned = await actions.evaluate((row) => {
                const viewer = row.closest('.viewer');
                const flags = row.querySelector('.photo-flags').getBoundingClientRect();
                const tags = row.querySelector('[aria-label="Tags"]').getBoundingClientRect();
                if (Math.abs(flags.top - tags.top) > 1) return false;
                const last = [...row.parentElement.children].findLast((el) => !el.hidden);
                const preview = viewer.querySelector('.preview').getBoundingClientRect();
                const footer = viewer.querySelector('footer').getBoundingClientRect();
                const above = row.getBoundingClientRect().top - preview.bottom;
                const below = footer.top - last.getBoundingClientRect().bottom;
                return above >= 4 && Math.abs(above - below) < 1;
            });
            assert(aligned, name + ' photo controls should stay grouped and clear of the footer');
        }
        const pair = p.locator('.inspector .pair-download');
        if (await pair.isVisible()) {
            const aligned = await pair.evaluate((button) => {
                const inspector = button.closest('.inspector');
                const left = inspector.querySelector('dt').getBoundingClientRect().left;
                const right = inspector.querySelector('dd').getBoundingClientRect().right;
                return (
                    ['small', 'bdi'].every(
                        (s) => Math.abs(button.querySelector(s).getBoundingClientRect().left - left) < 1,
                    ) && Math.abs(button.querySelector('svg').getBoundingClientRect().right - right) < 1
                );
            });
            assert(aligned, name + ' paired file should align with the detail columns');
        }
        for (const el of await p
            .locator(
                '.viewer,.photo-review,.photo-tags,.inspector .panel-content,.viewer-heading,.viewer footer,.search-panel',
            )
            .all()) {
            if (await el.isVisible())
                assert(
                    await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
                    name + ' overflow ' + (await el.getAttribute('class')),
                );
        }
    };
    const artwork = (await readFile('public/dusk.svg')).toString('base64');
    const data = await p.evaluate(async (src) => {
        const img = new Image();
        img.src = 'data:image/svg+xml;base64,' + src;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 960;
        canvas.height = 640;
        const ctx = canvas.getContext('2d');
        return ['none', 'hue-rotate(55deg)', 'hue-rotate(-50deg)'].map((filter) => {
            ctx.filter = filter;
            ctx.drawImage(img, 0, 0, 960, 640);
            return canvas.toDataURL('image/jpeg').split(',')[1];
        });
    }, artwork);
    const names = ['Harbour.jpg', 'Morning.jpg', 'Sunset.jpg'];
    for (const [i, name] of names.entries())
        await writeFile(join(storage, name), jpeg(Buffer.from(data[i], 'base64'), ['15', '11', '14'][i]));
    await writeFile(join(storage, 'Harbour.NEF'), 'untouched RAW');
    await writeFile(join(storage, 'Unpaired.ARW'), 'unpaired');
    await api('index', { volume: vid });
    for (let i = 0; i < 80; i++) {
        if ((await api('index?volume=' + vid)).hashed === 5) break;
        await delay(100);
    }
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url + '/drive/' + vid);
    await btn('Harbour.NEF').waitFor();
    await btn('Harbour.jpg').getByText('+ RAW', { exact: true }).waitFor();
    await btn('Harbour.NEF').getByText('+ JPEG', { exact: true }).waitFor();
    await menu('Hide paired RAWs');
    await btn('Harbour.NEF').waitFor({ state: 'hidden' });
    await btn('Unpaired.ARW').waitFor();
    await menu('Capture date');
    await p.locator('.filename').first().filter({ hasText: 'Morning.jpg' }).waitFor();
    const date = await p.locator('.list-view .entry').first().locator(':scope > span').first().textContent();
    await btn('Actions for Morning.jpg').click();
    await p.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    assert.equal(await p.locator('.name-editor > span').first().textContent(), date);
    await p.locator('.name-editor input').press('Escape');
    await btn('Harbour.jpg').click();
    assert.equal(await btn('View RAW').innerText(), 'View RAW');
    await btn('View RAW').click();
    await p.getByRole('heading', { name: 'Harbour.NEF' }).waitFor();
    assert.equal(await btn('View JPEG').innerText(), 'View JPEG');
    await p.evaluate(() => delete window.showSaveFilePicker);
    const [download] = await Promise.all([p.waitForEvent('download'), btn('Download').click()]);
    assert.equal(download.suggestedFilename(), 'Harbour.NEF');
    assert.equal(await readFile(await download.path(), 'utf8'), 'untouched RAW');
    await btn('View JPEG').click();
    await p.keyboard.press('p');
    await p.keyboard.press('9');
    await p.locator('[aria-label="Blue label"][aria-pressed=true]').waitFor();
    assert.equal(await btn('Pick').getAttribute('aria-pressed'), 'true');
    await capture('download');
    if (await btn('Dismiss notification').isVisible()) await btn('Dismiss notification').click();
    await capture('viewer');
    const sharing = btn('Shared markings');
    const tooltip = p.getByRole('tooltip');
    assert.equal(await sharing.count(), 0);
    await btn('Tags').click();
    await p.getByText('Landscape', { exact: true }).waitFor();
    const input = p.getByPlaceholder('Add tags', { exact: true });
    await input.pressSequentially('Expo, Portfolio');
    await input.press('Enter');
    await btn('Remove tag Expo').waitFor();
    assert.equal(await btn('Pick').getAttribute('aria-pressed'), 'true');
    await btn('Remove tag Expo').click();
    await btn('Remove tag Expo').waitFor({ state: 'hidden' });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await p.getByText('From file · Visible to readers').waitFor();
    assert.equal(await btn('View RAW').innerText(), 'RAW');
    await capture('mobile');
    for (const [width, height] of [
        [320, 568],
        [568, 320],
    ]) {
        await p.setViewportSize({ width, height });
        await input.fill('Outdoor, Daylight, Blue sky, Contact sheet, For review, Review ' + width);
        await input.press('Enter');
        await btn('Remove tag Review ' + width).waitFor();
        await shot(p, 'tags-' + width);
        assert(
            await input.evaluate((el) => {
                const r = el.getBoundingClientRect();
                const container = el.closest('.viewer-review').getBoundingClientRect();
                return (
                    document.activeElement === el &&
                    r.top >= container.top - 1 &&
                    r.bottom <= container.bottom + 1
                );
            }),
        );
    }
    await p.setViewportSize({ width: 390, height: 844 });
    await btn('Tags').click();
    await capture('mobile-viewer');
    await btn('Toggle sidebar').click();
    await btn('Close sidebar').click();
    await btn('Toggle sidebar').waitFor();
    assert(await btn('Toggle sidebar').evaluate((el) => document.activeElement === el));
    await p.setViewportSize({ width: 320, height: 700 });
    await p.evaluate(() => (document.documentElement.style.fontSize = '20px'));
    await shot(p, 'narrow-viewer');
    const heading = p.locator('.viewer-heading');
    assert((await heading.locator('h1').boundingBox()).width >= 100, 'Keep room for the filename');
    assert(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.evaluate(() => (document.documentElement.style.fontSize = ''));
    await p.setViewportSize({ width: 740, height: 335 });
    await capture('landscape');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.keyboard.press('ArrowLeft');
    await p.getByRole('heading', { name: 'Sunset.jpg' }).waitFor();
    await p.keyboard.press('x');
    await p.locator('[aria-label="Reject"][aria-pressed=true]').waitFor();
    await p.keyboard.press('u');
    await p.locator('[aria-label="Reject"][aria-pressed=false]').waitFor();
    await p.keyboard.press('Escape');
    await btn('Grid view').click();
    await btn('Harbour.jpg').locator('.photo-marks').waitFor();
    await capture('mobile-grid');
    const marked = await btn('Harbour.jpg').locator('.file-label').boundingBox();
    const plain = await btn('Unpaired.ARW').locator('.file-label').boundingBox();
    assert(Math.abs(marked.y - plain.y) < 1, 'Photo marks should not shift filenames in the same row');
    await btn('Select all').click();
    const picker = p.getByRole('dialog', { name: 'Select all' });
    const embedded = picker.getByRole('button', { name: 'Landscape', exact: true });
    await embedded.waitFor();
    await shot(p, 'select-mobile');
    await embedded.click();
    await p.locator('.selection b').getByText('3 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.entry.chosen').count(), 3);
    await btn('Select all').click();
    await picker.getByRole('button', { name: 'Picked', exact: true }).click();
    await p.locator('.selection b').getByText('1 selected', { exact: true }).waitFor();
    assert.equal(await p.locator('.entry.chosen .filename').getAttribute('aria-label'), 'Harbour.jpg');
    await btn('Toggle details').click();
    await btn('Download Harbour.NEF').waitFor();
    await capture('mobile-details');
    await btn('Close details').click();
    await btn('Toggle details').click();
    await btn('Download Harbour.NEF').waitFor();
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.locator('.inspector').getByRole('button', { name: 'Back to files' }).click();
    await p.emulateMedia({ colorScheme: 'light' });
    await btn('List view').click();
    await btn('Toggle details').click();
    await btn('Download Harbour.NEF').waitFor();
    await capture('desktop');
    await p.getByLabel('Select Morning.jpg', { exact: true }).check();
    await btn('Green label').click();
    await input.fill('Client');
    await input.press('Enter');
    await btn('Remove tag Client').waitFor();
    await btn('Close details').click();
    await btn('Search options').click();
    await p.locator('summary').filter({ hasText: 'Markings and metadata' }).click();
    await p.getByRole('combobox', { name: 'Photo flag' }).selectOption('pick');
    await p.getByRole('combobox', { name: 'Colour label' }).selectOption('green');
    await p.getByPlaceholder('Custom or embedded tag').fill('Client');
    await p.getByText('Markings and metadata · 3 active').waitFor();
    await capture('filters');
    await btn('Apply filters').click();
    await btn('Harbour.jpg').waitFor();
    await btn('Clear filters').waitFor();
    assert.equal(await p.locator('.listing .filename').count(), 1);
    await btn('Clear filters').click();
    await menu('Show paired RAWs');
    await btn('Harbour.NEF').waitFor();
    await btn('Grid view').click();
    await capture('grid');
    const page = await api('files?volume=' + vid + '&tag=Client&colour=green');
    assert.equal(page.total, 3);
    await p.goto(url + '/admin/volumes');
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    await p.locator('summary').filter({ hasText: 'Drive rules' }).click();
    await p.getByLabel('Share flags and colour labels').check();
    await p.getByLabel('Share custom tags').check();
    await p.getByText('2 unsaved changes', { exact: true }).waitFor();
    await capture('rules');
    await p
        .locator('.save-bar:not([inert])')
        .getByRole('button', { name: 'Save details', exact: true })
        .click();
    await p.locator('.save-bar:not([inert])').waitFor({ state: 'hidden' });
    const rules = await api('rules?volume=' + vid);
    assert(rules.SharePhotoFlags && rules.SharePhotoTags);
    assert.equal((await api('files?volume=' + vid + '&tag=Client')).total, 0);

    await p.goto(url + '/drive/' + vid);
    await btn('Harbour.jpg').click();
    await sharing.hover();
    assert.equal(await tooltip.innerText(), 'Flags and colour labels are shared');
    await p.mouse.move(1, 1);
    await tooltip.waitFor({ state: 'hidden' });
    // WebKit on macOS uses Option+Tab to include buttons.
    const option = p.context().browser().browserType().name() === 'webkit' && process.platform === 'darwin';
    await btn('Pick').press(option ? 'Alt+Shift+Tab' : 'Shift+Tab');
    await tooltip.waitFor();
    await p.keyboard.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    assert(await sharing.isVisible());
    await btn('Pick').click();
    await btn('Red label').click();
    await btn('Tags').click();
    await input.fill('Team selects');
    await input.press('Enter');
    await btn('Remove tag Team selects').waitFor();
    await capture('shared');
    const account = { name: 'viewer', password: randomBytes(18).toString('hex') };
    const { id: principal } = await api('admin/user', account);
    await api('admin/grant', { id: vid, principal, rights: 3 });
    await api('login', account);
    await p.setViewportSize({ width: 320, height: 680 });
    await p.goto(url + '/drive/' + vid);
    await btn('Harbour.jpg').click();
    await sharing.locator('.review-lock').waitFor();
    await sharing.click();
    assert.equal(await tooltip.innerText(), 'Flags and colour labels are shared · Read only');
    assert.equal(await btn('Pick').getAttribute('aria-pressed'), 'true');
    assert(await btn('Red label').isDisabled());
    await btn('Tags').click();
    await tooltip.waitFor({ state: 'hidden' });
    await p.getByText('Team selects', { exact: true }).waitFor();
    assert.equal(await input.count(), 0);
    await capture('shared-reader');
});
