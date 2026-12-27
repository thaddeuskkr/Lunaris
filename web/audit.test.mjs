import { exercise } from './testserver.mjs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
await exercise('audit', async ({ url, p, api, shot, vid, storage }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    await writeFile(join(storage, 'Account.txt'), 'Activity');
    const item = (await api('files?volume=' + vid)).items.find((x) => x.Name === 'Account.txt');
    const link = await api('shares', { id: item.ID, permissions: 3 });
    const secret = link.url.split('/').pop();
    await api('public/' + secret);
    await p.request.get(url + '/api/v1/public/' + secret + '/download');
    await p.goto(url + '/settings/sharing');
    await p
        .getByText(/1 open · 1 download/)
        .first()
        .waitFor();
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Select Account.txt', { exact: true }).check();
    await button('Toggle details').click();
    await p.getByText('Administrator · Full access').waitFor();
    await shot(p, 'access');
    await p.goto(url + '/admin/audit');
    await p.getByRole('heading', { name: 'Audit log' }).waitFor();
    await p.getByText('Create link', { exact: true }).waitFor();
    await shot(p, 'wide');
    await p.setViewportSize({ width: 360, height: 740 });
    await p.getByLabel('Search audit log').fill('account.txt');
    await p.locator('.audit-log li').first().waitFor({ state: 'attached' });
    await p.locator('.audit-log li').first().waitFor();
    await shot(p, 'phone');
    assert.equal(await p.locator('.audit-log li').count(), 1);
    await p.goto(url + '/settings/transfers');
    await p.getByLabel('Upload limit (KiB/s)').fill('640');
    await p.getByLabel('Download limit (KiB/s)').fill('128');
    await button('Save').click();
    await p.locator('.save-bar:not([inert])').waitFor({ state: 'hidden' });
    assert.equal((await api('me')).preferences.transfers.downloadLimit, 128);
    await p.request.get(url + '/api/v1/files/' + item.ID);
    await p.goto(url + '/transfers');
    await p.getByText('Transfer statistics', { exact: false }).first().click();
    await p.getByText('Completed uploads', { exact: true }).waitFor();
    await p.getByText('640 KiB/s up · 128 KiB/s down', { exact: true }).waitFor();
    await shot(p, 'stats');
});
