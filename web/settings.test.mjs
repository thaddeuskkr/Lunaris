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
    await p.locator('summary').filter({ hasText: 'Private files' }).click();
    await retention.selectOption('90');
    await organize.selectOption('month');
    await waitChanges(2);
    assert.equal((await rules(home)).Retention, 0);
    await dismiss();
    assert.equal(await retention.inputValue(), '0');
    assert.equal(await organize.inputValue(), '');
    await retention.selectOption('7');
    await waitChanges(1);
    await save();
    assert.equal((await rules(home)).Retention, 7);
    await api('admin/group', { name: 'Staff' });
    await p.goto(url + '/admin/volumes');
    await p.locator('.admin-list button').filter({ hasText: 'Projects' }).click();
    const expand = async () => {
        if (!(await retention.isVisible()))
            await p.locator('summary').filter({ hasText: 'Drive rules' }).click();
    };
    await expand();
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
});
