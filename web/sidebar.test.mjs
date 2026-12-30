import { exercise } from './testserver.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

await exercise('sidebar', async ({ p, api, url, vid, shot, storage }) => {
    await api('rules?volume=' + vid, { Retention: 7 }, 'PUT');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto(url + '/favourites');
    const side = p.locator('aside');
    const rows = side.locator('.sidebar-scroll .nav > :is(button,a)');
    const history = side.getByRole('link', { name: 'Trash and versions' });
    await rows.last().waitFor();
    assert.deepEqual(await rows.evaluateAll((items) => items.map((item) => item.ariaLabel)), [
        'Projects',
        'Second',
        'Private files',
        'Recent',
        'Favourites',
    ]);
    const measure = async (name) => {
        await shot(p, name);
        const trash = await history.boundingBox();
        const scroll = await side.locator('.sidebar-scroll').boundingBox();
        assert(scroll.y + scroll.height <= trash.y);
        assert(trash.y + trash.height <= (await side.locator('.storage').boundingBox()).y);
        if (name !== 'collapsed') {
            const labels = await side
                .locator('.nav > :is(button, a) > span:last-child, .storage > div > span, .person strong')
                .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().left));
            assert.equal(labels.length, (await rows.count()) + 3);
            assert(Math.max(...labels) - Math.min(...labels) < 1, 'Sidebar text should share one left edge');
        }
        const gaps = await rows.evaluateAll((controls) => {
            const boxes = controls.map((e) => e.getBoundingClientRect());
            return boxes.slice(1).map((b, i) => b.top - boxes[i].bottom);
        });
        console.log(name, gaps);
        return gaps;
    };
    const expanded = await measure('expanded');
    await p.getByLabel('Collapse sidebar').click();
    const collapsed = await measure('collapsed');
    await p.setViewportSize({ width: 375, height: 760 });
    await p.getByLabel('Toggle sidebar').click();
    await p.getByLabel('Close sidebar').waitFor();
    const mobile = await measure('mobile');
    for (const gaps of [expanded, collapsed, mobile]) {
        assert.equal(gaps.length, 4);
        assert(gaps[0] > 0 && gaps[0] === gaps[1] && gaps[0] === gaps[3]);
        assert(gaps[2] > gaps[0], 'Separate drives from the Recent and Favourites shortcuts');
    }

    const leaf = '2026_FINAL_DELIVERY_Christmas_private_internal_alternate_all_versions';
    const path = ['Clients', 'Acme', 'Photography', 'Deliverables', 'Final review', leaf];
    await mkdir(join(storage, ...path), { recursive: true });
    for (let i = 0; i < 24; i++) await mkdir(join(storage, 'Project ' + i));
    await p.setViewportSize({ width: 1320, height: 840 });
    await p.goto(url + '/drive/' + vid);
    await p.getByLabel('Expand sidebar').click();
    for (const name of path) await p.locator('.listing').getByRole('button', { name, exact: true }).click();
    const current = side.locator('.branch.selected button[aria-current="location"]');
    await current.getByText(leaf, { exact: true }).waitFor();
    const checkTree = async (name) => {
        await shot(p, name);
        assert(
            await side
                .locator('.sidebar-scroll')
                .evaluate((el) => el.scrollLeft === 0 && el.scrollWidth <= el.clientWidth + 1),
        );
        const text = await current.locator('span').boundingBox();
        const rail = await side.boundingBox();
        assert(text.width >= 45 && text.x + text.width <= rail.x + rail.width);
    };
    await checkTree('deep');
    const space = await side.evaluate((el) => {
        const scroll = el.querySelector('.sidebar-scroll');
        const edge = scroll.getBoundingClientRect().right;
        return {
            overflow: scroll.scrollHeight > scroll.clientHeight,
            gutter: edge - el.querySelector('.branch.selected').getBoundingClientRect().right,
            resizeGap: el.querySelector('.panel-resize').getBoundingClientRect().left - edge,
        };
    });
    assert(space.overflow);
    assert(space.gutter >= 8, 'Keep the overlay scrollbar clear of the selected folder');
    assert(space.resizeGap >= 0, 'The resize handle must not intercept the scrollbar');
    const pinned = await history.boundingBox();
    await side.locator('.sidebar-scroll').evaluate((el) => (el.scrollTop = el.scrollHeight));
    assert.deepEqual(await history.boundingBox(), pinned);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.getByLabel('Toggle sidebar').click();
    await checkTree('deep-mobile');
    for (const area of ['Settings', 'Administration']) {
        await side.locator('.person').click();
        await p.getByRole('link', { name: area, exact: true }).click();
        await p.locator('header strong').filter({ hasText: area }).waitFor();
        const direct = await p.locator('header').getByRole('link', { name: 'Back to files' }).boundingBox();
        assert(direct.height >= 44 && direct.y >= 0 && direct.x >= 0);
        await p.getByLabel('Toggle sidebar').click();
        const back = side.getByRole('link', { name: 'Back to files' });
        await back.waitFor();
        const drawer = await side.boundingBox();
        const box = await back.boundingBox();
        assert(box.height >= 44 && Math.abs(box.x + box.width / 2 - drawer.x - drawer.width / 2) < 1);
        await back.press('Enter');
        await p.getByRole('heading', { name: leaf, exact: true }).waitFor();
        await p.getByLabel('Toggle sidebar').click();
    }
});

await exercise('sidebar-collections', async ({ p, api, url, vid, storage, shot }) => {
    await mkdir(join(storage, 'Clients'));
    await api('collections', { name: 'Shortlist' });
    await api('collections', { name: 'Proofs', volume: vid, search: { query: 'proof' } });
    await p.goto(url + '/drive/' + vid);
    const side = p.locator('#sidebar');
    const button = (name) => side.getByRole('button', { name, exact: true });
    const link = (name) => side.getByRole('link', { name, exact: true });
    const toggle = button('Collections');
    const items = side.getByRole('group', { name: 'Collections' });
    const folder = button('Clients');
    await folder.waitFor();
    await link('Shortlist').waitFor();
    await button('Proofs').waitFor();
    await shot(p, 'open');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert((await link('Favourites').boundingBox()).y < (await toggle.boundingBox()).y);
    const start = (await folder.boundingBox()).y;
    assert((await items.boundingBox()).y < start);
    const resize = side.getByRole('separator');
    await resize.press('Home');
    assert(await toggle.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await resize.press('Enter');

    await toggle.press('Space');
    await side.locator('.disclosure').waitFor({ state: 'detached' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert((await folder.boundingBox()).y < start);
    for (const name of ['New collection', 'Manage collections']) {
        await button(name).click();
        const dialog = p.getByRole('dialog', { name });
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await dialog.waitFor({ state: 'hidden' });
    }
    await p.reload();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await link('Recent').click();
    await link('Favourites').click();
    assert.equal(await items.count(), 0);

    await p.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await button('Collapse sidebar').click();
    await link('Shortlist').waitFor();
    await button('Proofs').waitFor();
    await button('Expand sidebar').click();
    await toggle.waitFor();
    assert.equal(await items.count(), 0);
    await p.setViewportSize({ width: 375, height: 760 });
    await p.getByLabel('Toggle sidebar').click();
    await shot(p, 'folded-mobile');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.press('Enter');
    await link('Shortlist').click();
    await p.getByRole('heading', { name: 'Shortlist', exact: true }).waitFor();
    await p.reload();
    await p.getByLabel('Toggle sidebar').click();
    await link('Shortlist').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await link('Shortlist').getAttribute('aria-current'), 'page');
});

await exercise('sidebar-navigation', async ({ p, url, vid }) => {
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const sidebar = p.locator('#sidebar');
    const page = sidebar.locator('.sidebar-page:not([inert])');
    const account = sidebar.locator('.person');
    const menu = p.locator('#account-menu');
    const link = (name) => page.getByRole('link', { name, exact: true });
    await page.locator('.nav .sidebar-highlight').waitFor();
    const anchor = await account.boundingBox();

    async function select(name, reduced = false) {
        const moved = await link(name).evaluate(async (row) => {
            const top = (el) => el.getBoundingClientRect().top;
            const from = top(row.closest('nav').querySelector('.sidebar-highlight'));
            row.click();
            let between = false;
            for (let i = 0; i < 90; i++) {
                await new Promise(requestAnimationFrame);
                const mark = row.querySelector('.sidebar-highlight');
                if (!mark) continue;
                const y = top(mark);
                const to = top(row);
                if (Math.abs(y - to) < 0.5) return between;
                if (Math.abs(y - from) > 1 && (y - from) * (y - to) < 0) between = true;
            }
            throw Error('Highlight did not reach ' + row.textContent);
        });
        assert.equal(moved, !reduced, name);
    }
    async function switchArea(name) {
        await account.click();
        const entry = menu.getByRole('link', { name, exact: true });
        const leaving = await entry.evaluate(async (el) => {
            el.click();
            await new Promise(requestAnimationFrame);
            return !!document.querySelector('#sidebar .sidebar-page[inert][aria-hidden=true]');
        });
        assert(leaving, 'Outgoing links should be inert during the transition');
        await page.getByRole('navigation', { name }).waitFor();
        await p.waitForFunction(() => {
            const pages = document.querySelectorAll('#sidebar .sidebar-page');
            return pages.length === 1 && getComputedStyle(pages[0]).opacity === '1';
        });
        assert.deepEqual(await account.boundingBox(), anchor);
    }
    await select('Favourites');
    await switchArea('Settings');
    await select('Keyboard shortcuts');
    await switchArea('Administration');
    await select('Appearance');
    // Reverse an area switch while the previous selection is still in flight.
    await p.goBack();
    await link('Users').and(page.locator('[aria-current]')).waitFor();
    await p.goBack();
    await link('Keyboard shortcuts').waitFor();
    await p.goForward();
    await link('Users').waitFor();
    await sidebar.locator('.sidebar-page[inert]').waitFor({ state: 'detached' });
    await link('Back to files').press('Enter');
    await page.getByRole('navigation', { name: 'Locations' }).waitFor();
    await sidebar.locator('.sidebar-page[inert]').waitFor({ state: 'detached' });

    await account.click();
    const appearance = menu.getByRole('button', { name: /^Appearance/ });
    await appearance.click();
    await menu.getByRole('group', { name: 'Colour theme' }).waitFor();
    await p.keyboard.press('ArrowLeft');
    await p.waitForFunction(() => document.activeElement === document.querySelector('.account-links button'));
    // Inspect the first frames, before the incoming rows have settled.
    for (const selector of ['.account-links button', 'button[aria-label^="Appearance"]']) {
        const overflow = await menu.evaluate(async (panel, selector) => {
            panel.querySelector(selector).click();
            await Promise.resolve();
            const animations = panel.querySelector('.account-links').getAnimations({ subtree: true });
            for (const animation of animations) {
                animation.pause();
                animation.currentTime = 0;
            }
            const extra = panel.scrollWidth - panel.clientWidth;
            for (const animation of animations) animation.finish();
            return extra;
        }, selector);
        assert.equal(overflow, 0, 'The account popup should never scroll sideways');
    }
    await p.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await select('Recent', true);
    await p.setViewportSize({ width: 1000, height: 245 });
    await account.click();
    await appearance.click();
    assert(
        await menu.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
            return el.scrollTop > 0 && el.scrollWidth === el.clientWidth;
        }),
        'The popup should scroll vertically on very short screens',
    );
});
