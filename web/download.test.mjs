import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('download', async ({ p, vid, storage, url }) => {
    await writeFile(join(storage, 'data.bin'), 'abcdef');
    await p.goto(url + '/drive/' + vid);
    await p.getByRole('button', { name: 'data.bin', exact: true }).waitFor();
    // Interrupt a body after a successful write. A proxy then replies with
    // the wrong range or a different file. Neither can extend our prefix.
    for (const fault of ['offset', 'etag', 'no-validator', 'full', 'shorter', 'oversize', 'encoding']) {
        await p.evaluate((fault) => {
            let data = '';
            window.requests = [];
            window.saved = null;
            window.showSaveFilePicker = async () => ({
                name: 'data.bin',
                createWritable: async () => ({
                    truncate: async () => {
                        data = '';
                    },
                    seek: async () => {},
                    write: async (bytes) => {
                        data += new TextDecoder().decode(bytes);
                    },
                    close: async () => {
                        window.saved = data;
                    },
                }),
            });
            const fetchOriginal = (window.originalFetch ??= window.fetch);
            window.fetch = (path, init) => {
                if (!/^\/api\/v1\/files\/[a-f0-9]+$/.test(path)) return fetchOriginal(path, init);
                const { Range, 'If-Range': tag } = init.headers;
                window.requests.push([Range ?? '', tag ?? '']);
                if (window.requests.length === 1) {
                    const headers = { 'Content-Length': '6' };
                    if (fault !== 'no-validator') headers.ETag = '"a"';
                    return Promise.resolve(new Response('abc', { headers }));
                }
                if (Range && fault === 'shorter') return Promise.resolve(new Response(null, { status: 416 }));
                if (Range && fault !== 'full')
                    return Promise.resolve(
                        new Response(fault === 'oversize' ? 'XYZ!' : 'XYZ', {
                            status: 206,
                            headers: {
                                'Content-Range': fault === 'offset' ? 'bytes 2-4/6' : 'bytes 3-5/6',
                                'Content-Length': '3',
                                ...(fault === 'encoding' ? { 'Content-Encoding': 'gzip' } : {}),
                                ETag: fault === 'etag' ? '"b"' : '"a"',
                            },
                        }),
                    );
                if (fault === 'shorter')
                    return Promise.resolve(
                        new Response('xy', { headers: { 'Content-Length': '2', ETag: '"c"' } }),
                    );
                return Promise.resolve(
                    new Response('uvwxyz', { headers: { 'Content-Length': '6', ETag: '"b"' } }),
                );
            };
        }, fault);
        await p.getByRole('button', { name: 'Actions for data.bin' }).click();
        await p.getByRole('menuitem', { name: 'Download', exact: true }).click();
        await p.waitForFunction(() => window.saved !== null);
        assert.equal(await p.evaluate(() => window.saved), fault === 'shorter' ? 'xy' : 'uvwxyz', fault);
        const requests = await p.evaluate(() => window.requests);
        const expected = [['', '']];
        if (fault !== 'no-validator') expected.push(['bytes=3-', '"a"']);
        if (fault !== 'full') expected.push(['', '']);
        assert.deepEqual(requests, expected, fault);
    }

    // A local write failure permanently errors the current stream.
    await p.evaluate(() => {
        window.fetch = window.originalFetch;
        window.streams = 0;
        window.saved = null;
        window.showSaveFilePicker = async () => ({
            name: 'data.bin',
            createWritable: async () => {
                const attempt = ++window.streams;
                let body = '';
                return {
                    async write(bytes) {
                        if (attempt === 1) throw new Error('Local disk full');
                        body += new TextDecoder().decode(bytes);
                    },
                    async abort() {},
                    async close() {
                        window.saved = body;
                    },
                };
            },
        });
    });
    await p.getByRole('button', { name: 'Actions for data.bin' }).click();
    await p.getByRole('menuitem', { name: 'Download', exact: true }).click();
    await p.locator('header').getByRole('link', { name: 'Transfers', exact: true }).click();
    await p.getByText('Local disk full', { exact: true }).waitFor();
    await p
        .getByRole('alert')
        .getByText(/Check free space and write access on this device/)
        .waitFor();
    await p.getByRole('button', { name: 'Retry', exact: true }).click();
    await p.waitForFunction(() => window.saved === 'abcdef');
    assert.equal(await p.evaluate(() => window.streams), 2);
});
