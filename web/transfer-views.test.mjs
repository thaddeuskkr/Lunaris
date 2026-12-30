import assert from 'node:assert/strict';
import { exercise } from './testserver.mjs';

await exercise('transfer-views', async ({ p, api, url, vid, shot }) => {
    const time = Math.floor(Date.now() / 1000);
    const job = {
        id: '01234567abcdef',
        state: 'failed',
        kind: 'copy',
        created: time - 120,
        updated: time - 60,
        total: 3,
        done: 1,
        bytes: 2097152,
    };
    const stoppedAt = 'Selections/Unexpected replacement.tiff';
    const reason = 'Source changed. Review the selection again.';
    const failure = 'The source changed. Ask the owner to review the files and start a new job.';
    await p.route('**/api/v1/jobs', (route) =>
        route.fulfill({ json: [{ ...job, label: 'Selections/First.tiff', stoppedAt, error: reason }] }),
    );
    const rows = Array.from({ length: 15 }, (_, i) => ({
        id: 'finished-' + i,
        vid,
        state: 'done',
        path: 'Photo delivery/' + (i === 0 ? 'Final'.repeat(32) : 'Evening portrait-' + i) + '.jpg',
        size: 16777216,
        created: time - 60 * i,
        finished: time - 60 * i,
        ttl: 0,
    }));
    await p.route('**/api/v1/uploads', (route) => route.fulfill({ json: rows }));
    await p.goto(url + '/transfers');
    const view = (name) => p.getByRole('group', { name: 'Transfer view' }).getByRole('button', { name });
    const active = view('Active 1'),
        history = view('History 15');
    const jobs = p.locator('.server-jobs');
    const search = p.getByLabel('Search transfers');
    await jobs.getByText(reason).waitFor();
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    assert.match(await jobs.innerText(), /1 of 3 completed/);
    await jobs.getByText(stoppedAt).waitFor();
    assert.equal(await p.locator('.transfer-row').count(), 0);
    await shot(p, 'failed');
    await history.press('Enter');
    const files = p.locator('.transfer-row');
    await files.first().waitFor();
    assert.equal(await jobs.count(), 0);
    const checkLayout = async (minimum) => {
        assert(await p.locator('.admin-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
        const count = await files.evaluateAll(
            (els) => els.filter((el) => el.getBoundingClientRect().bottom <= innerHeight).length,
        );
        assert(count >= minimum, 'Only ' + count + ' history rows fit');
    };
    await checkLayout(10);
    await shot(p, 'history');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await checkLayout(7);
    const suffix = files.first().locator('.file-label > span:last-child');
    assert(
        await suffix.evaluate((el) => el.scrollWidth <= el.clientWidth),
        'Keep the file extension visible',
    );
    await shot(p, 'history-mobile');
    const path = files.first().locator('summary');
    await path.press('Enter');
    await files
        .first()
        .getByText(/bytes$/)
        .waitFor();
    assert.equal(await files.first().locator('.file-label').textContent(), rows[0].path.split('/').pop());
    await checkLayout(6);
    await shot(p, 'expanded');
    await path.press('Enter');
    await active.click();
    await jobs.getByText(stoppedAt).waitFor();
    await shot(p, 'failed-mobile');
    await search.fill('unexpected replacement');
    await jobs.getByText(reason).waitFor();
    await search.fill('01234567');
    await jobs.getByText(reason).waitFor();
    await search.fill('portrait');
    await view('History 14').waitFor();
    assert.equal(await files.count(), 14);
    await search.press('Escape');
    await p.route('**/api/v1/jobs/*', (route) =>
        route.fulfill({ status: 409, json: { error: 'Job cannot be retried' } }),
    );
    await p.getByRole('button', { name: 'Retry job #01234567' }).click();
    await jobs.getByText(/Could not retry job #01234567/).waitFor();

    const overview = await api('admin/overview');
    await p.route('**/api/v1/admin/overview', (route) =>
        route.fulfill({
            json: {
                ...overview,
                indexes: [{ ...overview.indexes[0], failed: 1 }],
                thumbnails: { ...overview.thumbnails, available: true, paused: true },
            },
        }),
    );
    await p.route('**/api/v1/jobs?admin=1', (route) =>
        route.fulfill({ json: [{ ...job, owner: 'admin', failure }] }),
    );
    await p.goto(url + '/admin/overview');
    await p.getByRole('button', { name: /^Jobs\b/ }).click();
    await jobs.getByText(failure).waitFor();
    assert(!(await jobs.innerText()).includes('Selections'));
    await p.getByText(/Check free space and write access/).waitFor();
    await p.getByText(/The index may be out of date/).waitFor();
    await shot(p, 'admin-mobile');
    await p.setViewportSize({ width: 1320, height: 840 });
    await shot(p, 'admin');
});
