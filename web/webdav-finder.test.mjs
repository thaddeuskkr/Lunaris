import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise(
    'webdav-finder',
    async ({ p, api, url, vid, shot, restart }) => {
        const { password } = await api('devices', { label: 'Finder test', volume: vid });
        const headers = { Authorization: 'Basic ' + Buffer.from('lunaris:' + password).toString('base64') };
        const finder = async (method) =>
            fetch(url + '/Projects/.DS_Store', {
                method,
                headers: { ...headers, 'User-Agent': 'WebDAVFS/4.0' },
                body: method === 'PUT' ? 'private view' : undefined,
            });
        const put = async (status) => {
            const response = await fetch(url + '/Projects/.DS_Store', {
                method: 'PUT',
                headers,
                body: 'metadata',
            });
            assert.equal(response.status, status);
        };
        const toggle = p.getByRole('checkbox', { name: 'Store Finder metadata separately' });
        const limit = p.getByRole('spinbutton', { name: 'Finder metadata limit (MiB)' });
        const expiry = p.getByRole('spinbutton', { name: 'Expire after (days)' });
        const values = () => Promise.all([limit.inputValue(), expiry.inputValue()]);
        const button = (name) => p.getByRole('button', { name, exact: true });
        const checkLayout = async (name) => {
            const fields = p.locator('.finder-limits');
            await fields.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
            await shot(p, name);
            const hint = await p.locator('#webdav-finder-hint').boundingBox();
            const bar = await p.locator('.save-bar').boundingBox();
            const box = await fields.boundingBox();
            assert(hint.y > 0 && box.y + box.height <= bar.y, 'Finder settings are obscured');
            assert(box.x >= 0 && box.x + box.width <= p.viewportSize().width, 'Finder settings overflow');
        };
        const save = async () => {
            await button('Save').click();
            await button('Save').waitFor({ state: 'hidden' });
        };
        await p.goto(url + '/admin/server');
        assert(await toggle.isChecked());
        assert.deepEqual(await values(), ['256', '90']);
        await put(403);
        assert.equal((await finder('PUT')).status, 201);
        await restart();
        assert.equal(await (await finder('GET')).text(), 'private view');
        await p.reload();
        await toggle.focus();
        await p.keyboard.press('Tab');
        assert(await limit.evaluate((el) => document.activeElement === el));
        await p.keyboard.press('Tab');
        assert(await expiry.evaluate((el) => document.activeElement === el));
        for (const [input, low, high] of [
            [limit, '0', '1048577'],
            [expiry, '-1', '3651'],
        ]) {
            const original = await input.inputValue();
            for (const value of ['', low, '1.5', high]) {
                await input.fill(value);
                assert(!(await input.evaluate((el) => el.validity.valid)));
            }
            await input.fill(original);
        }
        await toggle.press('Space');
        await p.getByText('1 unsaved change', { exact: true }).waitFor();
        await limit.fill('512');
        await expiry.fill('45');
        await p.getByText('3 unsaved changes', { exact: true }).waitFor();
        await checkLayout('desktop');
        await button('Discard').click();
        assert(await toggle.isChecked());
        assert.deepEqual(await values(), ['256', '90']);
        await toggle.uncheck();
        await limit.fill('512');
        const { settings } = await api('admin/settings');
        await api(
            'admin/settings',
            { ...settings, SessionHours: 96, FinderMetadata: { ...settings.FinderMetadata, ExpiryDays: 45 } },
            'PUT',
        );
        await button('Save').click();
        await p.getByText(/Review your merged draft/).waitFor();
        assert(!(await toggle.isChecked()));
        assert.deepEqual(await values(), ['512', '45']);
        await save();
        assert.equal((await api('admin/settings')).settings.SessionHours, 96);
        assert.equal((await finder('GET')).status, 404);
        await put(201);
        await restart();
        await p.setViewportSize({ width: 375, height: 812 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await p.reload();
        assert(!(await toggle.isChecked()));
        assert.deepEqual(await values(), ['512', '45']);
        await toggle.check();
        await expiry.fill('0');
        await checkLayout('mobile');
        await save();
        await put(403);
        const saved = (await api('admin/settings')).settings;
        assert.deepEqual(saved.FinderMetadata, { LimitMiB: 512, ExpiryDays: 0 });
        await limit.fill('128');
        await api('admin/settings', { ...saved, FinderMetadata: { LimitMiB: 768, ExpiryDays: 30 } }, 'PUT');
        await button('Save').click();
        const conflict = p.getByRole('group', { name: 'Finder metadata limit (MiB)' });
        await conflict.getByRole('radio', { name: 'My draft 128' }).check();
        await button('Apply to draft').click();
        assert.deepEqual(await values(), ['128', '30']);
        await save();
        await p.reload();
        assert.deepEqual(await values(), ['128', '30']);
    },
    { webdav: true },
);
