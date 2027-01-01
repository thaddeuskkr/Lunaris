import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise(
    'webdav-locks',
    async ({ p, shot, api, storage, vid, url, makePage, restart }) => {
        const file = join(storage, 'notes.txt');
        await writeFile(file, 'original');
        const { password } = await api('devices', { label: 'Finder', volume: vid });
        const prefs = (await api('me')).preferences.transfers;
        await api('preferences/transfers', { ...prefs, policy: 'ask' }, 'PUT');
        const dav = url + '/' + vid + '/notes.txt';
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
        assert.equal((await api('me')).protocols.webdav, '/');
        await p.goto(url + '/settings/account');
        const connect = p.getByText('Connect to this server', { exact: true });
        await connect.focus();
        await p.keyboard.press('Enter');
        const address = p.getByLabel('WebDAV address', { exact: true });
        assert.equal(await address.inputValue(), url + '/');
        await p.locator('#app-passwords').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot(p, 'account');
        await p.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
                value: {
                    writeText: async (value) => {
                        window.copied = value;
                    },
                },
            });
        });
        await button('Copy WebDAV address').click();
        await p.getByText('Address copied').waitFor();
        assert.equal(await p.evaluate(() => window.copied), url + '/');
        await p.setViewportSize({ width: 375, height: 790 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await p.getByLabel('WebDAV drive').selectOption(vid);
        assert.equal(await address.inputValue(), url + '/' + vid + '/');
        await p.locator('#app-passwords').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot(p, 'account-phone');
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
    { webdav: true },
);
