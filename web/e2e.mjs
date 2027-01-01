// Run with npm test after building ../lunaris. Uses a disposable local volume.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { randomBytes, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import assert from 'node:assert/strict';
import { scrollToEntry } from './testserver.mjs';
const temp = await mkdtemp(join(tmpdir(), 'lunaris-e2e-'));
const pw = randomBytes(24).toString('hex');
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const addr = '127.0.0.1:' + socket.address().port;
socket.close();
const url = 'http://' + addr;
const storage = join(temp, 'files');
const executable = resolve(process.env.LUNARIS_TEST_BINARY || '../lunaris');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server, browser, setupToken;
async function start() {
    server = spawn(executable, [], {
        cwd: temp,
        stdio: ['ignore', 'inherit', 'pipe'],
        env: {
            ...process.env,
            LUNARIS_LISTEN: addr,
            LUNARIS_PUBLIC_URL: '',
            LUNARIS_DATA_DIR: join(temp, 'data'),
            LUNARIS_STORAGE_BASE: temp,
            LUNARIS_WEBDAV: '',
            LUNARIS_SFTP_LISTEN: '',
            LUNARIS_EVENT_HOOK: '',
        },
    });
    setupToken = undefined;
    let logs = '';
    server.stderr.on('data', (chunk) => {
        logs += chunk;
        setupToken = logs.match(/One-time setup token: ([0-9a-f]{48})/)?.[1];
    });
    for (let i = 0; i < 150; i++) {
        if (server.exitCode !== null) throw Error('server stopped');
        try {
            if ((await fetch(url + '/api/v1/me')).ok) return;
        } catch {}
        await wait(100);
    }
    throw Error('startup timed out');
}
async function stop() {
    if (server?.exitCode === null && !server.killed) {
        server.kill('SIGKILL');
        await once(server, 'exit');
    }
}
async function hash(path) {
    const h = createHash('sha256');
    for await (const c of createReadStream(path)) h.update(c);
    return h.digest('hex');
}
async function screenshot(p, name) {
    await p.waitForTimeout(250);
    if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, name + '.png') });
}
async function checkDropdown(p, name, above = false) {
    const trigger = p.getByRole('button', { name, exact: true });
    const menu = p.getByRole('menu');
    await trigger.click({ position: { x: 6, y: 6 } });
    await menu.waitFor();
    await screenshot(p, 'dropdown-' + name.toLowerCase().replaceAll(' ', '-') + '-' + p.viewportSize().width);
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    const box = await trigger.boundingBox();
    const rect = await menu.boundingBox();
    const x = box.x + rect.width <= p.viewportSize().width - 8 ? box.x : box.x + box.width - rect.width;
    const gap = above ? box.y - rect.y - rect.height : rect.y - box.y - box.height;
    const sheet = p.viewportSize().width <= 600 && /^(More actions|Actions for )/.test(name);
    if (sheet) {
        assert(Math.abs(rect.y + rect.height - (p.viewportSize().height - 8)) <= 2);
        assert(rect.width >= p.viewportSize().width - 20);
        assert(await menu.locator('.menu-heading').isVisible());
    } else assert(Math.abs(rect.x - x) < 1 && gap > 3 && gap < 8, JSON.stringify({ name, box, rect }));
    assert(
        rect.x >= 0 &&
            rect.y >= 0 &&
            rect.x + rect.width <= p.viewportSize().width &&
            rect.y + rect.height <= p.viewportSize().height,
    );
    if (sheet) await p.mouse.click(10, 10);
    else await trigger.click({ position: { x: Math.floor(box.width - 6), y: Math.floor(box.height - 6) } });
    await menu.waitFor({ state: 'hidden' });
    await trigger.press('Enter');
    await menu.waitFor();
    await p.keyboard.press('ArrowDown');
    assert(
        await menu
            .getByRole('menuitem')
            .nth(1)
            .evaluate((el) => document.activeElement === el),
    );
    const keyboard = await menu.evaluate((el) => ({ x: el.offsetLeft, y: el.offsetTop }));
    assert(Math.abs(keyboard.x - rect.x) < 1 && Math.abs(keyboard.y - rect.y) < 1);
    await p.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert(await trigger.evaluate((el) => document.activeElement === el));
}

async function settleMotion(locator) {
    await locator.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
}

async function dragPanel(p, panel, grip, delta) {
    await settleMotion(panel);
    const handle = () =>
        grip.evaluate((el) => {
            const style = getComputedStyle(el, '::after');
            return {
                height: parseFloat(style.height),
                color: style.backgroundColor,
                opacity: +style.opacity,
            };
        });
    const original = await panel.boundingBox();
    const idle = await handle();
    assert.equal(idle.opacity, 0);
    const bar = await grip.boundingBox();
    assert(bar.x > original.x && bar.x + bar.width < original.x + original.width);
    assert(bar.height >= original.height - 2);
    const inset = delta > 0 ? original.x + original.width - bar.x - bar.width : bar.x - original.x;
    assert(inset < 3);
    const x = bar.x + bar.width / 2;
    // Start well away from the centered guide, near opposite ends of the two panels.
    const y = delta > 0 ? bar.y + 30 : bar.y + bar.height - 30;
    await p.mouse.move(x, y);
    await p.waitForTimeout(250);
    const hovered = { ...idle, opacity: 1 };
    assert.deepEqual(await handle(), hovered);
    await p.mouse.down();
    await screenshot(p, delta > 0 ? 'sidebar-resizing' : 'details-resizing');
    const active = await handle();
    assert.equal(active.opacity, 1);
    assert.equal(active.height, idle.height * 1.2);
    assert.equal(active.color, 'rgb(255, 255, 255)');
    await p.mouse.move(x + delta, y, { steps: 4 });
    assert.equal((await panel.boundingBox()).width, original.width + Math.abs(delta));
    await p.mouse.up();
    await p.waitForTimeout(300);
    assert.deepEqual(await handle(), hovered);
    await p.mouse.move(x + delta, bar.y + bar.height / 2);
    await p.mouse.move(x + delta, delta > 0 ? bar.y + bar.height - 30 : bar.y + 30);
    await p.waitForTimeout(200);
    assert.deepEqual(await handle(), hovered);
    await p.mouse.move(x + delta - Math.sign(delta) * 40, y);
    await p.waitForTimeout(200);
    assert.deepEqual(await handle(), idle);
    return { x: x + delta, y };
}

async function checkPanelMotion(p) {
    const sidebar = p.locator('aside');
    const toggle = sidebar.locator('.sidebar-heading button');
    const width = () => sidebar.evaluate((el) => el.offsetWidth);
    const original = await width();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    // Scrub the actual toggle instead of sampling at a fixed wall-clock delay.
    const middle = await toggle.evaluate(async (button) => {
        const panel = button.closest('aside');
        button.click();
        await Promise.resolve();
        const animations = panel.getAnimations({ subtree: true });
        for (const animation of animations) {
            animation.pause();
            animation.currentTime = 40;
        }
        const tree = panel.querySelector('.tree-wrap');
        const sample = {
            width: panel.offsetWidth,
            height: tree.offsetHeight,
            opacity: +getComputedStyle(tree).opacity,
        };
        for (const animation of animations) animation.play();
        return sample;
    });
    await settleMotion(sidebar);
    const compact = await width();
    assert(middle.width > compact && middle.width < original);
    assert(middle.height > 0 && middle.opacity > 0 && middle.opacity < 1);
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await toggle.press('Enter');
    assert.equal(await width(), original);
    assert.equal(await sidebar.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
    await p.getByLabel('Toggle details').click();
    await p.getByLabel('Close details').click();
    await p.locator('.details-slot').waitFor({ state: 'detached' });
    await p.emulateMedia({ reducedMotion: null });
}

async function checkPanelResize(p) {
    const desktop = p.viewportSize();
    const sidebar = p.locator('aside');
    const grip = sidebar.getByRole('separator', { name: 'Resize sidebar' });
    const width = () => sidebar.evaluate((el) => el.offsetWidth);
    const original = await width();
    const { x, y } = await dragPanel(p, sidebar, grip, 100);
    await p.getByLabel('Toggle details').click();
    const details = p.locator('.inspector');
    const right = details.getByRole('separator', { name: 'Resize details' });
    await right.waitFor();
    await settleMotion(details);
    const initial = (await details.boundingBox()).width;
    await dragPanel(p, details, right, -80);
    await p.reload();
    await grip.waitFor();
    assert.equal(await width(), original + 100);
    await right.waitFor();
    assert.equal((await details.boundingBox()).width, initial + 80);
    await right.press('ArrowRight');
    assert.equal((await details.boundingBox()).width, initial + 70);
    await right.dblclick();
    assert.equal((await details.boundingBox()).width, initial);
    await p.getByLabel('Close details').click();
    await right.waitFor({ state: 'hidden' });
    await p.getByLabel('Collapse sidebar').click();
    assert(await grip.isHidden());
    await p.getByLabel('Expand sidebar').click();
    await settleMotion(sidebar);
    assert.equal(await width(), original + 100);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(5, y);
    await p.keyboard.press('Escape');
    await p.mouse.up();
    assert.equal(await width(), original + 100);
    await grip.press('ArrowLeft');
    assert.equal(await width(), original + 90);
    await grip.press('End');
    const widest = await width();
    assert.equal(widest, Number(await grip.getAttribute('aria-valuemax')));
    await p.setViewportSize({ width: 820, height: 650 });
    await p.waitForFunction((w) => document.querySelector('aside').offsetWidth < w, widest);
    assert(await p.locator('.listing').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.setViewportSize({ width: 375, height: 812 });
    await grip.waitFor({ state: 'hidden' });
    await p.getByLabel('Toggle sidebar').click();
    await p.getByLabel('Close sidebar').waitFor();
    assert.equal(await width(), 245);
    await p.getByLabel('Close sidebar').click();
    await p.setViewportSize(desktop);
    await grip.waitFor();
    assert.equal(await width(), widest);
    await grip.dblclick();
    assert.equal(await width(), original);
}

async function checkListHeight(p) {
    const rows = p.locator('.listing:not(.grid-view) .entry');
    const heights = () =>
        rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
    const before = await heights();
    assert(before.length > 0);
    await p.getByLabel('Grid view').click();
    const tile = p.locator('.grid-view .entry').first();
    assert((await tile.boundingBox()).height > before[0]);
    await p.getByLabel('List view').click();
    await rows.first().waitFor();
    assert.deepEqual(await heights(), before, 'List rows retained the grid tile height');
}

async function checkEmptyPosition(p) {
    const heading = p.getByText('This folder is empty', { exact: true });
    await heading.waitFor();
    const desktop = p.viewportSize();
    for (const size of [desktop, { width: 390, height: 844 }]) {
        await p.setViewportSize(size);
        await screenshot(p, `empty-list-${size.width}`);
        const list = await heading.boundingBox();
        await p.getByLabel('Grid view').click();
        await screenshot(p, `empty-grid-${size.width}`);
        const grid = await heading.boundingBox();
        assert(
            Math.abs(grid.y - list.y) < 1,
            `Empty state moved from ${list.y} to ${grid.y} at ${size.width}px`,
        );
        await p.getByLabel('List view').click();
    }
    await p.setViewportSize(desktop);
}
async function checkRowAlignment(items) {
    const centers = await items.evaluateAll((elements) =>
        elements.map((el) => {
            const { top, height } = el.getBoundingClientRect();
            return top + height / 2;
        }),
    );
    assert(
        centers.length >= 2 && Math.max(...centers) - Math.min(...centers) < 1,
        `Misaligned ${items}: ${centers.join(', ')}`,
    );
}
async function checkControlHeights(items, minimum) {
    const heights = await items.evaluateAll((elements) =>
        elements.map((el) => el.getBoundingClientRect().height),
    );
    assert(
        heights.length >= 2 &&
            Math.min(...heights) >= minimum &&
            Math.max(...heights) - Math.min(...heights) < 1,
        `Uneven or short controls in ${items}: ${heights.join(', ')}`,
    );
}
async function textStyle(item) {
    return item.evaluate((el) => {
        const { fontFamily, fontSize, fontWeight } = getComputedStyle(el);
        return { fontFamily, fontSize, fontWeight };
    });
}
async function checkMobileTabs(tabs, count) {
    const sizes = await tabs.evaluateAll((items) =>
        items.map((el) => parseFloat(getComputedStyle(el).fontSize)),
    );
    assert.equal(sizes.length, count, 'Unexpected number of mobile settings tabs');
    assert(
        sizes.every((size) => size >= 13 && size === sizes[0]),
        'Small or uneven mobile tab labels: ' + sizes.join(', '),
    );
}
async function checkCheckboxLabels(p) {
    const offsets = await p.locator('label > input[type=checkbox]').evaluateAll((boxes) =>
        boxes.map((box) => {
            const label = box.parentElement;
            const style = getComputedStyle(label);
            const firstLine =
                label.getBoundingClientRect().top +
                parseFloat(style.borderTopWidth) +
                parseFloat(style.paddingTop) +
                parseFloat(style.lineHeight) / 2;
            const { top, height } = box.getBoundingClientRect();
            return Math.abs(top + height / 2 - firstLine);
        }),
    );
    assert(
        offsets.length && offsets.every((delta) => delta < 0.5),
        'Checkbox offsets: ' + offsets.join(', '),
    );
}
async function checkSignInOptions() {
    const p = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1368, height: 739 } });
    const profile = await (await p.request.get(url + '/api/v1/me')).json();
    let only = true;
    await p.route('**/api/v1/me', (route) =>
        route.fulfill({ json: { ...profile, oidc: true, only, redirect: false } }),
    );
    await p.goto(url);
    const oidc = p.getByRole('link', { name: 'Sign in with OpenID Connect' });
    await oidc.waitFor();
    await p.evaluate(() => document.fonts.ready);
    await screenshot(p, 'login-oidc');
    assert.equal(await oidc.getAttribute('href'), '/api/v1/oidc');
    assert.equal(await p.locator('form').count(), 0);
    const subtitle = await p.locator('.login-heading p').boundingBox();
    const action = await oidc.boundingBox();
    assert(action.y - subtitle.y - subtitle.height >= 20);
    assert(action.height >= 44);
    await p.setViewportSize({ width: 320, height: 568 });
    await screenshot(p, 'login-small');
    assert((await oidc.boundingBox()).height < 50);
    assert(await p.locator('.login').evaluate((el) => el.scrollWidth <= el.clientWidth));
    only = false;
    await p.setViewportSize({ width: 390, height: 844 });
    await p.reload();
    await oidc.waitFor();
    await screenshot(p, 'login-mixed');
    const local = await p.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
    const provider = await oidc.boundingBox();
    assert.equal(local.width, provider.width);
    assert.equal(local.height, provider.height);
    assert(provider.y > local.y + local.height);
    await p.close();
}
async function checkFileNavigation(p) {
    const desktop = p.viewportSize();
    const listing = p.locator('.listing');
    const filenames = listing.locator('.filename');
    const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
    const press = (key) => p.keyboard.press(key);
    const label = (name) => p.getByLabel(name, { exact: true });

    await listing.press('Home');
    assert(await focused(filenames.first()));
    await press('ArrowDown');
    assert(await focused(filenames.nth(1)));
    await press('Space');
    assert(await label('Select Documents').isChecked());
    assert(await label('Select loaded items').evaluate((el) => el.indeterminate));
    await label('Select Personal').click({ modifiers: ['Shift'] });
    await p.getByText('3 selected', { exact: true }).first().waitFor();
    await press('Escape');
    await filenames.nth(1).press('Enter');
    await label('Select Readme.txt').waitFor();
    assert(await focused(listing));
    await press('ArrowDown');
    await press('Enter');
    await p.locator('.preview pre').waitFor();
    await press('Escape');
    await listing.waitFor();
    assert(await focused(filenames.first()));
    await press('Backspace');
    await label('Select Documents').waitFor();

    await p.setViewportSize({ width: 820, height: 650 });
    await label('Toggle details').click();
    await label('Select Projects').check();
    await screenshot(p, 'tablet-inspector');
    assert(await listing.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await label('Clear selection').click();
    await label('Toggle details').click();
    await p.setViewportSize({ width: 375, height: 812 });
    await label('Toggle sidebar').waitFor();
    await settleMotion(p.locator('aside'));
    await label('Toggle sidebar').press('Enter');
    await label('Close sidebar').waitFor();
    assert(await focused(label('Close sidebar')));
    await press('Escape');
    await label('Close sidebar').waitFor({ state: 'hidden' });
    assert(await focused(label('Toggle sidebar')));
    await label('Grid view').click();
    await listing.press('Home');
    await press('ArrowRight');
    assert(await focused(filenames.nth(1)));
    await press('ArrowDown');
    assert(await focused(filenames.nth(3)));
    assert(
        await filenames
            .nth(3)
            .evaluate(
                (el) =>
                    getComputedStyle(el.closest('.entry')).outlineStyle === 'solid' &&
                    getComputedStyle(el).outlineStyle === 'none',
            ),
    );

    await press('/');
    const search = label('Search files');
    assert(await focused(search));
    await p.route(
        '**/api/v1/files?*q=Readme*',
        (route) => route.fulfill({ status: 503, json: { error: 'Listing unavailable' } }),
        { times: 1 },
    );
    await search.fill('Readme');
    await listing.getByRole('alert').waitFor();
    assert.equal(await p.getByText('No matches').count(), 0);
    await listing.getByText('Try again').click();
    await label('Select Documents/Readme.txt').waitFor();
    await screenshot(p, 'grid-search-mobile');
    assert(
        await filenames.first().evaluate((el) => {
            const icon = el.querySelector('.file-icon').getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            return icon.top >= rect.top && icon.bottom <= rect.bottom && el.scrollWidth <= el.clientWidth;
        }),
    );
    await filenames.first().press('Escape');
    assert.equal(await search.inputValue(), '');
    await label('Select Documents').waitFor();
    await label('List view').click();
    await p.setViewportSize(desktop);
}

async function checkWorkspace(p) {
    const name = p.locator('.name-editor input');
    const select = (name) => p.getByLabel('Select ' + name, { exact: true });
    const filename = (name) => p.locator('.filename', { hasText: name });
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const selectedText = () => name.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
    await p.getByLabel('New', { exact: true }).click();
    await menu('New file').click();
    assert.equal(await selectedText(), 'Untitled file');
    await name.fill('Notes.txt');
    await name.press('Enter');
    await p.locator('.name-editor [role=alert]').waitFor();
    assert.equal(await name.inputValue(), 'Notes.txt');
    await screenshot(p, 'name-conflict');
    await name.fill('Draft.txt');
    await name.press('Enter');
    await select('Draft.txt').check();
    await p.keyboard.press('F2');
    assert.equal(await selectedText(), 'Draft');
    await name.fill('Notes.txt');
    await name.press('Enter');
    await p.locator('.name-editor [role=alert]').waitFor();
    assert.equal(await name.inputValue(), 'Notes.txt');
    await name.press('Escape');
    await p.getByLabel('Toggle details').click();
    await select('Projects').check();
    await p.locator('.inspector').getByText('2 selected').waitFor();
    await p.locator('.inspector').getByText('0 B').waitFor();
    await screenshot(p, 'inspector');
    await filename('Notes.txt').click();
    await p.getByText('Lunaris preview').waitFor();
    await screenshot(p, 'viewer');
    assert(
        await p
            .locator('.preview pre')
            .evaluate(
                (el) => el.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top < 2,
            ),
    );
    await p.keyboard.press('ArrowLeft');
    await p.locator('.viewer h1').getByText('Draft.txt').waitFor();
    await p.getByText('This file is empty.').waitFor();
    await p.goBack();
    await p.locator('.selection').getByText('2 selected').waitFor();
    await p.goForward();
    await p.locator('.viewer h1').getByText('Draft.txt').waitFor();
    assert.equal(await p.locator('aside .back-link').count(), 0);
    await p.locator('.viewer-heading').getByRole('button', { name: 'Back to files' }).click();
    await p.getByLabel('Clear selection').click();
    await p.reload();
    await p.getByLabel('Close details').click();
    await p.getByLabel('Grid view').click();
    await p.getByLabel('Actions for Draft.txt').click();
    await menu('Rename').click();
    assert.equal(await selectedText(), 'Draft');
    await screenshot(p, 'rename-grid');
    await name.fill('Updated.txt');
    await name.press('Enter');
    await select('Updated.txt').check();
    await p.keyboard.press('Delete');
    const deletion = p.getByRole('dialog');
    await deletion.getByText(/Updated.txt/).waitFor();
    assert(await deletion.evaluate((el) => el.matches(':modal')));
    await p.keyboard.press('Enter');
    await deletion.waitFor({ state: 'hidden' });
    await select('Projects').check();
    await p.keyboard.press('Delete');
    await deletion.getByText('Delete 2 items?').waitFor();
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.entry.chosen').count(), 2);
    await select('Projects').uncheck();
    await p.setViewportSize({ width: 375, height: 812 });
    await p.getByLabel('Actions for Updated.txt').click();
    await menu('Rename').click();
    assert((await name.boundingBox()).width > 120);
    await screenshot(p, 'rename-grid-mobile');
    await name.press('Escape');
    await p.getByLabel('Toggle details').click();
    await p.locator('.inspector').getByText('Updated.txt').waitFor();
    await screenshot(p, 'details-mobile');
    await p.goBack();
    await p.getByLabel('Actions for Updated.txt').click();
    await menu('Delete').click();
    await screenshot(p, 'delete-mobile');
    await p.locator('dialog .danger').click();
    await select('Updated.txt').waitFor({ state: 'hidden' });
    await p.setViewportSize({ width: 1350, height: 840 });
    await p.getByLabel('List view').click();
    await p.locator('footer a').click();
    await p.waitForURL(url + '/settings/shortcuts');
    await p.reload();
    await p.locator('.shortcuts').getByText('File management').waitFor();
    await screenshot(p, 'shortcuts');
    await backToFiles(p);
    await checkViewerPaging(p);
}

async function checkSelectionDownloads(p) {
    const bar = p.locator('.selection');
    const download = bar.getByRole('button', { name: 'Download ZIP', exact: true });
    const more = bar.getByRole('button', { name: 'More actions' });
    const zip = p.getByRole('menuitem', { name: 'Download as ZIP', exact: true });
    const originalSize = p.viewportSize();
    const rowActions = p.getByRole('button', { name: 'Actions for 2 selected items', exact: true });
    assert.equal(await rowActions.count(), 2);
    await rowActions.first().click();
    const batchMenu = p.getByRole('menu', { name: 'Actions for 2 selected items menu' });
    await batchMenu.getByText('2 selected items', { exact: true }).waitFor();
    await p.keyboard.press('Escape');
    await download.hover();
    const desktop = await bar.boundingBox();
    assert((await download.boundingBox()).height >= desktop.height - 12);
    for (const width of [320, 390, 540]) {
        await p.setViewportSize({ width, height: 812 });
        await p.getByLabel('Toggle sidebar').waitFor();
        assert(await download.locator('svg').isVisible());
        const area = await bar.boundingBox();
        for (const button of [bar.getByLabel('Clear selection'), download, more]) {
            const rect = await button.boundingBox();
            assert(rect.height >= 44 && rect.width >= 44);
            assert(Math.abs(rect.y + rect.height / 2 - (area.y + area.height / 2)) < 1);
            assert(rect.x > area.x && rect.x + rect.width < area.x + area.width);
        }
    }
    await more.click();
    assert.equal(await p.getByRole('menuitem', { name: 'Download', exact: true }).count(), 0);
    const archiveMenu = p.getByRole('menuitem', { name: 'Download archive', exact: true });
    await archiveMenu.click();
    await zip.waitFor();
    await p.keyboard.press('Escape');
    assert(await archiveMenu.evaluate((el) => el === document.activeElement));
    await p.keyboard.press('Escape');
    await p.getByLabel('Clear selection').click();
    await p.getByLabel('Select Notes.txt', { exact: true }).check();
    await more.click();
    await p.getByRole('menuitem', { name: 'Download', exact: true }).waitFor();
    const picker = await p.evaluateHandle(() => window.showSaveFilePicker);
    await p.evaluate(() => delete window.showSaveFilePicker);
    try {
        const received = p.waitForEvent('download');
        await archiveMenu.click();
        await zip.click();
        const file = await received;
        assert.equal(file.suggestedFilename(), 'Lunaris.zip');
        const bytes = await readFile(await file.path());
        assert.equal(bytes.readUInt32LE(0), 0x04034b50);
        assert(bytes.includes('Notes.txt'));
        assert(!bytes.includes('Documents/'));
        await checkArchiveRestart(p);
    } finally {
        await p.evaluate((fn) => {
            if (fn) window.showSaveFilePicker = fn;
        }, picker);
        await picker.dispose();
        await p.setViewportSize(originalSize);
    }
}

async function checkArchiveRestart(p) {
    // Hold the first archive request. Let the restarted request reach the server.
    await p.evaluate(() => {
        window.truncations = [];
        window.showSaveFilePicker = async () => ({
            name: 'My notes.zip',
            createWritable: async () => ({
                truncate: async (size) => window.truncations.push(size),
                seek: async () => {},
                write: async () => {},
                close: async () => {},
            }),
        });
    });
    const archive = '**/api/v1/archive';
    let release;
    const hold = new Promise((resolve) => {
        release = resolve;
    });
    await p.route(
        archive,
        async (route) => {
            await hold;
            await route.abort().catch(() => {});
        },
        { times: 1 },
    );
    const start = p.waitForRequest(archive);
    await p.getByLabel('More actions', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Download archive' }).click();
    await p.getByRole('menuitem', { name: 'Download as ZIP' }).click();
    await start;
    await openTransfers(p);
    await p.getByLabel('Pause', { exact: true }).click();
    const dialog = p.getByRole('dialog', { name: 'Pause ZIP download?' });
    await dialog.getByText(/will restart from the beginning/).waitFor();
    await dialog.getByRole('button', { name: 'Pause ZIP' }).click();
    release();
    const restart = p.waitForRequest(archive);
    await p.getByRole('button', { name: 'Restart ZIP' }).click();
    assert.equal((await restart).headers().range, undefined);
    await p.getByLabel('Dismiss completed transfer').waitFor();
    assert.deepEqual(await p.evaluate(() => window.truncations), [0, 0]);
    await p.getByLabel('Search transfers').fill('Notes.txt');
    await p.locator('.transfer-row').getByText('My notes.zip').waitFor();
    await p.getByLabel('Dismiss completed transfer').click();
    await backToFiles(p);
}

async function checkTouchLayout(desktop, name) {
    // A landscape phone can be wider than the desktop sidebar breakpoint.
    const phone = await browser.newPage({
        storageState: await desktop.context().storageState(),
        viewport: { width: 874, height: 272 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: 'reduce',
    });
    phone.on('pageerror', (e) => errors.push(e));
    const button = (name) => phone.getByRole('button', { name, exact: true });
    try {
        await phone.goto(url);
        await button('Toggle sidebar').tap();
        const account = phone.locator('aside .person');
        await account.waitFor();
        await settleMotion(phone.locator('aside'));
        const rect = await account.boundingBox();
        assert(rect.y >= 0 && rect.y + rect.height <= phone.viewportSize().height);
        await button('Close sidebar').tap();
        await button('Folder tools').tap();
        await button('List view').tap();
        const search = phone.getByLabel('Search files');
        await search.fill('Editorial agreement');
        await search.press('Enter');
        assert(await search.evaluate((el) => el !== document.activeElement));
        const actions = button('Actions for Projects/Design/' + name);
        await actions.waitFor();
        const listing = phone.locator('.listing');
        const row = listing.locator('.entry').first();
        assert((await listing.boundingBox()).height >= (await row.boundingBox()).height);
        await button('Grid view').tap();
        await phone.locator('.grid-view').waitFor();
        const grid = await listing.boundingBox();
        const second = listing.locator('.entry').nth(1);
        const path = await second.locator('.result-parent').boundingBox();
        assert(path.y + path.height <= grid.y + grid.height + 1);
        assert((await second.locator('.more').boundingBox()).height >= 44);
        await button('New').tap();
        await phone.getByRole('menuitem', { name: 'New folder' }).tap();
        const destination = await phone.locator('#name-destination').boundingBox();
        const edit = await phone.locator('.edit-field').boundingBox();
        const firstFile = await listing.locator('.entry:not(.name-editor)').first().boundingBox();
        assert(destination.x + destination.width <= edit.x);
        assert(Math.max(edit.y + edit.height, destination.y + destination.height) <= firstFile.y);
        await button('Cancel').tap();
        const last = listing.locator('.more').last();
        await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
        await last.tap();
        await phone.getByRole('menuitem', { name: 'Rename' }).tap();
        const field = phone.getByRole('textbox', { name: 'File name' });
        const rename = await field.boundingBox();
        const cancel = await button('Cancel').boundingBox();
        // Safari's tab strip and the landscape keyboard leave 55 points for the editor.
        assert(rename.y >= 0 && rename.y + rename.height <= 55 && cancel.y + cancel.height <= 55);
        await button('Cancel').tap();
        await field.waitFor({ state: 'hidden' });
        const restored = await last.boundingBox();
        const selected = await listing.boundingBox();
        assert(restored.y >= selected.y && restored.y + restored.height <= selected.y + selected.height + 1);
        await button('Clear selection').tap();

        await phone.setViewportSize({ width: 402, height: 760 });
        await button('List view').tap();
        await actions.tap();
        await phone.getByRole('menuitem', { name: 'Rename' }).tap();
        assert(
            await field.evaluate(
                (el) => el.selectionStart === el.selectionEnd && el.value.slice(el.selectionEnd) === '.txt',
            ),
        );
        await button('Cancel').tap();
        await field.waitFor({ state: 'hidden' });
        await phone.goto(url + '/settings/transfers');
        const advanced = phone.locator('.tuning summary');
        await advanced.waitFor();
        assert((await advanced.boundingBox()).height >= 44);
        assert((await phone.locator('.queue-link').boundingBox()).height >= 44);
        await advanced.tap();
        await phone.locator('.tuning[open]').waitFor();
    } finally {
        await phone.close();
    }
}

async function checkSimilarFiles(p) {
    const desktop = p.viewportSize();
    const title = 'Editorial agreement • December 2026 • Final - ';
    const versions = ['signed', 'revised', ...Array.from({ length: 9 }, (_, i) => 'draft ' + i)];
    const folder = join(storage, 'Projects', 'Design');
    const names = versions.map((v) => title + v + '.txt');
    for (const name of names) await writeFile(join(folder, name), 'Agreement');
    await checkTouchLayout(p, names[0]);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const menu = p.getByRole('menu');
    const search = p.getByLabel('Search files');
    const file = (name) => p.locator('.filename[title="Projects/Design/' + name + '"]');
    await p.locator('.filename[title="Projects"]').click();
    await p.locator('.filename[title="Projects/Design"]').waitFor();
    await search.fill('Editorial agreement');
    await file(names[0]).waitFor();
    await button('Grid view').click();
    const tiles = p.locator('.grid-view .filename');
    const columns = await p
        .locator('.grid-view')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert(columns < names.length && names.length < 2 * columns);
    await tiles.first().focus();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    assert(await tiles.nth(columns).evaluate((el) => el === document.activeElement));
    await p.keyboard.press('ArrowUp');
    assert(await tiles.first().evaluate((el) => el === document.activeElement));
    for (const [width, mode] of [
        [desktop.width, 'Grid'],
        [390, 'Grid'],
        [320, 'List'],
    ]) {
        await p.setViewportSize({ width, height: 590 });
        await button(mode + ' view').click();
        for (const name of names.slice(0, 2)) {
            const label = file(name);
            await label.scrollIntoViewIfNeeded();
            assert.equal(await label.locator('.result-parent').textContent(), 'Projects/Design');
            const tail = label.locator('.file-label > span:last-child');
            const version = name.split(' ').pop();
            assert(
                await tail.evaluate((el, version) => {
                    const text = el.querySelector('bdi').firstChild;
                    const range = document.createRange();
                    if (!text.data.endsWith(version)) return false;
                    range.setStart(text, text.length - version.length);
                    range.setEnd(text, text.length);
                    const rect = range.getBoundingClientRect();
                    const box = el.getBoundingClientRect();
                    return rect.width > 0 && rect.left >= box.left - 1 && rect.right <= box.right + 1;
                }, version),
            );
        }
    }
    await button('Actions for Projects/Design/' + names[0]).click();
    assert.equal(await menu.locator('.menu-heading').textContent(), 'Projects/Design/' + names[0]);
    assert(await menu.evaluate((el) => el.hasAttribute('data-more')));
    await p.keyboard.press('End');
    await menu.locator('[role=menuitem]:focus', { hasText: 'Delete' }).waitFor();
    await p.keyboard.press('Escape');
    await p.keyboard.press('Enter');
    await menu.locator('[role=menuitem]:focus', { hasText: 'Open' }).waitFor();
    assert(await menu.locator('.menu-items').evaluate((el) => el.scrollTop === 0));
    await p.keyboard.press('Escape');
    await button('Clear selection').click();
    for (const [width, height] of [
        [568, 320],
        [844, 305],
    ]) {
        await p.setViewportSize({ width, height });
        const listing = p.getByRole('region', { name: 'Search results' });
        const header = await p.locator('header').boundingBox();
        assert((await p.locator('.heading h1').boundingBox()).y >= header.y + header.height);
        assert(
            (await listing.boundingBox()).height >=
                (await listing.locator('.entry').first().boundingBox()).height,
        );
        await listing.getByRole('checkbox').first().check();
        const bar = await p.getByRole('group', { name: 'Selection actions' }).boundingBox();
        assert(bar.y >= 0 && bar.y + bar.height <= height);
        await button('Clear selection').click();
    }
    await p.setViewportSize({ width: 320, height: 590 });
    await button('Upload').click();
    await menu.getByText('Upload to Shared storage/Projects').waitFor();
    await p.keyboard.press('Escape');
    await button('New').click();
    await menu.getByRole('menuitem', { name: 'New folder' }).click();
    await p.locator('#name-destination').getByText('Shared storage/Projects').waitFor();
    const input = p.locator('.name-editor input');
    await input.fill('Contact sheets');
    await checkRowAlignment(p.locator('.name-editor :is(input, .edit-controls button)'));
    await input.press('Enter');
    const notice = p.locator('.toast');
    await notice.getByText('Shared storage/Projects/Contact sheets').waitFor();
    assert.equal(await search.inputValue(), 'Editorial agreement');
    await notice.getByRole('button', { name: 'Show in folder' }).click();
    await p.locator('.entry.chosen .filename[title="Projects/Contact sheets"]').waitFor();
    assert.equal(await search.inputValue(), '');
    await p.setViewportSize(desktop);
    await p.locator('aside').getByRole('button', { name: 'Shared storage', exact: true }).click();
    await button('Actions for Projects').waitFor();
    await rm(join(storage, 'Projects', 'Contact sheets'), { recursive: true });
    for (const name of names) await rm(join(folder, name));
}

async function checkSelectionSafety(p) {
    const name = 'invoice-039.txt';
    const where = (n) => 'Documents/Group ' + n;
    for (let n = 0; n < 5; n++) {
        const dir = join(storage, where(n));
        await mkdir(dir);
        for (let i = 0; i < 45; i++)
            await writeFile(join(dir, 'invoice-' + String(i).padStart(3, '0') + '.txt'), '');
    }
    const search = p.getByLabel('Search files');
    const menu = (name) => p.getByRole('menuitem', { name, exact: true });
    const choose = (n) => p.getByLabel('Select ' + where(n) + '/' + name, { exact: true });
    const sort = p.locator('.labels button').first();
    await p.route(
        '**/files?*dirs=1*',
        (route) => route.fulfill({ status: 503, json: { error: 'Folders offline' } }),
        { times: 1 },
    );
    await p.getByLabel('Refresh', { exact: true }).click();
    const retryTree = p.getByRole('button', { name: 'Retry folders' });
    await retryTree.waitFor();
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    await screenshot(p, 'tree-retry');
    await retryTree.click();
    await p.locator('aside .tree').getByText('Documents', { exact: true }).waitFor();
    await search.fill('invoice-');
    await p.getByText('200 of 225 items', { exact: true }).first().waitFor();
    await p.getByLabel('Select Documents/Group 0/invoice-000.txt', { exact: true }).check();
    await sort.click();
    const bar = p.locator('.selection');
    await bar.getByText(/1 outside this page/).waitFor();
    await bar.getByRole('button', { name: 'More actions' }).click();
    await menu('Open').click();
    await p.locator('.viewer h1').getByText('invoice-000.txt').waitFor();
    await screenshot(p, 'outside-preview');
    await p.keyboard.press('Escape');
    await p.getByLabel('Clear selection').click();
    await sort.click();
    await p.getByLabel('Select Documents/Group 0/invoice-000.txt', { exact: true }).waitFor();
    await p.getByLabel('Select loaded items').check();
    await bar.getByText('200 selected', { exact: true }).waitFor();
    await bar.getByText('200 of 225 loaded · 25 unselected').waitFor();
    await bar.getByText(/0 B$/).waitFor();
    // Measure both labels in the same frame during the selection bar's entrance.
    const aligned = await bar.locator('.selection-count').evaluate((el) => {
        const count = el.querySelector('b').getBoundingClientRect();
        const size = el.querySelector('.muted').getBoundingClientRect();
        return Math.abs(size.y - count.y) < 1 && Math.abs(size.x - count.right) < count.height;
    });
    assert(aligned, 'The total size should sit beside the selected count, above the paging details');
    const firstPageStatus = p.waitForResponse(
        (r) => r.url().endsWith('/shares/status') && r.request().postDataJSON().paths.length === 201,
    );
    await sort.click();
    await bar.getByText(/25 outside this page/).waitFor();
    await (await firstPageStatus).finished();
    // The 25 outside the loaded 200 leave 175 selected in this page.
    await bar.getByText('200 selected', { exact: true }).waitFor();
    await p.locator('.listing[data-loaded="200"]').waitFor();
    await p.locator('.listing [data-file-index="0"]:not(.chosen)').waitFor();
    await scrollToEntry(p.locator('.listing'), 25);
    await p.locator('.listing [data-file-index="24"]:not(.chosen)').waitFor();
    await p.locator('.listing [data-file-index="25"].chosen').waitFor();
    await screenshot(p, 'sorted');
    const additionalStatus = p.waitForRequest('**/shares/status');
    await p.locator('.listing').evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 320));
    assert.equal((await additionalStatus).postDataJSON().paths.length, 25);
    await p.getByRole('button', { name: 'Load more' }).waitFor({ state: 'hidden' });
    await p.locator('.listing[data-loaded="225"]').waitFor();
    await p.locator('.listing').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await p.locator('.listing [data-file-index="224"].chosen').waitFor();
    assert.equal(await bar.getByText(/outside this page/).count(), 0);
    await bar.getByText('200 selected', { exact: true }).waitFor();
    await p.getByLabel('Clear selection').click();
    await search.fill(name);
    await p.getByText('5 items', { exact: true }).first().waitFor();
    for (let n = 0; n < 5; n++) await choose(n).check();
    await p.keyboard.press('Delete');
    const targets = p.getByRole('region', { name: 'Items to delete' });
    for (let n = 0; n < 5; n++)
        await targets.getByText('Shared storage/' + where(n), { exact: true }).waitFor();
    await screenshot(p, 'delete-paths');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.entry.chosen').count(), 5);
    await p.getByLabel('Clear selection').click();
    await p.getByLabel('Actions for ' + where(2) + '/' + name, { exact: true }).click();
    await menu('Show in folder').click();
    await p.getByLabel('Select ' + name, { exact: true }).waitFor();
    await p.locator('.entry.chosen .filename:focus').waitFor();
    await screenshot(p, 'revealed');
    assert.equal(await search.inputValue(), '');
    await p.goBack();
    await choose(2).waitFor();
    assert.equal(await search.inputValue(), name);
    await choose(2).check();
    await p.keyboard.press('Control+c');
    await p.getByRole('button', { name: 'Private files', exact: true }).click();
    await p.getByRole('button', { name: 'Paste here', exact: true }).click();
    await p
        .getByRole('dialog', { name: 'Review sharing changes' })
        .getByRole('button', { name: 'Copy', exact: true })
        .click();
    await p.getByLabel('Select ' + name, { exact: true }).waitFor();
    for (let n = 0; n < 5; n++) await rm(join(storage, where(n)), { recursive: true });
    await p.getByRole('button', { name: 'Shared storage', exact: true }).click();
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    const sortMenu = p.getByRole('button', { name: 'View and sort', exact: true });
    assert.equal(await sortMenu.getAttribute('aria-description'), 'Sorted by name, descending');
    await sortMenu.click();
    await menu('Reset folder view').click();
    await p.locator('.listing .filename').first().filter({ hasText: 'Design' }).waitFor();
    console.log(
        'Verified selection across pages, duplicate deletion review, search history and cross-drive copy',
    );
}

async function checkViewerPaging(p) {
    const dir = join(storage, 'Music');
    const search = p.getByLabel('Search files');
    const listing = p.locator('.listing');
    const filename = (name) => p.locator('.filename', { hasText: name });
    const scroll = () => listing.evaluate((el) => el.scrollTop);
    // Place the image at the end of the first page and the long text on page two.
    for (let i = 0; i < 199; i++)
        await writeFile(join(dir, 'sample-' + String(i).padStart(3, '0') + '.bin'), '');
    await writeFile(join(dir, 'sample-image.png'), await p.locator('.brand img').screenshot());
    await writeFile(join(dir, 'sample-text.txt'), 'A sample line of text.\n'.repeat(15000));
    const showImage = async () => {
        // Sorting back can restore the end of the previous window.
        await p
            .locator('.listing:not([inert])[data-windowed] .filename', { hasText: 'sample-' })
            .first()
            .waitFor();
        await scrollToEntry(listing, 199);
        await p.locator('[data-file-index="199"] .filename', { hasText: 'sample-image.png' }).waitFor();
    };
    await search.fill('sample-');
    await showImage();
    await p.locator('.labels button').first().click();
    await filename('sample-text.txt').waitFor();
    await p.locator('.labels button').first().click();
    await showImage();
    await search.fill('sample-text');
    await p.locator('.listing[data-loaded="1"]').waitFor();
    await p.getByLabel('Actions for Music/sample-text.txt').click();
    await p.getByRole('menuitem', { name: 'Show in folder' }).click();
    // Show in folder now resolves the next page automatically and returns keyboard focus.
    await p.locator('.entry.chosen .filename:focus').getByText('sample-text', { exact: true }).waitFor();
    await screenshot(p, 'reveal-page-two');
    await p.goBack();
    await p.getByLabel('Select Music/sample-text.txt').waitFor();
    await search.fill('sample-');
    await showImage();
    await p.getByLabel('Select Music/sample-image.png').check();
    await p.waitForTimeout(250);
    await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const before = await scroll();
    assert(before > 0);
    await filename('sample-image.png').click();
    await p.getByLabel('Zoom in').click();
    const overflow = () =>
        p
            .locator('.preview')
            .evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
    await settleMotion(p.locator('.zoom-area'));
    assert(await overflow());
    await p.getByLabel('Fit image').click();
    await settleMotion(p.locator('.zoom-area'));
    assert(!(await overflow()));
    await p.getByLabel('Next file').click();
    await p.getByText(/Preview limited to 256 KB/).waitFor();
    await p.keyboard.press('Escape');
    await listing.waitFor();
    assert.equal(await search.inputValue(), 'sample-');
    // Loading the last page removes both Load more and the selection's
    // paging hint. The new maximum scroll offset can be smaller.
    const maximum = await listing.evaluate((el) => el.scrollHeight - el.clientHeight);
    assert.equal(await scroll(), Math.min(before, maximum));
    assert(await p.getByLabel('Select Music/sample-image.png').isChecked());
    await filename('sample-197.bin').click();
    await p.getByText('Preview unavailable for this file type').waitFor();
    await p.keyboard.press('Escape');
    await search.fill('');
    await filename('Notes.txt').waitFor();
}
async function checkSessionDialogs(p) {
    const other = await browser.newContext();
    const dialog = p.getByRole('dialog');
    const current = () => other.request.get(url + '/api/v1/me').then((r) => r.json());
    try {
        const res = await other.request.post(url + '/api/v1/login', {
            headers: { 'X-Lunaris': '1' },
            data: { name: 'admin', password: pw },
        });
        assert(res.ok());
        await p.getByRole('link', { name: 'Settings', exact: true }).click();
        await p.getByText('This session').waitFor();
        await p.getByText('Change local password').click();
        await p.getByLabel('Current password').waitFor();
        const mobile = p.viewportSize();
        await checkControlHeights(p.locator('.line-password input, .line-password button, .line .btn'), 44);
        await p.setViewportSize({ width: 1350, height: 840 });
        await checkRowAlignment(p.locator('.line-password input'));
        await p.setViewportSize(mobile);
        const revoke = p.getByRole('button', { name: 'Revoke', exact: true });
        await revoke.click();
        await dialog.getByText(/current session/).waitFor();
        await dialog.getByText('Cancel').click();
        assert((await current()).user.ID);
        await revoke.click();
        await dialog.getByText('Revoke session', { exact: true }).click();
        await revoke.waitFor({ state: 'hidden' });
        assert.equal((await current()).user.ID, '');
        await p.getByRole('button', { name: 'Sign out', exact: true }).click();
        await dialog.getByText(/on this browser/).waitFor();
        await p.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await p.getByText('This session').waitFor();
    } finally {
        await other.close();
    }
}

async function pickAdmin(p, name) {
    await p.getByRole('button', { name: /^Administration · / }).click();
    const menu = p.locator('.admin-popover');
    await menu.getByRole('link', { name, exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
}

async function openAdministration(p) {
    await p.locator('.person').click();
    const menu = p.getByRole('navigation', { name: 'Account menu' });
    await menu.getByRole('link', { name: 'Administration', exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
    await p.waitForURL(url + '/admin/overview');
    await p.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
}

async function checkAdminActions(p) {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const link = (name) => p.getByRole('link', { name, exact: true });
    const open = (name) => p.locator('.admin-list strong', { hasText: name }).click();
    const confirm = async (name) => {
        await button(name).click();
        const modal = p.getByRole('dialog');
        await modal.waitFor();
        if (name === 'Remove account')
            await modal
                .getByText(/temporary-user .*private files stay on disk\. This cannot be undone\./)
                .waitFor();
        assert(await modal.getByText('Cancel').evaluate((el) => document.activeElement === el));
        await p.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        assert(await button(name).evaluate((el) => document.activeElement === el));
        await button(name).click();
        await modal.getByRole('button', { name, exact: true }).click();
        await modal.waitFor({ state: 'hidden' });
    };
    await openAdministration(p);
    const team = 'Regional communications and documentation team – East';
    await link('Groups').click();
    await button('Add group').click();
    await p.getByLabel('Name', { exact: true }).fill(team);
    p.once('dialog', (d) => d.dismiss());
    await link('Users').click();
    assert.equal(await p.getByLabel('Name', { exact: true }).inputValue(), team);
    await button('Create group').click();
    await button('Add group').waitFor();
    await link('Users').click();
    await button('Add user').click();
    await p.getByText('Create the user, then open Volumes, choose a drive and select Access.').waitFor();
    await p.getByLabel('Name', { exact: true }).fill('temporary-user');
    await p.getByLabel('Password', { exact: true }).fill(pw);
    await p.getByLabel(team, { exact: true }).check();
    await button('Create user').click();
    await open('temporary-user');
    await p.getByText('Choose a drive to edit this user’s access.').waitFor();
    await confirm('Revoke sessions');
    await p.getByText('Sessions revoked.').waitFor();
    await button('Revoke sessions').getByText('Revoked', { exact: true }).waitFor();
    await link('Volumes').click();
    await open('Shared storage');
    await button('Access').click();
    const group = p.getByRole('group', { name: team, exact: true });
    await group.getByRole('checkbox', { name: 'Share' }).check();
    await group.getByText('Group grant · None → Share').waitFor();
    await group.getByText(/Members also need List and Read/).waitFor();
    assert.equal(await group.locator('input:checked').count(), 1);
    const desktop = p.viewportSize();
    for (const width of [390, desktop.width]) {
        await p.setViewportSize({ width, height: desktop.height });
        assert(
            await group
                .locator('strong')
                .evaluate(
                    (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
                ),
        );
        await screenshot(p, 'volume-grant-' + width);
    }
    await button('Discard').click();
    const user = p.getByRole('group', { name: 'temporary-user', exact: true });
    await user.getByRole('checkbox', { name: 'List' }).check();
    await user.getByRole('checkbox', { name: 'Move' }).check();
    await user.getByText('Drive-level access · None → List', { exact: true }).waitFor();
    const needWrite = user.getByText('Move and rename also require Write.');
    await needWrite.waitFor();
    const accessFilter = p.getByLabel('Filter permissions');
    await accessFilter.selectOption('Move');
    assert.equal(await user.count(), 0);
    await accessFilter.selectOption('');
    await group.getByRole('checkbox', { name: 'Write' }).check();
    await accessFilter.selectOption('Move');
    await user.getByText('Drive-level access · None → List, Write, Move', { exact: true }).waitFor();
    assert.equal(await needWrite.count(), 0);
    await accessFilter.selectOption('');
    await button('Discard').click();
    await link('Groups').click();
    await open(team);
    await p.getByText(/1 member\)/).waitFor();
    await p.locator('.review button').filter({ hasText: 'temporary-user' }).click();
    await p.getByLabel('New password (optional)').waitFor();
    await p.goBack();
    await p.getByText('Members · 1').waitFor();
    await confirm('Remove group');
    await button('Add group').waitFor();
    await link('Users').click();
    await open('temporary-user');
    await confirm('Remove account');
    await button('Add user').waitFor();
    await link('Volumes').click();
    const aux = join(temp, 'aux');
    await mkdir(aux);
    await writeFile(join(aux, 'original.txt'), 'retained');
    await button('Add volume').click();
    await p.getByLabel('Name', { exact: true }).fill('Temporary volume');
    await p.getByLabel('Directory path').fill(aux);
    await button('Create volume').click();
    await open('Temporary volume');
    await confirm('Detach volume');
    await button('Add volume').waitFor();
    assert.equal(await readFile(join(aux, 'original.txt'), 'utf8'), 'retained');
    await backToFiles(p);
}
async function chooseTheme(p, mode) {
    const previous = p.url();
    await p.locator('.person').click();
    const menu = p.locator('#account-menu');
    await menu.getByRole('button', { name: /Appearance/ }).click();
    const choices = menu.getByRole('group', { name: 'Colour theme' });
    await choices.waitFor();
    assert.equal(await choices.getByRole('button').count(), 3);
    assert.equal(await choices.locator('[aria-pressed=true]').count(), 1);
    await choices.getByLabel(mode + ' theme', { exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
    await p.waitForFunction((value) => document.documentElement.dataset.theme === value, mode);
    assert.equal(p.url(), previous);
}

async function checkBatchRetry(p) {
    const source = join(storage, 'Videos', 'Batch');
    const target = join(source, 'Output');
    const names = ['A.txt', 'B.txt', 'C.txt'];
    await mkdir(target, { recursive: true });
    for (const name of names) await writeFile(join(source, name), name);
    // Existing names are reviewed before copying. Exercise partial failure
    // with a real per-file size limit on the second item instead.
    const { volumes } = await (await p.request.get(url + '/api/v1/me')).json();
    const rules = url + '/api/v1/rules?volume=' + volumes.find((v) => !v.Personal).ID;
    const readRules = async () => await (await p.request.get(rules)).json();
    const updateRules = async (MaxSize) =>
        assert(
            (
                await p.request.put(rules, {
                    headers: { 'X-Lunaris': '1' },
                    data: { ...(await readRules()), MaxSize },
                })
            ).ok(),
        );
    const previous = (await readRules()).MaxSize;
    await updateRules(8);
    await writeFile(join(source, 'B.txt'), 'Large enough');
    const open = (name) => p.locator('.filename', { hasText: name }).click();
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 320, height: 640 });
    await open('Videos');
    await open('Batch');
    for (const name of names) await p.getByLabel('Select ' + name, { exact: true }).check();
    await p.keyboard.press('Control+c');
    await p.locator('.clipboard').getByText('Copy 3 items').waitFor();
    await open('Output');
    await p.getByRole('button', { name: 'Paste here', exact: true }).click();
    const result = p.locator('.batch-result');
    await result.getByText(/1 of 3 completed/).waitFor();
    await assert.rejects(readFile(join(target, 'B.txt')), { code: 'ENOENT' });
    await result.locator('summary').click();
    await result.getByText('Not attempted · Videos/Batch/C.txt').waitFor();
    await updateRules(previous);
    await writeFile(join(source, 'B.txt'), 'B.txt');
    await result.getByText('Retry remaining').click();
    await p.getByLabel('Select C.txt').waitFor();
    assert(
        await p
            .locator('.file-label > span:last-child')
            .evaluateAll((els) => els.length === 3 && els.every((el) => el.scrollWidth <= el.clientWidth)),
    );
    for (const name of names) assert.equal(await readFile(join(target, name), 'utf8'), name);
    await p.setViewportSize(desktop);
    await p.locator('aside').getByRole('button', { name: 'Shared storage', exact: true }).click();
    await p.getByLabel('Select Videos').waitFor();
    await rm(source, { recursive: true });
    await p.getByLabel('Refresh', { exact: true }).click();
}

async function checkFolderTree(p) {
    const tree = p.locator('.tree-wrap');
    const open = (name) => p.locator('.filename', { hasText: name }).click();
    const expanded = (name) => tree.getByRole('button', { name: 'Collapse ' + name, exact: true });
    const home = () =>
        p.locator('aside').getByRole('button', { name: 'Shared storage', exact: true }).click();
    const selected = (name) =>
        tree.locator('.branch.selected [aria-current="location"]').getByText(name, { exact: true }).waitFor();
    assert.equal(await p.locator('header .segments,header .transfer-indicator progress').count(), 0);
    const leaf = async (name) => {
        const branch = tree.locator('.branch').filter({ has: p.getByRole('button', { name, exact: true }) });
        await branch.waitFor();
        assert.equal(await branch.locator('[aria-expanded]').count(), 0);
    };
    await leaf('Documents');
    await leaf('Videos');
    await tree.getByLabel('Expand Music').click();
    await leaf('Albums');
    const { x, width } = await p.locator('.titlebar').boundingBox();
    const folderTitle = await p.locator('.heading h1').boundingBox();
    await p.getByLabel('Search files').fill('Projects');
    await openTransfers(p);
    assert(await tree.isHidden());
    const finder = p.getByLabel('Search transfers');
    assert.equal(await finder.inputValue(), '');
    await p.keyboard.press('/');
    assert(await finder.evaluate((el) => el === document.activeElement));
    await finder.fill('missing');
    await p.getByText('No matching transfers').waitFor();
    const heading = await p.locator('.transfer-heading').boundingBox();
    assert.equal(heading.x, x);
    assert.equal(heading.width, width);
    const transferTitle = await p.locator('.transfer-heading h1').boundingBox();
    assert(Math.abs(transferTitle.y - folderTitle.y) < 1, 'Keep Transfers level with the folder title');
    await backToFiles(p);
    assert.equal(await p.getByLabel('Search files').inputValue(), 'Projects');
    await p.getByLabel('Clear search').click();
    await expanded('Music').waitFor();
    await open('Projects');
    await selected('Projects');
    await p.goBack();
    await p.getByLabel('Select Projects', { exact: true }).waitFor();
    await p.goForward();
    await selected('Projects');
    await expanded('Projects').waitFor();
    await expanded('Music').waitFor();
    await expanded('Projects').click();
    await tree.getByLabel('Expand Projects').waitFor();
    await open('Design');
    await selected('Design');
    const arrow = tree.locator('.branch.selected [aria-expanded]');
    assert.equal(await arrow.count(), 0);
    await p.getByLabel('New', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'New folder', exact: true }).click();
    await p.locator('.name-editor input').fill('Drafts');
    await p.locator('.name-editor input').press('Enter');
    await expanded('Design').waitFor();
    await leaf('Drafts');
    await expanded('Projects').waitFor();
    await screenshot(p, 'tree-follow');
    await home();
    await expanded('Projects').click();
    await p.getByLabel('Search files').fill('Design');
    await p.locator('.filename[title="Projects/Design"]').click();
    await selected('Design');
    await expanded('Design').waitFor();
    await openAdministration(p);
    await p.locator('aside .back-link').waitFor();
    // Overview limits its content width. Check alignment on the full-width Users page.
    await p.getByRole('link', { name: 'Users', exact: true }).click();
    await p.getByRole('button', { name: 'Add user', exact: true }).waitFor();
    const admin = await p.locator('.admin-heading').boundingBox();
    assert.equal(admin.x, x);
    assert.equal(admin.width, width);
    assert.equal(await p.locator('header').count(), 0);
    await backToFiles(p);
    await selected('Design');
    await expanded('Design').waitFor();
    await p.getByLabel('Select Drafts', { exact: true }).check();
    await p.keyboard.press('Delete');
    await p.locator('dialog .danger').click();
    await arrow.waitFor({ state: 'detached' });
    await selected('Design');
    await home();
    await expanded('Projects').click();
}
async function openSharing(p) {
    await p.locator('.person').click();
    await p.locator('#account-menu').getByRole('link', { name: 'Settings', exact: true }).click();
    await p.getByText('This session').waitFor();
    assert.equal(await p.getByRole('heading', { name: 'Public links' }).count(), 0);
    await p.getByRole('link', { name: 'Sharing', exact: true }).click();
    await p.waitForURL(url + '/settings/sharing');
    await p.getByRole('heading', { name: 'Public links' }).waitFor();
    assert.equal(await p.getByText('Active sessions').count(), 0);
}

async function checkLinks(p) {
    const action = async (name, command) => {
        await p.getByLabel('Actions for ' + name, { exact: true }).click();
        await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
        await p.getByRole('dialog').getByRole('button', { name: command, exact: true }).click();
    };
    // Exercise copy without modifying the system clipboard.
    const stubClipboard = () =>
        p.evaluate(() =>
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: {
                    writeText: async (value) => {
                        window.copied = value;
                    },
                },
            }),
        );
    await stubClipboard();
    const pdf = join(storage, 'Documents', 'Report.pdf');
    await writeFile(pdf, 'Unsupported preview');
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 390, height: 844 });
    await action('Documents', 'Copy link');
    const folder = await p.evaluate(() => window.copied);
    assert.match(folder, /\/item\/[a-f0-9]+$/);
    // A link notice must not intercept taps when the actions sheet reopens.
    await p.getByLabel('Actions for Documents', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Rename', exact: true }).click({ trial: true, timeout: 2000 });
    assert(await p.locator('.toast').isVisible());
    await p.keyboard.press('Escape');
    await p.setViewportSize(desktop);
    await p.locator('.filename', { hasText: 'Documents' }).click();
    await p.waitForURL(folder);
    await p.reload();
    await stubClipboard();
    await action('Readme.txt', 'Copy download link');
    const direct = await p.evaluate(() => window.copied);
    assert.match(direct, /\/download\/[a-f0-9]+$/);
    assert.equal(await (await p.request.get(direct)).text(), 'Example');
    await action('Readme.txt', 'Copy link');
    const href = await p.evaluate(() => window.copied);
    await p.locator('.filename', { hasText: 'Readme.txt' }).click();
    await p.waitForURL(href);
    await p.reload();
    await p.locator('.viewer pre', { hasText: 'Example' }).waitFor();
    await p.getByRole('button', { name: 'Back to files' }).click();
    await p.waitForURL(folder);
    const dialog = p.getByRole('dialog');
    await action('Report.pdf', 'Public link');
    await dialog.getByText(/No preview for this file type/).waitFor();
    assert(await dialog.getByText('Create public link').isDisabled());
    const download = dialog.getByRole('checkbox', { name: 'Download', exact: true });
    assert(!(await download.isChecked()));
    await download.check();
    await dialog.getByText('Create public link').click();
    await dialog.getByLabel('Link address').waitFor();
    await p.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async () => Promise.reject(Error('Denied')) },
        }),
    );
    await dialog.getByText('Copy link', { exact: true }).click();
    await dialog.getByText(/Select and copy/).waitFor();
    await dialog.getByText('Done').click();
    await dialog.getByText('Revoke and close').click();
    await dialog.waitFor({ state: 'hidden' });
    await rm(pdf);
    await action('Readme.txt', 'Public link');
    await dialog.getByRole('checkbox', { name: 'Preview', exact: true }).waitFor();
    await dialog.getByRole('checkbox', { name: 'Delete this file', exact: true }).waitFor();
    await dialog.getByLabel('Private label').fill('Review team');
    await dialog.getByText('Require a password').click();
    await dialog.getByLabel('Link password').fill('private test password');
    await screenshot(p, 'create-link');
    await dialog.getByText('Create public link').click();
    const address = dialog.getByLabel('Link address');
    await address.waitFor();
    const publicUrl = await address.inputValue();
    await dialog.getByText(/Settings → Sharing/).waitFor();
    await p.keyboard.press('Escape');
    await dialog.getByText('I saved the link').waitFor();
    await p.mouse.click(8, 8);
    assert.equal(await address.inputValue(), publicUrl);
    await dialog.getByText('I saved the link').click();
    await p.locator('.filename[title="Documents/Readme.txt"] .link-indicator').waitFor();
    const visitor = await browser.newPage({ viewport: { width: 375, height: 740 } });
    visitor.setDefaultTimeout(10000);
    try {
        await visitor.route('**/api/v1/public/*', (route) => route.abort(), { times: 1 });
        await visitor.goto(publicUrl);
        await visitor.getByText(/Check your connection/).waitFor();
        await visitor.getByRole('button', { name: 'Try again' }).click();
        await visitor.getByLabel('Link password').fill('private test password');
        await visitor.getByRole('button', { name: 'Unlock' }).click();
        await visitor.getByRole('heading', { name: 'Readme.txt' }).waitFor();
        await visitor.locator('pre', { hasText: 'Example' }).waitFor();
        await screenshot(visitor, 'public-file');
        const received = visitor.waitForEvent('download');
        await visitor.getByRole('link', { name: 'Download' }).click();
        assert.equal(await readFile(await (await received).path(), 'utf8'), 'Example');
        await openSharing(p);
        await p.getByText(/Documents\/Readme.txt/).waitFor();
        await screenshot(p, 'sharing');
        await p.getByRole('button', { name: /Revoke link Review team/ }).click();
        await dialog.getByText(/Review team/).waitFor();
        await dialog.getByRole('button', { name: 'Revoke link' }).click();
        await p.getByText('No public links.').waitFor();
        await visitor.reload();
        await visitor
            .getByRole('alert')
            .filter({ hasText: /unavailable/ })
            .waitFor();
        await visitor.goto(href);
        await visitor.locator('[name=name]').fill('admin');
        await visitor.locator('[name=password]').fill(pw);
        await visitor.getByRole('button', { name: 'Sign in', exact: true }).click();
        await visitor.locator('.viewer pre', { hasText: 'Example' }).waitFor();
        await visitor.request.post(url + '/api/v1/logout', { headers: { 'X-Lunaris': '1' }, data: {} });
        await visitor.goto(direct);
        await visitor.locator('[name=name]').fill('admin');
        await visitor.locator('[name=password]').fill(pw);
        const afterLogin = visitor.waitForEvent('download');
        await visitor.getByRole('button', { name: 'Sign in', exact: true }).click();
        assert.equal(await readFile(await (await afterLogin).path(), 'utf8'), 'Example');
        await visitor.request.post(url + '/api/v1/logout', { headers: { 'X-Lunaris': '1' }, data: {} });
    } finally {
        await visitor.close();
    }
    await backToFiles(p);
    await p.waitForURL(folder);
    await p.getByLabel('Up a folder').click();
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    console.log(
        'Verified folder bookmarks, file previews, downloads, sign-in and protected public link revocation',
    );
}

async function checkGuestAccess(p) {
    const headingStyle = await textStyle(p.locator('.heading h1'));
    const filenameStyle = await textStyle(p.locator('.filename').first());
    const dialog = p.getByRole('dialog');
    const folder = join(storage, 'Documents', 'Reports');
    await mkdir(folder);
    await writeFile(join(folder, 'Meeting notes.txt'), 'Agenda for Monday');
    await p.getByLabel('Actions for Documents', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await p.getByRole('button', { name: 'Public link', exact: true }).click();
    const actions = ['Browse and preview', 'Download', 'Upload new files', 'Delete files'];
    const permission = (name) => dialog.getByRole('checkbox', { name, exact: true });
    assert(await permission('Browse and preview').isChecked());
    assert(await permission('Download').isChecked());
    assert(!(await permission('Upload new files').isChecked()));
    assert(!(await permission('Delete files').isChecked()));
    await checkCheckboxLabels(dialog);
    await screenshot(p, 'guest-permissions');
    await dialog.getByText('Create public link').click();
    const address = dialog.getByLabel('Link address');
    await address.waitFor();
    const href = await address.inputValue();
    await dialog.getByText('Done').click();
    await dialog.getByText('I saved the link').click();
    await openSharing(p);
    const visitor = await browser.newPage({ viewport: { width: 1080, height: 700 }, colorScheme: 'light' });
    visitor.setDefaultTimeout(10000);
    const change = async (names) => {
        await p.getByRole('button', { name: 'Edit permissions' }).click();
        for (const right of actions) await permission(right).setChecked(names.includes(right));
        await dialog.getByText('Save permissions').click();
        await dialog.waitFor({ state: 'hidden' });
        await visitor.goto(href);
        await visitor.reload();
    };
    try {
        await visitor.goto(href);
        await visitor.getByRole('link', { name: 'Reports', exact: true }).waitFor();
        await screenshot(visitor, 'guest-list');
        assert.deepEqual(await textStyle(visitor.locator('.guest-heading h1')), headingStyle);
        assert.deepEqual(await textStyle(visitor.locator('.guest-name').first()), filenameStyle);
        await visitor.getByRole('link', { name: 'Reports', exact: true }).click();
        await visitor.getByRole('link', { name: 'Meeting notes.txt', exact: true }).click();
        await visitor.locator('pre', { hasText: 'Agenda for Monday' }).waitFor();
        await visitor.reload();
        await visitor.locator('pre', { hasText: 'Agenda for Monday' }).waitFor();
        await visitor.getByLabel('Up a folder').click();
        await visitor.getByRole('link', { name: 'Meeting notes.txt', exact: true }).waitFor();
        await visitor.setViewportSize({ width: 375, height: 740 });
        await change(['Browse and preview']);
        await visitor.getByText('Readme.txt', { exact: true }).click();
        await visitor.locator('pre', { hasText: 'Example' }).waitFor();
        assert.equal(await visitor.getByRole('link', { name: 'Download' }).count(), 0);
        await screenshot(visitor, 'guest-preview');
        await change(['Download']);
        await visitor.getByRole('link', { name: 'Download ZIP' }).waitFor();
        assert.equal(await visitor.locator('.guest-files').count(), 0);
        await visitor.getByText('Download a specific file').click();
        await visitor.getByLabel('File path').fill('missing.txt');
        await visitor.getByRole('link', { name: 'Download file' }).click();
        await visitor.getByText(/Download unavailable/).waitFor();
        await visitor.getByLabel('File path').fill('Readme.txt');
        const attachment = visitor.waitForEvent('download');
        await visitor.getByRole('link', { name: 'Download file' }).click();
        assert.equal(await readFile(await (await attachment).path(), 'utf8'), 'Example');
        await change(['Delete files']);
        await visitor.getByText('Delete a file by path').waitFor();
        await visitor.getByLabel('File path').waitFor();
        await change(['Upload new files']);
        await visitor.getByText(/Upload only/).waitFor();
        assert.equal(await visitor.getByRole('link').count(), 0);
        assert.equal(await visitor.locator('.guest-files').count(), 0);
        await screenshot(visitor, 'guest-write-only');
        await visitor.locator('input[type=file]').setInputFiles({
            name: 'Submitted.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('Guest submission'),
        });
        await visitor.getByText('File uploaded').waitFor();
        assert.equal(await readFile(join(storage, 'Documents', 'Submitted.txt'), 'utf8'), 'Guest submission');
        await change(['Browse and preview', 'Upload new files', 'Delete files']);
        await visitor.getByText('Submitted.txt', { exact: true }).waitFor();
        await screenshot(visitor, 'guest-mobile');
        await visitor.getByLabel('Delete Submitted.txt').click();
        await visitor.getByRole('dialog').getByRole('button', { name: 'Delete file' }).click();
        await visitor.getByText('File deleted').waitFor();
        await visitor.getByText('Submitted.txt', { exact: true }).waitFor({ state: 'hidden' });
        await change(actions);
        await visitor.setViewportSize({ width: 1080, height: 700 });
        await visitor.getByRole('link', { name: 'Reports', exact: true }).waitFor();
        for (const column of ['.guest-modified', '.guest-size', 'a.icon-btn']) {
            const positions = await visitor
                .locator('.guest-files .line ' + column)
                .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().left));
            assert(positions.length >= 2 && Math.max(...positions) - Math.min(...positions) < 1, column);
        }
        await visitor.getByRole('link', { name: 'Reports', exact: true }).click();
        await visitor.getByRole('link', { name: 'Download ZIP' }).waitFor();
        for (const width of [360, 375, 390]) {
            await visitor.setViewportSize({ width, height: 740 });
            const heading = await visitor.getByRole('heading', { name: 'Reports' }).boundingBox();
            const upload = await visitor.getByRole('button', { name: 'Upload files' }).boundingBox();
            assert(heading.width > 40 && heading.y + heading.height <= upload.y);
        }
        const { promise, resolve: release } = Promise.withResolvers();
        await visitor.route('**/uploads?*', async (route) => {
            if (route.request().url().includes('first.txt')) await promise;
            return route.continue();
        });
        await visitor.route(
            '**/uploads?*second.txt',
            (route) => route.fulfill({ status: 403, json: { error: 'Interrupted test' } }),
            { times: 1 },
        );
        await visitor.locator('input[type=file]').setInputFiles(
            ['first.txt', 'second.txt', 'third.txt'].map((name) => ({
                name,
                buffer: Buffer.from(name),
                mimeType: 'text/plain',
            })),
        );
        try {
            await visitor.getByLabel('Up a folder').click();
            await visitor.getByRole('link', { name: 'Reports', exact: true }).waitFor();
            await visitor.getByRole('button', { name: 'Cancel upload of first.txt' }).waitFor();
        } finally {
            release();
        }
        await visitor.getByText('2 of 3 uploaded').waitFor();
        assert.equal(await visitor.getByText('To Documents / Reports', { exact: true }).count(), 3);
        await visitor.getByRole('button', { name: 'Retry second.txt in Reports' }).click();
        await visitor.getByText('3 of 3 uploaded').waitFor();
        assert.equal(await readFile(join(folder, 'second.txt'), 'utf8'), 'second.txt');
        await p.getByRole('button', { name: 'Revoke link' }).click();
        await dialog.getByRole('button', { name: 'Revoke link' }).click();
        await p.getByText('No public links.').waitFor();
    } finally {
        await visitor.close();
        await rm(folder, { recursive: true, force: true });
    }
    await backToFiles(p);
    await p.getByLabel('Clear selection').click();
    console.log('Verified guest browsing, previews, permission edits, blind upload and file deletion');
}

async function checkStorageColours(p) {
    const meter = p.locator('aside .storage progress');
    const refresh = () => p.getByLabel('Refresh', { exact: true }).click();
    const colours = [];
    for (const used of [79, 80, 90, 100, 101]) {
        await p.route(
            '**/api/v1/usage',
            (route) => route.fulfill({ json: { used, privateUsed: 6, total: 100, limit: 100, reserved: 0 } }),
            { times: 1 },
        );
        await refresh();
        await p
            .locator('aside .storage')
            .getByText(Math.max(0, 100 - used) + ' B left of 100 B', { exact: true })
            .waitFor();
        if (used > 100) await p.getByText('Storage limit exceeded', { exact: true }).waitFor();
        await p.locator('aside .storage').getByText('6 B used in Private files', { exact: true }).waitFor();
        assert.equal(await meter.evaluate((el) => el.value), Math.min(100, used));
        assert.equal(await p.locator('aside .storage .flex > span').innerText(), 'Storage');
        colours.push(await meter.evaluate((el) => getComputedStyle(el).accentColor));
    }
    assert.equal(new Set(colours.slice(0, 4)).size, 4);
    assert.equal(colours[3], colours[4]);
    await p
        .locator('input[type=file]')
        .first()
        .setInputFiles({
            name: 'no-space.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('upload'),
        });
    await p.locator('.toast svg[data-status="warning"]').waitFor();
    await p.getByLabel('Dismiss notification').click();
    await refresh();
    await p
        .locator('aside .storage')
        .getByText(/ free of /)
        .waitFor();
}

async function checkCollapsedSidebar(p) {
    const aside = p.locator('aside');
    await settleMotion(aside);
    const scroller = aside.locator('.sidebar-scroll');
    assert(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const rail = await aside.boundingBox();
    const icons = aside.locator(
        '.brand img, .sidebar-heading button, .drive-icon, .nav > button > svg, .storage svg, .person .avatar',
    );
    for (const icon of await icons.all()) {
        const box = await icon.boundingBox();
        assert(Math.abs(box.x + box.width / 2 - rail.x - rail.width / 2) < 0.5);
    }
    const tip = p.getByRole('tooltip');
    const profile = aside.locator('.person');
    assert.equal(await profile.getAttribute('title'), null);
    await profile.hover();
    await tip.getByText('admin', { exact: true }).waitFor();
    const box = await tip.boundingBox();
    assert(box.x > rail.x + rail.width && box.y + box.height <= p.viewportSize().height);
    await p.keyboard.press('Escape');
    await tip.waitFor({ state: 'hidden' });
    await p.mouse.move(0, 0);
    await p.getByLabel('Expand sidebar').press('Tab');
    await tip.getByText('Shared storage', { exact: true }).waitFor();
    await p.keyboard.press('Tab');
    await tip.getByText('Private files', { exact: true }).waitFor();
    await p.keyboard.press('Tab');
    await tip.getByText('Recent', { exact: true }).waitFor();
    await p.keyboard.press('Tab');
    await tip.getByText('Favourites', { exact: true }).waitFor();
    await p.keyboard.press('Tab');
    await tip.getByText('Storage', { exact: true }).waitFor();
    await p.keyboard.press('Escape');
}

async function checkStorageRing(p, percent, checkSidebar = false) {
    const ring = p.locator('aside .storage .progress-ring');
    const fill = await p
        .locator('aside .storage progress')
        .evaluate((el) => getComputedStyle(el).accentColor);
    assert(await ring.isHidden());
    await p.getByLabel('Collapse sidebar').click();
    await ring.waitFor();
    assert.equal(await ring.evaluate((el) => getComputedStyle(el).color), fill);
    assert.equal(await ring.locator('circle').last().getAttribute('stroke-dasharray'), percent + ' 100');
    await settleMotion(p.locator('aside'));
    assert.equal(await p.getByRole('progressbar', { name: 'Storage used' }).count(), 1);
    assert.equal((await p.locator('.storage-info').boundingBox()).height, 0);
    if (checkSidebar) await checkCollapsedSidebar(p);
    const storage = p.locator('aside .storage');
    await storage.hover();
    const tip = p.getByRole('tooltip');
    await tip.waitFor();
    const usage = await storage.locator('progress').getAttribute('aria-valuetext');
    for (const part of usage.split('\n')) assert((await tip.innerText()).includes(part));
    await screenshot(p, 'storage-ring-' + percent);
    await p.getByLabel('Expand sidebar').click();
    await tip.waitFor({ state: 'hidden' });
    await settleMotion(p.locator('aside'));
    await p.locator('aside .storage small').first().waitFor();
}
function transferLink(p) {
    return p.locator('header').getByRole('link', { name: 'Transfers', exact: true });
}
async function openTransfers(p) {
    assert.equal(await p.getByRole('dialog').count(), 0);
    await transferLink(p).click();
    await p.waitForURL(url + '/transfers');
    const views = p.getByRole('group', { name: 'Transfer view' });
    await views.getByRole('button', { name: /^Active / }).waitFor();
    await views.getByRole('button', { name: /^History / }).waitFor();
    const back = p.getByRole('link', { name: 'Back to files' });
    assert(await back.isVisible());
    assert.equal(await p.getByRole('link', { name: 'Transfer settings' }).count(), 0);
    await p.locator('aside .back-link').waitFor({ state: 'detached' });
    assert(await p.locator('.transfer-heading .back-link + h1').isVisible());
    assert.equal(await back.getAttribute('href'), '/');
    assert.equal(await p.getByRole('heading', { name: 'Transfers', exact: true }).count(), 1);
}
async function backToFiles(p) {
    await p.getByRole('link', { name: 'Back to files' }).click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
}
async function checkPaneFocus(p) {
    const check = async (pane, outline) => {
        const focused = p.locator(pane + ':focus');
        await focused.waitFor();
        assert.equal(await focused.evaluate((el) => getComputedStyle(el).outlineStyle), outline);
    };
    await openTransfers(p);
    await check('.admin-page', 'none');
    await backToFiles(p);
    await check('.listing', 'none');
    await transferLink(p).press('Enter');
    await check('.admin-page', 'solid');
    await p.getByRole('link', { name: 'Back to files' }).press('Enter');
    await check('.listing', 'solid');
    await p.keyboard.press('Home');
    await check('.filename', 'solid');
}
async function checkBulkTransfers(p) {
    const desktop = p.viewportSize();
    const button = (name) => p.getByRole('button', { name, exact: true });
    const search = p.getByLabel('Search transfers');
    const uploads = async () =>
        (await (await p.request.get(url + '/api/v1/uploads')).json()).filter((h) =>
            h.path.startsWith('bulk-'),
        );
    const add = (names) =>
        p
            .locator('input[type=file]')
            .first()
            .setInputFiles(
                names.map((name) => ({
                    name: 'bulk-' + name + '.txt',
                    mimeType: 'text/plain',
                    buffer: Buffer.from(name),
                })),
            );
    const chunks = '**/uploads/*/0';
    let release;
    const blocked = new Promise((resolve) => {
        release = resolve;
    });
    let attempts = 0;
    const intercept = async (route) => {
        attempts++;
        await blocked;
        await route.fulfill({ status: 403, json: { error: 'Upload blocked' } }).catch(() => {});
    };
    await p.route(chunks, intercept);
    await add(['match-1', 'match-2', 'other-1', 'other-2', 'other-3', 'other-4', 'other-5', 'other-6']);
    await p.locator('.toast').getByText('Keep this tab open while uploading').waitFor();
    const warnsOnLeave = () =>
        p.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    assert(await warnsOnLeave());
    await openTransfers(p);
    await p
        .getByText(/Uploading ·/)
        .nth(3)
        .waitFor();
    await p
        .getByText(/Ready ·/)
        .nth(1)
        .waitFor();
    await p.getByText('Queued · 7 B', { exact: true }).nth(1).waitFor();
    await screenshot(p, 'bulk-active');
    await button('Pause all').click();
    await p
        .getByText(/Paused ·/)
        .nth(7)
        .waitFor();
    assert.equal((await uploads()).length, 6);
    release();
    await search.fill('match-');
    await button('Resume 2').click();
    const blockedRows = p.locator('.transfer-row').getByText('Upload blocked', { exact: true });
    await blockedRows.nth(1).waitFor();
    const before = attempts;
    await button('Retry 2').click();
    await blockedRows.nth(1).waitFor();
    assert.equal(attempts, before + 2);
    await search.fill('');
    await p
        .getByText(/Paused ·/)
        .nth(5)
        .waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    await screenshot(p, 'bulk-mobile');
    const cancelStyle = await textStyle(button('Cancel all'));
    for (const action of ['Resume all', 'Retry all']) {
        assert.deepEqual(await textStyle(button(action)), cancelStyle);
    }
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await search.fill('match-');
    await button('Cancel 2').click();
    await button('Keep transfers').click();
    assert.equal((await uploads()).length, 6);
    await p.route(
        '**/uploads/cancel',
        async (route) => {
            const { ids } = route.request().postDataJSON();
            assert.equal(ids.length, 2);
            const response = await route.fetch({ postData: { ids: [ids[0]] } });
            assert(response.ok());
            await route.fulfill({ json: { failed: { [ids[1]]: 'Try again' } } });
        },
        { times: 1 },
    );
    await button('Cancel 2').click();
    await button('Cancel transfers').click();
    await p
        .getByRole('dialog')
        .getByText(/Could not cancel 1 of 2/)
        .waitFor();
    assert.equal((await uploads()).length, 5);
    await button('Cancel transfers').click();
    await p.getByText('No matching transfers').waitFor();
    await search.fill('');
    await p
        .getByText(/Paused ·/)
        .nth(5)
        .waitFor();
    await button('Cancel all').click();
    await button('Cancel transfers').click();
    await p.locator('.transfer-row').filter({ hasText: 'bulk-' }).first().waitFor({ state: 'hidden' });
    assert.equal((await uploads()).length, 0);
    assert(!(await warnsOnLeave()));
    await p.setViewportSize(desktop);
    await backToFiles(p);
    await add(['saved-1', 'saved-2']);
    await openTransfers(p);
    await blockedRows.nth(1).waitFor();
    await p.unroute(chunks, intercept);
    await p.reload();
    const warning = p.getByText(/Uploads may still be running elsewhere/);
    const firstWaiting = p.locator('.transfer-row').filter({ hasText: 'bulk-' }).first();
    await warning.waitFor();
    assert((await warning.boundingBox()).y < (await firstWaiting.boundingBox()).y);
    await button('Unfinished upload actions').click();
    await p.getByRole('menuitem', { name: 'Cancel waiting uploads' }).click();
    await button('Cancel uploads').click();
    await p.locator('.transfer-row').filter({ hasText: 'bulk-' }).first().waitFor({ state: 'hidden' });
    assert.equal((await uploads()).length, 0);
    await backToFiles(p);
    console.log('Verified bulk pause, filtered resume, retry, partial cancellation and waiting uploads');
}

async function checkUploadTitle(p) {
    const original = await p.title();
    const expectPrefix = (prefix) =>
        p.waitForFunction((title) => document.title === title, prefix + original);
    // Hold the last 2 MiB of a 5 MiB batch. The completed sibling still counts.
    let release;
    const held = new Promise((resolve) => {
        release = resolve;
    });
    let attempt = 0;
    await p.route('**/uploads/*/1', async (route) => {
        attempt++;
        if (attempt === 1) {
            await held;
            return route.fulfill({ status: 413, json: { error: 'Storage limit exceeded' } });
        }
        return route.continue();
    });
    const batch = [1, 4].map((mib) => ({
        name: 'batch-' + mib + '.bin',
        mimeType: 'application/octet-stream',
        buffer: randomBytes(mib * 1048576),
    }));
    await p.locator('input[type=file]').first().setInputFiles(batch);
    await expectPrefix('↑ 60% · ');
    await p.locator('.toast svg[data-status="success"]').waitFor();
    await transferLink(p).getByText(/60%/).first().waitFor();
    release();
    await expectPrefix('Upload failed · ');
    await p.locator('header .failed').waitFor();
    const alert = p.locator('.toast').getByRole('alert');
    await alert.waitFor();
    await p.locator('.toast svg[data-status="error"]').waitFor();
    assert.match(await alert.innerText(), /Upload failed for batch-4\.bin\s+Storage limit exceeded/);
    await screenshot(p, 'upload-error');
    await p.getByRole('button', { name: 'View transfer' }).click();
    await p.locator('.toast').waitFor({ state: 'detached' });
    await p.locator('.transfer-row:focus').getByText('batch-4.bin', { exact: true }).waitFor();
    await p.locator('.transfer-row').getByText('Storage limit exceeded', { exact: true }).waitFor();
    await p
        .locator('.transfer-row')
        .getByText(/Free up account storage/)
        .waitFor();
    const search = p.getByLabel('Search transfers');
    await p.keyboard.press('Control+k');
    assert(await search.evaluate((el) => el === document.activeElement));
    const uploaded = p.locator('.transfers').getByText('batch-1.bin', { exact: true });
    await search.fill('BATCH-1');
    await uploaded.waitFor();
    assert(await p.getByLabel('Retry', { exact: true }).isHidden());
    await search.fill('batch-4');
    assert(await uploaded.isHidden());
    await p.getByLabel('Retry', { exact: true }).waitFor();
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await screenshot(p, 'failed-transfer');
    await p.getByLabel('Retry', { exact: true }).click();
    await backToFiles(p);
    await expectPrefix('');
    assert.equal(attempt, 2);
}
const fontOf = (page, selector) => page.locator(selector).evaluate((el) => getComputedStyle(el).fontFamily);
async function checkPalettes(p) {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const hex = (name) => p.getByLabel(name + ' hex', { exact: true });
    const sample = p.locator('.sample-list');
    // Compare the palette values after the preview has finished blending.
    const colour = (locator) =>
        locator.evaluate(async (el) => {
            await Promise.allSettled(
                el
                    .getAnimations()
                    .filter((a) => a.transitionProperty === 'background-color')
                    .map((a) => a.finished),
            );
            return getComputedStyle(el).backgroundColor;
        });
    const save = async () => {
        await button('Save').click();
        await p.locator('.save-bar').waitFor({ state: 'detached' });
        await p.getByText('Settings saved').waitFor();
    };
    await button('Light preview').click();
    assert.equal(await hex('Accent').inputValue(), '7447dc');
    const light = await colour(sample);
    await button('Dark preview').click();
    assert.equal(await hex('Accent').inputValue(), '7447dc');
    const dark = await colour(sample);
    await hex('Base').fill('#102724');
    assert.notEqual(await colour(sample), dark);
    const base = await colour(sample);
    await hex('Accent').fill('69d5ad');
    const rail = await colour(p.locator('.sample-rail'));
    await hex('Sidebar').fill('#1a2530');
    await hex('Fields and headers').fill('#273738');
    await hex('Selection').fill('#224239');
    await hex('Folders').fill('#e7b150');
    assert.notEqual(await colour(p.locator('.sample-rail')), rail);
    await button('Light preview').click();
    assert.equal(await colour(sample), light);
    assert.equal(await hex('Sidebar').inputValue(), '');
    await button('Clay').click();
    assert.notEqual(await colour(sample), light);
    await button('Discard').click();
    assert.equal(await colour(sample), light);
    await button('Dark preview').click();
    assert.equal(await colour(sample), dark);
    await hex('Base').fill('xyz');
    await button('Light preview').click();
    await button('Save').click();
    await p.getByText('Enter a six-digit hex colour.').waitFor();
    assert(await hex('Base').evaluate((el) => el === document.activeElement));
    await button('Pine').click();
    assert.equal(await colour(sample), base);
    await hex('Sidebar').fill('#120123');
    await button('Reset sidebar to automatic').click();
    assert.equal(await colour(p.locator('.sample-rail')), rail);
    await hex('Folders').fill('e7b150');
    await save();
    await chooseTheme(p, 'dark');
    await p.reload();
    await hex('Base').waitFor();
    assert.equal(await colour(p.locator('.workspace')), base);
    assert.equal(await colour(p.locator('aside')), rail);
    assert.equal(await hex('Folders').inputValue(), 'e7b150');
    await screenshot(p, 'palette-dark');
    await chooseTheme(p, 'light');
    assert.equal(await colour(p.locator('.workspace')), light);
    await button('Reset dark colours').click();
    assert.equal(await hex('Accent').inputValue(), '7447dc');
    await save();
    assert.equal(await colour(sample), dark);
    await button('Light preview').click();
    console.log('Verified independent theme palettes, draft validation and reset');
}

async function checkSaveBar(p) {
    const link = (name) => p.getByRole('link', { name, exact: true });
    const bar = p.locator('.save-bar');
    const heading = p.getByLabel('Heading font', { exact: true });
    const button = (name) => p.getByRole('button', { name, exact: true });
    const count = async (n) => {
        if (!n) return bar.waitFor({ state: 'detached' });
        await bar.getByText(n + ' unsaved change' + (n === 1 ? '' : 's'), { exact: true }).waitFor();
    };
    await count(0);
    const sample = p.locator('.sample-list');
    const background = () => sample.evaluate((el) => getComputedStyle(el).backgroundColor);
    await button('Light preview').click();
    const light = await background();
    await button('Dark preview').click();
    assert.notEqual(await background(), light);
    assert.equal(await sample.locator('.sample-selected').count(), 1);
    await button('Light preview').click();
    await button('Choose image').press('Tab');
    assert(
        await p
            .getByRole('slider', { name: 'Workspace opacity', exact: true })
            .evaluate((e) => e === document.activeElement),
    );
    await p.getByRole('slider', { name: 'Blur' }).press('Tab');
    assert(await button('Preview').evaluate((e) => e === document.activeElement));
    await p.keyboard.press('Tab');
    assert(await p.getByLabel('Font family').evaluate((e) => e === document.activeElement));
    await link('Server').click();
    await p.getByLabel('Session lifetime in hours').fill('9999');
    await link('Appearance').click();
    assert.equal(await link('Server').getAttribute('data-modified'), '1');
    assert.equal(await bar.locator('small').innerText(), 'Server');
    await button('Save').click();
    await p.locator('#hours-error').waitFor();
    assert(await p.getByLabel('Session lifetime in hours').evaluate((e) => e === document.activeElement));
    await button('Discard').click();
    await count(0);
    await link('Appearance').click();
    await heading.fill('Georgia');
    await count(1);
    await p.locator('.person').click();
    await p.locator('#account-menu').getByText('Sign out').click();
    await p
        .getByRole('dialog')
        .getByText(/unsaved changes/)
        .waitFor();
    await p.keyboard.press('Escape');
    await p.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await heading.inputValue(), 'Georgia');
    await heading.fill('Fraunces');
    await count(1);
    await heading.fill('Inter');
    await count(0);
    await chooseTheme(p, 'dark');
    await p.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await heading.fill('Georgia');
    await count(1);
    await screenshot(p, 'save-dark');
    const workspace = await p.locator('.workspace').boundingBox();
    const desktop = await bar.boundingBox();
    assert(desktop.width < workspace.width / 2);
    assert(Math.abs(desktop.x + desktop.width / 2 - workspace.x - workspace.width / 2) < 1);
    await link('Server').click();
    await p.getByLabel('Default storage limit').selectOption('custom');
    await count(2);
    await p.getByLabel('Storage amount').fill('3');
    await p.getByLabel('Storage unit').selectOption({ label: 'TB' });
    await count(2);
    await link('Branding').click();
    await p.getByLabel('Application name').fill('Example');
    await count(3);
    await p.setViewportSize({ width: 320, height: 570 });
    const page = p.locator('.admin-page');
    await p.getByLabel('Application name').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await screenshot(p, 'save-mobile');
    const start = await bar.boundingBox();
    assert(start.x > 0 && start.x + start.width < 320 && start.y + start.height < 570);
    assert(start.y + start.height > 510);
    const area = await page.boundingBox();
    assert(area.y + area.height > start.y + start.height);
    assert(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.evaluate((el) => (el.scrollTop = el.scrollHeight));
    assert(await page.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth));
    assert.deepEqual(await bar.boundingBox(), start);
    const fields = await page.locator('fieldset.settings').boundingBox();
    assert(fields.y + fields.height <= start.y);
    await button('Discard').click();
    await count(0);
    assert.equal(await p.getByLabel('Application name').inputValue(), '');
    await pickAdmin(p, 'Server');
    assert.equal(await p.getByLabel('Default storage limit').inputValue(), 'unlimited');
    await pickAdmin(p, 'Appearance');
    assert.equal(await heading.inputValue(), 'Inter');
    await p.setViewportSize({ width: 1350, height: 840 });
    await chooseTheme(p, 'light');
    await p.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await heading.fill('Georgia');
    await screenshot(p, 'save-light');
    // Two real revisions. The second tab changes one common field and one
    // independent field. Discard after resolving must use the latest snapshot.
    const other = await browser.newPage({ storageState: await p.context().storageState() });
    try {
        await other.goto(url + '/admin/settings');
        const otherHeading = other.getByLabel('Heading font', { exact: true });
        const otherBackground = other.getByLabel('Wallpaper hex');
        await otherHeading.fill('Fraunces');
        await other.getByLabel('Font family').fill('Arial');
        await other.getByRole('button', { name: 'Save', exact: true }).click();
        await other.getByText('Settings saved').waitFor();
        await button('Solid colour').click();
        const background = p.getByLabel('Wallpaper hex');
        await background.fill('#123456');
        await button('Save').click();
        await p.getByText('Review conflicting changes').waitFor();
        assert(await button('Apply to draft').isDisabled());
        await p.getByText('My draft').click();
        await button('Apply to draft').click();
        assert.equal(await heading.inputValue(), 'Georgia');
        assert.equal(await p.getByLabel('Font family').inputValue(), 'Arial');
        assert.equal(await background.inputValue(), '123456');
        await count(2);
        await button('Discard').click();
        await count(0);
        assert.equal(await heading.inputValue(), 'Fraunces');
        assert(await background.isHidden());
        assert.equal(await button('Default').getAttribute('aria-pressed'), 'true');
        await heading.fill('Inter');
        await p.getByLabel('Font family').fill('Inter');
        await button('Save').click();
        await p.getByText('Settings saved').waitFor();
        await other.getByRole('button', { name: 'Solid colour', exact: true }).click();
        await otherBackground.fill('#987654');
        await other.getByRole('button', { name: 'Save', exact: true }).click();
        await other.getByText(/Settings changed elsewhere/).waitFor();
        assert.equal(await otherHeading.inputValue(), 'Inter');
        assert.equal(await otherBackground.inputValue(), '987654');
        await other.getByRole('button', { name: 'Discard', exact: true }).click();
    } finally {
        await other.close();
    }
    await count(0);
}

async function checkBranding(p) {
    const link = (name) => p.getByRole('link', { name, exact: true });
    const tab = (name) => p.getByRole('button', { name, exact: true });
    const icon = p.locator('link[rel="icon"]');
    const save = async () => {
        await tab('Save').click();
        await p.getByText('Settings saved').waitFor();
    };
    await link('Branding').click();
    await tab('Light preview').click();
    await p.getByLabel('Application name').fill('Northstar');
    await p.getByLabel('Browser tab title').fill('Northstar Files');
    await p.getByLabel('Sign-in heading').fill('Welcome to Northstar');
    await p.getByLabel('Sign-in subtitle').fill('Sign in to your workspace.');
    const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#375bc2" rx="28"/><path fill="white" d="M50 10 Q54 46 90 50 Q54 54 50 90 Q46 54 10 50 Q46 46 50 10"/></svg>',
    );
    await p
        .getByLabel('Application icon (light)', { exact: true })
        .setInputFiles({ name: 'star.svg', mimeType: 'image/svg+xml', buffer: svg });
    await p.locator('dialog .publish-preview').waitFor();
    assert.equal(await icon.getAttribute('href'), '/moon.svg');
    await tab('Publish image').click();
    await p.getByText('Application icon (light) updated', { exact: true }).waitFor();
    await p.waitForFunction(() => document.querySelector('link[rel=icon]').href.includes('/api/v1/icon?'));
    const fallback = await icon.getAttribute('href');
    await p.getByLabel('Favicon', { exact: true }).setInputFiles({
        name: 'star.png',
        mimeType: 'image/png',
        buffer: Buffer.from(await (await p.request.get(url + fallback)).body()),
    });
    await tab('Publish image').click();
    await p.getByText('Favicon updated', { exact: true }).waitFor();
    await p.getByText('4 unsaved changes').waitFor();
    await save();
    await p.waitForFunction(() => document.title === 'Branding · Administration · Northstar Files');
    assert.match(await icon.getAttribute('href'), /^\/api\/v1\/favicon\?v=/);
    assert.equal(await p.locator('.brand span').textContent(), 'Northstar');
    const title = p.getByLabel('Browser tab title');
    await title.fill('');
    await tab('{folder}').click();
    await title.press('End');
    await p.keyboard.insertText(' · ');
    await tab('{app}').click();
    assert.equal(await title.inputValue(), '{folder} · {app}');
    const progress = p.getByLabel('Show upload progress in the tab title');
    assert(await progress.isChecked());
    assert.equal(await p.locator('.preview-tab strong').textContent(), '↑ 42% · Design · Northstar');
    await progress.uncheck();
    assert.equal(await p.locator('.preview-tab strong').textContent(), 'Design · Northstar');
    await save();
    assert.equal(
        (await (await p.request.get(url + '/api/v1/me')).json()).appearance.ShowUploadProgress,
        false,
    );
    await progress.check();
    await screenshot(p, 'branding');
    await p.setViewportSize({ width: 390, height: 844 });
    await screenshot(p, 'branding-mobile');
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.setViewportSize({ width: 1350, height: 840 });
    await title.fill('{folder} · {volume}{path} · {app}');
    await save();
    await p.waitForFunction(() => document.title === 'Branding · Administration · Northstar');
    const files = await browser.newPage({ storageState: await p.context().storageState() });
    await files.goto(url);
    await files.waitForFunction(() => document.title === 'Shared storage · Shared storage/ · Northstar');
    assert.match(await fontOf(files, '.heading h1'), /Fraunces Variable/);
    await files.locator('.filename', { hasText: 'Projects' }).click();
    await files.waitForFunction(() => document.title === 'Projects · Shared storage/Projects · Northstar');
    await files.locator('.filename', { hasText: 'Design' }).click();
    await files.waitForFunction(
        () => document.title === 'Design · Shared storage/Projects/Design · Northstar',
    );
    await checkUploadTitle(files);
    await files.locator('aside').getByRole('button', { name: 'Shared storage', exact: true }).click();
    await files.waitForFunction(() => document.title === 'Shared storage · Shared storage/ · Northstar');
    await files.close();

    await link('Sign-in').click();
    await p.getByText('Enable OpenID Connect').click();
    await p.getByLabel('Provider name').fill('Pocket ID');
    const preview = p.locator('.provider-preview');
    await preview.locator('svg').waitFor();
    await p
        .getByLabel('Provider icon (light)', { exact: true })
        .setInputFiles({ name: 'star.svg', mimeType: 'image/svg+xml', buffer: svg });
    await tab('Publish image').click();
    await preview.locator('img').waitFor();
    const custom = await preview.locator('img').getAttribute('src');
    assert.match(custom, /^\/api\/v1\/provider-icon\?v=/);
    await tab('Pocket ID').click();
    await tab('Publish image').click();
    await p.waitForFunction(
        (src) => document.querySelector('.provider-preview img')?.getAttribute('src') !== src,
        custom,
    );
    const preset = await preview.locator('img').getAttribute('src');
    await p.locator('.admin-page').evaluate((el) => (el.scrollTop = 0));
    await screenshot(p, 'provider-icon');
    await p.setViewportSize({ width: 320, height: 680 });
    const callback = url + '/api/v1/oidc/callback';
    assert.equal(await p.locator('.callback-url code').textContent(), callback);
    await p.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: async (text) => (window.copiedCallback = text) },
        });
    });
    try {
        const copy = tab('Copy callback URL');
        assert.equal(await copy.innerText(), '');
        assert.equal(await copy.getAttribute('title'), 'Copy callback URL');
        const [address, icon] = await p
            .locator('.callback-url :is(code, button)')
            .evaluateAll((elements) => elements.map((el) => el.getBoundingClientRect().toJSON()));
        assert(icon.x >= address.x + address.width);
        assert(Math.abs(icon.y + icon.height / 2 - address.y - address.height / 2) < 1);
        const height = () => p.locator('.callback-url').evaluate((el) => el.offsetHeight);
        const before = await height();
        await copy.click();
        await copy.locator('[data-state="copied"]').waitFor();
        await p
            .locator('.callback-url [role="status"].sr-only')
            .filter({ hasText: 'Callback URL copied' })
            .waitFor();
        assert.equal(await height(), before);
        assert.equal(await p.evaluate(() => window.copiedCallback), callback);
        await copy.locator('[data-state="copy"]').waitFor({ timeout: 2000 });
        await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
        await copy.click();
        await p.getByText(/Clipboard unavailable/).waitFor();
        assert.equal(await copy.getAttribute('data-success'), null);
        assert.equal(await p.evaluate(() => window.getSelection().toString()), callback);
    } finally {
        await p.evaluate(() => {
            delete navigator.clipboard;
            delete window.copiedCallback;
        });
    }
    await preview.scrollIntoViewIfNeeded();
    await screenshot(p, 'provider-icon-mobile');
    await checkCheckboxLabels(p);
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.setViewportSize({ width: 1350, height: 840 });
    const guest = await browser.newPage({ colorScheme: 'dark', viewport: { width: 390, height: 844 } });
    const profile = await (await guest.request.get(url + '/api/v1/me')).json();
    await guest.route('**/api/v1/me', (route) =>
        route.fulfill({ json: { ...profile, oidc: true, only: true, providerName: 'Pocket ID' } }),
    );
    const res = await guest.goto(url);
    assert((await res.text()).includes('<title>Northstar</title>'));
    await guest.getByRole('link', { name: 'Sign in with Pocket ID' }).waitFor();
    assert.equal(await guest.locator('h1').textContent(), 'Welcome to Northstar');
    assert.match(await fontOf(guest, 'h1'), /Fraunces Variable/);
    assert.equal(await guest.locator('.login-mark img').getAttribute('src'), fallback);
    assert.equal(await guest.title(), 'Northstar');
    assert.equal(await guest.locator('.login-action img').getAttribute('src'), preset);
    assert(
        await guest
            .locator('.login-action img')
            .evaluate((el) => el.decode().then(() => el.naturalWidth === 64)),
    );
    await screenshot(guest, 'branded-login');
    await guest.close();
    await tab('Discard').click();
    assert(!(await p.getByLabel('Enable OpenID Connect').isChecked()));
    await p.getByLabel('Enable OpenID Connect').check();
    assert.equal(await preview.locator('img').getAttribute('src'), preset);
    await tab('Reset provider icon (light)').click();
    await p.locator('dialog .danger').click();
    await preview.locator('svg').waitFor();
    assert.equal((await p.request.get(url + preset)).status(), 404);
    await p.getByText('Enable OpenID Connect').click();
    await link('Branding').click();
    await tab('Reset favicon').click();
    await p.locator('dialog .danger').click();
    await p.getByText('Favicon updated', { exact: true }).waitFor();
    await tab('Reset application icon (light)').click();
    await p.locator('dialog .danger').click();
    await p.getByText('Application icon (light) updated', { exact: true }).waitFor();
    for (const name of ['Application name', 'Browser tab title', 'Sign-in heading', 'Sign-in subtitle'])
        await p.getByLabel(name).fill('');
    await save();
    await p.waitForFunction(() => document.title.endsWith(' · Lunaris'));
    assert.equal(await icon.getAttribute('href'), '/moon.svg');
}
async function checkUserPictures(issuer) {
    const page = await browser.newPage({ viewport: { width: 1350, height: 840 }, colorScheme: 'light' });
    page.setDefaultTimeout(10000);
    try {
        await page.goto(url + '/admin/users');
        await page.locator('[name=name]').fill('admin');
        await page.locator('[name=password]').fill(pw);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        const user = page.locator('.admin-list button').filter({ hasText: 'Alex Taylor' });
        const photo = user.locator('img');
        await photo.waitFor();
        await photo.evaluate((img) => img.decode());
        const local = page
            .locator('.admin-list button')
            .filter({ has: page.getByText('admin', { exact: true }) });
        assert.equal(await local.locator('.entity-icon').textContent(), 'A');
        await screenshot(page, 'users-photos');
        await page.setViewportSize({ width: 375, height: 812 });
        await screenshot(page, 'users-photos-mobile');
        const size = (locator) => locator.evaluate((el) => [el.offsetWidth, el.offsetHeight]);
        const [width, height] = await size(photo);
        assert(width > 0 && width === height);
        await page.route(issuer + '/image', (route) => route.fulfill({ status: 404 }));
        await page.reload();
        const fallback = user.locator('span.entity-icon');
        await fallback.waitFor();
        assert.equal(await fallback.textContent(), 'A');
        assert.deepEqual(await size(fallback), [width, height]);
    } finally {
        await page.close();
    }
}

// Exercise discovery, the signed token, UserInfo and cross-origin avatar loading
// in a fresh browser context with no administrator access.
async function checkAccount(admin) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
    const origins = [url.replace('127.0.0.1', 'localhost'), url];
    let nonce, issuer;
    const provider = createHttpServer((request, response) => {
        const address = new URL(request.url, issuer);
        const send = (body) => {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(body));
        };
        switch (address.pathname) {
            case '/.well-known/openid-configuration':
                return send({
                    issuer,
                    authorization_endpoint: issuer + '/auth',
                    token_endpoint: issuer + '/token',
                    jwks_uri: issuer + '/keys',
                    userinfo_endpoint: issuer + '/info',
                    id_token_signing_alg_values_supported: ['RS256'],
                });
            case '/keys':
                return send({
                    keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' }],
                });
            case '/auth': {
                nonce = address.searchParams.get('nonce');
                const callback = new URL(address.searchParams.get('redirect_uri'));
                assert(origins.some((origin) => callback.href === origin + '/api/v1/oidc/callback'));
                callback.searchParams.set('state', address.searchParams.get('state'));
                callback.searchParams.set('code', 'test');
                response.writeHead(302, { Location: callback.href });
                return response.end();
            }
            case '/token': {
                const now = Math.floor(Date.now() / 1000);
                const payload =
                    encode({ alg: 'RS256', kid: 'test' }) +
                    '.' +
                    encode({
                        iss: issuer,
                        aud: 'lunaris',
                        sub: 'test-id',
                        iat: now,
                        exp: now + 120,
                        nonce,
                        groups: ['members'],
                        preferred_username: 'atest',
                    });
                const id_token =
                    payload + '.' + sign('sha256', Buffer.from(payload), privateKey).toString('base64url');
                return send({ token_type: 'Bearer', access_token: 'local', id_token });
            }
            case '/info':
                return send({
                    sub: 'test-id',
                    name: 'Alex Taylor',
                    email: 'alex@example.test',
                    picture: issuer + '/image',
                    groups: ['admins'],
                });
            case '/image':
                assert(!request.headers.referer);
                response.setHeader('Content-Type', 'image/svg+xml');
                return response.end(
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#436499"/><circle cx="32" cy="23" r="13" fill="#fff"/><circle cx="32" cy="66" r="26" fill="#fff"/></svg>',
                );
            default:
                response.writeHead(404);
                response.end();
        }
    }).listen(0, '127.0.0.1');
    await once(provider, 'listening');
    issuer = 'http://127.0.0.1:' + provider.address().port;
    const p = await browser.newPage({ viewport: { width: 1350, height: 840 } });
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => errors.push(e));
    try {
        const settingsUrl = url + '/api/v1/admin/settings';
        const { settings } = await (await admin.request.get(settingsUrl)).json();
        Object.assign(settings.OIDC, {
            Name: 'Example ID',
            Issuer: issuer,
            Client: 'lunaris',
            Secret: 'test',
            Admin: ['admins'],
            Allowed: ['members'],
        });
        assert(
            (await admin.request.put(settingsUrl, { data: settings, headers: { 'X-Lunaris': '1' } })).ok(),
        );
        const person = p.getByRole('button', { name: 'Account · Alex Taylor' });
        for (const origin of origins) {
            await p.goto(origin);
            await p.getByRole('link', { name: 'Sign in with Example ID' }).click();
            await person.waitFor();
            assert.equal(new URL(p.url()).origin, origin);
        }
        console.log('Verified OIDC callbacks and independent sessions on two hosts');
        const locations = p.getByRole('navigation', { name: 'Locations' });
        await locations.getByRole('button', { name: 'Private files', exact: true }).waitFor();
        await locations.getByRole('link', { name: 'Recent', exact: true }).waitFor();
        await locations.getByRole('button', { name: 'New collection', exact: true }).waitFor();
        assert.equal(await locations.getByRole('button').count(), 2);
        assert(
            await person.locator('img').evaluate(async (img) => {
                await img.decode();
                return img.naturalWidth > 0;
            }),
        );
        assert.equal((await p.request.get(settingsUrl)).status(), 403);
        const { users, volumes } = await (await admin.request.get(url + '/api/v1/admin')).json();
        const alex = users.find((u) => u.username === 'atest');
        assert.equal(alex.name, 'Alex Taylor');
        assert(!('email' in alex || 'picture' in alex));
        assert.equal((await p.request.get(url + '/api/v1/admin?pictures=1')).status(), 403);
        await checkUserPictures(issuer);
        const drive = volumes.find((v) => v.name === 'Shared storage');
        const grant = async (rights) => {
            const response = await admin.request.post(url + '/api/v1/admin/grant', {
                headers: { 'X-Lunaris': '1' },
                data: { id: drive.id, principal: alex.id, rights },
            });
            assert(response.ok());
            await p.reload();
        };
        await grant(1);
        // A bookmarked drive stays selected across reloads. The home URL chooses the first shared drive.
        await p.getByRole('heading', { name: 'Private files', exact: true }).waitFor();
        await p.goto(url);
        await p.getByRole('heading', { name: 'Shared storage', exact: true }).waitFor();
        await p.locator('.filename[title="Different.txt"]').click();
        await p.getByText(/Reading files requires Read access/).waitFor();
        assert.equal(await p.locator('.viewer').count(), 0);
        await p.getByLabel('Close details').click();
        await grant(4);
        await p.getByRole('heading', { name: 'Upload to Shared storage' }).waitFor();
        assert.equal(await p.getByLabel('Search files').count(), 0);
        assert.equal(await p.getByRole('button', { name: 'View and sort', exact: true }).count(), 0);
        await p.getByRole('button', { name: 'Upload', exact: true }).waitFor();
        await p.locator('aside').getByRole('button', { name: 'Private files', exact: true }).click();
        await p.reload();
        await p.getByRole('heading', { name: 'Private files', exact: true }).waitFor();
        await grant(0);
        await person.waitFor();
        await chooseTheme(p, 'dark');
        await p.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        const menu = p.getByRole('navigation', { name: 'Account menu' });
        async function checkMenuBounds(collapsed = false) {
            const sidebar = await p.locator('aside').boundingBox();
            const button = await person.boundingBox();
            const box = await menu.boundingBox();
            assert(box.y + box.height <= button.y && Math.abs(box.x - button.x) < 1);
            if (collapsed) assert(box.width > sidebar.width);
            else {
                const left = box.x - sidebar.x;
                const right = sidebar.x + sidebar.width - (box.x + box.width);
                assert(left > 0 && Math.abs(left - right) < 1);
            }
            assert(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth));
        }
        await person.click();
        await menu.getByText('alex@example.test').waitFor();
        assert.equal(await menu.getByRole('link', { name: 'Administration' }).count(), 0);
        assert.equal(await p.getByRole('dialog').count(), 0);
        await screenshot(p, 'account-menu');
        await checkRowAlignment(menu.locator('.account-links button > *'));
        await checkMenuBounds();
        await p.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await p.getByLabel('Collapse sidebar').click();
        await person.click();
        await checkMenuBounds(true);
        assert.equal(await menu.getByRole('link', { name: /^(My account|Transfers)$/ }).count(), 0);
        await menu.getByRole('link', { name: 'Settings', exact: true }).click();
        await p.waitForURL(url + '/settings/account');
        await p.getByText('This session').waitFor();
        await p.getByLabel('Expand sidebar').click();
        const identity = p.locator('.admin-page dl');
        assert.deepEqual(await identity.locator('dt').allTextContents(), ['Sign-in provider', 'Username']);
        assert.deepEqual(await identity.locator('dd').allTextContents(), ['Example ID', 'atest']);
        assert.equal(await p.getByText('Change local password').count(), 0);
        await screenshot(p, 'account');
        assert.equal(await p.getByRole('link', { name: 'Appearance' }).count(), 0);
        await p.goto(url + '/settings/appearance');
        await p.waitForURL(url + '/settings/account');
        await p.getByText('This session').waitFor();
        assert.equal(await p.getByLabel('Heading font').count(), 0);
        assert.match(await fontOf(p, '.admin-heading h1'), /Fraunces Variable/);
        assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark');
        const bar = p.locator('.save-bar');
        const save = () => bar.getByRole('button', { name: 'Save', exact: true }).click();
        const discard = async () => {
            await bar.getByRole('button', { name: 'Discard' }).click();
            await bar.waitFor({ state: 'detached' });
        };
        await p.evaluate(() =>
            localStorage.setItem(
                'lunaris-transfers',
                JSON.stringify({ parallel: 5, chunks: 6, policy: 'replace', ttl: 86400 }),
            ),
        );
        await backToFiles(p);
        await openTransfers(p);
        assert.equal(await p.getByRole('dialog').locator('select').count(), 0);
        await person.click();
        await menu.getByRole('link', { name: 'Settings', exact: true }).click();
        await p.getByRole('link', { name: 'Transfer settings' }).click();
        await p.getByText('Advanced transfer settings').click();
        await p.waitForURL(url + '/settings/transfers');
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'skip');
        await p.getByRole('combobox', { name: 'Files in parallel' }).waitFor();
        assert.equal(await p.getByRole('combobox').count(), 4);
        await p.getByLabel('Files in parallel').selectOption('3');
        await bar.getByText('1 unsaved change').waitFor();
        await p.getByText('Restore speed defaults').click();
        await bar.waitFor({ state: 'detached' });
        await p.getByText('Load previous browser settings').click();
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'replace');
        await bar.getByText('4 unsaved changes').waitFor();
        const review = p.getByRole('dialog', { name: 'Change upload defaults?' });
        await save();
        await review.getByText(/permanently replaced/).waitFor();
        await review.getByText('Cancel').click();
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'replace');
        await discard();
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'skip');
        await p.getByText('Load previous browser settings').click();
        await p.evaluate(() => localStorage.removeItem('lunaris-transfers'));
        await p.getByLabel('Name conflicts').selectOption('fail');
        await p.getByLabel('Expire new uploads').selectOption('3600');
        await screenshot(p, 'personal-transfers-draft');
        await save();
        await review.getByText(/deleted 1 hour after completion/).waitFor();
        await review.getByText('Save changes').click();
        await p.getByText('Settings saved').locator('svg').waitFor();
        await p.reload();
        assert.equal(await p.getByLabel('Files in parallel').inputValue(), '5');
        await screenshot(p, 'personal-transfers');
        const me = async (page) => await (await page.request.get(url + '/api/v1/me')).json();
        assert.equal((await me(admin)).preferences.transfers.parallel, 4);
        assert.equal((await me(p)).preferences.transfers.chunks, 6);
        await p.getByRole('link', { name: 'Back to files' }).click();
        const upload = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/uploads'));
        await p
            .locator('.body input[type=file]')
            .first()
            .setInputFiles({ name: 'example.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') });
        const manifest = (await upload).postDataJSON();
        assert.equal(manifest.policy, 'fail');
        assert.equal(manifest.ttl, 3600);
        await openTransfers(p);
        await p.getByRole('button', { name: 'Delete file', exact: true }).click();
        await p.getByText(/Permanently delete Private files\/example.txt/).waitFor();
        await p.locator('.confirmation .danger').click();
        await p.getByRole('dialog').waitFor({ state: 'hidden' });
        await p.getByRole('button', { name: 'Delete file', exact: true }).waitFor({ state: 'hidden' });
        await backToFiles(p);
        await p.setViewportSize({ width: 375, height: 812 });
        await p.getByLabel('Toggle sidebar').click();
        await person.click();
        await screenshot(p, 'account-menu-mobile');
        await checkRowAlignment(menu.locator('.account-links button > *'));
        await checkMenuBounds();
        const appearance = menu.getByRole('button', { name: /Appearance/ });
        await appearance.click();
        await menu.getByLabel('dark theme').waitFor();
        assert.equal(await menu.getByLabel('dark theme').getAttribute('aria-pressed'), 'true');
        await screenshot(p, 'theme-menu-mobile');
        await checkMenuBounds();
        await p.keyboard.press('Escape');
        await appearance.waitFor();
        await menu.getByRole('link', { name: 'Settings' }).click();
        await p.getByText('This session').waitFor();
        await screenshot(p, 'account-mobile');
        await checkMobileTabs(p.locator('.admin-tabs a'), 6);
        await p.locator('.admin-tabs').getByRole('link', { name: 'Sharing' }).click();
        await p.waitForURL(url + '/settings/sharing');
        await p.reload();
        await p.getByText('No public links.').waitFor();
        assert.match(await p.title(), /^Sharing · Settings · /);
        assert(await p.locator('.admin-tabs').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await screenshot(p, 'sharing-mobile');
        await p.goBack();
        await p.getByText('This session').waitFor();
        await p.locator('.admin-tabs').getByRole('link', { name: 'Transfer settings' }).click();
        await p.getByText('Advanced transfer settings').click();
        await p.getByLabel('Chunks per file').selectOption('8');
        await bar.getByText('1 unsaved change').waitFor();
        await screenshot(p, 'personal-transfers-mobile');
        assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await discard();
        assert.equal(await p.getByLabel('Chunks per file').inputValue(), '6');
        await p.goBack();
        await p.getByText('This session').waitFor();
        await p.route(issuer + '/image', (route) => route.fulfill({ status: 404 }));
        await p.reload();
        await p.getByText('This session').waitFor();
        await p.getByLabel('Toggle sidebar').click();
        await person.locator('span.avatar').waitFor();
        assert.equal(await person.locator('span.avatar').innerText(), 'A');
        await person.click();
        await menu.getByText('Sign out').click();
        await p.locator('dialog .danger').click();
        await p.getByLabel('Username').waitFor();
        assert.equal((await me(p)).user.ID, '');
    } finally {
        await p.close();
        provider.close();
    }
}

const errors = [];
async function page(state) {
    browser = await chromium.launch({ executablePath: process.env.CHROME });
    const p = await browser.newPage({ storageState: state, viewport: { width: 1350, height: 840 } });
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => errors.push(e));
    await p.goto(url);
    return p;
}
try {
    await mkdir(storage);
    for (const folder of ['Design', 'Documents', 'Music', 'Personal', 'Projects', 'Videos'])
        await mkdir(join(storage, folder));
    await mkdir(join(storage, 'Projects', 'Design'));
    await mkdir(join(storage, 'Music', 'Albums'));
    await writeFile(join(storage, 'Documents', 'Readme.txt'), 'Example');
    await writeFile(join(storage, 'Notes.txt'), 'Lunaris preview');
    await start();
    let p = await page();
    await p.getByText('Set up Lunaris').waitFor();
    await screenshot(p, 'setup');
    const setupFields = p.locator('.setup-card form :is(input, select, button[type=submit])');
    await checkControlHeights(setupFields, 40);
    await p.setViewportSize({ width: 375, height: 812 });
    await screenshot(p, 'setup-mobile');
    await checkControlHeights(setupFields, 44);
    await p.setViewportSize({ width: 1350, height: 840 });
    assert(setupToken);
    await p.getByLabel('Setup token').fill(setupToken);
    await p.locator('[name=password]').fill('é'.repeat(37));
    await p.getByText('Continue', { exact: true }).click();
    await p.getByRole('alert').waitFor();
    assert(await p.locator('[name=password]').evaluate((el) => el === document.activeElement));
    await p.getByLabel('Password', { exact: true }).fill(pw);
    await p.getByText('Continue', { exact: true }).click();
    await p.getByLabel('Directory path').fill(storage);
    const privateRoot = join(temp, 'private');
    await mkdir(privateRoot);
    await p.getByLabel('Default private storage location').fill(privateRoot);
    await screenshot(p, 'setup-storage');
    await p.getByRole('button', { name: 'Add volume' }).click();
    for (const width of [390, 1350]) {
        await p.setViewportSize({ width, height: 840 });
        await checkRowAlignment(p.locator('.root-fields [name=path1], .root-fields button'));
    }
    await p.getByLabel('Remove volume').click();
    await p.setViewportSize({ width: 375, height: 812 });
    await screenshot(p, 'setup-storage-mobile');
    await p.setViewportSize({ width: 1350, height: 840 });
    await p.getByText('Continue', { exact: true }).click();
    await p.getByText('Finish setup').click();
    await p.locator('[name=name]').waitFor();
    assert.equal(await p.locator('[name=name]').inputValue(), 'admin');
    assert.equal(await p.locator('[name=password]').inputValue(), '');
    await p.getByText('Setup complete.').waitFor();
    assert((await stat(join(privateRoot, '.lunaris-homes'))).isDirectory());
    await p.reload();
    await p.locator('[name=name]').waitFor();
    await screenshot(p, 'login');
    await checkSignInOptions();
    await p.locator('[name=name]').fill('admin');
    await p.locator('[name=password]').fill(pw);
    await p.getByText('Sign in', { exact: true }).click();
    await p.locator('.filename').first().waitFor();
    await p.mouse.move(0, 0);
    const meter = () => p.locator('aside .storage progress');
    await meter().waitFor();
    const storagePanel = p.locator('aside .storage');
    await storagePanel.getByText('Storage', { exact: true }).waitFor();
    assert(await storagePanel.locator('.flex > span').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await storagePanel.getByText(/ free of /).waitFor();
    assert.match(await meter().getAttribute('aria-valuetext'), /Private files disk/);
    // A shared drive must still use the private disk and the account-wide usage endpoint.
    for (const available of [0, 25]) {
        await p.route(
            '**/api/v1/usage',
            (route) =>
                route.fulfill({
                    json: { used: 26, privateUsed: 6, total: 100, available, limit: 0, reserved: 4 },
                }),
            { times: 1 },
        );
        await p.getByLabel('Refresh', { exact: true }).click();
        await storagePanel.getByText(available + ' B free of 100 B', { exact: true }).waitFor();
        assert.equal(await storagePanel.locator('.flex > span').innerText(), 'Storage');
        await storagePanel.getByText('6 B used · No account limit', { exact: true }).waitFor();
        assert.equal(await meter().evaluate((el) => el.value), 100 - available);
        assert.equal(await storagePanel.getAttribute('data-level'), available === 0 ? 'full' : null);
    }
    await checkStorageRing(p, 75, true);
    await checkStorageColours(p);
    const locations = p.getByRole('navigation', { name: 'Locations' });
    const privateFiles = locations.getByRole('button', { name: 'Private files', exact: true });
    const shared = locations.getByRole('button', { name: 'Shared storage', exact: true });
    const sidebar = p.locator('aside');
    const folders = sidebar.getByText('Folders', { exact: true });
    await folders.waitFor();
    const top = async (el) => (await el.boundingBox()).y;
    assert((await top(p.getByLabel('Collapse sidebar'))) < (await top(locations)));
    assert.equal(await sidebar.getByRole('link', { name: 'Transfers', exact: true }).count(), 0);
    await transferLink(p).getByText('Transfers', { exact: true }).waitFor();
    const header = await p.locator('header').boundingBox();
    const control = await transferLink(p).boundingBox();
    assert(header.x + header.width - (control.x + control.width) < 32);
    assert((await top(shared)) < (await top(privateFiles)));
    assert((await top(privateFiles)) < (await top(folders)));
    assert.equal(await sidebar.getByRole('link', { name: 'Administration' }).count(), 0);
    await privateFiles.click();
    await p.getByText('This folder is empty', { exact: true }).waitFor();
    await storagePanel.getByText(/ free of /).waitFor();
    assert.equal(await storagePanel.locator('.flex > span').innerText(), 'Storage');
    assert.match(await meter().getAttribute('aria-valuetext'), /Private files disk/);
    await p.getByLabel('Search files').fill('Notes');
    await p
        .getByRole('navigation', { name: 'Folder path' })
        .getByRole('button', { name: 'Private files' })
        .click();
    await shared.click();
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    assert.equal(await storagePanel.locator('.flex > span').innerText(), 'Storage');
    assert.match(await meter().getAttribute('aria-valuetext'), /Private files disk/);
    await p.mouse.move(0, 0);
    await screenshot(p, 'desktop');
    const navBox = await p.locator('aside').boundingBox();
    assert(navBox.width <= p.viewportSize().width * 0.16);
    assert((await p.locator('aside .nav .selected').boundingBox()).height <= 39);
    await checkPanelMotion(p);
    await checkPanelResize(p);
    const fileRow = p.locator('.entry').first();
    const rowHeight = (await fileRow.boundingBox()).height;
    assert(rowHeight >= 50 && rowHeight <= 52);
    await checkListHeight(p);
    assert.equal(await fileRow.locator('.filename').evaluate((el) => getComputedStyle(el).fontSize), '14px');
    assert((await p.locator('header').boundingBox()).height <= 68);
    const row = p.getByLabel('Select Documents', { exact: true });
    await settleMotion(p.locator('.listing'));
    const initialY = (await row.boundingBox()).y;
    await p.getByLabel('Select Design', { exact: true }).check();
    assert.equal((await row.boundingBox()).y, initialY);
    await p.getByLabel('Select Documents', { exact: true }).check();
    await p.locator('.selection').getByText('2 selected').waitFor();
    await screenshot(p, 'selection');
    await checkSelectionDownloads(p);
    await p.getByLabel('Clear selection').click();
    await checkSimilarFiles(p);
    assert.equal(await p.locator('.entry.chosen').count(), 0);
    assert.equal(await p.getByLabel('List view').getAttribute('aria-pressed'), 'true');
    await chooseTheme(p, 'dark');
    await p.mouse.move(0, 0);
    await screenshot(p, 'dark-list');
    await checkSelectionSafety(p);
    await checkFolderTree(p);
    await checkLinks(p);
    await checkGuestAccess(p);
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    for (const name of ['View and sort', 'New', 'Upload'])
        await checkDropdown(p, name, p.viewportSize().width <= 800 && name !== 'View and sort');
    const entry = p.locator('.entry').first();
    const bounds = await entry.boundingBox();
    await entry.click({ button: 'right', position: { x: 100, y: 20 } });
    const context = p.getByRole('menu');
    await context.getByText('Rename').waitFor();
    assert.equal(await context.getByText('Sign-in required').count(), 0);
    assert.equal(await context.getByText('People with access', { exact: true }).count(), 0);
    assert.equal(await context.getByRole('menuitem', { name: 'Share', exact: true }).count(), 1);
    assert.equal(
        await p.locator('.selection').getByRole('button', { name: 'Share', exact: true }).count(),
        0,
    );
    const pos = await context.evaluate((el) => ({ x: el.offsetLeft, y: el.offsetTop }));
    assert(Math.abs(pos.x - bounds.x - 100) <= 1 && Math.abs(pos.y - bounds.y - 20) <= 1);
    await p.locator('.heading h1').click();
    await context.waitFor({ state: 'hidden' });
    await p.getByLabel('Clear selection').click();
    await chooseTheme(p, 'system');
    await p.locator('.filename', { hasText: 'Notes.txt' }).click();
    await p.getByText('Lunaris preview').waitFor();
    await p.keyboard.press('Escape');
    await checkPaneFocus(p);
    await checkBulkTransfers(p);
    await checkFileNavigation(p);
    await checkWorkspace(p);
    await checkAdminActions(p);
    await checkBatchRetry(p);
    await p.getByLabel('New', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'New folder', exact: true }).click();
    await p.locator('.name-editor input').fill('Inbox');
    await p.getByLabel('Create', { exact: true }).click();
    await p.locator('.filename', { hasText: 'Inbox' }).click();
    await checkEmptyPosition(p);
    const file = join(temp, 'test.bin');
    const length = Number(process.env.TRANSFER_MB || 12);
    for (let i = 0; i < length; i++) await writeFile(file, randomBytes(1048576), { flag: 'a' });
    const original = await hash(file);
    const sending = p.waitForResponse(
        (r) => r.request().method() === 'PUT' && r.url().endsWith('/0') && r.status() === 200,
    );
    await p.route('**/uploads/*/*', (route) => {
        if (route.request().method() === 'PUT' && !route.request().url().endsWith('/0')) return route.abort();
        return route.continue();
    });
    await p.locator('input[type=file]').first().setInputFiles(file);
    await sending;
    await p.waitForFunction(
        (percent) => document.title === '↑ ' + percent + '% · Lunaris',
        Math.floor(200 / length),
    );
    await openTransfers(p);
    await p.getByLabel('Pause', { exact: true }).click();
    await p.waitForFunction(() => document.title === 'Upload paused · Transfers · Lunaris');
    await p.getByLabel('Search transfers').fill('missing');
    await p.getByText('No matching transfers').waitFor();
    assert.equal(await p.locator('.transfer-row').count(), 0);
    await p.getByLabel('Search transfers').fill('  InBoX/test  ');
    await p.getByText(/Paused ·/).waitFor();
    await screenshot(p, 'transfer-search');
    await p.getByLabel('Cancel transfer').click();
    await p.getByRole('button', { name: 'Keep transfer' }).click();
    await p.getByLabel('Resume', { exact: true }).waitFor();
    const state = await p.context().storageState();
    await stop();
    await browser.close();
    await start();
    p = await page(state);
    await transferLink(p).getByText('1 unfinished').waitFor();
    await openTransfers(p);
    await p.reload();
    await p.getByText('Resume', { exact: true }).waitFor();
    const cancelUpload = p.getByRole('button', { name: 'Cancel upload', exact: true });
    await cancelUpload.waitFor();
    await p.getByLabel('Search transfers').fill('missing');
    await p.getByText('No matching transfers').waitFor();
    assert.equal(await cancelUpload.count(), 0);
    await p.getByLabel('Search transfers').fill('shared storage');
    await cancelUpload.waitFor();
    await p.getByLabel('Clear search').click();
    const pending = await (await p.request.get(url + '/api/v1/uploads')).json();
    await cancelUpload.press('Enter');
    await p.getByText('Keep transfer').click();
    await p.locator('[aria-label="Cancel upload"]:focus').waitFor();
    if (length <= 32) {
        await p.locator('.pick input').setInputFiles({
            name: 'smaller.bin',
            mimeType: 'application/octet-stream',
            buffer: Buffer.alloc(512),
        });
        await p.getByText('The size differs. Choose the original file.').waitFor();
        await p.locator('.pick input').setInputFiles({
            name: 'wrong.bin',
            mimeType: 'application/octet-stream',
            buffer: Buffer.alloc(length * 1048576),
        });
        await p.getByText('Choose original file').waitFor();
        assert.equal(await p.locator('.transfer-row progress').evaluate((el) => el.value), 2097152);
        assert.equal(await p.getByLabel('Retry').count(), 0);
        assert.equal(await p.getByText(/Could not match this file/).count(), 1);
        await p.getByLabel('Refresh upload history').click();
        await p.getByText('Resume', { exact: true }).waitFor();
    }
    const put = [];
    let injected = false;
    await p.route('**/uploads/*/*', (route) => {
        if (route.request().method() === 'PUT') {
            put.push(Number(route.request().url().split('/').pop()));
            if (!injected) {
                injected = true;
                return route.continue({ postData: Buffer.from('bad') });
            }
        }
        return route.continue();
    });
    const startTime = Date.now();
    await p.locator('.pick input').setInputFiles(file);
    await p.getByRole('button', { name: 'Delete file', exact: true }).waitFor({ timeout: 180000 });
    assert(!put.includes(0), 'resent verified chunk');
    assert.equal(put.length, Math.ceil(length / 2), 'one retransmission expected');
    const path = join(storage, 'Inbox', 'test.bin');
    assert.equal(await hash(path), original);
    // A stale history row must not turn discard into undo after another client finishes.
    await backToFiles(p);
    await p.route('**/api/v1/uploads', (route) => route.fulfill({ json: pending }), { times: 1 });
    await openTransfers(p);
    await cancelUpload.click();
    const cancelled = p.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/uploads/cancel'),
    );
    await p.locator('.confirmation .danger').click();
    assert.deepEqual(await (await cancelled).json(), { failed: {} });
    await p.getByRole('button', { name: 'Delete file', exact: true }).waitFor();
    assert.equal(await hash(path), original);
    assert(Math.abs((await stat(file)).mtimeMs - (await stat(path)).mtimeMs) < 2);
    console.log(
        'Verified SHA-256 and mtime for',
        length,
        'MiB in',
        Date.now() - startTime,
        'ms after abrupt restart and one corrupt chunk',
    );
    await backToFiles(p);
    await p.getByLabel('Grid view').click();
    await chooseTheme(p, 'dark');
    assert.equal(await p.getByLabel('Grid view').getAttribute('aria-pressed'), 'true');
    await p.mouse.move(0, 0);
    await screenshot(p, 'dark-grid');
    const link = (name) => p.getByRole('link', { name, exact: true });
    await p.getByLabel('Collapse sidebar').click();
    await p.mouse.move(0, 0);
    await screenshot(p, 'collapsed');
    assert((await p.locator('aside').boundingBox()).width <= 75);
    await openAdministration(p);
    await link('Users').click();
    await p.getByText('Add user').waitFor();
    assert.equal(await p.getByRole('dialog').count(), 0);
    await p.keyboard.press('Control+Shift+n');
    assert.equal(await p.getByRole('dialog').count(), 0);
    await link('Groups').click();
    await p.getByText('Add group').waitFor();
    await p.goBack();
    await p.getByText('Add user').waitFor();
    await p.goForward();
    await p.getByText('Add group').waitFor();
    await link('Appearance').click();
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await screenshot(p, 'admin-rail');
    await p.locator('aside').getByRole('link', { name: 'Back to files' }).click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
    await p.goBack();
    await p.waitForURL(url + '/admin/appearance');
    await p.reload();
    await p.getByLabel('Expand sidebar').click();
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await p.mouse.move(0, 0);
    await screenshot(p, 'settings');
    await checkSaveBar(p);
    await checkPalettes(p);
    const headingFont = p.getByLabel('Heading font', { exact: true });
    assert.equal(await headingFont.inputValue(), 'Inter');
    await headingFont.fill('Fraunces');
    assert.match(await fontOf(p, '.sample-list strong'), /Fraunces Variable/);
    assert.match(await fontOf(p, '.sample-list li:first-child'), /Inter Variable/);
    const checkPreviewSpacing = async () => {
        const gap = await p.locator('.sample-list').evaluate((preview) => {
            const title = preview.querySelector('strong').getBoundingClientRect();
            const count = preview.querySelector('li').getBoundingClientRect();
            return count.top - title.bottom;
        });
        assert(gap >= 0, 'Heading preview gap: ' + gap);
    };
    await checkPreviewSpacing();
    assert.match(await fontOf(p, '.admin-heading h1'), /Inter Variable/);
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Settings saved').locator('svg').waitFor();
    await p.waitForFunction(() =>
        getComputedStyle(document.querySelector('.admin-heading h1')).fontFamily.includes(
            'Fraunces Variable',
        ),
    );
    await screenshot(p, 'heading-font');
    await link('Server').click();
    await p.getByRole('tab', { name: 'Browsing' }).click();
    await checkCheckboxLabels(p.locator('#server-panel'));
    await p.getByRole('tab', { name: 'General' }).click();
    await p.getByLabel('Default storage limit').selectOption('custom');
    await p.getByLabel('Storage amount').fill('15');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Settings saved').waitFor();
    await screenshot(p, 'storage-default');
    await link('Groups').click();
    await p.getByText('Add group').click();
    await p.getByLabel('Name', { exact: true }).fill('Editors');
    await p.getByLabel('Storage limit').selectOption('custom');
    await p.getByLabel('Storage amount').fill('10');
    const saveEntity = () => p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByRole('button', { name: 'Create group', exact: true }).click();
    await p.locator('.admin-list').getByText(/10 GB/).waitFor();
    await link('Users').click();
    await p.locator('.admin-list').getByText(/15 GB/).click();
    await p.getByLabel('Editors').check();
    await p.getByText('1 unsaved change', { exact: true }).waitFor();
    await p.getByLabel('New password (optional)').fill('temporary test password');
    await p.getByText('2 unsaved changes').waitFor();
    await p.getByRole('button', { name: 'Discard' }).click();
    assert.equal(await p.getByLabel('New password (optional)').inputValue(), '');
    assert(!(await p.getByLabel('Editors').isChecked()));
    await p.getByLabel('Editors').check();
    await saveEntity();
    await p.locator('.admin-list').getByText(/10 GB/).click();
    await p.getByLabel('Storage limit').selectOption('custom');
    await p.getByLabel('Storage unit').selectOption({ label: 'MB' });
    await p.getByLabel('Storage amount').fill(String(length * 2));
    await screenshot(p, 'storage-user');
    await saveEntity();
    await p.getByText('Add user').waitFor();
    await link('Back to files').click();
    await p.waitForFunction((n) => {
        const bar = document.querySelector('aside .storage progress');
        return bar?.value === n && bar.max === n * 2;
    }, length * 1048576);
    await screenshot(p, 'storage-meter');
    await checkStorageRing(p, 50);
    await openAdministration(p);
    await link('Users').click();
    await p.locator('.admin-list').getByText('admin', { exact: true }).click();
    await p.getByLabel('Storage unit').selectOption({ label: 'MB' });
    await p.getByLabel('Storage amount').fill('1');
    await saveEntity();
    await p.getByText('Add user').waitFor();
    await link('Back to files').click();
    await p.getByText('Storage limit exceeded', { exact: true }).waitFor();
    assert(await p.getByRole('button', { name: 'Upload', exact: true }).isDisabled());
    await screenshot(p, 'storage-over');
    await checkStorageRing(p, 100);
    await openAdministration(p);
    await link('Users').click();
    await p.locator('.admin-list').getByText('admin', { exact: true }).click();
    await p.getByLabel('Storage limit').selectOption('inherit');
    await saveEntity();
    await p.locator('.admin-list').getByText(/10 GB/).waitFor();
    await link('Server').click();
    await checkBranding(p);
    await link('Back to files').click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
    await p.getByLabel('List view').click();
    await chooseTheme(p, 'light');
    await p.setViewportSize({ width: 390, height: 844 });
    await screenshot(p, 'phone');
    const [newWidth, uploadWidth] = await p
        .locator('.create-actions .btn')
        .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().width));
    assert(Math.abs(newWidth - uploadWidth) < 1, 'Phone actions should share the available width');
    await checkListHeight(p);
    assert(await transferLink(p).isVisible());
    assert(await transferLink(p).locator('span').isHidden());
    const phoneSearch = await p.locator('header .finder').boundingBox();
    const phoneTitle = await p.locator('.body .heading h1').boundingBox();
    await openTransfers(p);
    assert.deepEqual(await p.locator('header .finder').boundingBox(), phoneSearch);
    const phoneBack = await p.locator('.transfer-heading .back-link').boundingBox();
    const phoneTransfers = await p.locator('.transfer-heading h1').boundingBox();
    assert(phoneBack.width >= 44 && phoneBack.height >= 44);
    assert(phoneBack.x + phoneBack.width <= phoneTransfers.x);
    assert(Math.abs(phoneTitle.y - phoneTransfers.y) < 1);
    assert(await p.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await backToFiles(p);
    assert((await p.getByLabel('Upload', { exact: true }).boundingBox()).height >= 36);
    assert.equal(await p.locator('.finder input').evaluate((el) => getComputedStyle(el).fontSize), '16px');
    await p.getByLabel('Select Music', { exact: true }).check();
    await checkDropdown(p, 'More actions', true);
    await p.getByLabel('Clear selection').click();
    for (const name of ['View and sort', 'New', 'Upload'])
        await checkDropdown(p, name, p.viewportSize().width <= 800 && name !== 'View and sort');
    await p.getByLabel('Grid view').click();
    await screenshot(p, 'phone-grid');
    const tile = p.locator('.grid-view .entry').first();
    const check = await tile.locator('input').boundingBox();
    const menu = await tile.locator('.more').boundingBox();
    assert(Math.abs(check.y + check.height / 2 - menu.y - menu.height / 2) < 0.5);
    await checkDropdown(p, 'Actions for Design');
    await p.getByLabel('Clear selection').click();
    await p.getByLabel('List view').click();
    await p.getByLabel('New', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'New folder', exact: true }).click();
    await screenshot(p, 'create-list-mobile');
    const field = await p.locator('.name-editor input').boundingBox();
    const actions = await p.locator('.name-editor .edit-controls').boundingBox();
    assert(actions.x - (field.x + field.width) >= 6, 'File actions crowd the name field');
    await checkControlHeights(p.locator('.name-editor :is(input, button)'), 44);
    await p.locator('.name-editor input').press('Escape');
    await p.locator('.filename', { hasText: 'Inbox' }).click();
    await p.locator('.filename', { hasText: 'test.bin' }).waitFor();
    await screenshot(p, 'small');
    await checkDropdown(p, 'Actions for test.bin');
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    // Exercise the native fallback download and the managed streaming path.
    await p.evaluate(() => {
        delete window.showSaveFilePicker;
    });
    const downloaded = p.waitForEvent('download');
    await p.getByLabel('Actions for test.bin').click();
    await p.getByRole('menuitem', { name: 'Download', exact: true }).click();
    const dl = await downloaded;
    assert.equal(await hash(await dl.path()), original);
    await p.evaluate(() => {
        window.showSaveFilePicker = async () => ({
            name: 'My local copy.bin',
            createWritable: async () => {
                const dir = await navigator.storage.getDirectory();
                const f = await dir.getFileHandle('out', { create: true });
                const out = await f.createWritable();
                return {
                    write: async (bytes) => {
                        await out.write(bytes);
                        // Keep the first write pending until Pause, even on slow test machines.
                        if (!window.releaseWrite)
                            await new Promise((resolve) => (window.releaseWrite = resolve));
                    },
                    close: () => out.close(),
                    abort: () => out.abort(),
                };
            },
        });
    });
    const ranges = [];
    p.on('request', (r) => {
        if (r.headers().range) ranges.push(r.headers().range);
    });
    await p.getByLabel('Actions for test.bin').click();
    await p.getByRole('menuitem', { name: 'Download', exact: true }).click();
    await p.waitForFunction(() => typeof window.releaseWrite === 'function');
    assert.equal(await p.title(), 'Lunaris');
    await p.locator('header .progress-ring').waitFor();
    await openTransfers(p);
    await p.getByLabel('Pause', { exact: true }).click();
    await p.evaluate(() => window.releaseWrite());
    await p.getByLabel('Resume', { exact: true }).click();
    await p
        .locator('.transfer-row')
        .filter({ hasText: 'My local copy.bin' })
        .getByText(/Completed ·/)
        .waitFor({ timeout: 60000 });
    assert(
        ranges.some((r) => /^bytes=[1-9]/.test(r)),
        'missing resume range',
    );
    const saved = await p.evaluate(async () => {
        const dir = await navigator.storage.getDirectory();
        const file = await (await dir.getFileHandle('out')).getFile();
        return file.size;
    });
    assert.equal(saved, length * 1048576);
    await p.getByLabel('Search transfers').fill('missing');
    await p.getByText('No matching transfers').waitFor();
    for (const term of ['My local copy', 'Inbox/test.bin', 'test.bin']) {
        await p.getByLabel('Search transfers').fill(term);
        await p.locator('.transfer-row').getByText('Saved as My local copy.bin').waitFor();
    }
    await p.getByLabel('Dismiss completed transfer').waitFor();
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await screenshot(p, 'transfer-search-mobile');
    await p.getByLabel('Dismiss completed transfer').click();
    await backToFiles(p);
    await p.getByLabel('Toggle sidebar').click();
    await p.getByLabel('Close sidebar').click();
    await p.locator('aside').waitFor({ state: 'hidden' });
    await p.getByLabel('Toggle sidebar').click();
    await screenshot(p, 'drawer');
    await p.locator('.person').click();
    await checkSessionDialogs(p);
    const backFromDrawer = async () => {
        await p.locator('header .back-link').waitFor();
        await p.getByLabel('Toggle sidebar').click();
        await p.locator('aside').getByRole('link', { name: 'Back to files' }).click();
    };
    await p.locator('header').getByRole('link', { name: 'Back to files' }).click();
    await p.locator('.filename', { hasText: 'test.bin' }).waitFor();
    await p.getByLabel('Toggle sidebar').click();
    await openAdministration(p);
    await backFromDrawer();
    await p.locator('.filename', { hasText: 'test.bin' }).waitFor();
    await p.getByLabel('Toggle sidebar').click();
    await openAdministration(p);
    await pickAdmin(p, 'Volumes');
    await p.locator('.admin-list strong', { hasText: 'Shared storage' }).click();
    await p.getByRole('button', { name: 'Access', exact: true }).click();
    await p.getByText('Volume permissions').waitFor();
    await pickAdmin(p, 'Appearance');
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    assert.equal(await headingFont.inputValue(), 'Fraunces');
    await checkPreviewSpacing();
    await screenshot(p, 'settings-mobile');
    await p.getByRole('button', { name: /^Administration · / }).click();
    await checkMobileTabs(p.locator('.admin-popover a'), 10);
    await p.keyboard.press('Escape');
    await p.locator('.admin-popover').waitFor({ state: 'hidden' });
    assert.equal(await p.locator('.settings-nav').count(), 0);
    const opacity = p.getByRole('slider', { name: 'Workspace opacity', exact: true });
    const before = Number(await opacity.inputValue());
    await opacity.press('ArrowLeft');
    assert.equal(Number(await opacity.inputValue()), before - 1);
    await opacity.press('ArrowRight');
    assert.equal(Number(await opacity.inputValue()), before);
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.getByRole('button', { name: 'Solid colour', exact: true }).click();
    const wallpaperHex = p.getByLabel('Wallpaper hex');
    await wallpaperHex.fill('#33');
    await p.locator('.wallpaper-editor .error').waitFor();
    const wallpaperFields = p.locator('.wallpaper-editor .field-pair');
    const hexBox = await wallpaperFields.locator('.colour-field').boundingBox();
    assert((await wallpaperFields.locator('.slider').boundingBox()).y >= hexBox.y + hexBox.height);
    await wallpaperHex.fill('#334455');
    await p.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = p.getByRole('dialog', { name: 'Workspace preview' });
    await preview.locator('.sample-list').waitFor();
    await screenshot(p, 'settings-preview-mobile');
    await preview.getByRole('button', { name: 'Close preview' }).click();
    await p.locator('dialog.appearance-preview').waitFor({ state: 'detached' });
    assert(await wallpaperHex.evaluate((el) => el === document.activeElement));
    assert(await p.getByRole('slider', { name: 'Blur' }).isHidden());
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Settings saved').waitFor();
    await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--wall') === '#334455');
    await p.setViewportSize({ width: 1350, height: 840 });
    await p.locator('.admin-page').evaluate((el) => (el.scrollTop = 0));
    await screenshot(p, 'settings-custom');
    await checkRowAlignment(wallpaperFields.locator('.colour-field label, .slider .between'));
    await checkRowAlignment(wallpaperFields.locator('.picker, input[type=range]'));
    const png = await p.screenshot();
    await p
        .locator('.admin-page input[type=file]')
        .setInputFiles({ name: 'sky.png', mimeType: 'image/png', buffer: png });
    await p.getByRole('button', { name: 'Publish image' }).click();
    await p.getByText('Wallpaper updated').waitFor();
    assert.equal(await p.locator('.save-bar').count(), 0);
    assert((await p.request.get(url + '/api/v1/wallpaper')).ok());
    const wall = (name) => p.locator('.wallpaper-options').getByRole('button', { name, exact: true });
    await wall('Solid colour').click();
    assert.equal(await p.getByLabel('Wallpaper hex').inputValue(), '334455');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--wall') === '#334455');
    await p.reload();
    await wall('Image').waitFor();
    assert.equal(await wall('Solid colour').getAttribute('aria-pressed'), 'true');
    assert((await p.request.get(url + '/api/v1/wallpaper')).ok());
    await wall('Image').click();
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.waitForFunction(() =>
        document.documentElement.style.getPropertyValue('--wall').includes('/api/v1/wallpaper'),
    );
    await p.getByRole('button', { name: 'Remove', exact: true }).click();
    await p.locator('dialog .danger').click();
    await p.getByText('Choose image', { exact: true }).waitFor();
    assert.equal((await p.request.get(url + '/api/v1/wallpaper')).status(), 404);
    await link('Sign-in').click();
    await p.getByText('Enable OpenID Connect').click();
    await p.getByLabel('Issuer URL').waitFor();
    await p.getByLabel('Provider name').fill('Pocket ID');
    await p.getByText('Sign in with Pocket ID').waitFor();
    await screenshot(p, 'provider');
    await p.reload();
    await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--wall') === '#334455');
    await p.getByRole('heading', { name: 'Sign-in', exact: true }).waitFor();
    await link('Appearance').click();
    assert.equal(await headingFont.inputValue(), 'Fraunces');
    assert.match(await fontOf(p, '.admin-heading h1'), /Fraunces Variable/);
    assert(!setupToken);
    const other = join(temp, 'other');
    await mkdir(other);
    await writeFile(join(other, 'Different.txt'), 'second directory');
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await link('Volumes').click();
    await p.locator('.admin-list strong', { hasText: 'Shared storage' }).click();
    const rules = p.getByText('Drive rules', { exact: true });
    await rules.click();
    await p.getByLabel('Share custom tags', { exact: true }).waitFor();
    await checkCheckboxLabels(p);
    await rules.click();
    await p.getByLabel('Directory path').fill(other);
    const replace = p.getByRole('button', { name: 'Replace volume' });
    assert(await replace.isDisabled());
    await p.getByLabel(/I understand/).check();
    await p.getByLabel('Directory path').fill(other + '-changed');
    assert(await replace.isDisabled());
    await p.getByLabel('Directory path').fill(other);
    await p.getByLabel(/I understand/).check();
    await screenshot(p, 'replace-volume');
    await replace.click();
    await p.locator('dialog .danger').click();
    await p.getByText('Add volume', { exact: true }).waitFor();
    await link('Back to files').click();
    await p.locator('.filename', { hasText: 'Different.txt' }).waitFor();
    assert.equal(await hash(path), original);
    await checkAccount(p);
    assert.deepEqual(errors, []);
    console.log('Passed desktop and mobile UI checks');
} finally {
    await browser?.close();
    await stop();
    await rm(temp, { recursive: true, force: true });
}
