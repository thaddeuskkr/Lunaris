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
    await rows.last().waitFor();
    const measure = async (name) => {
        await shot(p, name);
        if (name !== 'collapsed') {
            const labels = await side
                .locator('.nav > :is(button, a) > span:last-child, .storage > div > span, .person strong')
                .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().left));
            assert.equal(labels.length, (await rows.count()) + 2);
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
        // Three drives, history and Recent share a rhythm. The Collections
        // heading is visible between Recent and Favourites except when collapsed.
        assert.equal(gaps.length, 5);
        assert(
            gaps[0] > 0 && gaps.slice(0, 4).every((gap) => gap === gaps[0]),
            'All sidebar locations should have equal spacing',
        );
        if (gaps === collapsed) assert.equal(gaps[4], gaps[0]);
        else assert(gaps[4] > gaps[0]);
    }

    const leaf = '2026_FINAL_DELIVERY_Christmas_private_internal_alternate_all_versions';
    const path = ['Clients', 'Acme', 'Photography', 'Deliverables', 'Final review', leaf];
    await mkdir(join(storage, ...path), { recursive: true });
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
