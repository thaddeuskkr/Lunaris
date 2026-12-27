import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise('raw-settings', async ({ p, url, api, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const field = (name) => p.getByRole('spinbutton', { name, exact: true });
    const size = field('Max file size (MiB)'),
        timeout = field('Timeout (seconds)'),
        count = field('Concurrent previews');
    const raw = p.locator('.raw-limits');
    const settings = async () => (await api('admin/settings')).settings;
    const center = () => raw.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const values = () => Promise.all([size, timeout, count].map((input) => input.inputValue()));
    await p.goto(url + '/admin/server');
    await p.getByRole('tab', { name: 'RAW previews' }).click();
    await raw.waitFor();
    assert.deepEqual(await values(), ['128', '30', '1']);
    await center();
    await shot(p, 'desktop');
    await size.focus();
    await p.keyboard.press('Tab');
    assert(await timeout.evaluate((el) => el === document.activeElement));
    await p.keyboard.press('Tab');
    assert(await count.evaluate((el) => el === document.activeElement));
    for (const [input, bad] of [
        [size, 257],
        [timeout, 601],
        [count, 9],
    ]) {
        const current = await input.inputValue();
        for (const v of ['', '0', '1.5', String(bad)]) {
            await input.fill(v);
            assert.equal(await input.evaluate((el) => el.validity.valid), false);
        }
        await input.fill(current);
    }
    await size.fill('256');
    await button('Discard').click();
    assert.equal(await size.inputValue(), '128');
    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await size.fill('192');
    await timeout.fill('65');
    await count.fill('3');
    await center();
    await shot(p, 'mobile');
    await button('Save').click();
    await button('Save').waitFor({ state: 'hidden' });
    assert.deepEqual((await settings()).RAWPreviews, { MaxFileMiB: 192, TimeoutSeconds: 65, Concurrency: 3 });
    await p.reload();
    assert.deepEqual(await values(), ['192', '65', '3']);
    // Other administrators' independent edits survive a conflicting timeout change.
    await timeout.fill('90');
    const previous = await settings();
    await api(
        'admin/settings',
        { ...previous, RAWPreviews: { ...previous.RAWPreviews, TimeoutSeconds: 120, Concurrency: 2 } },
        'PUT',
    );
    await button('Save').click();
    const conflict = p.getByRole('group', { name: 'RAW previews · Timeout (seconds)' });
    await conflict.getByRole('radio', { name: 'My draft 90' }).check();
    await button('Apply to draft').click();
    assert.deepEqual(await values(), ['192', '90', '2']);
    await button('Save').click();
    await button('Save').waitFor({ state: 'hidden' });
    assert.equal((await settings()).RAWPreviews.Concurrency, 2);
});
