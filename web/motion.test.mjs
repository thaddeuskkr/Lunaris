import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('docked-panels', async ({ p, url, vid, storage }) => {
    for (let i = 0; i < 12; i++) await mkdir(join(storage, 'Album ' + i));
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Grid view').click();
    await p.getByLabel('Collapse sidebar').click();
    const settled = () => p.waitForFunction(() => !document.getAnimations().length);
    await settled();
    for (const opening of [true, false]) {
        const sample = await p.getByLabel('Toggle details').evaluate(async (toggle) => {
            const sidebar = document.querySelector('#sidebar');
            sidebar.querySelector('.sidebar-heading button').click();
            toggle.click();
            await Promise.resolve();
            const details = document.querySelector('.details-slot .inspector');
            const animations = [...sidebar.getAnimations(), ...details.getAnimations()];
            const frames = [0, 72, 150, 300].map((time) => {
                for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = time;
                }
                const rect = details.getBoundingClientRect();
                return [sidebar.getBoundingClientRect().width, rect.width, rect.right];
            });
            for (const animation of animations) animation.play();
            return frames;
        });
        const start = sample[0];
        const end = sample.at(-1);
        assert.equal(end[1] > start[1], opening);
        for (const frame of sample.slice(1, -1)) {
            const progress = (i) => (frame[i] - start[i]) / (end[i] - start[i]);
            assert(progress(1) > 0 && progress(1) < 1);
            assert(Math.abs(progress(0) - progress(1)) < 0.01);
            assert.equal(frame[2], end[2]);
        }
        await settled();
    }

    // At this viewport the eighth tile wraps with the sidebar, and the
    // sixth crosses two column thresholds when Details opens.
    for (const [label, index] of [
        ['Expand sidebar', 7],
        ['Toggle details', 5],
        ['Close details', 5],
        ['Collapse sidebar', 7],
    ]) {
        const tile = p.locator('.grid-view .entry').nth(index);
        const before = await tile.boundingBox();
        const background = await tile.evaluate((el) => getComputedStyle(el).backgroundColor);
        await p.getByRole('button', { name: label, exact: true }).evaluate((button) => button.click());
        const frames = await tile.evaluate((el) => {
            const animations = document.getAnimations();
            const positions = [0, 80, 300].map((time) => {
                for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = time;
                }
                const { x, y } = el.getBoundingClientRect();
                return { x, y, background: getComputedStyle(el).backgroundColor };
            });
            for (const animation of animations) animation.finish();
            return positions;
        });
        await settled();
        const after = await tile.boundingBox();
        assert.equal(frames[1].background, background, label + ' changed the moving tile background');
        for (const axis of ['x', 'y']) {
            const [start, middle, end] = frames.map((frame) => frame[axis]);
            assert(Math.abs(start - before[axis]) < 1, label + ' jumped at the start');
            assert((middle - start) * (end - middle) > 0, label + ' skipped tile movement');
            assert(Math.abs(end - after[axis]) < 1, label + ' jumped at the end');
        }
        assert(
            await tile.evaluate((el) => !el.style.transform && !el.parentElement.style.gridTemplateColumns),
        );
    }
});

await exercise('grid-resize', async ({ p, url, vid, storage }) => {
    for (let i = 0; i < 12; i++) await mkdir(join(storage, 'Album ' + i));
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Grid view').click();
    await p.addStyleTag({ content: ':root { --opacity: 80% !important; --base: #232323 !important }' });
    const grid = p.locator('.directory .grid-view');
    const settled = () => p.waitForFunction(() => !document.getAnimations().length);
    for (const panel of ['sidebar', 'details']) {
        if (panel === 'details') await p.getByLabel('Toggle details').click();
        const handle = p.getByRole('separator', { name: 'Resize ' + panel });
        await settled();
        const box = await handle.boundingBox();
        const x = box.x + box.width / 2,
            y = box.y + box.height / 2;
        const delta = panel === 'sidebar' ? 72 : -72;
        const columns = await grid.evaluate(
            (el) => getComputedStyle(el).gridTemplateColumns.split(' ').length,
        );
        const tile = grid.locator('.entry').nth(columns - 1);
        const before = await tile.boundingBox();
        const background = await tile.evaluate((el) => getComputedStyle(el).backgroundColor);
        await p.mouse.move(x, y);
        await p.mouse.down();
        await p.mouse.move(x + delta, y);
        await p.waitForFunction(
            ([handle, target]) => Math.abs(handle.getBoundingClientRect().x - target) < 1,
            [await handle.elementHandle(), box.x + delta],
        );
        const frame = await tile.evaluate((el) => {
            const animation = el.getAnimations().find((a) => 'transform' in a.effect.getKeyframes()[0]);
            if (!animation) return null;
            animation.pause();
            animation.currentTime = 65;
            const { x, y } = el.getBoundingClientRect();
            return { x, y, background: getComputedStyle(el).backgroundColor };
        });
        assert(frame, panel + ' skipped the resize animation');
        assert.equal(frame.background, background, panel + ' changed the moving tile background');
        assert(frame.x < before.x && frame.y > before.y);
        const inset = await grid.evaluate(
            (el) => el.querySelector('.entry').getBoundingClientRect().left - el.getBoundingClientRect().left,
        );
        assert(Math.abs(inset) < 1, panel + ' clipped the first column');
        await p.mouse.move(x, y);
        await p.mouse.up();
        await settled();
        assert.deepEqual(await tile.boundingBox(), before);
        assert(await grid.evaluate((el) => !el.querySelector('[data-wrapping]') && !el.style.overflowX));
    }
});

await exercise('motion', async ({ p, url, vid, storage, shot }) => {
    await mkdir(join(storage, 'Prints'));
    await writeFile(join(storage, 'Caption.txt'), 'Example');
    await writeFile(join(storage, 'Notes.txt'), 'More');
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const actions = button('Actions for Prints');
    await actions.waitFor();
    const sidebar = p.locator('#sidebar');
    const settled = async () => p.waitForFunction(() => !document.getAnimations().length);
    await settled();
    const width = await sidebar.evaluate((el) => el.offsetWidth);
    const state = await sidebar.evaluate(async (el) => {
        const button = el.querySelector('.sidebar-heading button');
        button.click();
        await Promise.resolve();
        for (const effect of el.getAnimations()) {
            effect.pause();
            effect.currentTime = 72;
        }
        const middle = el.offsetWidth;
        const right = document.querySelector('.create-actions').getBoundingClientRect().right;
        button.click();
        await Promise.resolve();
        return { middle, reversed: el.offsetWidth, clipped: right > innerWidth };
    });
    assert(state.middle < width && state.middle > 70);
    assert(!state.clipped);
    assert(Math.abs(state.middle - state.reversed) <= 1, 'Reversing the sidebar jumped to an endpoint');
    await settled();
    assert.equal(await sidebar.evaluate((el) => el.offsetWidth), width);
    assert.equal(await sidebar.getAttribute('data-moving'), null);
    await button('Toggle details').click();
    await button('Close details').waitFor();
    const details = await button('Toggle details').evaluate(async (button) => {
        button.click();
        await Promise.resolve();
        const panel = document.querySelector('.details-slot');
        const hidden = panel?.inert && panel.getAttribute('aria-hidden') === 'true';
        const exiting = !!panel?.getAnimations({ subtree: true }).length;
        button.click();
        await Promise.resolve();
        return hidden && exiting && !panel.inert && panel.isConnected;
    });
    assert(details, 'Details did not reverse its exit');
    await settled();
    await button('Close details').click();
    await p.locator('.details-slot').waitFor({ state: 'detached' });
    await actions.click();
    const menu = p.getByRole('menu');
    await menu.waitFor();
    await p.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await actions.press('Enter');
    await p.getByRole('menuitem', { name: 'Share publicly', exact: true }).click();
    const dialog = p.getByRole('dialog');
    await dialog.waitFor();
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'detached' });
    await p.locator('.dialog-shade').waitFor({ state: 'detached' });
    assert.equal(await p.locator('dialog[inert]').count(), 0);
    await p.setViewportSize({ width: 390, height: 780 });
    await p.emulateMedia({ colorScheme: 'dark' });
    const drawer = button('Toggle sidebar');
    await drawer.click();
    await button('Close sidebar').waitFor();
    await settled();
    await shot(p, 'drawer');
    await p.keyboard.press('Escape');
    await settled();
    assert(await drawer.evaluate((el) => el === document.activeElement));
    await actions.click();
    await menu.waitFor();
    await shot(p, 'sheet');
    const covered = await drawer.boundingBox();
    await p.mouse.move(covered.x + covered.width / 2, covered.y + covered.height / 2);
    await p.mouse.down();
    assert(await menu.isVisible(), 'The sheet dismissed before the tap finished');
    await p.mouse.up();
    await p.locator('.file-menu').waitFor({ state: 'detached' });
    assert.equal(await sidebar.getAttribute('aria-hidden'), 'true');
    assert(await actions.evaluate((el) => el === document.activeElement));
    await actions.click();
    await menu.waitFor();
    await p.keyboard.press('Escape');
    await settled();
    // A preference change should finish even an in-flight drawer and release its scrim.
    await drawer.evaluate(async (el) => {
        el.click();
        await Promise.resolve();
        for (const effect of document.querySelector('#sidebar').getAnimations()) effect.pause();
    });
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await settled();
    assert.equal(await sidebar.getAttribute('data-moving'), null);
    await button('Close sidebar').click();
    await drawer.click();
    await button('Close sidebar').waitFor();
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
    await button('Close sidebar').click();
    await actions.click();
    await menu.waitFor();
    await p.keyboard.press('Escape');
    await p.locator('.file-menu').waitFor({ state: 'detached' });
    await actions.click();
    await p.getByRole('menuitem', { name: 'Share publicly', exact: true }).click();
    await dialog.waitFor();
    await p.keyboard.press('Escape');
    await p.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0);

    await p.setViewportSize({ width: 1320, height: 840 });
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await button('Collapse sidebar').click();
    await settled();
    await button('Caption.txt').click();
    await button('File list').click();
    const files = p.getByRole('complementary', { name: 'File list' });
    await files.waitFor();
    await settled();
    assert(await files.evaluate((el) => el.getBoundingClientRect().right <= innerWidth));
    await files.getByRole('button', { name: 'Notes.txt', exact: true }).click();
    await p.getByRole('heading', { name: 'Notes.txt' }).waitFor();
    await button('Close file list').click();
    await p.locator('.preview-file-list').waitFor({ state: 'detached' });

    await p.setViewportSize({ width: 375, height: 750 });
    await p.goto(url + '/admin/appearance');
    await button('Solid colour').click();
    const colour = p.getByLabel('Wallpaper hex');
    for (const reducedMotion of ['no-preference', 'reduce']) {
        await p.emulateMedia({ reducedMotion });
        await colour.fill('#334455');
        await button('Preview').click();
        await button('Close preview').click();
        await p.locator('dialog.appearance-preview').waitFor({ state: 'detached' });
        assert(await colour.evaluate((el) => el === document.activeElement));
    }
});

await exercise('photo-motion', async ({ p, url, vid, storage }) => {
    const data = await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
    for (const name of ['A.png', 'B.png', 'D.png'])
        await writeFile(join(storage, name), Buffer.from(data, 'base64'));
    await writeFile(join(storage, 'C.png'), 'Invalid image');
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    await button('A.png').click();
    const image = p.locator('.preview img');
    await image.evaluate((el) => el.decode());
    const original = await image.elementHandle();
    await button('Zoom in').click();
    const release = Promise.withResolvers();
    await p.route(
        '**/files/*?preview',
        async (route) => {
            await release.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        const requested = p.waitForRequest('**/files/*?preview');
        await button('Next file').click();
        await requested;
        await p.waitForFunction(
            () => getComputedStyle(document.querySelector('.preview img')).opacity === '0',
        );
        assert(await original.evaluate((el) => el.isConnected && el.alt === 'B.png'));
        assert.equal(await button('Fit image').getAttribute('aria-description'), '100% of fit');
    } finally {
        release.resolve();
    }
    await image.evaluate((el) => el.decode());
    await p.waitForFunction(() => getComputedStyle(document.querySelector('.preview img')).opacity === '1');
    await button('Next file').click();
    await p.getByText('Unable to preview this file.', { exact: true }).waitFor();
    await button('Next file').click();
    await image.evaluate((el) => el.decode());
    assert.equal(await image.getAttribute('alt'), 'D.png');
});

await exercise('workspace-motion', async ({ p, storage, url, vid }) => {
    for (const name of [
        'Agenda',
        'Budget',
        'Client',
        'Draft',
        'Notes',
        'Readme',
        'Schedule',
        'Tasks',
        'Work',
    ])
        await writeFile(join(storage, name + '.md'), 'Folder notes');
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const command = (name) => p.getByRole('menuitem', { name, exact: true });
    const settle = () => p.waitForFunction(() => !document.getAnimations().length);
    const grid = p.locator('.directory .listing').first();
    await p.locator('.folder-readme').waitFor();
    await button('Grid view').click();
    await settle();
    const wide = await grid.boundingBox();
    const reversed = await button('Split view').evaluate(async (toggle) => {
        const grid = document.querySelector('.directory .listing');
        toggle.click();
        await Promise.resolve();
        const pane = document.querySelector('.second-pane');
        for (const a of document.getAnimations()) {
            a.pause();
            a.currentTime = 95;
        }
        const middle = grid.clientWidth;
        const moving = grid.querySelectorAll('.entry')[4].getAnimations().length;
        toggle.click();
        await Promise.resolve();
        return { moving, middle, reversed: grid.clientWidth, inactive: pane.inert };
    });
    assert(reversed.moving && reversed.inactive);
    assert(reversed.middle < wide.width && reversed.middle > wide.width / 2);
    assert(Math.abs(reversed.reversed - reversed.middle) <= 1);
    await settle();
    assert.deepEqual(await grid.boundingBox(), wide);
    await button('Toggle details').click();
    await settle();
    const withDetails = await grid.boundingBox();
    await button('Split view').click();
    await settle();
    await button('Close second pane').click();
    await settle();
    assert.deepEqual(await grid.boundingBox(), withDetails);
    await button('Close details').click();
    await settle();

    const first = await grid.locator('.entry').first().elementHandle();
    const description = await p.locator('.folder-readme').elementHandle();
    const release = Promise.withResolvers();
    await p.route(
        '**/files?**',
        async (route) => {
            await release.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        await button('View and sort').click();
        await command('Name').click();
        await p.locator('.directory .listing[inert]').waitFor();
        assert(await first.evaluate((el) => el.isConnected));
        assert(await description.evaluate((el) => el.isConnected));
    } finally {
        release.resolve();
    }
    await p.waitForFunction(
        (el) => el.getAnimations().some((a) => 'transform' in a.effect.getKeyframes()[0]),
        first,
    );
    await settle();
    assert(
        await first.evaluate((el) => el.isConnected && el.dataset.fileIndex === '8' && !el.style.transform),
    );
    assert(await description.evaluate((el) => el.isConnected));
    assert.deepEqual(await grid.boundingBox(), wide);

    await button('Actions for Agenda.md').click();
    const submenu = command('Download archive');
    await submenu.press('ArrowRight');
    await command('Back').waitFor();
    await settle();
    await p.keyboard.press('ArrowLeft');
    assert(
        await submenu.evaluate(
            (el) =>
                document.activeElement === el &&
                el.parentElement
                    .getAnimations()
                    .some((a) => a.effect.getKeyframes()[0].transform?.includes('-7px')),
        ),
    );
    await p.keyboard.press('Escape');
    await settle();

    await button('Search options').click();
    await settle();
    const panel = p.locator('#search-options');
    const size = await panel.evaluate(async (el) => {
        const tab = (name) => Array.from(el.querySelectorAll('button')).find((b) => b.innerText === name);
        const tall = el.offsetHeight;
        tab('All drives').click();
        await Promise.resolve();
        for (const a of el.getAnimations()) {
            a.pause();
            a.currentTime = 100;
        }
        const midway = el.offsetHeight;
        tab('Filters').click();
        await Promise.resolve();
        return { tall, midway, reversed: el.offsetHeight };
    });
    assert(size.midway > 0 && size.midway < size.tall);
    assert(Math.abs(size.reversed - size.midway) <= 1);
    await settle();

    const index = Promise.withResolvers();
    await p.route(
        '**/index?*',
        async (route) => {
            await index.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        await button('Index').click();
        await panel.getByText('Checking index…').waitFor();
        await settle();
        assert.equal(await panel.evaluate((el) => el.offsetHeight), size.tall);
    } finally {
        index.resolve();
    }
    await panel.getByText(/files fingerprinted/).waitFor();
    await settle();
    assert(
        await panel.evaluate(
            (el, before) =>
                el.offsetHeight < before && el.scrollHeight === el.clientHeight && !el.style.height,
            size.tall,
        ),
    );
    await button('Filters').click();
    await settle();
    const exit = await panel.evaluate(async (el) => {
        el.hidePopover();
        await Promise.resolve();
        return el.inert && el.querySelector('.search-form') && el.offsetHeight;
    });
    assert.equal(exit, size.tall);
    await panel.locator('.search-form').waitFor({ state: 'detached' });

    for (const reducedMotion of ['no-preference', 'reduce']) {
        await p.emulateMedia({ reducedMotion });
        await grid.getByRole('checkbox', { name: 'Select Agenda.md' }).check();
        await grid.press('Control+c');
        await button('Cancel paste').waitFor();
        await settle();
        assert((await grid.boundingBox()).y > wide.y);
        const exit = async (label, selector) => {
            const leaving = await button(label).evaluate(async (button, selector) => {
                const bar = button.closest(selector);
                button.click();
                await Promise.resolve();
                return bar.isConnected && bar.inert && bar.getAnimations().length > 0;
            }, selector);
            assert.equal(leaving, reducedMotion === 'no-preference', label);
            await p.locator(selector).waitFor({ state: 'detached' });
        };
        await exit('Cancel paste', '.folding-bar');
        await exit('Clear selection', '.selection');
        await button('View and sort').click();
        await command('Thumbnail size').click();
        await settle();
        assert((await grid.boundingBox()).y > wide.y);
        await exit('Close view options', '.folding-bar');
        assert.deepEqual(await grid.boundingBox(), wide);
    }
});
