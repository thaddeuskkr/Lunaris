import { exercise } from './testserver.mjs';
import { join } from 'node:path';
import { readdir, readFile, rename } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

await exercise('transfers', async ({ p, api, shot, url, makePage, storage, vid }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    await p.goto(url + '/settings/account');
    await p.getByText('Create app password', { exact: true }).click();
    await p.getByLabel('Device name').fill('Office laptop');
    await p.locator('[name=volume]').selectOption(vid);
    await shot(p, 'device');
    await button('Generate password').click();
    const secret = p.getByLabel('App password', { exact: true });
    assert((await secret.inputValue()).startsWith('lun_'));
    const copy = button('Copy password');
    assert.equal(await copy.innerText(), '');
    assert.equal(await copy.getAttribute('title'), 'Copy password');
    const field = await secret.boundingBox();
    const icon = await copy.boundingBox();
    assert(icon.x >= field.x + field.width);
    assert.equal(icon.y, field.y);
    assert.equal(icon.height, field.height);
    await p.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => (window.copiedPassword = text) },
        });
    });
    const copyStarted = performance.now();
    await copy.press('Enter');
    await copy.locator('[data-state="copied"]').waitFor();
    assert(await secret.evaluate((input) => window.copiedPassword === input.value));
    assert(await p.getByText(/Save this password now/).isVisible());
    await copy.locator('[data-state="copy"]').waitFor({ timeout: 2000 });
    assert(performance.now() - copyStarted >= 950, 'Keep the copy confirmation for one second');
    await p.evaluate(() => {
        delete window.copiedPassword;
        Object.defineProperty(navigator, 'clipboard', { value: undefined });
    });
    await copy.click();
    await p.getByText('Copy the selected password manually.').waitFor();
    assert(
        await secret.evaluate(
            (input) => input.selectionStart === 0 && input.selectionEnd === input.value.length,
        ),
    );
    await p.evaluate(() => delete navigator.clipboard);
    await button('Done').click();
    await button('Revoke password for Office laptop').click();
    await button('Revoke password').click();
    await button('Revoke password for Office laptop').waitFor({ state: 'hidden' });
    await p.goto(url + '/settings/transfers');
    assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'skip');
    await p.setViewportSize({ width: 375, height: 810 });
    await p.getByText('Completion alerts').scrollIntoViewIfNeeded();
    await shot(p, 'settings-mobile');
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(url + '/drive/' + vid);
    const block = randomBytes(2097152);
    const buffer = Buffer.concat([block, block, randomBytes(32)]);
    const file = { name: 'example.bin', mimeType: 'application/octet-stream', buffer };
    let puts = 0;
    p.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().includes('/uploads/')) puts++;
    });
    const picker = p.locator('.body > input[type=file]').first();
    await picker.setInputFiles(file);
    await p.getByText('Uploaded', { exact: true }).waitFor();
    const toast = p.locator('.toast');
    const action = toast.getByRole('button', { name: 'Show in folder' });
    await action.waitFor();
    async function checkToast(desktop) {
        const text = await toast.locator('.toast-copy').boundingBox();
        const box = await action.boundingBox();
        if (desktop) {
            assert(box.x >= text.x + text.width);
            assert(Math.abs(box.y + box.height / 2 - (text.y + text.height / 2)) < 1);
        } else assert(box.y >= text.y + text.height - 1);
        assert(await toast.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    await shot(p, 'toast');
    await checkToast(true);
    await p.setViewportSize({ width: 375, height: 760 });
    await shot(p, 'toast-mobile');
    await checkToast(false);
    await p.setViewportSize({ width: 1320, height: 840 });
    assert.equal(puts, 2);
    await picker.setInputFiles(file);
    await p.getByText('Identical file already present', { exact: true }).waitFor();
    assert.equal(puts, 2);
    assert.deepEqual(
        (await readdir(storage)).filter((x) => x.endsWith('bin')),
        ['example.bin'],
    );
    await button('Transfers')
        .or(p.getByRole('link', { name: 'Transfers', exact: true }))
        .first()
        .click();
    await p.getByText(/1 skipped/).waitFor();
    await shot(p, 'summary');
    await rename(join(storage, 'example.bin'), join(storage, 'moved.bin'));
    await p
        .locator('.transfer-row')
        .getByRole('button', { name: 'Show in folder', exact: true })
        .first()
        .click();
    await p.getByText(/Item unavailable/).waitFor();
    await button('moved.bin').waitFor();
    assert.equal(await p.locator('.entry.chosen').count(), 0);
    await api('files', { volume: vid, op: 'mkdir', paths: ['submission'] });
    const { folderID } = await api('files?volume=' + vid + '&path=submission');
    const share = await api('shares', { id: folderID, permissions: 4, ttl: 3600 });
    const guest = await makePage({ viewport: { width: 390, height: 830 }, colorScheme: 'dark' });
    let first = 0;
    guest.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().includes('/0?')) first++;
    });
    await guest.goto(share.url);
    await guest.route(
        '**/uploads/*/1?*',
        (route) => route.fulfill({ status: 403, json: { error: 'Interrupted test' } }),
        { times: 1 },
    );
    await guest.locator('input[type=file]').setInputFiles(file);
    await guest.getByText('Interrupted test').waitFor();
    await guest.reload();
    await guest.locator('input[type=file]').setInputFiles(file);
    await guest.getByText('1 of 1 uploaded').waitFor();
    assert.equal(first, 1, 'retransmitted first chunk');
    assert.deepEqual(await readFile(join(storage, 'submission/example.bin')), buffer);
    await shot(guest, 'guest-mobile');

    // Cancel after the server reserves space but before the browser receives the job ID.
    const started = Promise.withResolvers();
    await guest.route(
        '**/uploads?*',
        async (route) => {
            const response = await route.fetch();
            started.resolve({ route, response });
        },
        { times: 1 },
    );
    await guest.locator('input[type=file]').setInputFiles({ ...file, name: 'cancel.bin' });
    const { route, response } = await started.promise;
    const { id } = await response.json();
    const staged = async () => (await readdir(storage)).includes('.lunaris-part-' + id);
    assert(await staged());
    assert.equal((await api('usage')).reserved, buffer.length);
    await guest.getByRole('button', { name: 'Cancel upload of cancel.bin' }).click();
    await route.fulfill({ response });
    await guest.getByText(/^Cancelled/).waitFor();
    assert(!(await staged()), 'Cancelled guest upload kept its staging file');
    assert.equal((await api('usage')).reserved, 0);
});
