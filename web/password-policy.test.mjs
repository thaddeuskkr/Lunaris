import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('password-policy', async ({ p, url, api, vid, storage, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const save = async () => {
        await button('Save').click();
        // The button changes to “Saving…” before the server commits the draft.
        await p.locator('.save-bar').waitFor({ state: 'detached' });
    };
    const accounts = p.getByRole('group', { name: 'Local accounts' });
    const links = p.getByRole('group', { name: 'Shared links' });
    const length = accounts.getByLabel('Minimum length (bytes)');
    const linkLength = links.getByLabel('Minimum length (bytes)');
    const valid = (input) => input.evaluate((el) => el.validity.valid);
    const settings = async () => (await api('admin/settings')).settings;
    await p.goto(url + '/admin/sign-in');
    assert.equal(await length.inputValue(), '12');
    assert.equal(await linkLength.inputValue(), '12');
    assert.equal(await p.locator('.password-policies :checked').count(), 0);
    for (const bad of ['', '7', '12.5', '73']) {
        await length.fill(bad);
        assert.equal(await valid(length), false);
    }
    await button('Discard').click();
    assert.equal(await length.inputValue(), '12');
    await length.fill('14');
    await accounts.getByLabel('Require an uppercase letter').check();
    await accounts.getByLabel('Require a lowercase letter').check();
    await accounts.getByLabel('Require a digit').check();
    await linkLength.fill('18');
    await shot(p, 'desktop');

    // A concurrent admin changes the same minimum and a separate checkbox.
    const current = await settings();
    await api(
        'admin/settings',
        {
            ...current,
            PasswordPolicies: {
                Accounts: { ...current.PasswordPolicies.Accounts, MinBytes: 16, Symbol: true },
                SharedLinks: { ...current.PasswordPolicies.SharedLinks, Digit: true },
            },
        },
        'PUT',
    );
    await button('Save').click();
    await p
        .getByRole('group', { name: 'Local accounts · Minimum length' })
        .getByRole('radio', { name: 'My draft 14 bytes' })
        .check();
    await button('Apply to draft').click();
    assert.equal(await accounts.locator(':checked').count(), 4);
    await save();
    const policies = {
        Accounts: { MinBytes: 14, Uppercase: true, Lowercase: true, Digit: true, Symbol: true },
        SharedLinks: { MinBytes: 18, Uppercase: false, Lowercase: false, Digit: true, Symbol: false },
    };
    assert.deepEqual((await settings()).PasswordPolicies, policies);
    assert.deepEqual((await api('me')).passwordPolicies, policies);
    await p.setViewportSize({ width: 375, height: 760 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await p.reload();
    assert.equal(await length.inputValue(), '14');
    assert.equal(await linkLength.inputValue(), '18');
    await shot(p, 'mobile');
    await linkLength.fill('19');
    await save();
    assert.deepEqual((await settings()).PasswordPolicies.Accounts, policies.Accounts);

    await p.goto(url + '/settings/account');
    await p.getByText('Change local password').click();
    const password = p.getByLabel('New password', { exact: true });
    for (const bad of [
        'a long password',
        'Abcdefghijk1!',
        'Abcdefghijklm1 ',
        'Äabcdefg٣€' + 'z'.repeat(59),
    ]) {
        await password.fill(bad);
        assert.equal(await valid(password), false);
    }
    await password.fill('Äabcdefg٣€');
    assert(await valid(password));
    await password.fill('');

    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(url + '/admin/users');
    await p.locator('.admin-list button').filter({ hasText: 'admin' }).click();
    const reset = p.getByLabel('New password (optional)');
    assert(await valid(reset));
    await reset.fill('a long password');
    assert.equal(await valid(reset), false);
    await reset.fill('');

    await writeFile(join(storage, 'A.txt'), 'Contents');
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Actions for A.txt', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await p.getByRole('button', { name: 'Public link', exact: true }).click();
    await p.getByText('Require a password').click();
    const link = p.getByLabel('Link password');
    await link.fill('a long password without digits');
    assert.equal(await valid(link), false);
    await link.fill('Äabcdefg٣€');
    assert.equal(await valid(link), false);
    await link.fill('a long password with 1 digit');
    assert(await valid(link));
});
