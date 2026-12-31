import assert from 'node:assert/strict';
import { writeFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { exercise } from './testserver.mjs';

await exercise('history-jobs', async ({ p, makePage, storage, url, vid, api, shot, restart }) => {
    const paths = Array.from({ length: 1050 }, (_, i) => 'copy-' + i + '.txt');
    for (let i = 0; i < paths.length; i += 50) {
        await Promise.all(paths.slice(i, i + 50).map((name) => writeFile(join(storage, name), name)));
    }
    await api('rules?volume=' + vid, { Retention: 14 }, 'PUT');
    const viewport = { width: 375, height: 812 };
    await p.setViewportSize(viewport);
    const storageState = await p.context().storageState();
    for (const action of ['restore', 'purge']) {
        await api('files', { op: 'delete', volume: vid, paths });
        const tab = await makePage({ viewport, storageState, hasTouch: true });
        const requests = [];
        tab.on('request', (req) => {
            if (req.url().includes('/api/v1/history')) requests.push(req.url());
        });
        await tab.goto(url + '/history?volume=' + vid);
        const accepted = tab.waitForResponse('**/api/v1/history/jobs');
        const button = (name) => tab.getByRole('button', { name, exact: true });
        await button(action === 'restore' ? 'Restore all' : 'Delete all').click();
        if (action === 'purge') {
            await tab.getByText(/Permanently delete 1,?050\sitems\?/).waitFor();
            await shot(tab, 'confirm');
            await button('Delete permanently').click();
        }
        const result = await accepted;
        assert(result.ok());
        const { id, total } = await result.json();
        assert.equal(total, paths.length);
        await tab.close();
        assert.equal(requests.filter((u) => u.includes('/history?')).length, 1);
        assert.equal(requests.filter((u) => u.endsWith('/history/jobs')).length, 1);
        assert(!requests.some((u) => u.endsWith('/history/' + action)));
        const status = async () => (await api('jobs')).find((job) => job.id === id);
        let started = await status();
        assert.equal(started.kind, action);
        assert.equal(started.historyVolume, vid);
        for (let i = 0; i < 200 && started.done < 10; i++) {
            await wait(20);
            started = await status();
        }
        assert(started.done >= 10);
        assert(started.done < total, 'job should still be pending after closing the submitting tab');
        await restart();
        const resumed = await status();
        assert.equal(resumed.total, total);
        assert(resumed.done >= started.done);
        assert(['queued', 'running', 'done'].includes(resumed.state), JSON.stringify(resumed));
        const reopened = await makePage({ viewport, storageState });
        await reopened.goto(url + '/history?volume=' + vid);
        await p.goto(url + '/transfers');
        const row = p.locator('#transfer-' + id);
        await row.waitFor();
        await row
            .getByText(action === 'restore' ? /Restore from history/ : /Permanent deletion/)
            .first()
            .waitFor();
        await shot(p, action);
        for (let end = Date.now() + 60000; Date.now() < end;) {
            const job = await status();
            if (job.state === 'done') break;
            assert(['queued', 'running'].includes(job.state), JSON.stringify(job));
            await wait(200);
        }
        assert.equal((await status()).done, total);
        await reopened.getByText('No deleted items or previous versions.').waitFor();
        await reopened.close();
        await p.reload();
        await row.getByText(/Completed · 1,?050 items/).waitFor();
        assert.equal((await api('history?volume=' + vid)).items.length, 0);
        const live = (await readdir(storage)).filter((name) => name.startsWith('copy-'));
        assert.deepEqual(live.sort(), action === 'restore' ? [...paths].sort() : []);
        if (action === 'restore')
            assert.equal(await readFile(join(storage, paths.at(-1)), 'utf8'), paths.at(-1));
    }
    await shot(p, 'completed');
});
