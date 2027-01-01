import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('versions', async ({ p, url, vid, api, storage, shot, makePage }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const hiddenRefresh = async () => assert.equal(await button('Refresh history').count(), 0);
    const history = url + '/history';
    await p.goto(history);
    await p.getByRole('heading', { name: 'No drives are keeping history' }).waitFor();
    const retention = (page) => page.getByRole('link', { name: 'Set retention for Private files' });
    await retention(p).waitFor();
    await p.getByText(/Administration → Volumes/).waitFor();
    await hiddenRefresh();
    assert.equal(await p.getByLabel('Search trash and versions').count(), 0);
    await shot(p, 'off');
    await retention(p).click();
    await p.waitForURL(url + '/settings/private-files');
    await p.getByLabel('Keep deleted files and previous versions').waitFor();

    const rules = 'rules?volume=' + vid;
    await api(rules, { ...(await api(rules)), Retention: 30 }, 'PUT');
    const member = await makePage();
    const account = { name: 'member', password: randomBytes(18).toString('hex') };
    await api('admin/user', account);
    const login = await member.request.post(url + '/api/v1/login', {
        headers: { 'X-Lunaris': '1' },
        data: account,
    });
    assert(login.ok());
    await member.goto(history);
    await member.getByText(/Ask an administrator to enable retention/).waitFor();
    await retention(member).waitFor();
    assert.equal(await member.getByText(/Administration → Volumes/).count(), 0);
    await member.goto(history + '?volume=' + vid);
    await member.getByText(/History for this drive is unavailable/).waitFor();
    assert.equal(await member.getByText('Projects').count(), 0);
    await member.close();
    const path = 'progress.txt';
    for (const data of ['first', 'again', 'third', 'final']) {
        await writeFile(join(storage, path), data);
        await api('files', { volume: vid, op: 'delete', paths: [path] });
    }
    await writeFile(join(storage, path), 'versions');
    const body = Buffer.from('new');
    const { id } = await api('uploads', {
        volume: vid,
        path,
        size: body.length,
        mtime: Date.now(),
        policy: 'replace',
        chunk: 2097152,
        hashes: [createHash('sha256').update(body).digest('hex')],
    });
    await api('uploads/' + id + '/0', body, 'PUT');
    await api('uploads/' + id + '/finish', {}, 'POST');
    const { items } = await api('history?volume=' + vid);
    assert.equal(items.length, 5);
    assert.equal(items[0].kind, 'version');

    await p.goto(history + '?volume=unknown');
    await p.getByText(/History for this drive is unavailable/).waitFor();
    await hiddenRefresh();
    await p.getByLabel('History drive').selectOption(vid);
    const rows = p.locator('[data-history-row]');
    await rows.nth(4).waitFor();
    const dialog = p.getByRole('dialog');
    await button('Delete all').click();
    await dialog.getByText('Permanently delete 5 items?').waitFor();
    await dialog.getByText('4 deleted items and 1 previous version from Projects.').waitFor();
    await shot(p, 'review-all');
    await button('Cancel').click();
    await rows.last().getByRole('checkbox').check();
    await button('Versions').click();
    await rows.nth(1).waitFor({ state: 'detached' });
    await button('Delete all').click();
    await dialog.getByText('Permanently delete 1 item?').waitFor();
    await dialog.getByText('1 previous version from Projects.').waitFor();
    await button('Cancel').click();
    await button('All').click();
    await rows.nth(4).waitFor();
    assert.equal(await rows.locator(':checked').count(), 0);
    const prompts = new Set();
    const descriptions = new Set();
    for (let n = 0; n < items.length; n++) {
        const row = rows.nth(n);
        const action = row.getByRole('button', { name: 'Restore', exact: true });
        const purge = row.getByRole('button', { name: /^Delete permanently/ });
        const description = await action.getAttribute('aria-describedby');
        assert(description && description === (await purge.getAttribute('aria-describedby')));
        const described = await action.evaluate((button) =>
            button
                .getAttribute('aria-describedby')
                .split(' ')
                .map((id) => document.getElementById(id).innerText)
                .join(' '),
        );
        const check = (text) => {
            assert(text.includes('Projects') && text.includes(path) && text.includes('admin'), text);
            assert.match(text, /\d{1,2}:\d\d:\d\d/);
            assert(text.includes(items[n].kind === 'version' ? 'Replaced' : 'Deleted'));
            assert(text.includes(items[n].size + ' B'));
        };
        check(described);
        descriptions.add(described);
        await purge.press('Enter');
        await dialog.waitFor();
        const prompt = await dialog.innerText();
        check(prompt);
        prompts.add(prompt);
        if (n === 0) await shot(p, 'confirm');
        await p.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
    }
    assert.equal(prompts.size, items.length);
    assert.equal(descriptions.size, items.length);
    await shot(p, 'list');
    await p.setViewportSize({ width: 320, height: 568 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await rows
        .first()
        .getByRole('button', { name: /^Delete permanently/ })
        .click();
    await shot(p, 'confirm-mobile');
    await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
    await rows.nth(4).waitFor({ state: 'detached' });
    const focused = async (index, action) => {
        await rows
            .nth(index)
            .locator('[data-action="' + action + '"]:focus')
            .waitFor();
    };
    await focused(0, 'purge');
    await shot(p, 'mobile');
    const restore = async (index, count) => {
        await rows.nth(index).getByRole('button', { name: 'Restore' }).press('Enter');
        await rows.nth(count - 1).waitFor({ state: 'detached' });
    };
    await restore(1, 4);
    await focused(1, 'restore');
    await restore(2, 3);
    await focused(1, 'restore');

    // A delayed response must not pull focus out of the search field.
    await p.setViewportSize({ width: 1320, height: 840 });
    const search = p.getByLabel('Search trash and versions');
    await p.route(
        '**/api/v1/history/*',
        async (route) => {
            await search.focus();
            await route.continue();
        },
        { times: 1 },
    );
    await restore(0, 2);
    assert(await search.evaluate((el) => el === document.activeElement));
    await restore(0, 1);
    await p.locator('h2:focus').filter({ hasText: 'No deleted items or previous versions.' }).waitFor();
    assert.equal((await api('history?volume=' + vid)).items.length, 0);
});
