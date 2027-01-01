// Run from web/ after rebuilding ../lunaris. Uses a disposable local workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envEnabled, exercise } from './testserver.mjs';

const external = envEnabled('MEDIA_TOOLS_TEST');
process.env.LUNARIS_MEDIA_TOOLS = String(external);

// A synthetic PCM fixture with one isolated sample in each 1/160th segment.
function wav() {
    const data = Buffer.alloc(44 + 16000 * 30);
    data.write('RIFF');
    data.writeUInt32LE(data.length - 8, 4);
    data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(8000, 24);
    data.writeUInt32LE(16000, 28);
    data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34);
    data.write('data', 36);
    data.writeUInt32LE(data.length - 44, 40);
    for (let i = 0; i < 160; i++) data.writeUInt16LE(1000 + ((i * 1571) % 30000), 44 + i * 3000);
    return data;
}

await exercise('media', async ({ p: page, url, storage, shot, api, makePage, vid }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const label = (name) => page.getByLabel(name, { exact: true });
    const entry = (name) => page.locator('.listing').getByRole('button', { name, exact: true });
    const audio = page.locator('.media-dock audio');
    const tabTitle = (value) => page.waitForFunction((expected) => document.title === expected, value);
    const volume = label('Volume');
    const action = (name) => page.getByRole('menuitem', { name, exact: true });
    await page.addInitScript(() => {
        window.audioStarts = 0;
        document.addEventListener(
            'play',
            (e) => {
                if (e.target instanceof HTMLAudioElement) window.audioStarts++;
            },
            true,
        );
    });
    async function restored(name) {
        await page.reload();
        await page.locator('.now-playing').getByText(name, { exact: true }).waitFor();
        await button('Play audio').waitFor();
        assert(await audio.evaluate((el) => el.paused));
        assert.equal(await page.evaluate(() => window.audioStarts), 0);
    }
    async function checkSound(level, muted = false) {
        assert.equal(await volume.inputValue(), String(muted ? 0 : level));
        assert.deepEqual(await audio.evaluate((el) => [el.volume, el.muted]), [level / 100, muted]);
    }
    async function capture(name) {
        await shot(page, name);
        for (const node of await page.locator('.media-dock,.preview,.inspector .panel-content').all()) {
            if (await node.isVisible())
                assert(
                    await node.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
                    name + ' overflow ' + (await node.getAttribute('class')),
                );
        }
    }
    await mkdir(join(storage, 'Photos'), { recursive: true });
    await writeFile(join(storage, 'Track 1.wav'), wav());
    await writeFile(join(storage, 'Track 2.wav'), wav());
    for (const [i, name] of ['Blue', 'Orange'].entries()) {
        const data = await page.evaluate((i) => {
            const canvas = document.createElement('canvas');
            canvas.width = 640;
            canvas.height = i ? 480 : 320;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = i ? '#a13c2c' : '#163e80';
            ctx.fillRect(0, 0, 640, 480);
            ctx.fillStyle = i ? '#efb45a' : '#aacde8';
            ctx.beginPath();
            ctx.arc(265, 210, 180, 0, Math.PI * 2);
            ctx.fill();
            return canvas.toDataURL('image/png').split(',')[1];
        }, i);
        await writeFile(join(storage, 'Photos', name + '.png'), Buffer.from(data, 'base64'));
    }

    if (external) {
        execFileSync(
            'ffmpeg',
            ['-v', 'error', '-i', join(storage, 'Track 1.wav'), join(storage, 'Track 3.aiff')],
            { timeout: 20000 },
        );
        execFileSync(
            'ffmpeg',
            [
                '-v',
                'error',
                '-f',
                'lavfi',
                '-i',
                'color=size=320x240:rate=8',
                '-f',
                'lavfi',
                '-i',
                'anullsrc=channel_layout=stereo:sample_rate=48000',
                '-t',
                '8',
                '-c:v',
                'libx264',
                '-c:a',
                'aac',
                join(storage, 'Clip.mkv'),
            ],
            { timeout: 20000 },
        );
    }
    const listing = await api('files?volume=' + vid);
    const photoFolder = listing.items.find((it) => it.Name === 'Photos');
    const media = [];
    page.on('request', (request) => {
        if (request.url().includes('/files/' + photoFolder.ID + '/')) media.push(request.url());
    });
    await page.goto(url);
    await label('Select Photos').check();
    await button('Toggle details').click();
    await button('Close details').waitFor();
    assert.equal(await entry('Photos').locator('.folder img').count(), 0);
    assert.equal(await button('Choose cover').count(), 0);
    assert.deepEqual(media, []);
    await entry('Photos').click();
    await label('Select Blue.png').check();
    await page.getByText('640 × 320').waitFor();
    await capture('metadata');
    await button('Close details').click();
    await button('Up a folder').click();
    await label('Select Track 1.wav').check();
    await label('Select Track 2.wav').check();
    await button('More actions for 2 selected items').click();
    await page.getByRole('menuitem', { name: 'Create playlist' }).click();
    await label('Playlist name').fill('Session');
    await label('Playlist name').press('Enter');
    await entry('Session.m3u8').waitFor();
    assert.equal(
        await readFile(join(storage, 'Session.m3u8'), 'utf8'),
        '#EXTM3U\n./Track 1.wav\n./Track 2.wav\n',
    );
    await entry('Session.m3u8').press('Enter');
    await button('Play all').click();
    await page.locator('.with-wave').waitFor();
    await tabTitle('Track 1.wav · Lunaris');
    await button('Pause audio').click();
    await tabTitle('Lunaris');
    const seek = label('Seek audio');
    const position = Number(await seek.inputValue());
    await seek.press('ArrowRight');
    assert.equal(Number(await seek.inputValue()), position + 1);
    await volume.press('Home');
    await checkSound(100, true);
    await volume.press('ArrowRight');
    await checkSound(1);
    await volume.fill('42');
    await checkSound(42);
    assert.equal(Number(await seek.inputValue()), position + 1);
    await capture('playlist');
    await button('Mute audio').click();
    await page.keyboard.press('Escape');
    await button('Play audio').click();
    await entry('Photos').click();
    await button('Pause audio').waitFor();
    await button('Next track').click();
    await page.locator('.now-playing').getByText('Track 2.wav').waitFor();
    await tabTitle('Track 2.wav · Lunaris');
    await checkSound(42, true);
    await button('Unmute audio').click();
    await checkSound(42);
    await page.emulateMedia({ colorScheme: 'dark' });
    await button('Grid view').click();
    await capture('dark-grid');
    await page.setViewportSize({ width: 390, height: 764 });
    await capture('mobile');
    await entry('Blue.png').click();
    await capture('mobile-preview');
    await page.setViewportSize({ width: 320, height: 610 });
    await capture('small');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const folding = await button('Close player').evaluate(async (close) => {
        const dock = close.closest('.player-slot');
        close.click();
        await Promise.resolve();
        return dock.inert && !dock.querySelector('audio') && dock.getAnimations().length;
    });
    assert(folding, 'Closing should remove playback immediately while the controls fold away');
    await page.locator('.media-dock').waitFor({ state: 'detached' });
    await tabTitle('Lunaris');
    await page.keyboard.press('Escape');
    await button('Up a folder').click();
    const folder = page.url();
    await entry('Track 1.wav').click();
    await button('Pause audio').waitFor();
    assert.equal(page.url(), folder);
    assert.equal(await page.locator('.preview').count(), 0);
    await checkSound(42);
    await capture('mobile-audio');
    const smallSizes = [
        [320, 568],
        [740, 335],
    ];
    for (const [width, height] of smallSizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => (document.documentElement.style.fontSize = '20px'));
        await capture('audio-' + width);
        for (const control of [seek, volume]) {
            const box = await control.boundingBox();
            assert(box.width >= 44 && box.height >= 44, 'Slider too small');
        }
    }
    await button('Pause audio').click();
    await entry('Track 2.wav').press('Enter');
    await button('Pause audio').waitFor();
    await page.locator('.now-playing').getByText('Track 2.wav').waitFor();
    assert.equal(page.url(), folder);
    await checkSound(42);
    await button('Actions for Track 1.wav').click();
    await action('Preview').click();
    for (const [width, height] of smallSizes) {
        await page.setViewportSize({ width, height });
        const preview = await page.locator('.preview').boundingBox();
        const play = await button('Play').boundingBox();
        assert(play.y >= preview.y && play.y + play.height <= preview.y + preview.height, 'Play clipped');
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));
    await page.setViewportSize({ width: 320, height: 610 });

    await button('Pause audio').click();
    await button('Play').click();
    await button('Pause audio').waitFor();
    await checkSound(42);
    if (external) {
        await button('Play as MP3').click();
        await page.locator('.media-dock audio[src*="/stream?audio=1"]').waitFor({ state: 'attached' });
        await button('Pause audio').waitFor();
        assert(await label('Seek audio').isDisabled());
        await page.keyboard.press('Escape');
        await entry('Track 3.aiff').click();
        await page.locator('.now-playing').getByText('Track 3.aiff').waitFor();
        await button('Pause audio').waitFor();
        assert(await label('Seek audio').isDisabled());
        await checkSound(42);
        await page.waitForFunction(() => document.querySelector('.media-dock audio').currentTime > 1);
        await restored('Track 3.aiff');
        await page.locator('.media-dock audio[src*="startMs="]').waitFor({ state: 'attached' });
        const start = await audio.evaluate((el) => Number(new URL(el.src).searchParams.get('startMs')));
        assert(start >= 1000);
        const resumed = page.waitForRequest((req) => req.url().endsWith('&startMs=' + start));
        await button('Play audio').click();
        await resumed;
        await button('Pause audio').waitFor();
        assert(Number(await seek.inputValue()) >= 1);
        await entry('Clip.mkv').click();
        await capture('mobile-video');
        await page.setViewportSize({ width: 1024, height: 730 });
        const stream = page.waitForResponse((res) => res.url().endsWith('/stream') && res.status() === 200);
        await button('Convert and play').click();
        await stream;
        await button('Audio only').click();
        await page.locator('.now-playing').getByText('Clip.mkv').waitFor();
        await button('Pause audio').waitFor();
        await capture('video');
    }
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1320, height: 840 });
    await button('Close player').click();
    await entry('Session.m3u8').click();
    await button('Play all').click();
    await button('Next track').click();
    await button('Pause audio').waitFor();
    await seek.fill('11');
    await page.waitForFunction(() => document.querySelector('.media-dock audio').currentTime > 11.3);
    const before = await audio.evaluate((el) => el.currentTime);
    await restored('Track 2.wav');
    await tabTitle('Lunaris');
    await page.locator('.now-playing').getByText('2 of 2').waitFor();
    await page.waitForFunction(() => document.querySelector('.media-dock audio').readyState >= 1);
    const after = await audio.evaluate((el) => el.currentTime);
    assert(Math.abs(before - after) < 0.5, 'Playing position lost on reload: ' + before + ' to ' + after);
    await button('Play audio').click();
    await button('Pause audio').waitFor();
    // WebKit rounds the seek position when playback resumes. Wait for the clock to advance.
    await page.waitForFunction(
        (after) => document.querySelector('.media-dock audio').currentTime > after,
        after,
    );
    await button('Previous track').click();
    await page.locator('.now-playing').getByText('Track 1.wav').waitFor();
    await button('Pause audio').waitFor();
    await button('Close player').click();
    await page.keyboard.press('Escape');
    await page.reload();
    await entry('Track 1.wav').waitFor();
    assert.equal(await audio.count(), 0);
    const search = label('Search files');
    await search.fill('Track 2');
    await label('Select Track 1.wav').waitFor({ state: 'hidden' });
    await button('Actions for Track 2.wav').click();
    await action('Play').click();
    await button('Pause audio').waitFor();
    assert.equal(await search.inputValue(), 'Track 2');
    await search.press('Escape');
    await button('Close player').click();
    await button('Actions for Track 1.wav').click();
    await action('Add to favourites').click();
    await page.getByText('Added to favourites', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Favourites', exact: true }).click();
    await button('Projects / Track 1.wav').click();
    await button('Pause audio').waitFor();
    assert.equal(page.url(), url + '/favourites');
    await tabTitle('Track 1.wav · Favourites · Lunaris');
    await checkSound(42);
    await button('Mute audio').click();
    await button('Pause audio').click();
    await seek.fill('17');
    await restored('Track 1.wav');
    await tabTitle('Favourites · Lunaris');
    await page.waitForFunction(() => document.querySelector('.media-dock audio').currentTime === 17);
    await checkSound(42, true);
    await button('Unmute audio').click();
    await checkSound(42);
    await restored('Track 1.wav');
    await button('Play audio').click();
    await button('Pause audio').waitFor();
    assert(await audio.evaluate((el) => el.currentTime >= 17));
    await checkSound(42);
    const password = 'A-test-only-password!';
    const { id: principal } = await api('admin/user', { name: 'viewer', password });
    await api('admin/grant', { id: vid, principal, rights: 1 });
    const viewer = await makePage();
    const reply = await viewer.request.post(url + '/api/v1/login', {
        headers: { 'X-Lunaris': '1' },
        data: { name: 'viewer', password },
    });
    assert(reply.ok());
    const denied = [];
    viewer.on('request', (req) => {
        if (/\/(thumbnail|metadata|stream|waveform|playlist)(\?|$)|\?preview/.test(req.url()))
            denied.push(req.url());
    });
    await viewer.goto(url);
    await viewer.getByRole('button', { name: 'Projects', exact: true }).first().click();
    await viewer.getByRole('button', { name: 'Track 1.wav', exact: true }).click();
    await viewer.getByText('You can browse names and details.', { exact: false }).waitFor();
    assert.equal(await viewer.locator('.media-dock').count(), 0);
    assert.deepEqual(denied, []);

    // A saved track ID must not bypass a later loss of Read access.
    await api('admin/grant', { id: vid, principal, rights: 3 });
    await viewer.goto(url + '/drive/' + vid);
    await viewer.getByRole('button', { name: 'Track 1.wav', exact: true }).click();
    await viewer.getByRole('button', { name: 'Pause audio' }).waitFor();
    await api('admin/grant', { id: vid, principal, rights: 1 });
    denied.length = 0;
    await viewer.reload();
    await viewer.getByRole('button', { name: 'Track 1.wav', exact: true }).waitFor();
    await viewer.waitForFunction(
        () => !Object.keys(sessionStorage).some((k) => k.startsWith('audio-queue:')),
    );
    assert.equal(await viewer.locator('.media-dock').count(), 0);
    assert.deepEqual(denied, []);
});

await exercise('playing-title', async ({ p, url, storage, api, shot }) => {
    const { settings } = await api('admin/settings');
    settings.Appearance.TabTitle = '{folder} · {app}';
    await api('admin/settings', settings, 'PUT');
    const name = 'Recording.wav';
    const tags = { title: 'Blue {app}', artist: 'The Studio' };
    const track = tags.title + ' — ' + tags.artist + ' · ';
    const button = (name) => p.getByRole('button', { name, exact: true });
    const link = (name) => p.getByRole('link', { name, exact: true });
    const title = (value) => p.waitForFunction((expected) => document.title === expected, value);
    if (external) {
        execFileSync(
            'ffmpeg',
            [
                '-v',
                'error',
                '-i',
                'pipe:0',
                '-metadata',
                'title=' + tags.title,
                '-metadata',
                'artist=' + tags.artist,
                join(storage, name),
            ],
            { input: wav(), timeout: 20000 },
        );
    } else {
        await writeFile(join(storage, name), wav());
    }
    // Hold metadata until playback starts to verify the filename fallback.
    const pending = Promise.withResolvers();
    await p.route('**/files/*/metadata?*', pending.resolve, { times: 1 });
    await p.goto(url);
    await p.locator('.listing').getByRole('button', { name, exact: true }).click();
    await title(name + ' · Projects · Lunaris');
    const request = await pending.promise;
    if (external) await request.continue();
    else await request.fulfill({ json: tags });
    await title(track + 'Projects · Lunaris');
    await p.locator('.person').click();
    await link('Administration').click();
    await link('Branding').click();
    const branding = 'Branding · Administration · Lunaris';
    await title(track + branding);
    const toggle = p.getByLabel('Show song title and artist in the tab title');
    assert(await toggle.isChecked());
    const preview = p.locator('.preview-tab strong');
    assert.equal(await preview.textContent(), '↑ 42% · ' + track + 'Design · Lunaris');
    await shot(p, 'desktop');
    await p.setViewportSize({ width: 375, height: 812 });
    await toggle.scrollIntoViewIfNeeded();
    await toggle.uncheck();
    assert.equal(await preview.textContent(), '↑ 42% · Design · Lunaris');
    await shot(p, 'mobile');
    const saveBar = await p.locator('.save-bar').boundingBox();
    const player = await p.locator('.media-dock').boundingBox();
    assert(saveBar.y + saveBar.height <= player.y, 'Settings obscure the player');
    await button('Save').click();
    await title(branding);
    assert.equal((await api('me')).appearance.ShowNowPlaying, false);
    await toggle.check();
    await button('Save').click();
    await title(track + branding);
    await p.locator('.media-dock audio').evaluate((el) => (el.currentTime = el.duration - 0.2));
    await title(branding);
});
