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
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    const dialog = p.getByRole('dialog');
    await dialog.waitFor();
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'detached' });
    await p.locator('.dialog-shade').waitFor({ state: 'detached' });
    assert.equal(await p.locator('dialog[inert]').count(), 0);
    await p.setViewportSize({ width: 390, height: 780 });
    await p.emulateMedia({ colorScheme: 'dark' });
    const drawer = button('Toggle sidebar');
    await drawer.waitFor();
    await settled();
    const reverse = await drawer.evaluate(async (toggle) => {
        const side = document.querySelector('#sidebar');
        const shade = document.querySelector('.scrim');
        const read = () => [side.getBoundingClientRect().left, +getComputedStyle(shade).opacity];
        toggle.click();
        await Promise.resolve();
        for (const animation of [...side.getAnimations(), ...shade.getAnimations()]) {
            if (animation instanceof CSSTransition) continue;
            animation.pause();
            animation.currentTime = 110;
        }
        const before = read();
        side.querySelector('[aria-label="Close sidebar"]').click();
        await Promise.resolve();
        return [before, read()];
    });
    assert(reverse[0][0] < 0 && reverse[0][1] > 0 && reverse[0][1] < 1);
    assert(Math.abs(reverse[0][0] - reverse[1][0]) < 1, 'Drawer jumped on reversal');
    assert(Math.abs(reverse[0][1] - reverse[1][1]) < 0.02, 'Drawer backdrop flashed');
    await settled();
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
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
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
    const image = p.locator('.preview img:not([aria-hidden])');
    await image.evaluate((el) => el.decode());
    const original = await image.elementHandle();
    await p.waitForFunction(() => !document.getAnimations().length);
    const reused = await button('Back to files').evaluate(async (back) => {
        const viewer = back.closest('.preview-layout');
        const image = viewer.querySelector('.preview img');
        back.click();
        for (let i = 0; i < 30 && !viewer.inert; i++) await new Promise(requestAnimationFrame);
        document.querySelector('.filename[title="A.png"]').click();
        await new Promise(requestAnimationFrame);
        return viewer.isConnected && !viewer.inert && viewer.querySelector('.preview img') === image;
    });
    assert(reused, 'Quickly reopening the same photo should reverse the exit in place');
    await p.waitForFunction(() => !document.getAnimations().length);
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
        assert(await original.evaluate((el) => el.isConnected && el.ariaHidden === 'true' && el.alt === ''));
        await p.locator('.outgoing-photo').waitFor({ state: 'detached' });
        assert.equal(await image.getAttribute('alt'), 'B.png');
        assert.equal(await image.evaluate((el) => getComputedStyle(el).opacity), '0');
        assert.equal(await button('Fit image').getAttribute('aria-description'), '100% of fit');
    } finally {
        release.resolve();
    }
    await image.evaluate((el) => el.decode());
    await p.waitForFunction(() => getComputedStyle(document.querySelector('.preview img')).opacity === '1');
    const reversed = await button('Previous file').evaluate(async (previous) => {
        const photo = document.querySelector('.preview img');
        previous.click();
        await Promise.resolve();
        const backing = document.querySelector('.outgoing-photo');
        document.querySelector('[aria-label="Next file"]').click();
        await Promise.resolve();
        return (
            photo === backing &&
            photo === document.querySelector('.preview img:only-child') &&
            getComputedStyle(photo).opacity === '1'
        );
    });
    assert(reversed, 'Reversing before the requested photo loads should preserve the original image');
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

await exercise('motion-interruptions', async ({ p, url, vid, storage }) => {
    await mkdir(join(storage, 'Proofs'));
    await writeFile(join(storage, 'Proofs', 'Notes.txt'), 'Proof notes');
    for (let i = 0; i < 199; i++) await writeFile(join(storage, i + '.txt'), 'Example');
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const settle = () => p.waitForFunction(() => !document.getAnimations().length);
    const listing = p.getByRole('region', { name: 'Files', exact: true });
    await listing.getByRole('button', { name: 'Proofs', exact: true }).waitFor();
    for (const label of ['Grid view', 'List view']) {
        await settle();
        const counts = await button(label).evaluate(async (el) => {
            el.click();
            await Promise.resolve();
            const listing = document.querySelector('.directory .listing');
            return [listing.getAnimations().length, listing.getAnimations({ subtree: true }).length];
        });
        assert(
            counts[0] && counts[1] < 10,
            label + ' should animate the surface without animating every row',
        );
    }
    await button('Go to folder').click();
    await settle();
    const closing = await button('Close path editor').evaluate(async (el) => {
        const panel = el.closest('.path-entry');
        el.click();
        await Promise.resolve();
        return panel.inert && panel.getAttribute('aria-hidden') === 'true' && panel.getAnimations().length;
    });
    assert(closing);
    await p.locator('.path-entry').waitFor({ state: 'detached' });
    assert(await button('Go to folder').evaluate((el) => el === document.activeElement));

    const gate = Promise.withResolvers();
    await p.route('**/files?*', async (route) => {
        if (new URL(route.request().url()).searchParams.get('path') === 'Proofs') await gate.promise;
        await route.continue();
    });
    try {
        await listing.getByRole('button', { name: 'Proofs', exact: true }).click();
        await listing.getByText('Loading…').waitFor();
        await settle();
    } finally {
        gate.resolve();
    }
    await button('Notes.txt').waitFor();
    assert(await listing.evaluate((el) => el.getAnimations().length), 'Rows arrived after the fade ended');
    await button('Notes.txt').click();
    await p.locator('.text-panel').waitFor();
    await settle();
    const exit = await p.locator('.preview-layout').evaluate(async (el) => {
        const height = el.offsetHeight;
        history.back();
        for (let i = 0; i < 60 && el.isConnected; i++) {
            await new Promise(requestAnimationFrame);
            if (el.inert && +getComputedStyle(el).opacity < 1)
                return (
                    el.getAttribute('aria-hidden') === 'true' &&
                    el.offsetHeight === height &&
                    getComputedStyle(el).position === 'absolute'
                );
        }
        return false;
    });
    assert(exit, 'The preview should fade above the restored folder');
    await p.locator('.preview-layout').waitFor({ state: 'detached' });
    assert(await button('Notes.txt').evaluate((el) => el === document.activeElement));

    for (const width of [1320, 390]) {
        await p.setViewportSize({ width, height: 815 });
        await button('Actions for Notes.txt').click();
        await settle();
        const sizes = await p
            .locator('.file-menu [aria-haspopup]')
            .first()
            .evaluate(async (el) => {
                const panel = el.closest('.file-menu');
                const height = () => panel.getBoundingClientRect().height;
                const from = height();
                el.click();
                await Promise.resolve();
                for (const animation of panel.getAnimations()) {
                    animation.pause();
                    animation.currentTime = 90;
                }
                const middle = height();
                panel.querySelector('.menu-items button').click();
                await Promise.resolve();
                return [from, middle, height()];
            });
        assert(Math.abs(sizes[0] - sizes[1]) > 5, 'Submenu skipped resizing');
        assert(Math.abs(sizes[1] - sizes[2]) < 1, 'Submenu jumped on reversal');
        await settle();
        if (width === 390) {
            const sheet = p.locator('.file-menu');
            const bounds = await sheet.evaluate(async (panel) => {
                const shade = panel.nextElementSibling;
                const height = () => panel.getBoundingClientRect().height;
                const pause = () => {
                    for (const animation of [...panel.getAnimations(), ...shade.getAnimations()]) {
                        animation.pause();
                        animation.currentTime = 85;
                    }
                };
                panel.querySelector('[aria-haspopup]').click();
                await Promise.resolve();
                pause();
                const middle = height();
                shade.click();
                await Promise.resolve();
                pause();
                const closing = height();
                const dimmer = +getComputedStyle(shade).opacity;
                const opacity = +getComputedStyle(panel).opacity;
                document.querySelector('button[aria-label="Actions for Notes.txt"]').click();
                await Promise.resolve();
                return { middle, closing, opening: height(), dimmer, opacity };
            });
            assert(bounds.opacity > 0 && bounds.opacity < 1, 'Sheet did not animate out');
            assert(Math.abs(bounds.dimmer - bounds.opacity) < 0.03, 'Backdrop moved ahead of the sheet');
            assert(Math.abs(bounds.middle - bounds.closing) < 1, 'Closing a submenu changed its height');
            assert(Math.abs(bounds.closing - bounds.opening) < 1, 'Sheet jumped on reopen');
            await settle();
            assert(Math.abs((await sheet.boundingBox()).height - sizes[0]) < 1, 'Sheet kept submenu height');
        }
        await p.keyboard.press('Escape');
        await p.locator('.file-menu').waitFor({ state: 'detached' });
    }
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await button('Go to folder').click();
    await button('Close path editor').click();
    assert.equal(await p.locator('.path-entry').count(), 0);
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
});

await exercise('settings-motion', async ({ p, url }) => {
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/admin/appearance');
    await p.locator('.workspace-sample').first().waitFor();
    for (const page of ['branding', 'sign-in']) {
        await p.waitForFunction(() => !document.getAnimations().length);
        const moving = await p
            .locator('#sidebar .admin-links a[href="/admin/' + page + '"]')
            .evaluate(async (link) => {
                link.click();
                await new Promise(requestAnimationFrame);
                return document.querySelector('.admin-content').getAnimations().length;
            });
        assert(moving, page + ' skipped its page transition');
    }
    const enable = p.getByLabel('Enable OpenID Connect');
    await enable.check();
    const provider = p
        .locator('.field-reveal')
        .filter({ has: p.getByPlaceholder('OpenID Connect', { exact: true }) });
    await provider.waitFor();
    await p.waitForFunction(() => !document.getAnimations().length);
    const exit = await enable.evaluate(async (box) => {
        const panel = document.querySelector('input[placeholder="OpenID Connect"]').closest('.field-reveal');
        box.click();
        await Promise.resolve();
        return (
            panel.inert && panel.querySelector('input').matches(':disabled') && panel.getAnimations().length
        );
    });
    assert(exit, 'Exiting provider fields should stop accepting focus and validation immediately');
    await provider.waitFor({ state: 'detached' });

    await p.goto(url + '/settings/account');
    const details = p.locator('details.line-password');
    await details.scrollIntoViewIfNeeded();
    for (const opening of [true, false]) {
        const frames = await details.evaluate(async (el) => {
            const sizes = [el.offsetHeight];
            el.querySelector('summary').click();
            const start = performance.now();
            do {
                sizes.push(el.offsetHeight);
                await new Promise(requestAnimationFrame);
            } while (performance.now() - start < 310);
            return sizes;
        });
        const start = frames[0],
            end = frames.at(-1);
        const [low, high] = opening ? [start, end] : [end, start];
        assert(
            frames.some((h) => low < h && h < high),
            'Missing intermediate height: ' + frames,
        );
        assert(
            frames.every((h) => low <= h && h <= high),
            'Details jumped outside their final bounds: ' + frames,
        );
    }
    await p.setViewportSize({ width: 402, height: 714 });
    await details.scrollIntoViewIfNeeded();
    const sizes = await details.evaluate(async (el) => {
        const summary = el.querySelector('summary');
        const start = el.offsetHeight;
        summary.click();
        for (let i = 0; i < 10 && el.offsetHeight === start; i++) await new Promise(requestAnimationFrame);
        const middle = el.offsetHeight;
        summary.click();
        await new Promise(requestAnimationFrame);
        const reversed = el.offsetHeight;
        await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished));
        return { start, middle, reversed, end: el.offsetHeight };
    });
    assert(sizes.middle > sizes.start && sizes.reversed <= sizes.middle + 1, JSON.stringify(sizes));
    assert.equal(sizes.end, sizes.start);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await details.locator('summary').click();
    assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
});

await exercise('selection-count', async ({ p, url, vid, storage, makePage, shot }) => {
    for (const name of ['First.txt', 'Second.txt']) await writeFile(join(storage, name), name);
    const phone = await makePage({
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
        storageState: await p.context().storageState(),
    });
    await phone.goto(url + '/drive/' + vid);
    const check = (i) => phone.locator(`[data-file-index="${i}"] input[type=checkbox]`);
    await check(0).tap();
    const count = phone.locator('.selection-count .tabular-nums');
    await count.waitFor();
    for (const reducedMotion of ['no-preference', 'reduce']) {
        await phone.emulateMedia({ reducedMotion });
        await phone.waitForFunction(() => !document.getAnimations().length);
        const frames = await check(1).evaluate(async (checkbox) => {
            const number = document.querySelector('.selection-count .tabular-nums');
            const toggle = async () => {
                checkbox.click();
                await Promise.resolve();
                return number.getAnimations();
            };
            const offset = () => new DOMMatrix(getComputedStyle(number).transform).m42;
            const adding = await toggle();
            for (const animation of adding) {
                animation.pause();
                animation.currentTime = 45;
            }
            const before = offset();
            const reversing = await toggle();
            const after = offset();
            for (const animation of reversing) animation.finish();
            return { animations: adding.length + reversing.length, before, after };
        });
        if (reducedMotion === 'reduce') assert.equal(frames.animations, 0);
        else {
            assert(frames.before > 0);
            assert(Math.abs(frames.before - frames.after) < 0.1, 'Selection count jumped on reversal');
        }
        assert.equal(await count.textContent(), '1');
        await check(1).tap();
        assert.equal(await count.textContent(), '2');
        await shot(phone, reducedMotion);
        await check(1).tap();
        await phone.setViewportSize({ width: 812, height: 375 });
        await phone.emulateMedia({ colorScheme: 'dark' });
    }
});

await exercise('control-motion', async ({ p, url, vid, storage }) => {
    await mkdir(join(storage, 'Albums', 'Prints'), { recursive: true });
    await writeFile(join(storage, 'Notes.txt'), 'Example');
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const settle = () => p.waitForFunction(() => !document.getAnimations().length);
    await button('Notes.txt').waitFor();
    await button('Search options').click();
    await button('Index').waitFor();
    await settle();
    const [start, middle, reverse] = await p.locator('.search-modes').evaluate(async (modes) => {
        const selected = () => modes.querySelector('[aria-pressed=true]');
        const sample = (time) => {
            for (const a of modes.getAnimations({ subtree: true })) {
                a.pause();
                a.currentTime = time;
            }
            const btn = selected();
            const rect = btn.getBoundingClientRect();
            const transform = getComputedStyle(btn, '::after').transform;
            const matrix = new DOMMatrix(transform === 'none' ? undefined : transform);
            return [rect.left + matrix.e, rect.width * matrix.a];
        };
        const original = selected();
        const first = sample(0);
        modes.querySelector('[aria-pressed=false]').click();
        await Promise.resolve();
        const during = sample(60);
        original.click();
        await Promise.resolve();
        const back = sample(0);
        for (const a of modes.getAnimations({ subtree: true })) a.finish();
        return [first, during, back];
    });
    assert(Math.abs(start[0] - middle[0]) > 2);
    for (const index of [0, 1]) assert(Math.abs(middle[index] - reverse[index]) < 0.5);
    await p.keyboard.press('Escape');
    await settle();

    for (const view of ['List view', 'Grid view']) {
        await button(view).click();
        await button('New').click();
        await p.getByRole('menuitem', { name: 'New folder', exact: true }).click();
        await settle();
        const positions = await p.locator('.directory .listing').evaluate(async (el) => {
            const row = el.querySelector('[data-file-index]');
            const position = () => {
                const { x, y } = row.getBoundingClientRect();
                return el.classList.contains('grid-view') ? x : y;
            };
            const frames = [position()];
            el.querySelector('[aria-label=Cancel]').click();
            await Promise.resolve();
            const animations = row.getAnimations();
            for (const time of [0, 75, 220]) {
                for (const a of animations) {
                    a.pause();
                    a.currentTime = time;
                }
                frames.push(position());
            }
            for (const a of animations) a.finish();
            return frames;
        });
        const [before, opening, midway, after] = positions;
        assert(Math.abs(before - opening) < 1 && before > midway && midway > after, view + ' ' + positions);
        await settle();
    }
    const field = p.locator('header .finder input');
    const initialWidth = (await field.boundingBox()).width;
    await field.fill('Notes');
    await button('Clear search').waitFor();
    await settle();
    assert.equal((await field.boundingBox()).width, initialWidth);
    const inert = await button('Clear search').evaluate(async (el) => {
        el.click();
        await new Promise(requestAnimationFrame);
        return el.isConnected && !!el.closest('[inert]');
    });
    assert(inert, 'Outgoing search button should fade without accepting clicks');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await field.fill('Notes');
    await button('Clear search').click();
    assert.equal(await p.locator('.finder [aria-label="Clear search"]').count(), 0);

    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.setViewportSize({ width: 390, height: 795 });
    await button('Actions for Notes.txt').waitFor();
    await settle();
    const full = await field.evaluate((input) => input.offsetWidth);
    await button('Actions for Notes.txt').click();
    await p.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const editor = p.getByRole('form', { name: 'Rename' }).locator('input');
    await editor.fill('Draft.txt');
    await editor.press('Enter');
    await button('Recent actions').click();
    const undo = button('Undo Renamed · Notes.txt');
    await undo.waitFor();
    await settle();
    const widths = await undo.evaluate(async (button) => {
        const menu = button.closest('.undo-menu');
        const finder = document.querySelector('header .finder input');
        const samples = [finder.offsetWidth];
        button.click();
        while (menu.isConnected && samples.length < 240) {
            await new Promise(requestAnimationFrame);
            samples.push(finder.offsetWidth);
        }
        return samples;
    });
    assert(widths[0] < full && widths.at(-1) === full);
    assert.deepEqual(
        widths,
        widths.toSorted((a, b) => a - b),
        'Search field jumped as Undo disappeared',
    );
});

await exercise('scrollbar-motion', async ({ p, url, vid, storage }) => {
    await mkdir(join(storage, 'Proofs'));
    await writeFile(join(storage, 'Notes.txt'), 'Notes');
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const action = (name) => p.getByRole('menuitem', { name, exact: true });
    const settle = () => p.waitForFunction(() => !document.getAnimations().length);
    async function check(trigger, selector) {
        await trigger.waitFor();
        await settle();
        const overflow = await trigger.evaluate(async (control, selector) => {
            control.click();
            await Promise.resolve();
            let largest = 0;
            let seen = false;
            for (let i = 0; i < 90; i++) {
                await new Promise(requestAnimationFrame);
                const el = document.querySelector(selector);
                if (!el) continue;
                seen = true;
                const style = getComputedStyle(el);
                if (style.overflowY === 'auto' || style.overflowY === 'scroll')
                    largest = Math.max(largest, el.scrollHeight - el.clientHeight);
                if (!document.getAnimations().length) break;
            }
            return seen ? largest : null;
        }, selector);
        assert.equal(overflow, 0, selector + ' showed a temporary scrollbar');
    }

    await button('Actions for Notes.txt').waitFor();
    await check(button('Go to folder'), '.path-options');
    await button('Close path editor').click();
    await button('Search options').click();
    await button('All drives').click();
    await check(button('Filters'), '.search-fields');
    await button('Close search options').click();
    await button('Actions for Notes.txt').click();
    await action('Share').click();
    await check(button('Public link'), '.link-dialog');
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'detached' });
    await check(button('Notes.txt'), '.preview:has(.text-panel)');
    await p.goBack();
    for (const width of [1320, 390]) {
        await p.setViewportSize({ width, height: 815 });
        await button('Actions for Notes.txt').click();
        await p.locator('.file-menu [aria-haspopup]').first().click();
        await check(action('Back'), '.menu-items');
        if (width === 390) {
            await check(action('Rename'), '.workspace .body');
            await button('Cancel').click();
        } else await p.keyboard.press('Escape');
        await p.locator('.file-menu').waitFor({ state: 'detached' });
    }
    await p.setViewportSize({ width: 390, height: 405 });
    await button('Actions for Notes.txt').click();
    await settle();
    assert(
        await p.locator('.menu-items').evaluate((el) => {
            el.scrollTop = el.scrollHeight;
            return el.scrollTop > 0 && getComputedStyle(el).overflowY === 'auto';
        }),
        'Short sheets must remain scrollable',
    );
});
