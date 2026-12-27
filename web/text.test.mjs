// Run after rebuilding Lunaris. This fixture uses a private temporary drive.
import assert from 'node:assert/strict';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('text', async ({ p, shot, url, storage }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const entry = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    async function capture(name) {
        await shot(p, name);
        for (const el of await p.locator('.text-tools,.text-panel,.preview,.folder-readme').all())
            if (await el.isVisible())
                assert(
                    await el.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
                    name + ' overflow',
                );
    }
    const notes = join(storage, 'README.md');
    const log = join(storage, 'events.log');
    const code = join(storage, 'main.go');
    const source = 'package main\n\nfunc main() {\n\tprintln("<img src=x onerror=alert(1)>")\n}\n';
    await writeFile(
        notes,
        '\ufeff# Release notes\r\n\r\nCheck **version 2** before publishing.\r\n\r\n- [ ] Review\r\n- [x] Build\r\n\r\n![remote](https://example.invalid/img.png) [unsafe](javascript:alert(1)) [web](https://example.org)\r\n\r\n<img src=x onerror=alert(1)>',
    );
    await writeFile(code, source);
    await writeFile(join(storage, 'large.txt'), 'A sample line of text.\n'.repeat(15000));
    await writeFile(log, 'Starting\n');
    const network = [];
    p.on('request', (r) => {
        if (!r.url().startsWith(url)) network.push(r.url());
    });
    await p.emulateMedia({ colorScheme: 'light' });
    await p.goto(url);
    await p.locator('.folder-readme strong').getByText('version 2').waitFor();
    assert.equal(await p.locator('.folder-readme img,.folder-readme script').count(), 0);
    assert.equal(await p.locator('.folder-readme a').count(), 1);
    await capture('folder');
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 375, height: 667 });
    await button('Read full README').waitFor();
    await capture('folder-phone');
    await button('Read full README').click();
    await p.locator('.viewer .markdown-body').waitFor();
    await button('Back to files').click();
    await button('Read full README').waitFor();
    await p.setViewportSize(desktop);
    await button('View and sort').click();
    await p.getByRole('menuitem', { name: 'Hide folder descriptions' }).click();
    await p.reload();
    await entry('README.md').waitFor();
    assert.equal(await p.locator('.folder-readme').count(), 0);
    await button('View and sort').click();
    await p.getByRole('menuitem', { name: 'Show folder descriptions' }).click();
    await p.locator('.folder-readme').waitFor();
    await entry('README.md').click();
    await p.locator('.viewer .markdown-body').waitFor();
    await capture('markdown');
    await button('Edit').click();
    const textarea = p.getByRole('textbox', { name: 'File contents' });
    await textarea.fill('# Edited\n\n**Saved** and checked.');
    await textarea.press('ArrowLeft');
    assert(await textarea.isVisible());
    await button('Preview').click();
    await p.locator('.viewer .markdown-body strong').waitFor();
    await capture('edit-preview');
    await button('Source').click();
    p.once('dialog', (d) => d.dismiss());
    await button('Previous file').click();
    assert(await textarea.isVisible());
    await textarea.press('Control+s');
    await p.locator('.text-save').getByText('Saved', { exact: true }).waitFor();
    assert.equal(await readFile(notes, 'utf8'), '\ufeff# Edited\r\n\r\n**Saved** and checked.');
    await button('Back to files').click();
    await p.locator('.folder-readme').getByText('Edited', { exact: true }).waitFor();
    await entry('main.go').click();
    await p.locator('.text-source .hljs-keyword').first().waitFor();
    assert.equal(await p.locator('.text-source').textContent(), source);
    assert.equal(await p.locator('.text-source img').count(), 0);
    await p.emulateMedia({ colorScheme: 'dark' });
    await capture('code');
    await button('Edit').click();
    await textarea.fill('my changes');
    await writeFile(code, 'newer file');
    await button('Save').click();
    await p.getByText(/File changed/).waitFor();
    assert.equal(await readFile(code, 'utf8'), 'newer file');
    assert.equal(await textarea.inputValue(), 'my changes');
    await p.setViewportSize({ width: 390, height: 730 });
    await capture('conflict');
    p.once('dialog', (d) => d.accept());
    await button('Cancel').click();
    await button('Reload text').click();
    await p.getByText('newer file', { exact: true }).waitFor();
    await button('Back to files').click();
    await capture('mobile-folder');
    await entry('events.log').click();
    await button('Follow end').click();
    await button('Stop following').waitFor();
    assert.equal(await button('Edit').count(), 0);
    await appendFile(log, 'Monitoring\n');
    await p.getByText(/Monitoring/).waitFor();
    await writeFile(log, 'Rotated');
    await p.getByText('Rotated').waitFor();
    await capture('tail');
    await button('Stop following').click();
    await button('Edit').waitFor();
    await button('Back to files').click();
    await entry('large.txt').click();
    await p.getByText('Preview limited to 256 KB').waitFor();
    assert(
        await p
            .locator('.preview pre')
            .evaluate(
                (el) => el.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top < 2,
            ),
    );
    assert.equal(await button('Edit').count(), 0);
    await button('Load full text').click();
    await button('Edit').waitFor();
    await button('Back to files').click();
    await entry('README.md').click();
    await button('Edit').click();
    await p.setViewportSize({ width: 320, height: 590 });
    await capture('small');
    assert.deepEqual(network, []);
});
