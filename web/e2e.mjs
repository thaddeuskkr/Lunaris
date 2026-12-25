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
const temp = await mkdtemp(join(tmpdir(), 'lunaris-e2e-'));
const pw = randomBytes(24).toString('hex');
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const addr = '127.0.0.1:' + socket.address().port;
socket.close();
const url = 'http://' + addr;
const storage = join(temp, 'files');
const executable = resolve('../lunaris');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server, browser, setupToken;
async function start() {
    server = spawn(executable, [], {
        cwd: temp,
        stdio: ['ignore', 'inherit', 'pipe'],
        env: {
            ...process.env,
            LUNARIS_LISTEN: addr,
            LUNARIS_PUBLIC_URL: url,
            LUNARIS_DATA_DIR: join(temp, 'data'),
            LUNARIS_STORAGE_BASE: temp,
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
    assert(Math.abs(rect.x - x) < 1 && gap > 3 && gap < 8, JSON.stringify({ name, box, rect }));
    assert(
        rect.x >= 0 &&
            rect.y >= 0 &&
            rect.x + rect.width <= p.viewportSize().width &&
            rect.y + rect.height <= p.viewportSize().height,
    );
    await trigger.click({ position: { x: Math.floor(box.width - 6), y: Math.floor(box.height - 6) } });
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
async function checkCheckboxLabels(p) {
    const offsets = await p.locator('label > input[type=checkbox]').evaluateAll((boxes) =>
        boxes.map((box) => {
            const label = box.parentElement;
            const firstLine =
                label.getBoundingClientRect().top + parseFloat(getComputedStyle(label).lineHeight) / 2;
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
    await label('Select Readme.txt').waitFor();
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
    await p.locator('aside').getByRole('button', { name: 'Back to files' }).click();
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
    await search.fill('sample-');
    await filename('sample-image.png').waitFor();
    await p.locator('.labels button').first().click();
    await filename('sample-text.txt').waitFor();
    await p.locator('.labels button').first().click();
    await filename('sample-image.png').waitFor();
    await p.getByLabel('Select sample-image.png').check();
    await p.waitForTimeout(250);
    await listing.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const before = await scroll();
    assert(before > 0);
    await filename('sample-image.png').click();
    await p.getByLabel('Zoom in').click();
    const overflow = () => p.locator('.preview').evaluate((el) => el.scrollWidth > el.clientWidth);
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
    assert.equal(await scroll(), before);
    assert(await p.getByLabel('Select sample-image.png').isChecked());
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

async function openAdministration(p) {
    await p.locator('.person').click();
    const menu = p.getByRole('navigation', { name: 'Account menu' });
    await menu.getByRole('link', { name: 'Administration', exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
    await p.waitForURL(url + '/admin/users');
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
    await link('Groups').click();
    await button('Add group').click();
    await p.getByLabel('Name', { exact: true }).fill('Temporary');
    p.once('dialog', (d) => d.dismiss());
    await link('Users').click();
    assert.equal(await p.getByLabel('Name', { exact: true }).inputValue(), 'Temporary');
    await button('Save').click();
    await button('Add group').waitFor();
    await link('Users').click();
    await button('Add user').click();
    await p.getByLabel('Name', { exact: true }).fill('temporary-user');
    await p.getByLabel('Password', { exact: true }).fill(pw);
    await p.getByLabel('Temporary', { exact: true }).check();
    await button('Save').click();
    await open('temporary-user');
    await confirm('Revoke sessions');
    await p.getByText('Sessions revoked.').waitFor();
    await link('Groups').click();
    await open('Temporary');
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
    await button('Save').click();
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
    await writeFile(join(target, 'B.txt'), 'Existing');
    const open = (name) => p.locator('.filename', { hasText: name }).click();
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 320, height: 640 });
    await open('Videos');
    await open('Batch');
    for (const name of names) await p.getByLabel('Select ' + name, { exact: true }).check();
    await p.keyboard.press('Control+c');
    await p.locator('.toast svg[data-status="info"]').waitFor();
    await p.getByLabel('Dismiss notification').press('Enter');
    await p.locator('.toast').waitFor({ state: 'detached' });
    await open('Output');
    await p.getByLabel('Paste', { exact: true }).click();
    const result = p.locator('.batch-result');
    await result.getByText(/1 of 3 completed/).waitFor();
    assert.equal(await readFile(join(target, 'B.txt'), 'utf8'), 'Existing');
    await result.locator('summary').click();
    await result.getByText('Not attempted · Videos/Batch/C.txt').waitFor();
    await rm(join(target, 'B.txt'));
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
        await p.getByRole('menuitem', { name: command, exact: true }).click();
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
    await action('Documents', 'Copy link');
    const folder = await p.evaluate(() => window.copied);
    assert.match(folder, /\/item\/[a-f0-9]+$/);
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
    await action('Readme.txt', 'Share');
    const dialog = p.getByRole('dialog');
    await dialog.getByText('Require a password').click();
    await dialog.getByLabel('Link password').fill('private test password');
    await screenshot(p, 'create-link');
    await dialog.getByText('Create public link').click();
    const address = dialog.getByLabel('Link address');
    await address.waitFor();
    const publicUrl = await address.inputValue();
    await dialog.getByText(/Settings → Sharing/).waitFor();
    await dialog.getByText('Done').click();
    const visitor = await browser.newPage({ viewport: { width: 375, height: 740 } });
    visitor.setDefaultTimeout(10000);
    try {
        await visitor.goto(publicUrl);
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
        await p.getByRole('button', { name: 'Revoke link' }).click();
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
    const dialog = p.getByRole('dialog');
    const folder = join(storage, 'Documents', 'Reports');
    await mkdir(folder);
    await writeFile(join(folder, 'Meeting notes.txt'), 'Agenda for Monday');
    await p.getByLabel('Actions for Documents', { exact: true }).click();
    await p.getByRole('menuitem', { name: 'Share', exact: true }).click();
    const permission = (name) => dialog.getByRole('checkbox', { name, exact: true });
    assert(await permission('Read').isChecked());
    assert(await permission('Get').isChecked());
    assert(!(await permission('Write').isChecked()));
    assert(!(await permission('Delete').isChecked()));
    await screenshot(p, 'guest-permissions');
    await dialog.getByText('Create public link').click();
    const address = dialog.getByLabel('Link address');
    await address.waitFor();
    const href = await address.inputValue();
    await dialog.getByText('Done').click();
    await openSharing(p);
    const visitor = await browser.newPage({ viewport: { width: 1080, height: 700 }, colorScheme: 'light' });
    visitor.setDefaultTimeout(10000);
    const change = async (names) => {
        await p.getByRole('button', { name: 'Edit permissions' }).click();
        for (const right of ['Read', 'Get', 'Write', 'Delete'])
            await permission(right).setChecked(names.includes(right));
        await dialog.getByText('Save permissions').click();
        await dialog.waitFor({ state: 'hidden' });
        await visitor.goto(href);
        await visitor.reload();
    };
    try {
        await visitor.goto(href);
        await visitor.getByRole('link', { name: 'Reports', exact: true }).waitFor();
        await screenshot(visitor, 'guest-list');
        await visitor.getByRole('link', { name: 'Reports', exact: true }).click();
        await visitor.getByRole('link', { name: 'Meeting notes.txt', exact: true }).click();
        await visitor.locator('pre', { hasText: 'Agenda for Monday' }).waitFor();
        await visitor.reload();
        await visitor.locator('pre', { hasText: 'Agenda for Monday' }).waitFor();
        await visitor.getByLabel('Up a folder').click();
        await visitor.getByRole('link', { name: 'Meeting notes.txt', exact: true }).waitFor();
        await visitor.setViewportSize({ width: 375, height: 740 });
        await change(['Read']);
        await visitor.getByText('Readme.txt', { exact: true }).click();
        await visitor.locator('pre', { hasText: 'Example' }).waitFor();
        assert.equal(await visitor.getByRole('link', { name: 'Download' }).count(), 0);
        await screenshot(visitor, 'guest-preview');
        await change(['Get']);
        await visitor.getByRole('link', { name: 'Download ZIP' }).waitFor();
        assert.equal(await visitor.locator('.guest-files').count(), 0);
        await change(['Write']);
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
        await change(['Read', 'Write', 'Delete']);
        await visitor.getByText('Submitted.txt', { exact: true }).waitFor();
        await screenshot(visitor, 'guest-mobile');
        await visitor.getByLabel('Delete Submitted.txt').click();
        await visitor.getByRole('dialog').getByRole('button', { name: 'Delete file' }).click();
        await visitor.getByText('File deleted').waitFor();
        await visitor.getByText('Submitted.txt', { exact: true }).waitFor({ state: 'hidden' });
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
            (route) => route.fulfill({ json: { used, total: 100, limit: 100, reserved: 0 } }),
            { times: 1 },
        );
        await refresh();
        await p
            .locator('aside .storage')
            .getByText(used + ' B of 100 B used', { exact: true })
            .waitFor();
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
    await p.waitForFunction(() => document.querySelector('aside .storage progress')?.value === 0);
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
    await tip.getByText('Storage', { exact: true }).waitFor();
    await p.keyboard.press('Escape');
}

async function checkStorageRing(p, percent) {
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
    if (percent === 0) await checkCollapsedSidebar(p);
    const storage = p.locator('aside .storage');
    await storage.hover();
    const tip = p.getByRole('tooltip');
    await tip.waitFor();
    const usage = await storage.locator('progress').getAttribute('aria-valuetext');
    assert((await tip.innerText()).includes(usage));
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
    await p.getByRole('heading', { name: 'Upload history' }).waitFor();
    const back = p.getByRole('link', { name: 'Back to files' });
    assert(await back.isVisible());
    assert.equal(await back.getAttribute('href'), '/');
    assert.equal(await p.getByRole('heading', { name: 'Transfers', exact: true }).count(), 1);
}
async function backToFiles(p) {
    await p.getByRole('link', { name: 'Back to files' }).click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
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
    await add(['match-1', 'match-2', 'other-1', 'other-2', 'other-3']);
    await openTransfers(p);
    await p
        .getByText(/Uploading ·/)
        .nth(1)
        .waitFor();
    await p
        .getByText(/Queued ·/)
        .nth(2)
        .waitFor();
    await screenshot(p, 'bulk-active');
    await button('Pause all').click();
    await p
        .getByText(/Paused ·/)
        .nth(4)
        .waitFor();
    assert.equal((await uploads()).length, 2);
    release();
    await search.fill('match-');
    await button('Resume all').click();
    const blockedRows = p.locator('.transfer-row').getByText('Upload blocked', { exact: true });
    await blockedRows.nth(1).waitFor();
    const before = attempts;
    await button('Retry all').click();
    await blockedRows.nth(1).waitFor();
    assert.equal(attempts, before + 2);
    await search.fill('');
    await p
        .getByText(/Paused ·/)
        .nth(2)
        .waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    await screenshot(p, 'bulk-mobile');
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await search.fill('match-');
    await button('Cancel all').click();
    await button('Keep transfers').click();
    assert.equal((await uploads()).length, 2);
    await p.route(
        '**/uploads/*?cancel',
        (route) => route.fulfill({ status: 403, json: { error: 'Try again' } }),
        { times: 1 },
    );
    await button('Cancel all').click();
    await button('Cancel transfers').click();
    await p
        .getByRole('dialog')
        .getByText(/Could not cancel 1 of 2/)
        .waitFor();
    assert.equal((await uploads()).length, 1);
    await button('Cancel transfers').click();
    await p.getByText('No matching transfers').waitFor();
    await search.fill('');
    await p
        .getByText(/Paused ·/)
        .nth(2)
        .waitFor();
    await button('Cancel all').click();
    await button('Cancel transfers').click();
    await p.locator('.transfer-row').filter({ hasText: 'bulk-' }).first().waitFor({ state: 'hidden' });
    assert.equal((await uploads()).length, 0);
    await p.setViewportSize(desktop);
    await backToFiles(p);
    await add(['saved-1', 'saved-2']);
    await openTransfers(p);
    await blockedRows.nth(1).waitFor();
    await p.unroute(chunks, intercept);
    await p.reload();
    await button('Cancel waiting uploads').click();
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
    release();
    await expectPrefix('Upload failed · ');
    await p.locator('header .failed').waitFor();
    const alert = p.locator('.toast').getByRole('alert');
    await alert.waitFor();
    await p.locator('.toast svg[data-status="error"]').waitFor();
    assert.match(await alert.innerText(), /Upload failed for batch-4\.bin\s+Storage limit exceeded/);
    await screenshot(p, 'upload-error');
    await p.getByRole('button', { name: 'Dismiss notification' }).click();
    await p.locator('.toast').waitFor({ state: 'detached' });
    await openTransfers(p);
    await p.locator('.transfer-row').getByText('Storage limit exceeded', { exact: true }).waitFor();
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
async function checkSaveBar(p) {
    const bar = p.locator('.save-bar');
    const heading = p.getByLabel('Heading font', { exact: true });
    const button = (name) => p.getByRole('button', { name, exact: true });
    const count = async (n) => {
        if (!n) return bar.waitFor({ state: 'detached' });
        await bar.getByText(n + ' unsaved change' + (n === 1 ? '' : 's'), { exact: true }).waitFor();
    };
    await count(0);
    await p.getByRole('slider', { name: 'Blur' }).press('Tab');
    assert(await button('Upload image').evaluate((e) => e === document.activeElement));
    await button('Server').click();
    await p.getByLabel('Session lifetime in hours').fill('9999');
    await button('Appearance').click();
    assert.equal(await button('Server').getAttribute('data-modified'), '1');
    assert.equal(await bar.locator('small').innerText(), 'Server');
    await button('Save').click();
    await p.locator('#hours-error').waitFor();
    assert(await p.getByLabel('Session lifetime in hours').evaluate((e) => e === document.activeElement));
    await button('Discard').click();
    await count(0);
    await button('Appearance').click();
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
    await heading.fill('Inter');
    await count(1);
    await heading.fill('Fraunces');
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
    await button('Server').click();
    await p.getByLabel('Default storage limit').selectOption('custom');
    await count(2);
    await p.getByLabel('Storage amount').fill('3');
    await p.getByLabel('Storage unit').selectOption({ label: 'TB' });
    await count(2);
    await button('Branding').click();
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
    await button('Server').click();
    assert.equal(await p.getByLabel('Default storage limit').inputValue(), 'unlimited');
    await button('Appearance').click();
    assert.equal(await heading.inputValue(), 'Fraunces');
    await p.setViewportSize({ width: 1350, height: 840 });
    await chooseTheme(p, 'light');
    await p.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await heading.fill('Georgia');
    await screenshot(p, 'save-light');
    await p.route(
        '**/api/v1/admin/settings',
        (r) =>
            r.fulfill({ status: 409, json: { error: 'Settings changed. Reopen settings and try again.' } }),
        { times: 1 },
    );
    await button('Save').click();
    await p.getByText('Settings changed. Reopen settings and try again.').waitFor();
    assert.equal(await heading.inputValue(), 'Georgia');
    await count(1);
    await button('Discard').click();
    await count(0);
}

async function checkBranding(p) {
    const tab = (name) => p.getByRole('button', { name, exact: true });
    const icon = p.locator('link[rel="icon"]');
    const save = async () => {
        await tab('Save').click();
        await p.getByText('Settings saved').waitFor();
    };
    await tab('Branding').click();
    await p.getByLabel('Application name').fill('Northstar');
    await p.getByLabel('Browser tab title').fill('Northstar Files');
    await p.getByLabel('Sign-in heading').fill('Welcome to Northstar');
    await p.getByLabel('Sign-in subtitle').fill('Sign in to your workspace.');
    const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#375bc2" rx="28"/><path fill="white" d="M50 10 Q54 46 90 50 Q54 54 50 90 Q46 54 10 50 Q46 46 50 10"/></svg>',
    );
    await p
        .getByLabel('Application icon', { exact: true })
        .setInputFiles({ name: 'star.svg', mimeType: 'image/svg+xml', buffer: svg });
    await p.getByText('Icon updated', { exact: true }).waitFor();
    await p.waitForFunction(() => document.querySelector('link[rel=icon]').href.includes('/api/v1/icon?'));
    const fallback = await icon.getAttribute('href');
    await p.getByLabel('Favicon', { exact: true }).setInputFiles({
        name: 'star.png',
        mimeType: 'image/png',
        buffer: Buffer.from(await (await p.request.get(url + fallback)).body()),
    });
    await p.getByText('Favicon updated', { exact: true }).waitFor();
    await p.getByText('4 unsaved changes').waitFor();
    await save();
    await p.waitForFunction(() => document.title === 'Settings · Administration · Northstar Files');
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
    await p.waitForFunction(() => document.title === 'Settings · Administration · Northstar');
    const files = await browser.newPage({ storageState: await p.context().storageState() });
    await files.goto(url);
    await files.waitForFunction(() => document.title === 'Shared storage · Shared storage/ · Northstar');
    assert.match(await fontOf(files, '.heading h1'), /Inter Variable/);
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

    await tab('Sign-in').click();
    await p.getByText('Enable OpenID Connect').click();
    await p.getByLabel('Provider name').fill('Pocket ID');
    const preview = p.locator('.provider-preview');
    await preview.locator('svg').waitFor();
    await p
        .getByLabel('Provider icon', { exact: true })
        .setInputFiles({ name: 'star.svg', mimeType: 'image/svg+xml', buffer: svg });
    await preview.locator('img').waitFor();
    const custom = await preview.locator('img').getAttribute('src');
    assert.match(custom, /^\/api\/v1\/provider-icon\?v=/);
    await tab('Pocket ID').click();
    await p.locator('dialog .danger').click();
    await p.waitForFunction(
        (src) => document.querySelector('.provider-preview img')?.getAttribute('src') !== src,
        custom,
    );
    const preset = await preview.locator('img').getAttribute('src');
    await p.locator('.admin-page').evaluate((el) => (el.scrollTop = 0));
    await screenshot(p, 'provider-icon');
    await p.setViewportSize({ width: 320, height: 680 });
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
    assert.match(await fontOf(guest, 'h1'), /Inter Variable/);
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
    await tab('Reset provider icon').click();
    await p.locator('dialog .danger').click();
    await preview.locator('svg').waitFor();
    assert.equal((await p.request.get(url + preset)).status(), 404);
    await p.getByText('Enable OpenID Connect').click();
    await tab('Branding').click();
    await tab('Reset favicon').click();
    await p.locator('dialog .danger').click();
    await p.getByText('Favicon updated', { exact: true }).waitFor();
    await tab('Reset application icon').click();
    await p.locator('dialog .danger').click();
    await p.getByText('Icon updated', { exact: true }).waitFor();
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
                const callback = new URL(url + '/api/v1/oidc/callback');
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
        await p.goto(url + '/api/v1/oidc');
        const person = p.getByRole('button', { name: 'Account · Alex Taylor' });
        await person.waitFor();
        const locations = p.getByRole('navigation', { name: 'Locations' });
        await locations.getByRole('button', { name: 'Private files', exact: true }).waitFor();
        assert.equal(await locations.getByRole('button').count(), 1);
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
        assert.match(await fontOf(p, '.admin-heading h1'), /Inter Variable/);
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
                JSON.stringify({ parallel: 4, chunks: 6, policy: 'replace', ttl: 86400 }),
            ),
        );
        await backToFiles(p);
        await openTransfers(p);
        assert.equal(await p.getByRole('dialog').locator('select').count(), 0);
        await p.getByRole('link', { name: 'Transfer settings' }).click();
        await p.waitForURL(url + '/settings/transfers');
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'rename');
        assert.equal(await p.getByRole('combobox').count(), 4);
        await p.getByLabel('Files in parallel').selectOption('3');
        await bar.getByText('1 unsaved change').waitFor();
        await p.getByLabel('Files in parallel').selectOption('2');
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
        assert.equal(await p.getByLabel('Name conflicts').inputValue(), 'rename');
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
        assert.equal(await p.getByLabel('Files in parallel').inputValue(), '4');
        await screenshot(p, 'personal-transfers');
        const me = async (page) => await (await page.request.get(url + '/api/v1/me')).json();
        assert.equal((await me(admin)).preferences.transfers.parallel, 2);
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
        await p.getByLabel('Undo upload').click();
        await p.getByText(/Permanently delete Private files\/example.txt/).waitFor();
        await p.locator('.confirmation .danger').click();
        await p.getByRole('dialog').waitFor({ state: 'hidden' });
        await p.getByRole('button', { name: 'Undo upload', exact: true }).waitFor({ state: 'hidden' });
        await backToFiles(p);
        await p.setViewportSize({ width: 375, height: 812 });
        await p.getByLabel('Toggle sidebar').click();
        await person.click();
        await screenshot(p, 'account-menu-mobile');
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
        assert.equal(await p.locator('.admin-tabs a').count(), 4);
        await p.locator('.admin-tabs').getByRole('link', { name: 'Sharing' }).click();
        await p.waitForURL(url + '/settings/sharing');
        await p.reload();
        await p.getByText('No public links.').waitFor();
        assert.match(await p.title(), /^Sharing · Settings · /);
        assert(await p.locator('.admin-tabs').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await screenshot(p, 'sharing-mobile');
        await p.goBack();
        await p.getByText('This session').waitFor();
        await p.locator('.admin-tabs').getByRole('link', { name: 'Transfers' }).click();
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
    await p.setViewportSize({ width: 375, height: 812 });
    await screenshot(p, 'setup-mobile');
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
    await p.getByText('Continue', { exact: true }).click();
    await p.getByText('Finish setup').click();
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
    await p.locator('aside .storage').getByText('Storage', { exact: true }).waitFor();
    assert(await meter().evaluate((el) => el.value === 0 && el.max > 0));
    await checkStorageRing(p, 0);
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
    await p.getByLabel('Search files').fill('Notes');
    await p
        .getByRole('navigation', { name: 'Folder path' })
        .getByRole('button', { name: 'Private files' })
        .click();
    await shared.click();
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    await p.mouse.move(0, 0);
    await screenshot(p, 'desktop');
    const navBox = await p.locator('aside').boundingBox();
    assert(navBox.width <= p.viewportSize().width * 0.16);
    assert((await p.locator('aside .nav .selected').boundingBox()).height <= 34);
    await checkPanelMotion(p);
    await checkPanelResize(p);
    const fileRow = p.locator('.entry').first();
    const rowHeight = (await fileRow.boundingBox()).height;
    assert(rowHeight >= 47 && rowHeight <= 50);
    await checkListHeight(p);
    assert.equal(await fileRow.locator('.filename').evaluate((el) => getComputedStyle(el).fontSize), '14px');
    assert((await p.locator('header').boundingBox()).height <= 62);
    const row = p.getByLabel('Select Documents', { exact: true });
    await settleMotion(p.locator('.listing'));
    const initialY = (await row.boundingBox()).y;
    await p.getByLabel('Select Design', { exact: true }).check();
    assert.equal((await row.boundingBox()).y, initialY);
    await p.getByLabel('Select Documents', { exact: true }).check();
    await p.locator('.selection').getByText('2 selected').waitFor();
    await screenshot(p, 'selection');
    await p.getByLabel('Clear selection').click();
    assert.equal(await p.locator('.entry.chosen').count(), 0);
    assert.equal(await p.getByLabel('List view').getAttribute('aria-pressed'), 'true');
    await chooseTheme(p, 'dark');
    await p.mouse.move(0, 0);
    await screenshot(p, 'dark-list');
    await checkFolderTree(p);
    await checkLinks(p);
    await checkGuestAccess(p);
    await p.getByLabel('Select Documents', { exact: true }).waitFor();
    for (const name of ['Sort', 'New', 'Upload']) await checkDropdown(p, name);
    const entry = p.locator('.entry').first();
    const bounds = await entry.boundingBox();
    await entry.click({ button: 'right', position: { x: 100, y: 20 } });
    const context = p.getByRole('menu');
    await context.getByText('Rename').waitFor();
    const pos = await context.evaluate((el) => ({ x: el.offsetLeft, y: el.offsetTop }));
    assert(Math.abs(pos.x - bounds.x - 100) <= 1 && Math.abs(pos.y - bounds.y - 20) <= 1);
    await p.locator('.heading h1').click();
    await context.waitFor({ state: 'hidden' });
    await p.getByLabel('Clear selection').click();
    await chooseTheme(p, 'system');
    await p.locator('.filename', { hasText: 'Notes.txt' }).click();
    await p.getByText('Lunaris preview').waitFor();
    await p.keyboard.press('Escape');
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
    await openTransfers(p);
    await p.reload();
    await p.getByText('Resume', { exact: true }).waitFor();
    await p.getByLabel('Download partial file').waitFor();
    await p.getByLabel('Search transfers').fill('missing');
    await p.getByText('No matching transfers').waitFor();
    await p.getByLabel('Search transfers').fill('shared storage');
    await p.getByLabel('Download partial file').waitFor();
    await p.getByLabel('Clear search').click();
    const pending = await (await p.request.get(url + '/api/v1/uploads')).json();
    await p.getByLabel('Cancel upload').click();
    await p.getByText('Keep transfer').click();
    await p.locator('[aria-label="Cancel upload"]:focus').waitFor();
    if (length <= 32) {
        await p.locator('.pick input').setInputFiles({
            name: 'wrong.bin',
            mimeType: 'application/octet-stream',
            buffer: Buffer.alloc(length * 1048576),
        });
        await p.getByText('Choose original file').waitFor();
        assert.equal(await p.locator('.transfer-row progress').evaluate((el) => el.value), 2097152);
        assert.equal(await p.getByLabel('Retry').count(), 0);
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
    await p.getByLabel('Undo upload').waitFor({ timeout: 180000 });
    assert(!put.includes(0), 'resent verified chunk');
    assert.equal(put.length, Math.ceil(length / 2), 'one retransmission expected');
    const path = join(storage, 'Inbox', 'test.bin');
    assert.equal(await hash(path), original);
    // A stale history row must not turn discard into undo after another client finishes.
    await backToFiles(p);
    await p.route('**/api/v1/uploads', (route) => route.fulfill({ json: pending }), { times: 1 });
    await openTransfers(p);
    await p.getByLabel('Cancel upload').click();
    const cancelled = p.waitForResponse(
        (r) => r.request().method() === 'DELETE' && r.url().endsWith('?cancel'),
    );
    await p.locator('.confirmation .danger').click();
    assert.equal((await cancelled).status(), 409);
    await p.getByLabel('Undo upload').waitFor();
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
    await link('Settings').click();
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await screenshot(p, 'admin-rail');
    await p.locator('aside').getByRole('link', { name: 'Back to files' }).click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
    await p.goBack();
    await p.waitForURL(url + '/admin/settings');
    await p.reload();
    await p.getByLabel('Expand sidebar').click();
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await p.mouse.move(0, 0);
    await screenshot(p, 'settings');
    await checkSaveBar(p);
    const headingFont = p.getByLabel('Heading font', { exact: true });
    assert.equal(await headingFont.inputValue(), 'Fraunces');
    await headingFont.fill('Inter');
    assert.match(await fontOf(p, '.appearance-preview strong'), /Inter Variable/);
    assert.match(await fontOf(p, '.appearance-preview small'), /DM Sans Variable/);
    const checkPreviewSpacing = async () => {
        const gap = await p.locator('.appearance-preview').evaluate((preview) => {
            const title = preview.querySelector('strong').getBoundingClientRect();
            const count = preview.querySelector('small').getBoundingClientRect();
            return count.top - title.bottom;
        });
        assert(gap >= 0, 'Heading preview gap: ' + gap);
    };
    await checkPreviewSpacing();
    assert.match(await fontOf(p, '.admin-heading h1'), /Fraunces Variable/);
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Settings saved').locator('svg').waitFor();
    await p.waitForFunction(() =>
        getComputedStyle(document.querySelector('.admin-heading h1')).fontFamily.includes('Inter Variable'),
    );
    await screenshot(p, 'heading-font');
    await p.getByRole('button', { name: 'Server', exact: true }).click();
    await checkCheckboxLabels(p);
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
    await saveEntity();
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
    await p.locator('.admin-list').getByText('admin', { exact: true }).click();
    await p.getByLabel('Storage limit').selectOption('inherit');
    await saveEntity();
    await p.locator('.admin-list').getByText(/10 GB/).waitFor();
    await link('Settings').click();
    await p.getByRole('button', { name: 'Server', exact: true }).click();
    await checkBranding(p);
    await link('Back to files').click();
    await p.waitForURL(/\/(drive|item)\/[^/]+$/);
    await p.getByLabel('List view').click();
    await chooseTheme(p, 'light');
    await p.setViewportSize({ width: 390, height: 844 });
    await screenshot(p, 'phone');
    await checkListHeight(p);
    assert(await transferLink(p).isVisible());
    assert(await transferLink(p).locator('span').isHidden());
    await openTransfers(p);
    assert(await p.locator('header').getByRole('link', { name: 'Back to files' }).isVisible());
    assert(await p.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await backToFiles(p);
    assert((await p.getByLabel('Upload', { exact: true }).boundingBox()).height >= 36);
    assert.equal(await p.locator('.finder input').evaluate((el) => getComputedStyle(el).fontSize), '16px');
    await p.getByLabel('Select Music', { exact: true }).check();
    await checkDropdown(p, 'Actions', true);
    await p.getByLabel('Clear selection').click();
    for (const name of ['Sort', 'New', 'Upload']) await checkDropdown(p, name);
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
    await p.getByText(/Completed ·/).waitFor({ timeout: 60000 });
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
    await p.getByLabel('Search transfers').fill('test.bin');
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
    await link('Back to files').click();
    await p.locator('.filename', { hasText: 'test.bin' }).waitFor();
    await p.getByLabel('Toggle sidebar').click();
    await openAdministration(p);
    await link('Back to files').click();
    await p.locator('.filename', { hasText: 'test.bin' }).waitFor();
    await p.getByLabel('Toggle sidebar').click();
    await openAdministration(p);
    await link('Volumes').click();
    await p.locator('.admin-list strong', { hasText: 'Shared storage' }).click();
    await p.getByText('Volume permissions').waitFor();
    await link('Settings').click();
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    assert.equal(await headingFont.inputValue(), 'Inter');
    await checkPreviewSpacing();
    await screenshot(p, 'settings-mobile');
    const opacity = p.getByRole('slider', { name: 'Opacity' });
    const before = Number(await opacity.inputValue());
    await opacity.press('ArrowRight');
    assert.equal(Number(await opacity.inputValue()), before + 1);
    await opacity.press('ArrowLeft');
    assert.equal(Number(await opacity.inputValue()), before);
    assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.getByLabel('Background colour or gradient').fill('#334455');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Settings saved').waitFor();
    await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--wall') === '#334455');
    await p.setViewportSize({ width: 1350, height: 840 });
    await p.locator('.admin-page').evaluate((el) => (el.scrollTop = 0));
    await screenshot(p, 'settings-custom');
    const png = await p.screenshot();
    await p
        .locator('.admin-page input[type=file]')
        .setInputFiles({ name: 'sky.png', mimeType: 'image/png', buffer: png });
    await p.getByText('Wallpaper updated').waitFor();
    assert.equal(await p.locator('.save-bar').count(), 0);
    assert((await p.request.get(url + '/api/v1/wallpaper')).ok());
    await p.getByRole('button', { name: 'Remove', exact: true }).click();
    await p.locator('dialog .danger').click();
    await p.getByText('Upload image', { exact: true }).waitFor();
    assert.equal((await p.request.get(url + '/api/v1/wallpaper')).status(), 404);
    await p.getByRole('button', { name: 'Sign-in', exact: true }).click();
    await p.getByText('Enable OpenID Connect').click();
    await p.getByLabel('Issuer URL').waitFor();
    await p.getByLabel('Provider name').fill('Pocket ID');
    await p.getByText('Sign in with Pocket ID').waitFor();
    await screenshot(p, 'provider');
    await p.reload();
    await p.waitForFunction(() => document.documentElement.style.getPropertyValue('--wall') === '#334455');
    assert.equal(await headingFont.inputValue(), 'Inter');
    assert.match(await fontOf(p, '.admin-heading h1'), /Inter Variable/);
    assert(!setupToken);
    const other = join(temp, 'other');
    await mkdir(other);
    await writeFile(join(other, 'Different.txt'), 'second directory');
    await p.getByLabel('Heading font', { exact: true }).waitFor();
    await link('Volumes').click();
    await p.locator('.admin-list strong', { hasText: 'Shared storage' }).click();
    await checkCheckboxLabels(p);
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
