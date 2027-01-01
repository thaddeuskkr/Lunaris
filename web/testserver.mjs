import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

// Scroll by logical index, independent of the number of mounted rows.
export async function scrollToEntry(listing, index) {
    await listing.locator('[data-file-index]').first().waitFor();
    await listing.evaluate((el, index) => {
        const style = getComputedStyle(el);
        const cols = style.display === 'grid' ? style.gridTemplateColumns.split(' ').length : 1;
        const height = parseFloat(getComputedStyle(el.querySelector('[data-file-index]')).height);
        const stride = height + (parseFloat(style.rowGap) || 0);
        el.scrollTop = Math.floor(index / cols) * stride - (el.clientHeight - height) / 2;
    }, index);
    await listing.locator('[data-file-index="' + index + '"]').waitFor();
}

export function envEnabled(name) {
    const value = process.env[name];
    return value === '1' || value?.toLowerCase() === 'true';
}

export async function setUploadConcurrency(api, values) {
    const { settings } = await api('admin/settings');
    await api(
        'admin/settings',
        { ...settings, UploadConcurrency: { ...settings.UploadConcurrency, ...values } },
        'PUT',
    );
}

export async function exercise(name, fn, { webdav = false, sftp = false } = {}) {
    const tmp = await mkdtemp(join(tmpdir(), 'lunaris-' + name + '-'));
    const storage = join(tmp, 'data-drive'),
        other = join(tmp, 'second-drive');
    const addr = createServer().listen(0, '127.0.0.1');
    await once(addr, 'listening');
    const listener = '127.0.0.1:' + addr.address().port;
    addr.close();
    const url = 'http://' + listener;
    const password = randomBytes(24).toString('hex');
    let server, browser, token;
    const errors = [];
    try {
        await mkdir(storage);
        await mkdir(other);
        const start = () => {
            server = spawn(resolve(process.env.LUNARIS_TEST_BINARY || '../lunaris'), [], {
                cwd: tmp,
                env: {
                    ...process.env,
                    LUNARIS_LISTEN: listener,
                    LUNARIS_PUBLIC_URL: url,
                    LUNARIS_DATA_DIR: join(tmp, 'data'),
                    LUNARIS_STORAGE_BASE: tmp,
                    LUNARIS_SFTP_LISTEN: sftp ? '127.0.0.1:0' : '',
                    LUNARIS_WEBDAV: String(webdav),
                    LUNARIS_EVENT_HOOK: '',
                },
                stdio: ['ignore', 'ignore', 'pipe'],
            });
            let log = '';
            server.stderr.on('data', (data) => {
                log += data;
                token = log.match(/One-time setup token: ([0-9a-f]{48})/)?.[1];
            });
        };
        start();
        browser = envEnabled('LUNARIS_TEST_WEBKIT')
            ? await webkit.launch()
            : await chromium.launch({ executablePath: process.env.CHROME });
        const makePage = async (options) => {
            const page = await browser.newPage({ viewport: { width: 1320, height: 840 }, ...options });
            page.setDefaultTimeout(9000);
            page.on('pageerror', (e) => errors.push(e.message));
            return page;
        };
        const p = await makePage();
        // Simulate a process crash with the same isolated mounts and database.
        const restart = async (whileStopped) => {
            const exited = once(server, 'exit');
            server.kill('SIGKILL');
            await exited;
            await whileStopped?.();
            start();
            for (let attempt = 0; attempt < 100; attempt++) {
                if (server.exitCode !== null) throw new Error('Test server exited during restart');
                const ready = await p.request.get(url + '/api/v1/me').catch(() => undefined);
                if (ready?.ok()) return;
                await wait(100);
            }
            throw new Error('Test server did not restart');
        };
        const api = async (path, body, method = body ? 'POST' : 'GET') => {
            const result = await p.request.fetch(url + '/api/v1/' + path, {
                headers: { 'X-Lunaris': '1' },
                data: body,
                method,
            });
            assert(result.ok(), path + ' ' + result.status());
            return result.json();
        };
        const shot = async (page, n) => {
            await wait(200);
            if (process.env.SHOTS)
                await page.screenshot({ path: join(process.env.SHOTS, name + '-' + n + '.png') });
            assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth), 'overflow ' + n);
        };
        for (let i = 0; !token && i < 100; i++) await wait(100);
        assert(token, 'missing setup token');
        await api('setup', {
            token,
            username: 'admin',
            password,
            volumes: [
                { name: 'Projects', path: storage },
                { name: 'Second', path: other },
            ],
        });
        await api('login', { name: 'admin', password });
        const { volumes } = await api('me');
        await fn({
            p,
            restart,
            api,
            shot,
            url,
            makePage,
            storage,
            other,
            volumes,
            vid: volumes.find((v) => v.Name === 'Projects').ID,
        });
        assert.deepEqual(errors, []);
        console.log('Passed ' + name);
    } finally {
        await browser?.close();
        if (server?.exitCode === null && server.signalCode === null) {
            server.kill();
            await once(server, 'exit');
        }
        await rm(tmp, { recursive: true, force: true });
    }
}
