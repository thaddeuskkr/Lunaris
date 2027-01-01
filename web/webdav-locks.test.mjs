import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise(
    'webdav-locks',
    async ({ p, shot, api, storage, vid, url, makePage, restart }) => {
        const file = join(storage, 'notes.txt');
        await writeFile(file, 'original');
        const { password } = await api('devices', { label: 'Test mount', volume: vid });
        const prefs = (await api('me')).preferences.transfers;
        await api('preferences/transfers', { ...prefs, policy: 'ask' }, 'PUT');
        const dav = url + '/Projects/notes.txt';
        const auth = 'Basic ' + Buffer.from('lunaris:' + password).toString('base64');
        async function lock() {
            const response = await fetch(dav, {
                method: 'LOCK',
                headers: { Authorization: auth, 'Content-Type': 'application/xml' },
                body: '<lockinfo xmlns="DAV:"><lockscope><exclusive/></lockscope><locktype><write/></locktype></lockinfo>',
            });
            assert.equal(response.status, 200);
            const token = response.headers.get('Lock-Token');
            assert(token);
            return {
                async refresh() {
                    const result = await fetch(dav, {
                        method: 'LOCK',
                        headers: { Authorization: auth, If: '(' + token + ')', Timeout: 'Second-1800' },
                    });
                    assert.equal(result.status, 200);
                },
                async unlock() {
                    const result = await fetch(dav, {
                        method: 'UNLOCK',
                        headers: { Authorization: auth, 'Lock-Token': token },
                    });
                    assert.equal(result.status, 204);
                },
            };
        }
        const button = (name) => p.getByRole('button', { name, exact: true });
        const entry = p.locator('.listing').getByRole('button', { name: 'notes.txt', exact: true });
        const icon = entry.getByRole('img', { name: 'Locked by WebDAV' });
        await p.emulateMedia({ colorScheme: 'light' });
        const root = await p.goto(url + '/');
        assert.match(root.headers()['content-type'], /text\/html/);
        const { protocols } = await api('me');
        assert.equal(protocols.webdav, '/');
        await p.goto(url + '/settings/account');
        const connect = p.getByText('Connect to this server', { exact: true });
        await connect.focus();
        await p.keyboard.press('Enter');
        const connections = p.locator('details').filter({ has: connect });
        const drive = connections.getByRole('combobox', { name: 'Drive', exact: true });
        const sftpPath = connections.getByLabel('SFTP path', { exact: true });
        const copyPath = button('Copy SFTP path');
        assert.equal(await drive.inputValue(), '');
        assert.equal(await connections.getByRole('combobox').count(), 1);
        assert.equal(await sftpPath.inputValue(), '/');
        assert.equal(await copyPath.count(), 1);
        assert.doesNotMatch(await connections.innerText(), /Finder|Sign in as|Check the server host key/);
        assert(!(await connections.innerText()).includes(vid));
        const address = p.getByLabel('WebDAV address', { exact: true });
        assert.equal(await address.inputValue(), url + '/');
        async function checkRows(paired) {
            const rows = await connections.locator('input, select').evaluateAll((fields) =>
                fields.map((field) => {
                    const { top, bottom, left, right } = field.getBoundingClientRect();
                    return { top, bottom, left, right, value: field.value };
                }),
            );
            assert.equal(rows.length, 6);
            const [picker, username, webdav, path, listener, fingerprint] = rows;
            assert.equal(username.value, 'lunaris');
            assert.equal(listener.value, protocols.sftp);
            assert.equal(fingerprint.value, protocols.fingerprint);
            assert(webdav.top >= username.bottom);
            assert(path.top >= webdav.bottom);
            assert(listener.top >= path.bottom);
            for (const [first, second] of [
                [picker, username],
                [listener, fingerprint],
            ]) {
                if (paired) {
                    assert.equal(first.top, second.top);
                    assert(first.right < second.left);
                } else assert(second.top >= first.bottom);
            }
        }
        await p.locator('#app-passwords').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot(p, 'account');
        await checkRows(true);
        await p.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
                value: {
                    writeText: async (value) => {
                        if (window.denyCopy) throw new Error('Clipboard blocked');
                        window.copied = value;
                    },
                },
            });
        });
        const details = [
            ['Username', 'lunaris'],
            ['WebDAV address', url + '/'],
            ['SFTP path', '/'],
            ['SFTP listener', protocols.sftp],
            ['SSH fingerprint', protocols.fingerprint],
        ];
        for (const [label, value] of details) {
            const input = connections.getByLabel(label, { exact: true });
            assert.equal(await input.inputValue(), value);
            const copy = button('Copy ' + label);
            assert.equal(await copy.innerText(), '');
            assert.equal(await copy.getAttribute('title'), 'Copy ' + label);
            assert(await copy.locator('svg').isVisible());
            await copy.click();
            await copy.locator('[data-state="copied"]').waitFor();
            assert.equal(await copy.innerText(), '');
            assert.equal(await p.evaluate(() => window.copied), value);
        }
        await connections
            .locator('button[data-success]')
            .first()
            .waitFor({ state: 'detached', timeout: 2000 });
        await drive.selectOption(vid);
        assert.equal(await sftpPath.inputValue(), '/Projects/');
        assert.equal(await address.inputValue(), url + '/Projects/');
        await copyPath.focus();
        await p.keyboard.press('Enter');
        await connections.getByText('Path copied', { exact: true }).waitFor();
        assert.equal(await p.evaluate(() => window.copied), '/Projects/');
        await button('Copy WebDAV address').click();
        await p.getByText('Address copied').waitFor();
        assert.equal(await p.evaluate(() => window.copied), url + '/Projects/');
        await p.setViewportSize({ width: 375, height: 790 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await drive.selectOption({ label: 'Private files' });
        assert.equal(await address.inputValue(), url + '/Private%20files/');
        assert.equal(await sftpPath.inputValue(), '/Private files/');
        await button('Copy WebDAV address').click();
        await p.getByText('Address copied').waitFor();
        assert.equal(await p.evaluate(() => window.copied), url + '/Private%20files/');
        await p.locator('#app-passwords').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot(p, 'account-phone');
        await checkRows(false);
        await copyPath.click();
        assert.equal(await p.evaluate(() => window.copied), '/Private files/');
        await p.evaluate(() => (window.denyCopy = true));
        await drive.selectOption({ label: 'Second' });
        assert.equal(await address.inputValue(), url + '/Second/');
        await copyPath.click();
        await connections.getByText('Copy the selected path manually.').waitFor();
        const selectedText = (input) =>
            input.evaluate(
                (field) =>
                    field === document.activeElement &&
                    field.value.slice(field.selectionStart, field.selectionEnd),
            );
        assert.equal(await selectedText(sftpPath), '/Second/');
        assert.equal(await p.evaluate(() => window.copied), '/Private files/');
        await shot(p, 'sftp-manual');
        await drive.selectOption('');
        assert.equal(await sftpPath.inputValue(), '/');
        assert.equal(await address.inputValue(), url + '/');
        await connections.getByText('Copy the selected path manually.').waitFor({ state: 'detached' });
        await button('Copy SSH fingerprint').click();
        await connections.getByText('Copy the selected fingerprint manually.').waitFor();
        const fingerprint = connections.getByLabel('SSH fingerprint', { exact: true });
        assert.equal(await selectedText(fingerprint), protocols.fingerprint);
        await p.setViewportSize({ width: 1320, height: 840 });
        await p.emulateMedia({ colorScheme: 'light' });
        await p.goto(url + '/drive/' + vid);
        await entry.waitFor();
        assert.equal(await icon.count(), 0);
        let held = await lock();
        await icon.waitFor({ timeout: 15000 });
        const list = async () => (await api('files?volume=' + vid)).items.find((f) => f.Name === 'notes.txt');
        const before = await list();
        assert(before.WebDAVLockExpires > Date.now());
        await restart();
        assert.equal((await list()).WebDAVLockExpires, before.WebDAVLockExpires);
        const overwrite = await fetch(dav, {
            method: 'PUT',
            headers: { Authorization: auth },
            body: 'overwrite',
        });
        assert.equal(overwrite.status, 423);
        await shot(p, 'list');
        await button('Actions for notes.txt').click();
        const menu = (name) => p.getByRole('menuitem', { name, exact: true });
        await menu('Copy').waitFor();
        for (const action of ['Cut', 'Rename', 'Delete']) assert.equal(await menu(action).count(), 0);
        await p.keyboard.press('Escape');
        await p
            .locator('.body > input[type=file]')
            .first()
            .setInputFiles({
                name: 'notes.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('replacement'),
            });
        await p.getByText('The existing file is locked by WebDAV.').waitFor();
        assert.equal(await button('Replace').count(), 0);
        assert(await button('Skip').isVisible());
        assert(await button('Keep both').isVisible());
        await shot(p, 'upload');
        await button('Cancel').click();
        await entry.click();
        const deadline = p.locator('.viewer .lock-deadline time');
        await deadline.waitFor();
        assert.equal(
            await deadline.getAttribute('datetime'),
            new Date(before.WebDAVLockExpires).toISOString(),
        );
        await p.getByText(/Reload the text after the lock/).waitFor();
        assert.equal(await button('Edit').count(), 0);
        await shot(p, 'preview');
        await held.refresh();
        const renewed = (await list()).WebDAVLockExpires;
        assert(renewed > before.WebDAVLockExpires);
        await p
            .locator('time[datetime="' + new Date(renewed).toISOString() + '"]')
            .waitFor({ timeout: 15000 });
        await p.setViewportSize({ width: 320, height: 640 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await shot(p, 'preview-phone');
        await p.setViewportSize({ width: 1320, height: 840 });
        await p.emulateMedia({ colorScheme: 'light' });
        await held.unlock();
        await deadline.waitFor({ state: 'detached', timeout: 15000 });
        await button('Reload text').click();
        await button('Edit').click();
        const draft = p.getByRole('textbox', { name: 'File contents' });
        await draft.fill('unsaved draft');
        held = await lock();
        await draft.press('Control+s');
        await p.getByText(/file is locked by WebDAV/i).waitFor();
        assert.equal(await draft.inputValue(), 'unsaved draft');
        assert.equal(await readFile(file, 'utf8'), 'original');
        await shot(p, 'blocked');
        await held.unlock();
        await button('Save').click();
        await p.locator('.text-save').getByText('Saved', { exact: true }).waitFor();
        assert.equal(await readFile(file, 'utf8'), 'unsaved draft');
        await button('Back to files').click();
        await entry.waitFor();
        await p.emulateMedia({ colorScheme: 'dark' });
        await button('Grid view').click();
        await p.setViewportSize({ width: 390, height: 730 });
        held = await lock();
        await icon.waitFor({ timeout: 15000 });
        await shot(p, 'phone-grid');
        const { items } = await api('files?volume=' + vid);
        const share = await api('shares', { id: items[0].ID, permissions: 9 });
        const guest = await makePage({ viewport: { width: 390, height: 730 } });
        await guest.goto(share.url);
        await guest.getByText('Locked by WebDAV', { exact: true }).waitFor();
        const remove = guest.getByRole('button', { name: 'Delete file' });
        assert.equal(await remove.count(), 0);
        await shot(guest, 'guest');
        await held.unlock();
        await remove.waitFor({ timeout: 15000 });
        await guest.close();
        await p.bringToFront();
        await icon.waitFor({ state: 'detached', timeout: 15000 });
        await entry.waitFor();
    },
    { webdav: true, sftp: true },
);
