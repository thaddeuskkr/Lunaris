// From web/, run node search.test.mjs against a freshly built ../lunaris.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { exercise } from './testserver.mjs';

await exercise('search', async ({ p: page, storage: a, other: b, api, shot, url, volumes }) => {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const label = (name) => page.getByLabel(name, { exact: true });
    const panel = () => page.getByRole('dialog', { name: 'Search options' });
    async function capture(name) {
        await shot(page, name);
        if (await panel().isVisible()) {
            const rect = await panel().boundingBox();
            assert(
                rect.x >= 0 &&
                    rect.y >= 0 &&
                    rect.x + rect.width <= page.viewportSize().width &&
                    rect.y + rect.height <= page.viewportSize().height + 1,
                JSON.stringify(rect),
            );
            assert(
                await panel().evaluate((el) => el.scrollWidth <= el.clientWidth),
                'Search panel overflows',
            );
        }
    }
    async function drop(contents) {
        const transfer = await page.evaluateHandle((contents) => {
            const data = new DataTransfer();
            data.items.add(new File([contents], 'sample.txt', { lastModified: 1 }));
            return data;
        }, contents);
        const finder = page.locator('.finder');
        await finder.dispatchEvent('dragover', { dataTransfer: transfer });
        await finder.dispatchEvent('drop', { dataTransfer: transfer });
        await transfer.dispose();
    }
    for (const path of [join(a, 'Photos'), join(a, 'Archive')]) await mkdir(path);
    await writeFile(join(a, 'Photos', 'example.txt'), 'abc');
    await writeFile(join(a, 'Archive', 'another.txt'), 'abc');
    await writeFile(join(a, 'example.txt'), 'defg');
    await writeFile(join(b, 'copy.bin'), 'abc');
    const large = randomBytes(2097153);
    await writeFile(join(b, 'test.bin'), large);
    for (const { ID, Name, Personal } of volumes) {
        if (Personal) continue;
        await api('index', { volume: ID });
        for (let n = 0; n < 100; n++) {
            const s = await api('index?volume=' + ID);
            if (s.scanned && s.files === s.hashed && s.files === (Name === 'Projects' ? 3 : 2)) break;
            assert(n < 99, 'Incomplete test index');
            await delay(100);
        }
    }
    await page.goto(url);
    await button('Projects').click();
    const search = label('Search files');
    await search.fill('example');
    await button('Photos/example.txt').waitFor();
    await button('Search options').press('Enter');
    await capture('filters');
    const duplicates = label('Duplicate files only');
    const focused = async (field) => {
        // Wait for keyboard scrolling to bring the focus target clear of
        // the sticky footer before checking its hit area.
        await page.waitForFunction(
            (el) => {
                const r = el.getBoundingClientRect();
                return (
                    document.activeElement === el &&
                    document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el
                );
            },
            await field.elementHandle(),
        );
    };
    // WebKit on macOS uses Option+Tab to include non-text controls.
    const tab =
        page.context().browser().browserType().name() === 'webkit' && process.platform === 'darwin'
            ? 'Alt+Tab'
            : 'Tab';
    const photos = panel().locator('summary').filter({ hasText: 'Markings and metadata' });
    assert(!(await label('Tags').isVisible()));
    await photos.click();
    await label('Tags').press(tab);
    await focused(duplicates);
    await button('Clear filters').press('Shift+' + tab);
    await focused(duplicates);
    const show = panel().getByRole('combobox', { name: 'Show', exact: true });
    await show.selectOption('folder');
    const disabled = await panel()
        .locator('label:has(:disabled)')
        .evaluateAll((labels) =>
            labels.map((label) => {
                const field = label.querySelector(':disabled');
                return Number(getComputedStyle(label).opacity) * Number(getComputedStyle(field).opacity);
            }),
        );
    assert(disabled.length > 1 && disabled.every((opacity) => opacity === disabled[0] && opacity < 1));
    await show.selectOption('');
    for (const key of ['Path includes', 'Path excludes']) {
        assert.equal(await label(key).inputValue(), '');
        assert.match(await label(key).getAttribute('placeholder'), /^e\.g\. /);
    }
    await label('Path includes').fill('photos');
    await label('Extensions').fill('.TXT');
    await label('Min. size').fill('3');
    await label('Max. size').fill('2');
    await panel().getByRole('combobox', { name: /Unit/ }).selectOption('B');
    await button('Apply filters').click();
    await panel().getByRole('alert').waitFor();
    await focused(label('Min. size'));
    assert.equal(await label('Min. size').getAttribute('aria-invalid'), 'true');
    await label('Max. size').fill('3');
    await button('Apply filters').click();
    await button('Photos/example.txt').waitFor();
    await page.getByText('1 item', { exact: true }).first().waitFor();
    await button('Actions for Photos/example.txt').click();
    await page.getByRole('menuitem', { name: 'Show in folder' }).click();
    await page.locator('.entry.chosen .filename:focus').waitFor();
    await page.goBack();
    await button('Clear filters').waitFor();
    assert.equal(await search.inputValue(), 'example');
    await search.press('Escape');
    await button('Search options').click();
    await label('Duplicate files only').check();
    await button('Apply filters').click();
    await button('Photos/example.txt').waitFor();
    await button('Archive/another.txt').waitFor();
    assert.equal(await page.locator('.result-parent b').count(), 2);
    await capture('duplicates');
    await button('Clear filters').click();
    await button('Search options').click();
    await button('Index').click();
    await panel()
        .getByText(/files fingerprinted/)
        .waitFor();
    await capture('index');
    await page.getByLabel('Check integrity weekly').click();
    await panel().locator('input:checked').waitFor();
    await panel().getByText('1 unsaved change').waitFor();
    await button('Discard').click();
    assert.equal(await page.getByLabel('Check integrity weekly').isChecked(), false);
    await page.getByLabel('Check integrity weekly').click();
    await button('Save').click();
    await panel().getByText('Settings saved').waitFor();
    await page.keyboard.press('Escape');
    await panel().waitFor({ state: 'hidden' });
    await drop('abc');
    await panel().getByText('3 matches').waitFor();
    await capture('match');
    await drop('xyz');
    await panel().getByText('No matches in the files checked').waitFor();
    await drop('abc');
    await panel().getByText('3 matches').waitFor();
    await button('Show in folder · Second/copy.bin').click();
    await page.locator('.entry.chosen .filename:focus').waitFor();
    assert.equal(await page.locator('.entry.chosen .filename').getAttribute('aria-label'), 'copy.bin');
    await page.setViewportSize({ width: 390, height: 768 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await button('Grid view').click();
    await button('Search options').click();
    await capture('mobile');
    await button('Match file').click();
    await panel()
        .locator('input[type=file]')
        .setInputFiles({ name: 'large.bin', mimeType: 'application/octet-stream', buffer: large });
    await panel().getByText('1 match', { exact: true }).waitFor();
    await capture('mobile-match');
    await button('Close search options').click();
    await page.setViewportSize({ width: 320, height: 610 });
    await button('Search options').click();
    await capture('small');
    await panel().locator('.search-location').waitFor();
    for (const [width, height] of [
        [320, 568],
        [568, 320],
    ]) {
        await page.setViewportSize({ width, height });
        await label('Min. size').fill('50');
        await label('Max. size').fill('5');
        await button('Apply filters').click();
        await panel().getByRole('alert').waitFor();
        await capture('error-' + width);
        await focused(label('Min. size'));
        const field = await label('Max. size').boundingBox();
        const error = await panel().getByRole('alert').boundingBox();
        assert(field.y >= 0 && field.y + field.height <= height && error.y + error.height <= height);
        await label('Min. size').clear();
        await label('Max. size').clear();
    }
    await page.setViewportSize({ width: 320, height: 610 });
    await label('Extensions').fill('bin');
    await button('Apply filters').click();
    await button('test.bin').waitFor();
    await capture('small-results');

    const names = ['A', 'B'].map((client) => 'Delivery/Project export for December 2026 – Client ' + client);
    for (const folder of names) {
        await mkdir(join(a, folder), { recursive: true });
        await writeFile(join(a, folder, 'approved.txt'), 'approved');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url + '/drive/' + volumes.find((v) => v.Name === 'Projects').ID);
    await search.fill('approved');
    for (const view of ['List', 'Grid']) {
        await button(view + ' view').click();
        for (const folder of names) {
            const parent = button(folder + '/approved.txt').locator('.result-parent');
            await parent.waitFor();
            assert.equal(await parent.textContent(), folder);
            assert(
                await parent.evaluate((el) => {
                    const text = el.querySelector('.result-folder > span:last-child bdi').firstChild;
                    const range = document.createRange();
                    range.setStart(text, text.length - 8);
                    range.setEnd(text, text.length);
                    const word = range.getBoundingClientRect();
                    const bounds = el.getBoundingClientRect();
                    return word.left >= bounds.left - 1 && word.right <= bounds.right + 1;
                }),
                'The client name should be visible in ' + view,
            );
        }
        await capture('clients-' + view.toLowerCase());
    }
});
