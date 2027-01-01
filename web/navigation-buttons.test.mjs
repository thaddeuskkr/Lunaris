import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

// Hold a real response to check both the visible state and the native activation guard.
async function during(page, match, navigate, check) {
    const gate = Promise.withResolvers();
    await page.route(
        match,
        async (route) => {
            await gate.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        await Promise.all([page.waitForRequest((req) => match(new URL(req.url()))), navigate()]);
        await check();
    } finally {
        gate.resolve();
    }
}

async function steady(button) {
    assert(await button.isVisible(), String(button));
    assert(await button.isDisabled(), String(button));
    const opacity = await button.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations().map((a) => a.finished));
        return getComputedStyle(el).opacity;
    });
    assert.equal(opacity, '1', String(button));
}

await exercise('navigation-buttons', async ({ p, api, storage, url, vid, shot }) => {
    const user = { name: 'viewer', password: 'temporary password for testing' };
    const { id } = await api('admin/user', user);
    await api('admin/grant', { id: vid, principal: id, rights: 63 });
    for (const name of ['Work', 'Published']) {
        await mkdir(join(storage, name, 'Final'), { recursive: true });
        await writeFile(join(storage, name, 'Final', 'Notes.txt'), 'example');
    }
    await api('rules?volume=' + vid, { Folders: [{ Principal: id, Path: 'Published', Rights: 3 }] }, 'PUT');
    const work = (await api('files?volume=' + vid)).items.find((item) => item.Name === 'Work');
    await api('direct-shares', { ids: [work.ID], recipients: [id], rights: { [id]: 33 } });
    const [share] = await api('direct-shares?sent=1');
    await api('login', user);
    const btn = (name) => button(p, name);
    const entry = (name) => button(p.locator('.listing'), name);
    const listing = (path) => (u) =>
        u.pathname === '/api/v1/files' && u.searchParams.get('path') === path && !u.searchParams.has('dirs');
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    await entry('Published').waitFor();
    await p.evaluate(() => {
        window.dips = [];
        function sample() {
            for (const el of document.querySelectorAll('.finder [popovertarget], .crumbs')) {
                if (getComputedStyle(el).opacity !== '1') window.dips.push(el.ariaLabel);
            }
            window.frame = requestAnimationFrame(sample);
        }
        sample();
    });
    await btn('Private files').click();
    await p.getByRole('heading', { name: 'Private files' }).waitFor();
    await btn('Projects').click();
    await during(
        p,
        listing('Published'),
        () => entry('Published').click(),
        async () => {
            await steady(btn('New'));
            await steady(btn('Upload'));
            await p.keyboard.press('Control+Shift+n');
            assert.equal(await p.locator('.name-editor').count(), 0);
        },
    );
    await entry('Final').waitFor();
    await during(
        p,
        listing('Published/Final'),
        () => entry('Final').click(),
        async () => {
            assert.equal(await p.locator('.create-actions').count(), 0);
            await shot(p, 'read-only');
        },
    );
    await entry('Notes.txt').waitFor();
    assert.equal(await p.locator('.create-actions').count(), 0);
    assert.deepEqual(
        await p.evaluate(() => {
            cancelAnimationFrame(window.frame);
            return window.dips;
        }),
        [],
    );

    await button(p.locator('aside'), 'Projects').click();
    await entry('Work').waitFor();
    await btn('Split view').click();
    const right = p.locator('.second-pane');
    await button(right, 'Work').waitFor();
    await during(
        p,
        listing('Work'),
        () => button(right, 'Work').click(),
        async () => {
            await steady(btn('New'));
            const upload = btn('Upload to Projects/Work');
            await steady(upload);
            assert.doesNotMatch(await upload.getAttribute('title'), /read-only/);
            await shot(p, 'split-loading');
        },
    );
    await button(right, 'Final').waitFor();
    assert(await btn('Upload to Projects/Work').isEnabled());
    assert(await btn('New').isEnabled());

    await p.setViewportSize({ width: 375, height: 812 });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url + '/shared/' + share.id);
    const actions = button(p.locator('.titlebar'), 'Actions for Final');
    const finalListing = (u) =>
        u.pathname.endsWith('/browser/list') && u.searchParams.get('path') === 'Final';
    await during(
        p,
        finalListing,
        () => entry('Final').click(),
        async () => {
            await steady(actions);
            await steady(btn('New'));
            await steady(btn('Upload'));
            await actions.evaluate((el) => el.click());
            assert.equal(await p.getByRole('menu').count(), 0);
            await shot(p, 'shared-loading');
        },
    );
    await entry('Notes.txt').waitFor();
    await actions.press('Enter');
    await p.getByRole('menu', { name: 'Actions for Final menu' }).waitFor();
    await p.keyboard.press('Escape');
    await p.route(
        finalListing,
        (route) => route.fulfill({ status: 503, json: { error: 'Folder offline' } }),
        { times: 1 },
    );
    await btn('Refresh').click();
    await p.getByText('Folder offline').waitFor();
    assert(await actions.isDisabled());
    assert.equal(await p.locator('.shared-browser .create-actions').count(), 0);
    await btn('Try again').click();
    await entry('Notes.txt').waitFor();
    assert(await actions.isEnabled());
    assert(await btn('Upload').isEnabled());
});

await exercise('history-buttons', async ({ p, api, storage, other, url, vid, volumes, shot }) => {
    const second = volumes.find((v) => v.Name === 'Second').ID;
    for (const [volume, root, name] of [
        [vid, storage, 'A.txt'],
        [second, other, 'B.txt'],
    ]) {
        await api('rules?volume=' + volume, { Retention: 7 }, 'PUT');
        await writeFile(join(root, name), 'history');
        await api('files', { volume, paths: [name], op: 'delete' });
    }
    const btn = (name) => button(p, name);
    const history = (u) => u.pathname === '/api/v1/history';
    const refresh = btn('Refresh history');
    await p.goto(url + '/history?volume=' + vid);
    const rows = p.locator('[data-history-row]');
    await rows.getByText('A.txt').waitFor();
    for (const change of [
        () => btn('Trash').click(),
        () => p.getByLabel('History drive').selectOption(second),
    ]) {
        await during(p, history, change, async () => {
            await steady(refresh);
            await steady(btn('Restore all'));
            await steady(btn('Delete all'));
            assert.equal(await rows.count(), 0);
        });
        await rows.first().waitFor();
    }
    await rows.getByText('B.txt').waitFor();
    await during(
        p,
        history,
        () => refresh.click(),
        async () => {
            for (const name of [
                'Refresh history',
                'Restore all',
                'Delete all',
                'Restore',
                'Delete permanently · B.txt',
            ])
                await steady(btn(name));
            await shot(p, 'refresh');
        },
    );
    await btn('Delete all').click();
    await p.getByRole('dialog').getByText('B.txt', { exact: true }).waitFor();
    await btn('Cancel').click();
    await btn('Versions').click();
    await p.getByText('No previous versions.').waitFor();
    assert.equal(await p.locator('.history-actions').count(), 0);
});
