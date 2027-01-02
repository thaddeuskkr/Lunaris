import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

// Two pages of selectable text and a coloured bar. Pad the document so
// its cross-reference table is outside the first range request.
function pdf() {
    const contents = (title) => {
        const data = `0.35 0.23 0.75 rg 32 290 236 3 re f BT /F1 18 Tf 32 310 Td (${title}) Tj ET`;
        return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
    };
    const page = (id) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents ${id} 0 R >>`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        page(6),
        page(7),
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        contents('Field recordings'),
        contents('Session notes'),
    ];
    let body = '%PDF-1.4\n';
    const offsets = objects.map((object, i) => {
        const offset = body.length;
        body += `${i + 1} 0 obj\n${object}\nendobj\n`;
        return String(offset).padStart(10, '0') + ' 00000 n \n';
    });
    body += '% Padding\n'.repeat(64000);
    return (
        body +
        'xref\n0 8\n0000000000 65535 f \n' +
        offsets.join('') +
        'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' +
        body.length +
        '\n%%EOF\n'
    );
}

await exercise('document-preview', async ({ p, url, storage, vid, api, shot, makePage }) => {
    const source = '#!/usr/bin/env python3\nimport sys\n\ndef main():\n    print("<b>testing</b>")\n';
    for (const [name, bytes] of [
        ['Notes.PDF', pdf()],
        ['broken.pdf', 'bad document'],
        ['run', source],
        ['snippet', 'const volume = 42;'],
        ['query.data', 'SELECT * FROM songs;'],
        ['example.custom', 'export function answer() { return 42; }'],
        ['settings.custom', '{"version": 4, "enabled": true, "features": ["one", "two"]}'],
        ['binary.data', Buffer.from([1, 2, 3, 4])],
    ])
        await writeFile(join(storage, name), bytes);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const entry = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    const outside = [];
    let ranges = 0;
    p.on('request', (r) => {
        if (r.url().startsWith('http') && !r.url().startsWith(url)) outside.push(r.url());
        if (r.url().endsWith('?preview') && r.headers().range) ranges++;
    });
    await mkdir(join(storage, 'Protected'));
    await writeFile(join(storage, 'Protected', 'Notes.pdf'), pdf());
    await writeFile(join(storage, 'Protected', 'script'), source);
    await p.goto(url + '/drive/' + vid);
    await entry('run').click();
    await p.locator('.text-source span').first().waitFor();
    assert.equal(await p.locator('.text-source').textContent(), source);
    assert.equal(await p.locator('.text-source b').count(), 0);
    assert.equal(await button('Edit').count(), 0);
    await button('Back to files').click();
    for (const name of ['settings.custom', 'snippet', 'query.data', 'example.custom']) {
        await entry(name).click();
        await p.locator('.text-source span').first().waitFor();
        assert.equal(await button('Edit').count(), 0);
        await button('Back to files').click();
    }
    await entry('binary.data').click();
    await p.getByText('Preview unavailable for this file type').waitFor();
    await button('Back to files').click();
    await entry('Notes.PDF').click();
    const canvas = p.locator('.pdf-paper canvas:not([aria-hidden])');
    const text = p.locator('.pdf-text');
    await text.getByText('Field recordings').waitFor();
    assert(ranges > 0);
    assert(
        await canvas.evaluate(
            (el) => el.getContext('2d').getImageData(el.width / 2, el.height * 0.271, 1, 1).data[0] < 200,
        ),
    );
    await shot(p, 'desktop');
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.locator('.pdf-paper').evaluate((paper) => {
        const observer = new MutationObserver(() => {
            const old = document.querySelector('.pdf-outgoing');
            const transition = old?.getAnimations()[0];
            if (!transition) return;
            observer.disconnect();
            transition.pause();
            transition.currentTime = 80;
        });
        observer.observe(paper, { childList: true });
    });
    await button('Next page').click();
    const blend = await p.locator('.pdf-outgoing').evaluate(async (old) => {
        await new Promise(requestAnimationFrame);
        const opacity = Number(getComputedStyle(old).opacity);
        old.getAnimations()[0].play();
        return opacity;
    });
    assert(blend > 0 && blend < 1, 'Expected a crossfade between rendered pages, got opacity ' + blend);
    await text.getByText('Session notes').waitFor();
    assert(await button('Next page').isDisabled());
    await p.locator('.pdf-outgoing').waitFor({ state: 'detached' });
    assert.equal(await p.locator('.pdf-paper canvas').count(), 1);
    const height = (await canvas.boundingBox()).height;
    await button('Zoom in').click();
    await p.waitForFunction(
        (h) => document.querySelector('.pdf-paper canvas')?.getBoundingClientRect().height > h,
        height,
    );
    await button('Fit page').click();
    await p.setViewportSize({ width: 375, height: 667 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await p.getByLabel('Page number').fill('1');
    await p.getByLabel('Page number').press('Enter');
    await text.getByText('Field recordings').waitFor();
    await p.locator('.pdf-frame').press('PageDown');
    await p.locator('.pdf-frame').press('PageUp');
    await text.getByText('Field recordings').waitFor();
    await p.locator('.pdf-outgoing').waitFor({ state: 'detached' });
    await shot(p, 'mobile');
    await p.evaluate(() => (document.documentElement.style.fontSize = '20px'));
    await shot(p, 'mobile-large');
    assert(await p.locator('.pdf-reader').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await button('Next page').click();
    await text.getByText('Session notes').waitFor();
    assert.equal(await p.locator('.pdf-paper canvas').count(), 1);
    await p.evaluate(() => (document.documentElement.style.fontSize = ''));
    await button('Back to files').click();
    await entry('broken.pdf').click();
    await p.getByText('Unable to preview this PDF.').waitFor();
    assert.deepEqual(outside, []);
    const { items } = await api('files?volume=' + vid);
    const file = items.find((it) => it.Name === 'Notes.PDF');
    const folder = items.find((it) => it.Name === 'Protected');
    const share = await api('shares', { id: file.ID, permissions: 3 });
    const guest = await makePage();
    await guest.goto(share.url);
    await guest.locator('.pdf-text').getByText('Field recordings').waitFor();
    const restricted = await api('shares', { id: folder.ID, permissions: 1 });
    const root = url + '/api/v1/public/' + restricted.url.split('/s/')[1];
    for (const path of ['Notes.pdf', 'script']) {
        const result = await guest.request.get(root + '/preview?path=' + path);
        assert.equal(result.status(), 415);
    }
    const denied = await p.request.get(root + '/browser/text?detect=1&path=script');
    assert.equal(denied.status(), 403);
});
