import { exercise } from './testserver.mjs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

await exercise('upload-inactivity', async ({ p, url, api, vid, makePage, shot }) => {
    p.setDefaultTimeout(20000);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const field = p.getByRole('spinbutton', { name: 'Inactive upload cleanup (days)' });
    const settings = async () => (await api('admin/settings')).settings;
    const save = async () => {
        await button('Save').click();
        await button('Save').waitFor({ state: 'hidden' });
    };
    await p.goto(url + '/admin/server');
    assert.equal(await field.inputValue(), '7');
    await field.scrollIntoViewIfNeeded();
    await shot(p, 'desktop');
    for (const bad of ['-1', '1.5', '3651', '']) {
        await field.fill(bad);
        assert.equal(await field.evaluate((el) => el.validity.valid), false);
    }
    await field.fill('0');
    await save();
    await p.reload();
    assert.equal(await field.inputValue(), '0');
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await field.fill('14');
    await field.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await shot(p, 'mobile');
    const previous = await settings();
    await api('admin/settings', { ...previous, SessionHours: 120, UploadInactivityDays: 30 }, 'PUT');
    await button('Save').click();
    const conflict = p.getByRole('group', { name: 'Inactive upload cleanup' });
    await conflict.getByRole('radio', { name: 'My draft 14 days' }).check();
    await button('Apply to draft').click();
    await save();
    const changed = await settings();
    assert.equal(changed.UploadInactivityDays, 14);
    assert.equal(changed.SessionHours, 120);

    // Lose every cancellation attempt, close the client, and reopen from
    // persistent browser storage alone, well past the old ten-minute limit.
    const manifest = (path) => ({
        volume: vid,
        path,
        size: 4,
        chunk: 1048576,
        hashes: [createHash('sha256').update('work').digest('hex')],
        policy: 'fail',
    });
    const idle = await api('uploads', manifest('idle.txt'));
    const active = await api('uploads', manifest('active.txt'));
    const client = await makePage({ storageState: await p.context().storageState() });
    client.setDefaultTimeout(20000);
    await client.goto(url + '/transfers');
    await client.getByText('Unfinished uploads · 2').waitFor();
    let attempts = 0;
    await client.route('**/uploads/cancel', (route) => {
        attempts++;
        return route.fulfill({ status: 503, json: { error: 'Offline during cancellation' } });
    });
    await client.getByRole('button', { name: 'Unfinished upload actions' }).click();
    await client.getByRole('menuitem', { name: 'Cancel waiting uploads' }).click();
    await client.getByRole('button', { name: 'Cancel uploads', exact: true }).click();
    await client.getByText(/Offline during cancellation/).waitFor();
    assert.equal(attempts, 3);
    const state = await client.context().storageState();
    await client.close();
    const receipts = state.origins
        .flatMap((o) => o.localStorage)
        .filter((item) => item.name.startsWith('lunaris-cancel:'));
    assert.equal(receipts.length, 1);
    assert.deepEqual(new Set(JSON.parse(receipts[0].value).ids), new Set([idle.id, active.id]));
    // A different account must not replay this even on the same origin.
    const other = await makePage({ storageState: { cookies: [], origins: state.origins } });
    await api('admin/user', { name: 'elsewhere', password: 'different user secret' });
    assert(
        (
            await other.request.post(url + '/api/v1/login', {
                headers: { 'X-Lunaris': '1' },
                data: { name: 'elsewhere', password: 'different user secret' },
            })
        ).ok(),
    );
    const sent = [];
    other.on('request', (r) => {
        if (r.url().endsWith('/uploads/cancel')) sent.push(r.url());
    });
    await other.goto(url + '/transfers');
    await other.locator('.admin-content.transfers').waitFor();
    assert.deepEqual(sent, []);
    assert.equal(
        await other.evaluate(
            () => Object.keys(localStorage).filter((k) => k.startsWith('lunaris-cancel:')).length,
        ),
        1,
    );
    await other.close();
    // Another device resumed one of the uploads in the meantime.
    await api('uploads?resume=' + active.id, manifest('active.txt'));
    const reopened = await makePage({ storageState: state });
    reopened.setDefaultTimeout(20000);
    await reopened.addInitScript(() => {
        const real = Date.now;
        Date.now = () => real() + 2 * 86400000;
    });
    const recovery = reopened.waitForResponse('**/uploads/cancel');
    await reopened.goto(url + '/drive/' + vid);
    const result = await (await recovery).json();
    assert.deepEqual(Object.keys(result.failed), [active.id]);
    await reopened.waitForFunction(
        () => !Object.keys(localStorage).some((k) => k.startsWith('lunaris-cancel:')),
    );
    assert.deepEqual(
        (await api('uploads')).map((j) => j.id),
        [active.id],
    );
    assert.equal((await api('usage')).reserved, 4);
});
