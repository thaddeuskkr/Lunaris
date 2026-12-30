import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('filenames', async ({ p, url, vid, storage, shot }) => {
    const names = ['approved', 'draft'].map(
        (word) => 'invoice-2026-December-17-Baxter-and-Co-' + word + '-client-copy.txt',
    );
    const variants = ['v1', 'v2'].flatMap((v) =>
        ['approved', 'draft'].map((status) => ({
            name: 'Campaign-December-client-review-' + v + '-Baxter-and-Co-' + status + '-client-copy.txt',
            markers: [v, status],
        })),
    );
    const ids = ['A', 'B'].map((suffix) => ({
        name: 'Reports-for-' + '042534'.repeat(6) + suffix + '-portfolio-copy.txt',
        markers: ['534' + suffix],
    }));
    const symbols = 'Document with emoji 🦊📘🌳.txt';
    for (const name of [...names, ...variants.map((v) => v.name), ...ids.map((v) => v.name), symbols])
        await writeFile(join(storage, name), 'invoice');
    const btn = (name) => p.getByRole('button', { name, exact: true });
    await p.goto(url + '/drive/' + vid);
    for (const [width, mode] of [
        [1320, 'Grid'],
        [390, 'Grid'],
        [320, 'List'],
    ]) {
        await p.setViewportSize({ width, height: 640 });
        await btn(mode + ' view').click();
        assert.equal(await btn(symbols).locator('.file-label > span:last-child').textContent(), '🦊📘🌳.txt');
        for (const [i, name] of names.entries()) {
            const label = btn(name).locator('.file-label');
            const marker = label.locator('.version-label bdi');
            assert.equal(await marker.textContent(), i ? 'draft' : 'approved');
            assert.equal(await label.textContent(), name);
            assert(
                await marker.evaluate((el) => {
                    const text = el.getBoundingClientRect();
                    const row = el.parentElement.getBoundingClientRect();
                    return text.width > 0 && text.right <= row.right + 1 && text.left >= row.left - 1;
                }),
            );
        }
        for (const { name, markers } of [...variants, ...ids]) {
            const label = btn(name).locator('.file-label');
            assert.equal(await label.textContent(), name);
            const actual = await label.locator('.version-label > bdi').evaluateAll((elements) =>
                elements.map((el) => {
                    const box = el.parentElement.getBoundingClientRect(),
                        text = el.getBoundingClientRect();
                    return text.width > 0 && text.left >= box.left - 1 && text.right <= box.right + 1
                        ? el.textContent
                        : null;
                }),
            );
            assert.deepEqual(actual, markers);
        }
        await shot(p, 'names-' + width);
    }
    await btn('Actions for ' + names[0]).click();
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await p.getByRole('button', { name: 'Public link', exact: true }).click();
    const dialog = p.getByRole('dialog');
    const remove = dialog.getByRole('checkbox', { name: 'Delete this file' });
    assert(!(await remove.isChecked()));
    await remove.check();
    await dialog.getByText('Guests can delete the original file from this drive.').waitFor();
    await shot(p, 'delete');
    await dialog.getByLabel('Require a password').check();
    const password = dialog.getByLabel('Link password');
    await password.waitFor();
    await shot(p, 'password');
    assert(await password.evaluate((el) => el === document.activeElement));
    const field = await password.boundingBox(),
        box = await dialog.boundingBox();
    assert(field.y >= box.y && field.y + field.height <= box.y + box.height);
    const create = await btn('Create public link').boundingBox();
    assert(create.y + create.height <= box.y + box.height + 1);
    await p.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await p.setViewportSize({ width: 390, height: 844 });
    const reason = 'You no longer have permission to upload to this folder.';
    await p.route('**/uploads', (r) =>
        r.request().method() === 'POST' ? r.fulfill({ status: 403, json: { error: reason } }) : r.continue(),
    );
    const failed = variants[3].name.replace('December', 'January');
    await p
        .locator('.body > input[type=file]')
        .first()
        .setInputFiles({ name: failed, mimeType: 'text/plain', buffer: Buffer.from('test') });
    const alert = p.locator('.toast [role=alert]');
    await alert.getByText(reason).waitFor();
    assert.equal(await alert.locator('bdi').textContent(), failed);
    assert(
        await alert.locator('.toast-copy').evaluate((el) => {
            const title = el.querySelector('strong');
            return (
                getComputedStyle(title).webkitLineClamp === 'none' && el.scrollHeight <= el.clientHeight + 1
            );
        }),
    );
    await shot(p, 'failure');
    await btn('View transfer').click();
    await p.locator('.transfer-row:focus').getByText(failed, { exact: true }).waitFor();
});
