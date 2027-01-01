import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('direct-shares', async ({ p, api, url, vid, storage, makePage, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const listing = p.getByRole('region', { name: 'Files', exact: true });
    const dialog = p.getByRole('dialog');
    const field = dialog.getByRole('combobox', { name: 'Username or email address' });
    const open = async (name) => {
        await listing.getByRole('button', { name: 'Actions for ' + name, exact: true }).click();
        assert.equal(await p.getByRole('menuitem', { name: /Private links|Share publicly/ }).count(), 0);
        await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
        await field.waitFor();
        await button('Public link').waitFor();
    };
    const remove = async () => {
        await button('Remove access for reader').click();
        await button('Remove access').click();
        await button('Remove access for reader').waitFor({ state: 'hidden' });
    };
    const desktop = p.viewportSize();
    const mobile = { width: 390, height: 805 };
    const password = 'test account secret';
    await p.goto(url + '/admin/users');
    await button('Add user').click();
    await p.getByLabel('Name', { exact: true }).fill('reader');
    await p.getByLabel('Password', { exact: true }).fill(password);
    await p.getByLabel('Email for sharing (optional)').fill('reader@example.test');
    await button('Create user').click();
    await p.locator('.admin-list button').filter({ hasText: 'reader' }).first().waitFor();

    await mkdir(join(storage, 'Deliverables'));
    await writeFile(join(storage, 'Deliverables', 'notes.txt'), 'Project notes');
    await writeFile(join(storage, 'Report.txt'), 'Report contents');
    await p.goto(url + '/drive/' + vid);
    await open('Deliverables');
    await shot(p, 'main');
    await field.fill('rea');
    const match = dialog.getByRole('option', { name: /reader/ });
    await match.waitFor();
    assert.equal(await match.locator('.avatar').innerText(), 'R');
    await shot(p, 'results');
    if (process.env.SHOTS) await dialog.screenshot({ path: join(process.env.SHOTS, 'share-dialog.png') });
    await field.press('Escape');
    assert.equal(await field.inputValue(), '');
    // Supply a local image for the same result to check selection and referrer handling.
    await p.route(
        '**/api/v1/share-users?pictures=1',
        async (route) => {
            const response = await route.fetch();
            const people = await response.json();
            people[0].picture = '/moon.svg';
            await route.fulfill({ response, json: people });
        },
        { times: 1 },
    );
    await field.fill('reader@example.test');
    const photo = match.locator('img.avatar');
    await photo.evaluate((img) => img.decode());
    assert.equal(await photo.getAttribute('referrerpolicy'), 'no-referrer');
    await field.press('Enter');
    await button('Remove reader').waitFor();
    await dialog.locator('.person-access img.avatar').evaluate((img) => img.decode());
    const [above, below] = await dialog.evaluate((el) => {
        const box = (selector) => el.querySelector(selector).getBoundingClientRect();
        const name = box('.person-access .person-option > span.min-w-0');
        return [name.top - box('.input-wrap').bottom, box('.public-link-option').top - name.bottom];
    });
    assert(above > 0 && Math.abs(above - below) < 1, 'unbalanced recipient spacing');

    const permissions = dialog.getByRole('button', { name: /Permissions for reader/ });
    const editor = dialog.locator('.permission-editor');
    for (const opening of [true, false]) {
        const heights = await permissions.evaluate(async (button) => {
            button.click();
            await Promise.resolve();
            const panel = document.querySelector('.permission-editor');
            const animations = panel.getAnimations();
            const samples = [0, 0.5, 1].map((progress) => {
                for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = progress * animation.effect.getTiming().duration;
                }
                return panel.offsetHeight;
            });
            for (const animation of animations) animation.finish();
            return samples;
        });
        const [closed, middle, open] = opening ? heights : heights.reverse();
        assert.equal(closed, 0);
        assert(middle > 0 && middle < open, 'permission editor jumped to its final height');
    }
    await editor.waitFor({ state: 'detached' });
    // WebKit updates existing media queries on the next rendering cycle.
    const reduced = await p.evaluateHandle(() => matchMedia('(prefers-reduced-motion: reduce)'));
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.waitForFunction((query) => query.matches, reduced);
    await permissions.press('Enter');
    assert(await editor.evaluate((el) => el.offsetHeight > 0 && !el.getAnimations().length));
    await permissions.press('Space');
    await editor.waitFor({ state: 'detached' });
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.waitForFunction((query) => !query.matches, reduced);
    await reduced.dispose();
    await button('Public link').click();
    await button('Create public link').waitFor();
    const protect = dialog.getByLabel('Require a password');
    await protect.check();
    await button('Back to sharing').click();
    assert(await button('Public link').evaluate((el) => el === document.activeElement));
    await button('Remove reader').waitFor();
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await dialog.getByText('Shared with reader.').waitFor();
    await p.waitForFunction(
        () => document.querySelector('.share-success')?.innerText === 'Shared with reader.',
    );
    await button('Remove access for reader').waitFor();
    await shot(p, 'shared');
    assert.equal((await api('shares')).length, 0);
    await button('Public link').click();
    assert(await protect.isChecked());
    await protect.uncheck();
    await button('Create public link').click();
    const address = await dialog.getByLabel('Link address').inputValue();
    await button('Done').click();
    await button('I saved the link').click();
    await dialog.waitFor({ state: 'hidden' });
    const folder = listing.getByRole('button', { name: 'Deliverables', exact: true });
    const shared = 'Shared directly with 1 person';
    const people = folder.getByRole('img', { name: shared });
    const chain = folder.getByRole('img', { name: /Your public links/ });
    await people.waitFor();
    await chain.waitFor();
    assert.equal(await people.getAttribute('title'), shared);
    assert.match(await folder.getAttribute('aria-description'), /Shared directly with 1 person/);
    await button('Toggle details').click();
    const details = p.locator('.inspector');
    const recipients = details.locator('.direct-recipients');
    await recipients.getByText('reader', { exact: true }).waitFor();
    await recipients.getByText('View', { exact: true }).waitFor();
    assert.equal(await recipients.locator('.avatar').innerText(), 'R');
    assert.equal(await details.getByText(shared, { exact: true }).count(), 0);
    await details.getByText('1 direct public link', { exact: true }).waitFor();
    // The recipient count stays the same when a grant changes.
    await open('Deliverables');
    await permissions.click();
    await dialog.getByRole('checkbox', { name: 'Upload', exact: true }).check();
    await button('Save permissions').click();
    await button('Permissions for reader, View, Upload').waitFor();
    await button('Cancel').click();
    await recipients.getByText('View, Upload', { exact: true }).waitFor();
    await shot(p, 'indicators');
    await button('Close details').click();

    const reader = await makePage({ viewport: mobile, colorScheme: 'dark' });
    const login = await reader.request.post(url + '/api/v1/login', {
        headers: { 'X-Lunaris': '1' },
        data: { name: 'reader', password },
    });
    assert(login.ok());
    await reader.goto(url + '/');
    await reader.getByLabel('Toggle sidebar').click();
    await reader.getByRole('link', { name: 'Shared with me', exact: true }).click();
    const item = reader.locator('.received-item');
    await item.getByText('Deliverables').waitFor();
    assert.equal(await item.count(), 1);
    assert.equal(await item.locator('span.avatar').innerText(), 'A');
    await shot(reader, 'inbox-mobile');
    const href = await item.getAttribute('href');
    await item.click();
    await reader.waitForURL(url + href);
    await reader.locator('.shared-browser .listing').waitFor();
    await reader.getByRole('button', { name: 'notes.txt', exact: true }).click();
    assert.equal(await reader.locator('.guest-page').count(), 0);
    await reader.getByText('Project notes').waitFor();
    await shot(reader, 'preview-mobile');
    await button('Split view').click();
    const second = p.getByRole('region', { name: 'Second folder' });
    const secondPeople = second.getByRole('img', { name: shared });
    await secondPeople.waitFor();
    await open('Deliverables');
    await remove();
    await button('Cancel').click();
    await chain.waitFor();
    await people.waitFor({ state: 'detached' });
    await secondPeople.waitFor({ state: 'detached' });
    await second.getByRole('img', { name: /Your public links/ }).waitFor();
    await button('Close second pane').click();
    await button('Toggle details').click();
    await details.getByText('Administrator · Full access').waitFor();
    assert.equal(await recipients.count(), 0);
    await button('Close details').click();
    await reader.reload();
    await reader.getByText('This item is no longer available to your account.').waitFor();
    const guest = await makePage();
    await guest.goto(address);
    await guest.getByRole('link', { name: 'notes.txt', exact: true }).waitFor();

    await p.setViewportSize(mobile);
    await p.emulateMedia({ colorScheme: 'dark' });
    await open('Report.txt');
    await field.fill('rea');
    await match.waitFor();
    await shot(p, 'search-mobile');
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await match.click();
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await button('Remove access for reader').waitFor();
    await button('Done').click();
    const report = p.locator('.listing .filename[title="Report.txt"]');
    await report.getByRole('img', { name: shared }).waitFor();
    assert.equal(await report.getByRole('img', { name: /Your public links/ }).count(), 0);
    await button('Toggle details').click();
    await recipients.getByText('reader', { exact: true }).waitFor();
    await recipients.getByText('View', { exact: true }).waitFor();
    await shot(p, 'details-mobile');
    await button('Close details').click();
    await reader.goto(url + '/shared');
    await item.getByText('Report.txt').waitFor();
    await reader.goto(url + (await item.getAttribute('href')));
    await reader.getByText('Report contents').waitFor();
    await shot(reader, 'file-mobile');
    await p.goto(url + '/settings/sharing');
    await button('Remove access for reader').waitFor();
    assert.equal(await p.locator('.sent-shares span.avatar').innerText(), 'R');
    await shot(p, 'sent-mobile');
    await remove();
    assert.equal((await api('direct-shares?sent=1')).length, 0);
    assert.equal((await api('shares')).length, 1);

    await api('admin/user', { name: 'reader2', password });
    await writeFile(join(storage, 'Summary.txt'), 'Summary');
    await p.setViewportSize(desktop);
    await p.goto(url + '/drive/' + vid);
    for (const name of ['Report.txt', 'Summary.txt'])
        await p.getByLabel('Select ' + name, { exact: true }).check();
    await button('More actions for 2 selected items').click();
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await field.fill('rea');
    await dialog.getByRole('option', { name: /reader2/ }).waitFor();
    await field.press('ArrowDown');
    await field.press('Enter');
    await button('Remove reader2').waitFor();
    await field.fill('reader@example.test');
    await match.click();
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await dialog.getByText('Shared with 2 people.').waitFor();
    const sent = await api('direct-shares?sent=1');
    assert.equal(sent.length, 4);
    assert.equal(new Set(sent.map((row) => row.recipient)).size, 2);
    await button('Done').click();
    await button('Grid view').click();
    for (const name of ['Report.txt', 'Summary.txt'])
        await p
            .locator('.grid-view .filename[title="' + name + '"]')
            .getByRole('img', { name: 'Shared directly with 2 people' })
            .waitFor();
    await p.getByLabel('Select Summary.txt', { exact: true }).uncheck();
    await button('Toggle details').click();
    await recipients.getByText('reader2', { exact: true }).waitFor();
    assert.deepEqual(await recipients.locator('bdi').allTextContents(), ['reader', 'reader2']);
    assert.deepEqual(await recipients.locator('small').allTextContents(), ['View', 'View']);
    await button('Close details').click();
    // Local users have no provider photos. Supply one for each side of the share.
    await reader.setViewportSize(desktop);
    for (const [page, path, heading, name] of [
        [p, '/settings/sharing', 'Shared with', 'reader'],
        [reader, '/shared', 'Shared by', 'admin'],
    ]) {
        await page.route(
            (u) => u.pathname === '/api/v1/direct-shares' && u.searchParams.get('pictures') === '1',
            async (route) => {
                const response = await route.fetch();
                const rows = await response.json();
                for (const row of rows) {
                    row.person.picture = row.person.name === name ? '/moon.svg' : '/missing.png';
                    if (row.location) row.location = 'Long folder name/'.repeat(5) + row.location;
                }
                await route.fulfill({ response, json: rows });
            },
        );
        await page.goto(url + path);
        const column = page.locator('.share-columns').getByText(heading, { exact: true });
        await column.waitFor();
        const avatar = page.locator('.share-account img.avatar[src="/moon.svg"]').first();
        await avatar.evaluate((img) => img.decode());
        assert.equal(await avatar.getAttribute('referrerpolicy'), 'no-referrer');
        assert(Math.abs((await avatar.boundingBox()).x - (await column.boundingBox()).x) < 1);
    }
    await p.locator('.share-account').filter({ hasText: 'reader2' }).first().locator('span.avatar').waitFor();
    assert(
        await p
            .locator('.sent-shares .share-location')
            .first()
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await item.getByText('Summary.txt').waitFor();
    assert.equal(await item.count(), 2);
    await reader.getByLabel('Search shared items', { exact: true }).fill('Report');
    assert.equal(await item.count(), 1);
    await item.getByText('Report.txt').waitFor();
});
