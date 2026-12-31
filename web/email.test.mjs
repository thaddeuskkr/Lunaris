import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { exercise } from './testserver.mjs';

await exercise('email', async ({ p, api, shot, url, vid, storage, makePage }) => {
    const mail = [];
    const listener = createServer((socket) => {
        const lines = createInterface({ input: socket, crlfDelay: Infinity });
        let body;
        socket.write('220 test ready\r\n');
        lines.on('line', (line) => {
            if (body && line !== '.') {
                body.push(line);
                return;
            }
            if (body) {
                mail.push(body.join('\n'));
                body = undefined;
            }
            if (line === 'QUIT') {
                socket.end('221 Bye\r\n');
                return;
            }
            if (line === 'DATA') {
                body = [];
                socket.write('354 Continue\r\n');
                return;
            }
            socket.write('250 OK\r\n');
        });
    }).listen(0, '127.0.0.1');
    await once(listener, 'listening');
    try {
        const button = (page, name) => page.getByRole('button', { name, exact: true });
        const label = (name) => p.getByLabel(name, { exact: true }).last();
        const desktop = p.viewportSize();
        const mobile = { width: 375, height: 812 };
        await p.goto(url + '/admin/email');
        await label('Email people when items are shared').check();
        await label('Sender name').fill('Lunaris');
        await label('From address').fill('files@example.test');
        await button(p, 'Add server').click();
        await p.getByRole('combobox', { name: 'Encryption' }).selectOption('local');
        await label('Host').fill('127.0.0.1');
        await label('Port').fill(String(listener.address().port));
        await button(p, 'Add server').click();
        await label('Host').fill('smtp.example.test');
        await label('Username').fill('files@example.test');
        await label('Password').fill('local-test-secret');
        await shot(p, 'admin');
        await button(p, 'Save').click();
        await p.getByText('Email settings saved.').waitFor();
        await p.reload();
        await label('Recipient').fill('test@example.test');
        await button(p, 'Send test').click();
        await p.getByText(/accepted the test email/).waitFor();
        assert.equal(mail.length, 1);
        const stored = await api('admin/email');
        assert.equal(stored.settings.Servers[1].HasPassword, true);
        assert(!JSON.stringify(stored).includes('local-test-secret'));
        await p.setViewportSize(mobile);
        await p.emulateMedia({ colorScheme: 'dark' });
        await shot(p, 'admin-mobile');
        await p.setViewportSize(desktop);
        await p.emulateMedia({ colorScheme: 'light' });
        const password = 'test account secret';
        await api('admin/user', { name: 'Alex', email: 'alex@example.test', password });
        await writeFile(join(storage, 'Report.txt'), 'Report contents');
        await p.goto(url + '/drive/' + vid);
        await button(p, 'Actions for Report.txt').click();
        await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
        const dialog = p.getByRole('dialog');
        const field = dialog.getByRole('combobox', {
            name: 'Share (Username or email address)',
            exact: true,
        });
        await field.waitFor();
        assert.equal(await dialog.locator('label[for=share-user-search]').innerText(), 'Share');
        await field.fill('alex@ex');
        await dialog.getByRole('option', { name: /Alex.*alex@example.test/ }).click();
        assert(!/OpenID Connect|Local account/.test(await dialog.innerText()));
        const permissions = dialog.getByRole('button', { name: /Permissions for Alex/ });
        await permissions.click();
        await dialog.getByText('Edit or replace existing files and change shared markings').waitFor();
        assert(await dialog.getByLabel('View', { exact: true }).isChecked());
        for (const name of ['Edit', 'Move', 'Delete', 'Share'])
            assert(!(await dialog.getByRole('checkbox', { name, exact: true }).isChecked()));
        await dialog.getByRole('checkbox', { name: 'Edit' }).check();
        await dialog.getByRole('checkbox', { name: 'Share' }).check();
        await shot(p, 'permissions');
        await button(dialog, 'Share').click();
        await dialog.getByText('Shared with Alex.').waitFor();
        // WebKit reports empty innerText while the confirmation's parent is still zero-height.
        await p.waitForFunction(
            () => document.querySelector('.share-success')?.innerText === 'Shared with Alex.',
        );
        await permissions.click();
        await dialog.getByRole('checkbox', { name: 'Move' }).check();
        await button(p, 'Save permissions').click();
        await p.getByRole('button', { name: /Permissions for Alex, View, Edit, Move, Share/ }).waitFor();
        await permissions.click();
        await p.setViewportSize(mobile);
        await p.emulateMedia({ colorScheme: 'dark' });
        await shot(p, 'grant-mobile');
        assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
        const reader = await makePage({ viewport: mobile, colorScheme: 'dark' });
        assert(
            (
                await reader.request.post(url + '/api/v1/login', {
                    headers: { 'X-Lunaris': '1' },
                    data: { name: 'Alex', password },
                })
            ).ok(),
        );
        const [grant] = await api('direct-shares?sent=1');
        assert.equal(grant.rights, 23);
        assert(mail[1].includes('alex@example.test'));
        await reader.goto(url + '/shared/' + grant.id);
        await button(reader, 'Actions for Report.txt').click();
        await shot(reader, 'actions-mobile');
        assert.equal(await reader.getByRole('menuitem', { name: 'Delete original' }).count(), 0);
        await reader.getByRole('menuitem', { name: 'Share', exact: true }).click();
        await reader
            .getByRole('combobox', { name: 'Share (Username or email address)', exact: true })
            .waitFor();
        await reader.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
        await button(reader, 'Edit').click();
        const text = reader.getByLabel('File contents');
        await text.waitFor();
        assert.equal(await text.inputValue(), 'Report contents');
        await text.fill('Updated report');
        await button(reader, 'Save').click();
        await reader.getByText('Updated report', { exact: true }).waitFor();
        await button(p, 'Transfer ownership').click();
        await button(p, 'Request transfer').click();
        await p.getByText('Awaiting acceptance').waitFor();
        await reader.goto(url + '/shared');
        await button(reader, 'Accept').waitFor();
        await shot(reader, 'request-mobile');
        await button(reader, 'Accept').click();
        await button(reader, 'Accept ownership').click();
        await reader.getByText(/Files and folders people share/).waitFor();
        assert.equal(mail.length, 3);
        const me = await (await reader.request.get(url + '/api/v1/me')).json();
        const home = me.volumes.find((v) => v.Personal);
        await reader.goto(url + '/drive/' + home.ID);
        await reader.getByText('Report.txt', { exact: true }).first().waitFor();
        assert.equal((await api('direct-shares?sent=1')).length, 0);
    } finally {
        listener.close();
    }
});
