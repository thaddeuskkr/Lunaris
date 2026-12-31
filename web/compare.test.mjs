import { exercise } from './testserver.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
await exercise('compare', async ({ p, url, vid, storage, shot, api, makePage }) => {
    const artwork = (await readFile('public/dusk.svg')).toString('base64');
    const data = await p.evaluate(async (src) => {
        const img = new Image();
        img.src = 'data:image/svg+xml;base64,' + src;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 960;
        canvas.height = 640;
        const ctx = canvas.getContext('2d');
        return ['none', 'hue-rotate(55deg)', 'hue-rotate(-50deg)'].map((filter) => {
            ctx.filter = filter;
            ctx.drawImage(img, 0, 0, 960, 640);
            return canvas.toDataURL('image/jpeg').split(',')[1];
        });
    }, artwork);
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true });
    const long = 'Frame 1 including the complete set of colour adjustments for approval.jpg';
    for (let i = 0; i < 4; i++)
        await writeFile(
            join(storage, i === 1 ? long : i === 3 ? 'DSC_1284.jpg' : 'Frame ' + i + '.jpg'),
            Buffer.from(data[i % data.length], 'base64'),
        );
    await p.goto(url + '/drive/' + vid);
    await btn('Frame 0.jpg').click();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    const heights = await btn('Histogram').evaluate(async (button) => {
        const preview = button.closest('.viewer').querySelector('.preview');
        const start = preview.clientHeight;
        button.click();
        await Promise.resolve();
        const effects = document.querySelector('.viewer .histogram').getAnimations();
        const frames = [0, 80, 225].map((time) => {
            for (const animation of effects) {
                animation.pause();
                animation.currentTime = time;
            }
            return preview.clientHeight;
        });
        for (const animation of effects) animation.play();
        return [start, ...frames];
    });
    assert.equal(heights[0], heights[1], 'Opening the histogram moved the image before the first frame');
    assert(heights[1] > heights[2] && heights[2] > heights[3], 'The image should resize with the chart');
    await p.locator('.viewer .histogram svg').waitFor();
    await shot(p, 'viewer');
    await p.keyboard.press('Escape');
    for (let i = 0; i < 2; i++)
        await p.getByLabel('Select ' + (i === 1 ? long : 'Frame 0.jpg'), { exact: true }).check();
    await btn('Compare photos').click();
    const dialog = p.getByRole('dialog');
    await btn('Histograms', dialog).click();
    await dialog.locator('figure svg').nth(1).waitFor();
    await shot(p, 'wide');
    await btn('Zoom in', dialog).click();
    const box = await dialog.locator('.compare-frame').first().boundingBox();
    await p.mouse.move(box.x + 110, box.y + 120);
    await p.mouse.down();
    await p.mouse.move(box.x + 160, box.y + 170);
    await p.mouse.up();
    const transforms = await dialog
        .locator('img')
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).transform));
    assert.equal(transforms.length, 2);
    assert.equal(transforms[0], transforms[1]);
    assert.match(transforms[0], /1.5/);
    assert.doesNotMatch(transforms[0], /, 0, 0\)$/);
    await p.keyboard.press('0');
    await btn('Pick Frame 0.jpg', dialog).click();
    await btn('Unpick Frame 0.jpg', dialog).waitFor();
    await p.setViewportSize({ width: 375, height: 667 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await dialog.getByRole('button', { name: /^Linked magnification/ }).click();
    await dialog.getByText('Linked zoom', { exact: true }).waitFor();
    await btn('Close zoom help', dialog).click();
    await shot(p, 'phone');
    assert(
        await dialog
            .locator('.file-label > span')
            .first()
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    assert.equal(await dialog.locator('.file-label').nth(1).textContent(), long);
    assert(
        await dialog
            .locator('.compare-name')
            .nth(1)
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await p.route('**/api/v1/photos', (route) =>
        route.fulfill({ status: 403, json: { error: 'Photo access changed' } }),
    );
    await btn('Pick ' + long, dialog).click();
    const alert = dialog.getByRole('alert');
    await alert.filter({ hasText: /^Photo access changed.*Frame 1/ }).waitFor();
    await shot(p, 'failed-pick');
    await alert.getByRole('button').click();
    await dialog.locator('.compare-path:popover-open').getByText(long, { exact: true }).waitFor();
    await btn('Close filename', dialog).click();
    await p.unroute('**/api/v1/photos');
    await p.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await p.getByLabel('Select Frame 2.jpg', { exact: true }).check();
    await btn('Compare photos').click();
    await dialog.locator('img').nth(2).waitFor();
    await shot(p, 'three');
    for (const [width, height] of [
        [1440, 900],
        [390, 844],
    ]) {
        await p.setViewportSize({ width, height });
        await p.keyboard.press('0');
        for (let i = 0; i < 4; i++) await p.keyboard.press('+');
        for (let i = 0; i < 24; i++) await p.keyboard.press('ArrowDown');
        await shot(p, 'pan-' + width);
        for (const ok of await dialog.locator('img').evaluateAll((images) =>
            images.map((img) => {
                const { height, width } = img.parentElement.getBoundingClientRect();
                const a = new DOMMatrix(getComputedStyle(img).transform);
                const h = Math.min(height, (width * img.naturalHeight) / img.naturalWidth) * a.d;
                return Math.abs(a.f) <= Math.max(0, (h - height) / 2) + 2;
            }),
        ))
            assert(ok, 'Pan exceeded the rendered image');
    }
    await p.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await p.getByLabel('Select DSC_1284.jpg', { exact: true }).check();
    await btn('Compare photos').click();
    await btn('Histograms', dialog).click();
    await dialog.locator('figure svg').nth(3).waitFor();
    for (const [width, height] of [
        [594, 368],
        [667, 375],
        [375, 667],
        [1320, 840],
    ]) {
        await p.setViewportSize({ width, height });
        await shot(p, 'four-' + width);
        const frames = await dialog
            .locator('.compare-frame')
            .evaluateAll((frames) => frames.map((el) => el.getBoundingClientRect()));
        assert(
            frames.every((f) => f.height >= 92 && f.width >= 115 && f.top >= 0 && f.bottom <= height),
            'Photo too small at ' + width,
        );
        const [a, b, c, d] = frames;
        assert(
            a.top === b.top &&
                c.top === d.top &&
                a.left === c.left &&
                b.left === d.left &&
                a.right < b.left &&
                a.bottom < c.top,
            'Expected a two-by-two comparison at ' + width,
        );
        if (width > height && height <= 480) {
            const charts = await dialog
                .locator('.histogram svg')
                .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
            assert.equal(charts.length, 4);
            for (const [i, chart] of charts.entries()) {
                const frame = frames[i];
                assert(
                    chart.width >= 95 &&
                        chart.height >= 28 &&
                        chart.left > frame.right &&
                        chart.top >= frame.top &&
                        chart.bottom <= frame.bottom &&
                        chart.right < (i % 2 ? width : b.left),
                    'Misplaced histogram ' + i + ' at ' + width,
                );
            }
        }
        assert(
            await dialog.evaluate(
                (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1,
            ),
        );
        if (width === 594) {
            await p.evaluate(() => (document.documentElement.style.fontSize = '20px'));
            await shot(p, 'four-large-text');
            for (const [filename, number] of [
                ['Frame 0.jpg', '0'],
                ['Frame 2.jpg', '2'],
                ['DSC_1284.jpg', '1284'],
            ]) {
                const name = btn('Show full name of ' + filename, dialog);
                const digit = name.getByText(number, { exact: true });
                assert(
                    await name.getByText('.jpg', { exact: true }).evaluate((el) => {
                        const parent = el.parentElement;
                        return parent.scrollWidth <= parent.clientWidth + 1;
                    }),
                    'Extension cut off for ' + filename,
                );
                assert(
                    await digit.evaluate((el) => {
                        const clip = el.parentElement.getBoundingClientRect();
                        const text = el.getBoundingClientRect();
                        return text.width > 0 && text.left >= clip.left - 1 && text.right <= clip.right + 1;
                    }),
                );
            }
            await p.evaluate(() => (document.documentElement.style.fontSize = ''));
            await btn('Histograms', dialog).click();
            assert.equal(await dialog.locator('.histogram:not([inert])').count(), 0);
            await dialog.locator('.histogram').first().waitFor({ state: 'detached' });
            await shot(p, 'four-without-charts');
            await btn('Histograms', dialog).click();
            await dialog.locator('figure svg').nth(3).waitFor();
        }
    }

    await dialog.getByRole('button', { name: 'Show full name of ' + long, exact: true }).click();
    await dialog.locator('.compare-path:popover-open').getByText(long, { exact: true }).waitFor();
    await btn('Close filename', dialog).click();
    await dialog.locator('.compare-path:popover-open').waitFor({ state: 'hidden' });
    await btn('Close comparison', dialog).click();
    await p.setViewportSize({ width: 667, height: 375 });
    await p.keyboard.press('Delete');
    await btn('Delete', dialog).waitFor();
    await shot(p, 'delete');
    assert(await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
    assert(await dialog.locator('.targets').evaluate((el) => el.clientHeight > 0));
    await btn('Cancel', dialog).click();
    // A folder description, two selections and photo marks each add height on touch screens.
    const phone = await makePage({
        storageState: await p.context().storageState(),
        viewport: { width: 375, height: 667 },
        hasTouch: true,
        isMobile: true,
    });
    await mkdir(join(storage, 'Album'));
    await writeFile(join(storage, 'Album', 'README.md'), '# Studio notes\nSelect the photos for delivery.');
    const names = ['Exposition with a long caption and date 20381208.jpg', 'Third.jpg'];
    for (const [i, name] of names.entries())
        await writeFile(join(storage, 'Album', name), Buffer.from(data[i], 'base64'));
    const album = await api('files?volume=' + vid + '&path=Album');
    await api(
        'photos',
        {
            volume: vid,
            ids: album.items.filter((i) => i.Photo).map((i) => i.ID),
            sharedFlags: false,
            sharedTags: false,
            flag: 'pick',
        },
        'PUT',
    );
    await phone.goto(url + '/drive/' + vid);
    const left = phone.getByRole('region', { name: 'Files', exact: true });
    await btn('Album', left).tap();
    await phone.locator('.folder-readme').waitFor();
    await btn('Grid view', phone).tap();
    const tile = left.locator('.entry').filter({ hasText: names[0] });
    await tile.locator('.photo-marks').waitFor();
    for (const type of ['', '20px']) {
        await phone.evaluate((type) => (document.documentElement.style.fontSize = type), type);
        await tile.scrollIntoViewIfNeeded();
        await shot(phone, 'marks-' + (type || 'default'));
        const rect = await tile.boundingBox();
        const size = await tile.locator(':scope > span:nth-child(4)').boundingBox();
        assert(size.y + size.height <= rect.y + rect.height, 'Size below tile');
    }
    await phone.evaluate(() => (document.documentElement.style.fontSize = ''));
    await btn('List view', phone).tap();
    for (const name of names) await left.getByLabel('Select ' + name, { exact: true }).tap();
    const description = phone.locator('.folder-readme');
    const readme = btn('README.md', description);
    const notes = description.getByText('Studio notes', { exact: true });
    assert(await notes.isVisible());
    await btn('Split view', phone).tap();
    const right = phone.locator('.second-pane');
    await right.waitFor();
    assert.equal(await readme.getAttribute('aria-expanded'), 'false');
    await notes.waitFor({ state: 'hidden' });
    await readme.tap();
    await notes.waitFor();
    await shot(phone, 'expanded-readme');
    await btn('Close second pane', right).tap();
    await right.waitFor({ state: 'hidden' });
    assert(await notes.isVisible());
    await btn('Split view', phone).tap();
    await right.getByLabel('Select Album/Third.jpg', { exact: true }).tap();
    for (const [width, height] of [
        [375, 667],
        [667, 375],
        [382, 580],
    ]) {
        await phone.setViewportSize({ width, height });
        const bar = phone.getByRole('group', { name: 'Selection actions', exact: true });
        await bar.scrollIntoViewIfNeeded();
        await shot(phone, 'actions-' + width);
        assert.equal(await readme.getAttribute('aria-expanded'), 'false', 'README expanded at ' + width);
        const title = await phone.locator('.heading h1').boundingBox();
        assert(title.width >= 65, 'Title collapsed at ' + width);
        const primary = await bar.boundingBox(),
            secondary = await right.boundingBox();
        assert(primary.y + primary.height <= secondary.y, 'Selection overlaps second pane');
        for (const listing of [left, right.locator('.listing')]) {
            const r = await listing.boundingBox();
            assert(r.height >= (await listing.locator('.entry').first().boundingBox()).height - 1);
        }
        assert(
            await btn('Compare photos', bar).evaluate((el) => {
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }),
            'Compare is covered at ' + width,
        );
    }
    await btn('Compare photos', phone).tap();
    await btn('Close comparison', phone).tap();
    await btn('Clear selection', phone).tap();
    assert(await right.getByLabel('Select Album/Third.jpg', { exact: true }).isChecked());
    await btn('Close second pane', right).tap();
    await notes.waitFor();
    await readme.tap();
    await btn('Split view', phone).tap();
    await right.waitFor();
    await readme.tap();
    await notes.waitFor();
    await btn('Close second pane', right).tap();
    await right.waitFor({ state: 'hidden' });
    assert.equal(await readme.getAttribute('aria-expanded'), 'false');
    await phone.close();
});
