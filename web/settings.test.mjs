import { exercise } from './testserver.mjs';
import assert from 'node:assert/strict';

await exercise('settings', async ({ p, api, url, vid, volumes, shot }) => {
    const bar = p.locator('.save-bar:not([inert])');
    const button = (name) => bar.getByRole('button', { name, exact: true });
    const focused = async (field) => assert(await field.evaluate((node) => node === document.activeElement));
    const waitChanges = (n) =>
        bar.getByText(n + ' unsaved change' + (n === 1 ? '' : 's'), { exact: true }).waitFor();
    const dismiss = async () => {
        await button('Discard').click();
        await bar.waitFor({ state: 'hidden' });
    };
    const save = async (name = 'Save') => {
        await button(name).click();
        await bar.waitFor({ state: 'hidden' });
    };
    const home = volumes.find((v) => v.Personal).ID;
    const rules = (id) => api('rules?volume=' + id);
    const retention = p.getByLabel('Keep deleted files');
    const dedup = p.getByRole('combobox', { name: 'Deduplication', exact: true });
    const chooseHardLinks = async () => {
        await dedup.focus();
        await dedup.selectOption('hardlink');
        const warning = p.getByText(/Editing a linked file in place/);
        await warning.waitFor();
        await waitChanges(1);
        const hint = await warning.locator('..').boundingBox();
        assert(hint.y + hint.height <= (await bar.boundingBox()).y, 'Save bar covers warning');
        assert(await warning.evaluate((el) => el.scrollWidth <= el.clientWidth), 'Warning clipped');
    };
    const organize = p.getByLabel('Organize browser');
    const desktop = p.getByLabel('Desktop notification');
    const sound = p.getByLabel('Play a sound');
    await p.context().grantPermissions(['notifications'], { origin: url });
    const stored = () =>
        p.evaluate(() =>
            JSON.parse(
                localStorage.getItem(
                    Object.keys(localStorage).find((k) => k.startsWith('transfer-alerts:')),
                ) || 'null',
            ),
        );
    await p.goto(url + '/settings/transfers');
    const expiry = await p.getByLabel('Expire new uploads').boundingBox();
    const limit = await p.getByLabel('Download limit (KiB/s)').boundingBox();
    assert(Math.abs(expiry.x - limit.x) < 1, 'Transfer settings columns should line up');
    await sound.press('Space');
    await p.keyboard.press('Tab');
    await focused(button('Discard'));
    await p.keyboard.press('Enter');
    await bar.waitFor({ state: 'hidden' });
    await focused(sound);
    assert(!(await sound.isChecked()));
    await sound.check();
    await waitChanges(1);
    assert.equal(await stored(), null);
    await desktop.check();
    await p.getByLabel('Name conflicts').selectOption('fail');
    await waitChanges(3);
    await dismiss();
    assert(!(await sound.isChecked()) && !(await desktop.isChecked()));
    assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'skip');
    await sound.check();
    await desktop.check();
    await waitChanges(2);
    await shot(p, 'alerts');
    await save();
    await focused(desktop);
    assert.deepEqual(await stored(), { desktop: true, sound: true });
    await p.reload();
    await sound.waitFor();
    if ((await p.evaluate(() => Notification.permission)) === 'denied')
        await p.getByText(/Desktop alerts are blocked/).waitFor();
    assert((await sound.isChecked()) && (await desktop.isChecked()));
    await p.getByLabel('Name conflicts').selectOption('fail');
    await desktop.uncheck();
    await waitChanges(2);
    await p.route(
        '**/api/v1/preferences/transfers',
        (r) => r.fulfill({ status: 409, json: { error: 'Simulated save failure' } }),
        { times: 1 },
    );
    await button('Save').click();
    await p.getByText('Simulated save failure').waitFor();
    await waitChanges(2);
    assert.equal((await stored()).desktop, true);
    await save();
    assert.equal((await stored()).desktop, false);
    assert.equal((await api('me')).preferences.transfers.policy, 'fail');
    await sound.press('Space');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await focused(button('Save'));
    await p.keyboard.press('Enter');
    await bar.waitFor({ state: 'hidden' });
    await focused(sound);
    assert.equal((await stored()).sound, false);
    await p.goto(url + '/settings/account');
    await p.getByText('This session').waitFor();
    assert.equal(await p.locator('.drive-rules').count(), 0);
    await p.getByRole('link', { name: 'Private files', exact: true }).click();
    await p.waitForURL(url + '/settings/private-files');
    await p.reload();
    await retention.waitFor();
    await p.getByText(/Deletions are permanent/).waitFor();
    await p.getByText('Keeps the chosen folder.').waitFor();
    assert.equal(await dedup.inputValue(), 'inherit');
    await chooseHardLinks();
    await shot(p, 'private-hard-links');
    await dismiss();
    assert.equal(await dedup.inputValue(), 'inherit');
    await retention.selectOption('90');
    await organize.selectOption('month');
    await waitChanges(2);
    assert.equal((await rules(home)).Retention, 0);
    await dismiss();
    assert.equal(await retention.inputValue(), 'inherit');
    assert.equal(await organize.inputValue(), 'inherit');
    await retention.selectOption('7');
    await dedup.selectOption('disabled');
    await waitChanges(2);
    await save();
    assert.equal((await rules(home)).Retention, 7);
    assert.equal((await rules(home)).Deduplication, 'disabled');
    await api('admin/group', { name: 'Staff' });
    await p.goto(url + '/admin/volumes');
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    const expand = async () => {
        if (!(await retention.isVisible()))
            await p.locator('summary').filter({ hasText: 'Drive rules' }).click();
    };
    await expand();
    assert.equal(await dedup.inputValue(), 'automatic');
    await retention.selectOption('30');
    await p.getByLabel('Let readers see').check();
    await waitChanges(2);
    await p.getByRole('button', { name: 'Access', exact: true }).click();
    await bar.waitFor({ state: 'hidden' });
    await p.getByRole('button', { name: 'Details', exact: true }).click();
    await waitChanges(2);
    await dismiss();
    await expand();
    assert.equal(await retention.inputValue(), '0');
    assert(!(await p.getByLabel('Let readers see').isChecked()));
    await retention.selectOption('7');
    await button('Discard').press('Enter');
    await p.locator('.save-bar').waitFor({ state: 'detached' });
    await p.locator('.drive-rules select:focus').waitFor();
    await focused(retention);
    assert.equal((await rules(vid)).Retention, 0);
    await p.setViewportSize({ width: 375, height: 760 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await chooseHardLinks();
    await shot(p, 'shared-hard-links');
    await save('Save details');
    assert.equal((await rules(vid)).Deduplication, 'hardlink');
    assert.equal((await rules(home)).Deduplication, 'disabled');
    await expand();
    await dedup.selectOption('automatic');
    await p.getByText(/Existing hard links stay linked/).waitFor();
    await dismiss();
    await expand();
    assert.equal(await dedup.inputValue(), 'hardlink');
    await retention.selectOption('7');
    await p.getByLabel('Let readers see').check();
    await waitChanges(2);
    await shot(p, 'draft-mobile');
    await p.locator('input[name=root]').fill('/different/path');
    await p.getByText(/Cancel this directory change/).waitFor();
    await p.getByRole('button', { name: 'Cancel', exact: true }).click();
    await waitChanges(2);
    await p.getByRole('button', { name: 'Access', exact: true }).click();
    await p
        .getByRole('group', { name: 'Staff', exact: true })
        .getByRole('checkbox', { name: 'List' })
        .check();
    await button('Save access').waitFor();
    await bar.getByText('Details also unsaved').waitFor();
    await shot(p, 'access-draft');
    await p.getByRole('button', { name: 'Details', exact: true }).click();
    await p.locator('input[name=name]').fill('Archive');
    await waitChanges(3);
    await bar.getByText('Access also unsaved').waitFor();
    await save('Save details');
    assert.equal((await rules(vid)).Retention, 7);
    assert.equal((await rules(vid)).Deduplication, 'hardlink');
    assert.equal((await rules(vid)).Live, true);
    assert.equal((await api('me')).volumes.find((v) => v.ID === vid).Name, 'Archive');
    await expand();
    assert.equal(await retention.inputValue(), '7');
    assert(await p.getByLabel('Let readers see').isChecked());
    await retention.selectOption('30');
    await waitChanges(1);
    await save('Save details');
    assert.equal((await rules(vid)).Retention, 30);
    await p.getByRole('button', { name: 'Access', exact: true }).click();
    await dismiss();
    assert.equal((await rules(vid)).Retention, 30);

    await p.setViewportSize({ width: 320, height: 568 });
    await p.goto(url + '/admin/settings');
    await p.getByRole('heading', { name: 'Appearance', exact: true }).waitFor();
    const accent = p.getByLabel('Accent hex', { exact: true });
    await accent.fill('x');
    const hint = p.getByText('Use six hex digits.', { exact: true });
    await hint.waitFor();
    await shot(p, 'accent-error');
    const top = (await p.locator('.admin-page').boundingBox()).y;
    const bottom = (await bar.boundingBox()).y;
    for (const node of [accent, hint]) {
        const rect = await node.boundingBox();
        assert(
            rect.y >= top && rect.y + rect.height <= bottom,
            'Accent field and validation must remain above Save',
        );
    }
    await button('Save').press('Enter');
    await p.locator('.admin-save [role="alert"]').waitFor();
    await focused(accent);
    await dismiss();
    await focused(accent);

    // A closed disclosure must open and focus the invalid field even with motion enabled.
    await p.setViewportSize({ width: 375, height: 812 });
    await p.goto(url + '/admin/sign-in');
    await p.getByLabel('Enable OpenID Connect').check();
    await p.locator('[name=issuer]').fill('https://id.example.com');
    await p.locator('[name=client]').fill('files');
    const disclosure = p.getByText('Claims and scopes', { exact: true });
    await disclosure.click();
    const scopes = p.locator('[name=scopes]');
    await scopes.fill('profile');
    await disclosure.click();
    await scopes.waitFor({ state: 'hidden' });
    await button('Save').click();
    await p.locator('[name=scopes]:focus').waitFor();
    const box = await scopes.boundingBox();
    assert(box.y >= (await p.locator('.admin-page').boundingBox()).y);
    assert(box.y + box.height <= (await bar.boundingBox()).y);
});
