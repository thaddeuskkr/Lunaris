import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('sharing', async ({ p, storage, url, vid, makePage, api, shot }) => {
    const mobile = { width: 375, height: 667 };
    const desktop = p.viewportSize();
    const dialog = p.getByRole('dialog');
    const button = (name) => p.getByRole('button', { name, exact: true });
    const more = p.getByRole('button', { name: /^More actions for \d+ selected items$/ });
    const share = p.getByRole('menuitem', { name: 'Share', exact: true });
    const capture = async (name) => {
        await shot(p, name);
        if (await dialog.isVisible())
            assert(
                await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
                'overflowing dialog ' + name,
            );
    };
    const unexpected = [];
    p.on('request', (req) => {
        if (
            !req.url().startsWith(url + '/') &&
            !req.url().startsWith('data:') &&
            !req.url().startsWith('blob:')
        )
            unexpected.push(new URL(req.url()).origin);
    });
    for (const name of ['A.txt', 'B.txt', 'Private.txt'])
        await writeFile(join(storage, name), 'Contents of ' + name);
    await p.goto(url + '/drive/' + vid);
    await p.setViewportSize({ width: 1280, height: 680 });
    await p.getByLabel('Actions for A.txt', { exact: true }).click();
    await shot(p, 'short-menu');
    const moreBelow = p.locator('.menu-overflow');
    if (await moreBelow.isVisible()) {
        const action = await share.boundingBox();
        assert(action.y + action.height <= (await moreBelow.boundingBox()).y + 1);
    }
    await share.click();
    await button('Show private QR code').click();
    const address = dialog.getByLabel('Link address');
    assert((await address.inputValue()).startsWith(url + '/item/'));
    await dialog.locator('.link-qr').waitFor();
    await button('Done').click();
    await p.setViewportSize(desktop);
    await p.getByLabel('Select A.txt', { exact: true }).check();
    await p.getByLabel('Select B.txt', { exact: true }).check();
    await button('Actions for Private.txt').click();
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.entry.chosen').count(), 2);
    assert(await p.getByLabel('Select A.txt', { exact: true }).isChecked());
    assert(await p.getByLabel('Select B.txt', { exact: true }).isChecked());
    await p.locator('.entry.chosen').first().click({ button: 'right' });
    await share.click();
    await button('Public link').click();
    await dialog.getByText('2 selected files').click();
    await capture('selection');
    await p.setViewportSize(mobile);
    await p.emulateMedia({ colorScheme: 'dark' });
    await capture('selection-mobile');
    await dialog.getByPlaceholder('e.g. Design review').fill('Spring photos');
    await button('Create public link').press('Enter');
    const href = await address.inputValue();
    assert(
        await address.evaluate((el) => el === document.activeElement && el.selectionEnd === el.value.length),
    );
    assert.match(await address.getAttribute('aria-describedby'), /link-warning/);
    await dialog.locator('.link-qr').waitFor();
    await capture('qr-mobile');
    await button('Done').click();
    await button('I saved the link').click();
    await dialog.waitFor({ state: 'hidden' });
    await p.locator('.selection-actions [aria-haspopup]:focus').waitFor();
    const guest = await makePage({ colorScheme: 'light' });
    await guest.goto(href);
    await guest.getByRole('link', { name: 'A.txt', exact: true }).waitFor();
    const expiration = await guest.getByText(/^Expires /).innerText();
    assert.match(expiration, /^Expires .*\b[A-Za-z]{3,}\b.*\d{1,2}:\d{2}/);
    assert.equal(await guest.getByText('Private.txt').count(), 0);
    await shot(guest, 'guest');
    await guest.setViewportSize(mobile);
    await guest.emulateMedia({ colorScheme: 'dark' });
    await shot(guest, 'guest-mobile');
    const labels = guest.locator('.guest-name .file-label > span:last-child');
    assert.equal(await labels.count(), 2);
    assert(await labels.evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)));
    await guest.getByRole('link', { name: 'A.txt', exact: true }).click();
    await guest.getByText('Contents of A.txt').waitFor();
    await p.goto(url + '/settings/sharing');
    await p.getByRole('button', { name: /^Edit permissions/ }).waitFor();
    await p.getByText(expiration, { exact: true }).waitFor();
    await capture('settings-mobile');
    await p.getByRole('button', { name: /^Edit permissions/ }).click();
    await dialog.getByLabel('Link expires').selectOption('0');
    await capture('expiry');
    await button('Save permissions').click();
    await p.getByText(/No expiry/).waitFor();
    assert.equal((await api('shares'))[0].expires, 0);
    await button('Show link and QR code').click();
    assert.equal(await address.inputValue(), url + '/drive/' + vid);
    await capture('drive-qr-mobile');
    await button('Done').click();
    await p.setViewportSize(desktop);
    await p.emulateMedia({ colorScheme: 'light' });
    await capture('settings');
    await p.goto(url + '/admin/volumes');
    await p.getByText('Public links on shared drives').click();
    await p.getByRole('button', { name: /^Revoke link/ }).waitFor();
    assert.equal(await p.getByText('Spring photos').count(), 0);
    await capture('admin');
    await p.setViewportSize(mobile);
    await p.emulateMedia({ colorScheme: 'dark' });
    await capture('admin-mobile');
    await p.getByRole('button', { name: /^Revoke link/ }).click();
    await dialog.getByText('Revoke link', { exact: true }).click();
    await p.getByText('No public links on shared drives.').waitFor();
    await guest.goto(href);
    await guest.getByText(/This link is unavailable/).waitFor();
    for (const folder of ['Support', 'Planning', 'Review']) {
        await mkdir(join(storage, folder));
        await writeFile(join(storage, folder, 'agenda.txt'), folder);
    }
    await p.setViewportSize(desktop);
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Search files', { exact: true }).fill('agenda.txt');
    const selected = ['Support', 'Planning', 'Review'].map((folder) => folder + '/agenda.txt');
    for (const path of selected) await p.getByLabel('Select ' + path, { exact: true }).check();
    await more.press('Enter');
    await share.press('Enter');
    await button('Public link').press('Enter');
    await button('Create public link').press('Enter');
    const link = await address.inputValue();
    assert(await address.evaluate((el) => document.activeElement === el));
    await p.getByText(/View guest filenames/).click();
    const aliases = ['agenda.txt', 'agenda (2).txt', 'agenda (3).txt'];
    const checkMapping = async () => {
        for (const [i, path] of selected.entries()) {
            const li = p.locator('.share-contents li').filter({ hasText: path });
            await li.getByText(aliases[i], { exact: true }).waitFor();
        }
    };
    await checkMapping();
    await capture('aliases');
    await button('Done').click();
    await button('I saved the link').click();
    await dialog.waitFor({ state: 'hidden' });
    assert(await more.evaluate((el) => el === document.activeElement));
    await guest.goto(link);
    for (const name of aliases) await guest.getByRole('link', { name, exact: true }).waitFor();
    const guestText = await guest.locator('body').innerText();
    for (const path of selected) assert(!guestText.includes(path));
    await p.goto(url + '/settings/sharing');
    await p.getByText(/View guest filenames/).click();
    await checkMapping();
    assert.deepEqual(unexpected, []);
});

await exercise('link-context', async ({ p, storage, url, vid, api, shot }) => {
    await mkdir(join(storage, 'Deliverables'));
    await writeFile(join(storage, 'Deliverables', 'Photo.jpg'), 'example');
    const { folderID } = await api('files?volume=' + vid + '&path=Deliverables');
    await api('shares', { id: folderID, permissions: 7, ttl: 3600 });
    await p.setViewportSize({ width: 375, height: 664 });
    await p.goto(url + '/drive/' + vid);
    const action = (name) => p.getByRole('menuitem', { name, exact: true });
    const button = (name) => p.getByRole('button', { name, exact: true });
    await button('Actions for Deliverables').click();
    await action('Share').click();
    await button('Public link').click();
    const summary = p.locator('.share-decision');
    await p.getByLabel('Upload new files', { exact: true }).check();
    await p.getByLabel('Browse and preview', { exact: true }).uncheck();
    await summary.getByText('Download entire folder · Upload').waitFor();
    await button('Upload only').click();
    await summary.getByText('Upload only', { exact: true }).waitFor();
    assert.deepEqual(
        await p
            .locator('.guest-permissions input:checked')
            .evaluateAll((boxes) => boxes.map((b) => b.ariaLabel)),
        ['Upload new files'],
    );
    await p.getByLabel('Upload new files', { exact: true }).uncheck();
    await p.getByLabel('Browse and preview', { exact: true }).check();
    await p.getByLabel('Download', { exact: true }).check();
    await p.getByLabel('Delete files', { exact: true }).check();
    await summary.getByText('Deliverables', { exact: true }).waitFor();
    assert.match(
        (await summary.innerText()).replace(/\s+/g, ' '),
        /Anyone with the link · No password Expires in 7 days · Can delete originals/,
    );
    await shot(p, 'delete');
    await button('Review protection').click();
    const expiry = p.locator('select[name=ttl]');
    assert(await expiry.evaluate((el) => el === document.activeElement));
    await expiry.selectOption('0');
    await p.getByLabel('Require a password').check();
    await shot(p, 'protected');
    assert.match((await summary.innerText()).replace(/\s+/g, ' '), /Password required No expiry/);
    await button('Cancel').click();
    await p.locator('.listing').getByRole('button', { name: 'Deliverables', exact: true }).click();
    await p.locator('.entry .link-indicator').waitFor();
    await button('Actions for Photo.jpg').click();
    await action('Share').click();
    await button('Copy link').waitFor();
    await p.getByText('For people with drive access').waitFor();
    const actions = await p
        .locator('.existing-links button')
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
    assert.equal(actions.length, 3);
    assert(Math.max(...actions) - Math.min(...actions) < 4, 'Private link actions must fit on one row');
    await shot(p, 'private');
    await button('Public link').click();
    await p
        .locator('.link-overlap')
        .getByText(/upload new files to Deliverables/)
        .waitFor();
    await shot(p, 'inherited');
});
