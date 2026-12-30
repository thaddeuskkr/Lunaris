import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('public-download', async ({ p, api, shot, makePage, storage, url, vid }) => {
    const name = '東京 #1 + 50%.txt';
    const content = 'File for another app';
    const mobile = { width: 375, height: 667 };
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    const dialog = p.getByRole('dialog');
    const address = dialog.getByLabel('Link address');
    const toggle = dialog.getByRole('checkbox', { name: /Direct download link/ });
    await mkdir(join(storage, 'Team', 'Set #1'), { recursive: true });
    await writeFile(join(storage, name), content);
    await writeFile(join(storage, 'Team', 'Set #1', name), 'Nested');
    await p.goto(url + '/drive/' + vid);
    await p.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (href) => (window.copied = href) },
        }),
    );
    const share = async () => {
        await button(p, 'Actions for ' + name).click();
        await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
        await button(p, 'Public link').click();
    };
    await share();
    await button(p, 'Create public link').click();
    const pageURL = await address.inputValue();
    assert(pageURL.startsWith(url + '/s/'));
    assert(!(await toggle.isChecked()));
    await toggle.press('Space');
    const direct = await address.inputValue();
    const prefix = pageURL.replace('/s/', '/api/v1/public/') + '/download/';
    assert(direct.startsWith(prefix));
    assert.equal(decodeURIComponent(direct.slice(prefix.length)), name);
    await dialog.getByRole('img', { name: 'Scan to download file' }).waitFor();
    await shot(p, 'creator');
    await p.setViewportSize(mobile);
    await p.emulateMedia({ colorScheme: 'dark' });
    await shot(p, 'creator-mobile');
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await button(p, 'Copy download link').click();
    assert.equal(await p.evaluate(() => window.copied), direct);
    await toggle.uncheck();
    assert.equal(await address.inputValue(), pageURL);
    await button(p, 'Done').click();
    await dialog.waitFor({ state: 'hidden' });

    const response = await fetch(direct, { redirect: 'error' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /^attachment;/);
    assert.equal(await response.text(), content);
    const visitor = await makePage({ viewport: mobile, colorScheme: 'dark' });
    await visitor.goto(pageURL);
    const download = visitor.getByRole('link', { name: 'Download', exact: true });
    const open = button(visitor, 'Direct download link');
    await open.waitFor();
    await shot(visitor, 'guest-mobile');
    const pending = visitor.waitForEvent('download');
    await download.click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), name);
    assert.equal(await readFile(await file.path(), 'utf8'), content);
    await open.click();
    const guestDialog = visitor.getByRole('dialog');
    const guestURL = await guestDialog.getByLabel('Link address').inputValue();
    assert.equal(guestURL, direct);
    await shot(visitor, 'dialog-mobile');
    assert(await guestDialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await button(visitor, 'Done').click();

    const [link] = await api('shares');
    await api('shares/' + link.id, { permissions: 1 }, 'PUT');
    assert.equal((await fetch(guestURL)).status, 403);
    await open.click();
    await visitor.getByText(/Download unavailable/).waitFor();
    assert.equal(await guestDialog.count(), 0);
    await visitor.reload();
    await visitor.getByText(content).waitFor();
    assert.equal(await open.count(), 0);
    assert.equal(await download.count(), 0);

    await share();
    await dialog.getByRole('checkbox', { name: 'Download', exact: true }).uncheck();
    await button(p, 'Create public link').click();
    await address.waitFor();
    assert.equal(await toggle.count(), 0);
    await button(p, 'Done').click();
    await button(p, 'Revoke and close').click();
    await dialog.waitFor({ state: 'hidden' });

    const { folderID } = await api('files?volume=' + vid + '&path=Team');
    const folder = await api('shares', { id: folderID, permissions: 3 });
    await visitor.setViewportSize({ width: 1280, height: 800 });
    await visitor.emulateMedia({ colorScheme: 'light' });
    await visitor.goto(folder.url);
    await visitor.getByRole('link', { name: 'Set #1', exact: true }).click();
    const row = visitor.getByRole('link', { name: 'Download ' + name, exact: true });
    const path = await row.getAttribute('href');
    assert(path.endsWith('/download/Set%20%231/' + encodeURIComponent(name)));
    assert.equal(await (await fetch(url + path)).text(), 'Nested');
    await visitor.getByRole('link', { name, exact: true }).click();
    await open.click();
    assert.equal(await guestDialog.getByLabel('Link address').inputValue(), url + path);
    await guestDialog.getByText(/access to all shared files/).waitFor();
    await shot(visitor, 'folder');
    await api('shares/' + folder.id, { permissions: 2 }, 'PUT');
    await visitor.goto(folder.url);
    await visitor.reload();
    await visitor.getByText('Download a specific file').click();
    const known = visitor.getByLabel('File path');
    await known.fill('../' + name);
    await open.click();
    await visitor.getByText(/Enter a file path relative/).waitFor();
    await known.fill('Set #1/' + name);
    await open.click();
    assert.equal(await guestDialog.getByLabel('Link address').inputValue(), url + path);
    assert.equal(await visitor.locator('.guest-files').count(), 0);

    const { items } = await api('files?volume=' + vid);
    const nested = await api('files?volume=' + vid + '&path=Team/Set%20%231');
    const password = 'Test selection unlock';
    const selection = await api('shares', {
        ids: [items.find((it) => it.Name === name).ID, nested.items[0].ID],
        permissions: 2,
        password,
    });
    await visitor.goto(selection.url);
    await visitor.getByLabel('Link password').fill(password);
    await button(visitor, 'Unlock').click();
    await visitor.getByText('Download a specific file').click();
    await known.fill(selection.aliases[1]);
    await open.click();
    const aliasLink = await guestDialog.getByLabel('Link address').inputValue();
    assert.equal(decodeURIComponent(new URL(aliasLink).pathname.split('/').at(-1)), selection.aliases[1]);
    assert.equal((await fetch(aliasLink)).status, 403);
    assert.equal(await (await visitor.request.get(aliasLink)).text(), 'Nested');
});
