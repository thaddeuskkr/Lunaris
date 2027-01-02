// Run from web/ after rebuilding ../lunaris. Uses a disposable local workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envEnabled, exercise } from './testserver.mjs';

const external = envEnabled('MEDIA_TOOLS_TEST');
process.env.LUNARIS_MEDIA_TOOLS = String(external);

// A synthetic PCM fixture with one isolated sample in each 1/160th segment.
function wav(seconds = 30) {
    const data = Buffer.alloc(44 + 16000 * seconds);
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
    for (let i = 0; i < 160; i++) data.writeUInt16LE(1000 + ((i * 1571) % 30000), 44 + i * 100 * seconds);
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
        assert(await page.locator('.video-preview video').evaluate((el) => el.paused && !el.autoplay));
        await page.keyboard.press('k');
        await button('Play audio').waitFor();
        await page.keyboard.press('k');
        await button('Pause audio').waitFor();
        const video = page.locator('.video-preview video');
        await video.press('m');
        assert(await video.evaluate((el) => el.muted));
        await checkSound(42);
        await video.press('k');
        await page.waitForFunction(() => !document.querySelector('.video-preview video').paused);
        await button('Play audio').waitFor();
        await video.press('k');
        await page.waitForFunction(() => document.querySelector('.video-preview video').paused);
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

await exercise('media-keys', async ({ p, url, storage, shot, vid }) => {
    for (const name of ['A.wav', 'B.wav', 'C.wav']) await writeFile(join(storage, name), wav());
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const key = (name) => p.keyboard.press(name);
    const audio = p.locator('.media-dock audio');
    const seek = p.getByLabel('Seek audio');
    const volume = p.getByLabel('Volume', { exact: true });
    const entry = button('A.wav');
    await entry.press('Enter');
    await button('Pause audio').waitFor();
    await key('k');
    await button('Play audio').waitFor();
    await seek.fill('7');
    await key('l');
    assert.equal(await seek.inputValue(), '17');
    await key('j');
    assert.equal(await seek.inputValue(), '7');
    await key('ArrowRight');
    assert.equal(await seek.inputValue(), '8');
    await key('Space');
    await button('Pause audio').waitFor();
    await key('Space');
    await button('Play audio').waitFor();
    await key('-');
    assert.equal(await volume.inputValue(), '95');
    await p.locator('.media-volume[data-open]').waitFor();
    await key('=');
    assert.equal(await volume.inputValue(), '100');
    await key('m');
    assert(await audio.evaluate((a) => a.muted));
    await key('m');
    assert(await audio.evaluate((a) => !a.muted));
    await key('s');
    assert.equal(await button('Shuffle').getAttribute('aria-pressed'), 'true');
    await key('s');
    await p.keyboard.down('r');
    await p.keyboard.down('r');
    await p.keyboard.up('r');
    await button('Repeat all').waitFor();
    await key('r');
    await button('Repeat one').waitFor();
    await key('r');
    await button('Repeat').waitFor();
    await button('Next track').focus();
    await key('Shift+n');
    await p.locator('.now-playing').getByText('B.wav').waitFor();
    assert(await button('Next track').evaluate((el) => el === document.activeElement));
    await key('Shift+p');
    await p.locator('.now-playing').getByText('A.wav').waitFor();
    await button('Pause audio').waitFor();
    await key('k');
    await button('Play audio').waitFor();
    await entry.press('Space');
    assert(await p.getByLabel('Select A.wav', { exact: true }).isChecked());
    assert(await audio.evaluate((a) => a.paused));
    await key('Escape');
    await button('Actions for A.wav').click();
    await p.getByRole('menuitem', { name: 'Preview', exact: true }).waitFor();
    await key('m');
    assert(await audio.evaluate((a) => !a.muted));
    await key('Escape');
    await p.getByLabel('Search files').pressSequentially('kjlsmrq-=');
    assert.equal(await p.getByLabel('Search files').inputValue(), 'kjlsmrq-=');
    assert(await audio.evaluate((a) => a.paused && !a.muted && a.volume === 1));
    assert.equal(await button('Shuffle').getAttribute('aria-pressed'), 'false');
    await button('Repeat').waitFor();
    await p.getByLabel('Search files').press('Escape');
    await p.setViewportSize({ width: 375, height: 667 });
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await button('Play audio').focus();
    await key('q');
    const queue = p.getByRole('dialog', { name: 'Playback queue' });
    await queue.locator('[aria-current=true]').waitFor();
    await key('q');
    await queue.waitFor({ state: 'hidden' });
    await button('Play audio').focus();
    await key('Shift+n');
    await p.locator('.now-playing').getByText('B.wav').waitFor();
    await button('Pause audio').waitFor();
    await key('ArrowDown');
    await shot(p, 'mobile');
    assert.equal(await volume.inputValue(), '95');
    assert.equal(
        await p.locator('.media-dock').evaluate((el) => el.getAnimations({ subtree: true }).length),
        0,
    );
    await button('Close player').click();
    await key('k');
    assert.equal(await audio.count(), 0);
    await p.goto(url + '/settings/shortcuts');
    await p.locator('.shortcuts').getByText('Playback').scrollIntoViewIfNeeded();
    await shot(p, 'shortcuts');
    assert(await p.locator('.shortcuts').evaluate((el) => el.scrollWidth <= el.clientWidth));
});

await exercise('folder-player', async ({ p, url, storage, shot, vid, makePage }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const playing = (name) => p.locator('.now-playing bdi').getByText(name, { exact: true }).waitFor();
    const entry = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    const audio = p.locator('.media-dock audio');
    await mkdir(join(storage, 'Nested'));
    for (const name of ['A.wav', 'B.wav', 'Z.wav', 'Nested/Other.wav'])
        await writeFile(join(storage, name), wav());
    // Z is beyond the first page. Shuffle should include it but skip other file types and subfolders.
    await Promise.all(
        Array.from({ length: 202 }, (_, i) => writeFile(join(storage, 'Notes' + i + '.txt'), 'notes')),
    );
    await p.goto(url + '/drive/' + vid);
    await entry('B.wav').click();
    await button('Pause audio').waitFor();
    await p.locator('.now-playing').getByText('2 of 3').waitFor();
    await button('Previous track').click();
    await playing('A.wav');
    assert(await button('Previous track').isDisabled());
    await button('Repeat').click();
    await button('Previous track').click();
    await playing('Z.wav');
    await button('Pause audio').waitFor();
    await audio.evaluate((el) => (el.currentTime = el.duration - 0.2));
    await playing('A.wav');
    await button('Repeat all').click();
    await button('Pause audio').waitFor();
    const before = await audio.elementHandle();
    await audio.evaluate((el) => (el.currentTime = el.duration - 0.2));
    await p.waitForFunction((el) => !el.isConnected, before);
    await playing('A.wav');
    await button('Repeat one').click();
    await button('Pause audio').click();
    await button('Shuffle').click();
    assert.equal(await button('Shuffle').getAttribute('aria-pressed'), 'true');
    assert(await audio.evaluate((el) => el.paused));
    const sequence = ['A.wav'];
    for (const n of [2, 3]) {
        await button('Next track').click();
        await p
            .locator('.now-playing')
            .getByText(n + ' of 3')
            .waitFor();
        sequence.push(await p.locator('.now-playing bdi').textContent());
    }
    assert.deepEqual([...sequence].sort(), ['A.wav', 'B.wav', 'Z.wav']);
    assert(await button('Next track').isDisabled());
    await button('Repeat').click();
    await p.reload();
    await playing(sequence[2]);
    assert(await audio.evaluate((el) => el.paused));
    assert.equal(await button('Shuffle').getAttribute('aria-pressed'), 'true');
    await button('Repeat all').waitFor();
    await button('Previous track').click();
    await playing(sequence[1]);
    await button('Previous track').click();
    await playing('A.wav');
    await button('Shuffle').click();
    await button('Next track').click();
    await playing('B.wav');
    const popup = p.locator('.volume-popover');
    await button('Mute audio').hover();
    await p.waitForFunction(
        () => getComputedStyle(document.querySelector('.volume-popover')).opacity === '1',
    );
    await popup.getByLabel('Volume').hover();
    await shot(p, 'volume');
    await p.mouse.move(1, 1);
    await p.waitForFunction(
        () => getComputedStyle(document.querySelector('.volume-popover')).opacity === '0',
    );
    await button('Close player').click();
    const phone = await makePage({
        viewport: { width: 375, height: 667 },
        hasTouch: true,
        storageState: await p.context().storageState(),
    });
    await phone.goto(url + '/drive/' + vid);
    await phone.locator('.listing').getByRole('button', { name: 'A.wav', exact: true }).tap();
    const speaker = phone.getByRole('button', { name: 'Mute audio' });
    const slider = phone.getByLabel('Volume', { exact: true });
    await speaker.tap();
    if (await slider.count()) {
        await phone.waitForFunction(
            () => getComputedStyle(document.querySelector('.volume-popover')).opacity === '1',
        );
        await slider.tap();
        assert(Number(await slider.inputValue()) > 0 && Number(await slider.inputValue()) < 100);
        await shot(phone, 'touch');
        await speaker.tap();
    }
    await phone.getByRole('button', { name: 'Unmute audio' }).waitFor();
    await phone.getByRole('button', { name: 'Next track' }).tap();
    await phone.locator('.now-playing').getByText('B.wav').waitFor();
    await phone.getByRole('button', { name: 'Queue', exact: true }).tap();
    await phone.getByRole('button', { name: 'Move Z.wav up' }).tap();
    await phone.getByRole('button', { name: 'Play Z.wav' }).tap();
    await phone.locator('.now-playing').getByText('Z.wav').waitFor();
    await phone.locator('.queue-row').filter({ hasText: 'Up next' }).getByText('B.wav').waitFor();
});

if (external)
    await exercise('covers', async ({ p, api, url, storage, vid, shot }) => {
        const source = join(storage, 'Source.wav');
        const art = join(storage, 'Art.png');
        await writeFile(source, wav());
        const png = await p.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 480;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#324769';
            ctx.fillRect(0, 0, 480, 480);
            ctx.fillStyle = '#f3b574';
            ctx.beginPath();
            ctx.arc(270, 235, 150, 0, 2 * Math.PI);
            ctx.fill();
            ctx.fillStyle = '#1b2a38';
            for (let i = 0; i < 6; i++) ctx.fillRect(0, 236 + i * 42, 480, 8 + i * 5);
            return canvas.toDataURL().split(',')[1];
        });
        await writeFile(art, Buffer.from(png, 'base64'));
        for (const [ext, codec] of [
            ['flac', 'flac'],
            ['mp3', 'libmp3lame'],
            ['m4a', 'aac'],
        ]) {
            execFileSync(
                'ffmpeg',
                [
                    '-v',
                    'error',
                    '-i',
                    source,
                    '-i',
                    art,
                    '-map',
                    '0:a',
                    '-map',
                    '1:v',
                    '-c:a',
                    codec,
                    '-c:v',
                    'copy',
                    '-disposition:v',
                    'attached_pic',
                    '-metadata',
                    'title=Evening',
                    '-metadata',
                    'artist=The Studio',
                    '-metadata',
                    'album=Field recordings',
                    join(storage, 'Test.' + ext),
                ],
                { timeout: 20000 },
            );
        }
        const { items } = await api('files?volume=' + vid);
        const waves = [];
        p.on('request', (req) => {
            if (req.url().includes('/waveform')) waves.push(req.url());
        });
        for (const file of items.filter((it) => it.Name.startsWith('Test.'))) {
            const meta = await api('files/' + file.ID + '/metadata');
            assert.equal(meta.cover, true, file.Name);
            assert.equal(meta.title, 'Evening');
            assert.equal(meta.artist, 'The Studio');
            assert.equal(meta.album, 'Field recordings');
            assert.equal(meta.width, undefined);
            assert.equal(meta.codec, file.Name.endsWith('m4a') ? 'aac' : file.Name.split('.')[1]);
            const thumbnail = await p.request.get(url + '/api/v1/files/' + file.ID + '/thumbnail');
            assert.equal(thumbnail.status(), 200);
            assert.equal(thumbnail.headers()['content-type'], 'image/jpeg');
        }
        await p.goto(url + '/drive/' + vid);
        const button = (name) => p.getByRole('button', { name, exact: true });
        await button('Test.flac').click();
        await button('Pause audio').waitFor();
        await p.locator('.now-playing').getByText('Evening').waitFor();
        await p
            .locator('.now-playing')
            .getByText(/The Studio · Field recordings/)
            .waitFor();
        await p.waitForFunction(
            () => document.querySelector('.media-dock .album-cover')?.naturalWidth === 320,
        );
        assert.equal(await p.locator('.with-wave').count(), 0);
        assert.deepEqual(waves, []);
        await button('Queue').click();
        await p.waitForFunction(() => {
            const covers = document.querySelectorAll('.queue-song img');
            return covers.length === 3 && [...covers].every((image) => image.naturalWidth === 320);
        });
        await p.locator('.queue-row[aria-current]').getByText('Evening').waitFor();
        await shot(p, 'queue');
        await button('Close queue').click();
        await button('Actions for Test.flac').click();
        await p.getByRole('menuitem', { name: 'Preview', exact: true }).click();
        await p.locator('.preview .album-cover').waitFor();
        await shot(p, 'desktop');
        await p.setViewportSize({ width: 375, height: 730 });
        await p.emulateMedia({ colorScheme: 'dark' });
        await shot(p, 'mobile');
        await p.evaluate(() => (document.documentElement.style.fontSize = '20px'));
        await shot(p, 'mobile-large');
        const preview = await p.locator('.preview').boundingBox();
        const play = await button('Play').boundingBox();
        assert(play.y + play.height <= preview.y + preview.height, 'Player clips the preview at 375px');
        assert(await p.locator('.media-dock').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await button('Pause audio').focus();
        await p.keyboard.press('Shift+p');
        await p.locator('.now-playing').getByText('Source.wav').waitFor();
        await p.locator('.media-dock .with-wave').waitFor();
        await p.locator('.media-dock .album-cover').waitFor({ state: 'detached' });
        await p.keyboard.press('Shift+n');
        await p.keyboard.press('Shift+p');
        await p.keyboard.press('Shift+n');
        await p.locator('.now-playing').getByText('Evening').waitFor();
        await p.waitForFunction(() => {
            const covers = document.querySelectorAll('.media-dock .album-cover');
            return (
                covers.length === 1 && covers[0].naturalWidth && getComputedStyle(covers[0]).opacity === '1'
            );
        });
        assert.equal(await p.locator('.media-dock audio').count(), 1);
        assert.equal(await p.locator('.media-dock .with-wave').count(), 0);
    });

await exercise('playback-queue', async ({ p, url, storage, vid, shot }) => {
    const names = ['A.wav', 'B.wav', 'C.wav', 'D.wav', 'E.wav'];
    for (const name of names) await writeFile(join(storage, name), wav());
    const playlist = '#EXTM3U\n' + 'A.wav\n'.repeat(220) + 'B.wav\nC.wav\nD.wav\n';
    await writeFile(join(storage, 'Long.m3u8'), playlist);
    await p.goto(url + '/drive/' + vid);
    const btn = (name) => p.getByRole('button', { name, exact: true });
    const queue = p.getByRole('dialog', { name: 'Playback queue' });
    const audio = p.locator('.media-dock audio');
    const active = queue.locator('[aria-current=true] bdi');
    const order = () => queue.locator('.queue-song bdi').allTextContents();
    const playing = (name) => p.locator('.now-playing bdi').getByText(name, { exact: true }).waitFor();
    const current = (name) => active.getByText(name, { exact: true }).waitFor();
    await btn('B.wav').click();
    await btn('Pause audio').click();
    await p.getByLabel('Seek audio').fill('12');
    const original = await audio.elementHandle();
    await btn('Queue').click();
    await current('B.wav');
    assert.deepEqual(await order(), names);
    assert.equal(
        await queue.locator('.queue-row').filter({ hasText: 'Up next' }).locator('bdi').textContent(),
        'C.wav',
    );
    await shot(p, 'desktop');
    const first = queue.locator('.queue-row').first();
    const grip = await first.locator('.queue-grip').boundingBox();
    await p.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await p.mouse.down();
    await p.mouse.move(grip.x + grip.width / 2, grip.y + grip.height * 1.5, { steps: 12 });
    await first.getByText('B.wav').waitFor();
    await p.mouse.up();
    await first.focus();
    await p.keyboard.press('Space');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Space');
    assert.deepEqual(await order(), names);
    await p.keyboard.press('Space');
    await p.keyboard.press('ArrowUp');
    assert.equal((await order())[0], 'B.wav');
    await p.keyboard.press('Escape');
    assert.deepEqual(await order(), names);
    await btn('Move B.wav down').click();
    assert.deepEqual(await order(), ['A.wav', 'C.wav', 'B.wav', 'D.wav', 'E.wav']);
    await btn('Remove A.wav from queue').click();
    await current('B.wav');
    assert(await original.evaluate((el) => el.isConnected && el.paused && el.currentTime === 12));
    await p.keyboard.press('s');
    await queue.getByText(/Shuffled/).waitFor();
    const shuffled = await order();
    assert.equal(shuffled[0], 'B.wav');
    await btn('Move ' + shuffled[3] + ' up').click();
    const expected = [shuffled[0], shuffled[1], shuffled[3], shuffled[2]];
    assert.deepEqual(await order(), expected);
    await btn('Remove ' + expected.pop() + ' from queue').click();
    assert.deepEqual(await order(), expected);
    await p.reload();
    await playing('B.wav');
    await p.waitForFunction(() => document.querySelector('.media-dock audio').currentTime === 12);
    assert(await audio.evaluate((el) => el.paused));
    await btn('Queue').click();
    for (const name of expected)
        await queue.getByRole('button', { name: 'Play ' + name, exact: true }).waitFor();
    assert.deepEqual(await order(), expected);
    await p.setViewportSize({ width: 375, height: 667 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await shot(p, 'phone');
    const popup = await queue.boundingBox();
    const player = await p.locator('.media-dock').boundingBox();
    assert(popup.y >= 0 && popup.y + popup.height <= player.y);
    assert(await queue.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await btn('Play ' + expected[1]).click();
    await playing(expected[1]);
    await btn('Pause audio').waitFor();
    await btn('Next track').click();
    await playing(expected[2]);
    await btn('Pause audio').waitFor();
    await btn('Shuffle').click();
    await btn('Queue').click();
    await queue.getByRole('button', { name: 'Play B.wav', exact: true }).waitFor();
    await p.waitForFunction(() => !document.querySelector('.queue-song:disabled'));
    const baseOrder = ['C.wav', 'B.wav', 'D.wav', 'E.wav'].filter((n) => expected.includes(n));
    assert.deepEqual(await order(), baseOrder);
    await btn('Play ' + baseOrder[0]).click();
    await playing(baseOrder[0]);
    await btn('Pause audio').waitFor();
    await btn('Remove ' + baseOrder[0] + ' from queue').click();
    await playing(baseOrder[1]);
    await btn('Pause audio').waitFor();
    await p.keyboard.press('k');
    await btn('Play audio').waitFor();
    await queue.locator('[aria-current=true]').press('Delete');
    await playing(baseOrder[2]);
    assert(await audio.evaluate((el) => el.paused));
    await btn('Remove ' + baseOrder[2] + ' from queue').click();
    await p.locator('.media-dock').waitFor({ state: 'detached' });
    await btn('Long.m3u8').click();
    await p.locator('.playlist-preview [title="B.wav"]').click();
    await btn('Pause audio').waitFor();
    await btn('Queue').click();
    await current('B.wav');
    assert((await queue.locator('.queue-row').count()) < 60);
    await shot(p, 'long');
    await btn('Move B.wav up').click();
    await queue.getByText('220 of 223').waitFor();
    await queue.getByRole('button', { name: 'Remove A.wav from queue' }).last().click();
    await queue.getByText('220 of 222').waitFor();
    await current('B.wav');
    await p.keyboard.press('Escape');
    await queue.waitFor({ state: 'hidden' });
    await btn('Next track').click();
    await playing('C.wav');
    assert.equal(await readFile(join(storage, 'Long.m3u8'), 'utf8'), playlist);
});

await exercise('enqueue', async ({ p, url, storage, other, vid, volumes, shot }) => {
    const button = (name) => p.getByRole('button', { name, exact: true });
    const action = (name) => p.getByRole('menuitem', { name, exact: true });
    const entry = (name) => p.locator('.listing').getByRole('button', { name, exact: true });
    const select = (name) => p.getByLabel('Select ' + name, { exact: true }).check();
    const player = p.locator('.media-dock');
    const audio = player.locator('audio');
    const queue = p.getByRole('dialog', { name: 'Playback queue' });
    async function order() {
        await button('Queue').click();
        await queue.locator('[aria-current=true]').waitFor();
        // A restored queue resolves file IDs as their rows become visible.
        const rows = queue.locator('.queue-song');
        await rows.first().scrollIntoViewIfNeeded();
        await rows.last().scrollIntoViewIfNeeded();
        await p.waitForFunction(() => !document.querySelector('.queue-song:disabled'));
        const names = await queue.locator('.queue-song bdi').allTextContents();
        await button('Close queue').click();
        await queue.waitFor({ state: 'hidden' });
        return names;
    }
    await mkdir(join(storage, 'Album'));
    for (const name of ['A.wav', 'B.wav', 'Z.wav', 'Album/C.wav', 'Album/D.wav'])
        await writeFile(join(storage, name), wav());
    await writeFile(join(storage, 'Album/Notes.txt'), 'notes');
    await writeFile(join(other, 'E.wav'), wav());
    await p.goto(url + '/drive/' + vid);
    await button('Actions for B.wav').click();
    await action('Add to queue').click();
    await button('Play audio').waitFor();
    assert(await audio.evaluate((el) => el.paused));
    assert.deepEqual(await order(), ['B.wav']);
    await button('Close player').click();
    await player.waitFor({ state: 'detached' });

    // Hold the last page to check that explicit appends stay at the end of the folder.
    await Promise.all(
        Array.from({ length: 202 }, (_, i) => writeFile(join(storage, 'Notes' + i + '.txt'), 'notes')),
    );
    let complete;
    const deferred = new Promise((resolve) => {
        complete = resolve;
    });
    await p.route('**/api/v1/files?*audioOnly=1*', async (route) => {
        await deferred;
        await route.continue();
    });
    await p.reload();
    await entry('B.wav').click();
    await button('Pause audio').waitFor();
    await player.locator('.now-playing').getByText('2 of 2').waitFor();
    const original = await audio.elementHandle();
    await entry('Album').click();
    await entry('C.wav').click({ button: 'right' });
    await action('Play next').waitFor();
    await shot(p, 'desktop');
    await action('Add to queue').click();
    complete();
    await player.locator('.now-playing').getByText('2 of 4').waitFor();
    assert.deepEqual(await order(), ['A.wav', 'B.wav', 'Z.wav', 'C.wav']);
    assert(await original.evaluate((el) => el.isConnected && !el.paused));
    await button('Pause audio').click();
    await p.getByLabel('Seek audio').fill('11');
    await button('Shuffle').click();
    const shuffled = await order();
    assert.equal(shuffled[0], 'B.wav');
    await p.setViewportSize({ width: 375, height: 667 });
    await select('C.wav');
    await select('D.wav');
    const more = button('More actions for 2 selected items');
    await more.click();
    await action('Play selection').waitFor();
    await shot(p, 'phone');
    await action('Play next').click();
    await p.getByText('Queued next', { exact: true }).waitFor();
    await shot(p, 'queued');
    assert.deepEqual(await order(), ['B.wav', 'C.wav', 'D.wav', ...shuffled.slice(1)]);
    await more.click();
    await action('Add to queue').click();
    const updated = ['B.wav', 'C.wav', 'D.wav', ...shuffled.slice(1), 'C.wav', 'D.wav'];
    assert.deepEqual(await order(), updated);
    await select('Notes.txt');
    await button('More actions for 3 selected items').click();
    await action('Download archive').waitFor();
    for (const name of ['Play next', 'Add to queue']) assert.equal(await action(name).count(), 0);
    await p.keyboard.press('Escape');
    await p.setViewportSize({ width: 1320, height: 840 });
    // The left pane still has a mixed selection. The context menu belongs to the right pane.
    await button('Split view').click();
    const right = p.getByRole('region', { name: 'Second pane', exact: true });
    await right.getByLabel('Second drive').selectOption(volumes.find((v) => v.Name === 'Second').ID);
    await right.getByRole('button', { name: 'Actions for E.wav', exact: true }).click();
    await action('Play next').click();
    updated.splice(1, 0, 'E.wav');
    assert.deepEqual(await order(), updated);
    assert(await original.evaluate((el) => el.isConnected && el.paused && el.currentTime === 11));
    await p.reload();
    await p.waitForFunction(() => document.querySelector('.media-dock audio')?.currentTime === 11);
    assert.deepEqual(await order(), updated);
    await button('Next track').click();
    await player.locator('.now-playing bdi').getByText('E.wav').waitFor();
    await button('Pause audio').waitFor();
    await button('Shuffle').click();
    assert.deepEqual(await order(), [
        'A.wav',
        'B.wav',
        'E.wav',
        'C.wav',
        'D.wav',
        'Z.wav',
        'C.wav',
        'C.wav',
        'D.wav',
    ]);
    await button('Next track').click();
    await player.locator('.now-playing bdi').getByText('C.wav').waitFor();
});

await exercise('shared-enqueue', async ({ api, vid, url, storage, other, volumes, makePage }) => {
    const reader = { name: 'reader', password: 'temporary reader password' };
    const { id } = await api('admin/user', reader);
    const drive = volumes.find((v) => v.Name === 'Second').ID;
    await mkdir(join(storage, 'Mix', 'Disc'), { recursive: true });
    await writeFile(join(storage, 'Mix', 'Disc', 'Bonus.wav'), wav());
    for (const name of ['First.wav', 'Second.wav']) await writeFile(join(storage, 'Mix', name), wav());
    await writeFile(join(other, 'My.wav'), wav());
    const { items } = await api('files?volume=' + vid);
    const folder = items.find((it) => it.Name === 'Mix');
    await api('direct-shares', { ids: [folder.ID], recipients: [id] });
    await api('admin/grant', { id: drive, principal: id, rights: 1 });
    const p = await makePage();
    const login = await p.request.post(url + '/api/v1/login', {
        headers: { 'X-Lunaris': '1' },
        data: reader,
    });
    assert(login.ok());
    const button = (name) => p.getByRole('button', { name, exact: true });
    const action = (name) => p.getByRole('menuitem', { name, exact: true });
    await p.goto(url + '/drive/' + drive);
    await button('Actions for My.wav').click();
    await action('Details').waitFor();
    assert.equal(await action('Play next').count(), 0);
    assert.equal(await action('Add to queue').count(), 0);
    await api('admin/grant', { id: drive, principal: id, rights: 3 });
    await p.reload();
    await button('Actions for My.wav').click();
    await action('Play next').click();
    await button('Pause audio').click();
    await p.getByRole('link', { name: 'Shared with me', exact: true }).click();
    await p.locator('.received-item').filter({ hasText: 'Mix' }).click();
    await p.getByLabel('Select First.wav', { exact: true }).check();
    await p.getByLabel('Select Second.wav', { exact: true }).check();
    await button('Actions for First.wav').click();
    await action('Add to queue').click();
    await button('Queue').click();
    await p.locator('.queue-row[aria-current]').getByText('My.wav').waitFor();
    assert.deepEqual(await p.locator('.queue-song bdi').allTextContents(), [
        'My.wav',
        'First.wav',
        'Second.wav',
    ]);
    const stored = await p.evaluate(
        () =>
            Object.entries(sessionStorage).find(
                ([key]) => key.startsWith('audio-queue:') && !key.endsWith(':time'),
            )[1],
    );
    assert.equal(JSON.parse(stored).tracks.length, 1);
    assert(!stored.includes('shared:'));
    await button('Play First.wav').click();
    await button('Pause audio').waitFor();
    await p.locator('.now-playing bdi').getByText('First.wav').waitFor();
    assert(await p.locator('.media-dock audio').evaluate((el) => el.src.includes('/direct-shares/')));
    await button('Close queue').click();
    await button('Actions for Disc').click();
    await action('Play next').click();
    await p.getByText('Queued next', { exact: true }).waitFor();
    await button('Next track').click();
    await p.locator('.now-playing bdi').getByText('Bonus.wav').waitFor();
    await button('Pause audio').waitFor();
    assert(
        await p
            .locator('.media-dock audio')
            .evaluate((el) => new URL(el.src).searchParams.get('path') === 'Disc/Bonus.wav'),
    );
    await button('Actions for Mix').click();
    await action('Add to queue').click();
    await p.locator('.now-playing').getByText('3 of 6').waitFor();
});

await exercise('album-queue', async ({ p, api, url, vid, storage, other, volumes, shot }) => {
    for (const folder of ['Album/Bonus', 'Extra', 'Empty', 'Long'])
        await mkdir(join(storage, folder), { recursive: true });
    for (const path of [
        'A.wav',
        'B.wav',
        'Album/01.wav',
        'Album/02.wav',
        'Album/Bonus/Skip.wav',
        'Extra/Third.wav',
    ])
        await writeFile(join(storage, path), wav());
    await writeFile(join(storage, 'Album/notes.txt'), 'notes');
    await writeFile(join(storage, 'Empty/notes.txt'), 'notes');
    await mkdir(join(other, 'Disc'));
    await writeFile(join(other, 'Disc/Track.wav'), wav());
    const short = wav(1);
    await Promise.all(
        Array.from({ length: 201 }, (_, i) => writeFile(join(storage, 'Long', i + '.wav'), short)),
    );
    const button = (name) => p.getByRole('button', { name, exact: true });
    const action = (name) => p.getByRole('menuitem', { name, exact: true });
    const current = p.locator('.now-playing');
    const add = async (name, where = 'Add to queue') => {
        await button('Actions for ' + name).click();
        await action(where).click();
    };
    async function check(expected) {
        await button('Queue').click();
        await p.locator('.queue-row[aria-current]').waitFor();
        assert.deepEqual(await p.locator('.queue-song bdi').allTextContents(), expected);
        await button('Close queue').click();
    }
    const { user } = await api('me');
    await p.goto(url + '/drive/' + vid);
    await p.evaluate(
        (key) => localStorage.setItem(key, JSON.stringify({ sort: 'name', desc: true })),
        'browsing:' + user.ID + ':' + vid + ':Album',
    );
    await add('Empty');
    await p.getByText('No readable audio files found').waitFor();
    assert.equal(await p.locator('.media-dock').count(), 0);
    await button('A.wav').click();
    await button('Pause audio').waitFor();
    const original = await p.locator('.media-dock audio').elementHandle();
    await button('Shuffle').click();
    await p
        .locator('.listing')
        .getByRole('button', { name: 'Album', exact: true })
        .click({ button: 'right' });
    await action('Play next').waitFor();
    assert.equal(await action('Create playlist').count(), 0);
    await shot(p, 'desktop');
    await action('Play next').click();
    await current.getByText('1 of 4').waitFor();
    assert(await original.evaluate((el) => el.isConnected && !el.paused));
    await button('Pause audio').click();
    await p.getByLabel('Seek audio').fill('8');
    const first = ['A.wav', '02.wav', '01.wav', 'B.wav'];
    await check(first);
    await button('Clear selection').click();
    await p.setViewportSize({ width: 375, height: 667 });
    await p.getByLabel('Select Extra', { exact: true }).check();
    await p.getByLabel('Select Album', { exact: true }).check();
    await button('More actions for 2 selected items').click();
    await action('Add to queue').waitFor();
    await shot(p, 'phone');
    await action('Add to queue').click();
    await current.getByText('1 of 7').waitFor();
    await check([...first, 'Third.wav', '02.wav', '01.wav']);
    assert(await original.evaluate((el) => el.isConnected && el.paused && el.currentTime === 8));
    await button('Clear selection').click();

    // A later single track waits for the album. Closing cancels outstanding additions.
    let release;
    const holdAlbum = async () => {
        const pending = new Promise((resolve) => {
            release = resolve;
        });
        await p.route(
            '**/api/v1/files?*audioOnly=1*',
            async (route) => {
                await pending;
                await route.continue();
            },
            { times: 1 },
        );
        await add('Extra');
        await p.getByText('Finding audio files…').waitFor();
    };
    await holdAlbum();
    await add('B.wav');
    release();
    await current.getByText('1 of 9').waitFor();
    await check([...first, 'Third.wav', '02.wav', '01.wav', 'Third.wav', 'B.wav']);
    await holdAlbum();
    await button('Close player').click();
    await p.locator('.media-dock').waitFor({ state: 'detached' });
    release();
    await p.getByText('Finding audio files…').waitFor({ state: 'hidden' });
    assert.equal(await p.locator('.media-dock').count(), 0);

    // A failed second page must not queue the first 200 tracks.
    const pages = [];
    let fail = true;
    await p.route('**/api/v1/files?*audioOnly=1*', async (route) => {
        const query = new URL(route.request().url()).searchParams;
        if (query.get('path') === 'Long') {
            pages.push(!!query.get('cursor'));
            if (fail && query.get('cursor'))
                return route.fulfill({ status: 409, json: { error: 'Album changed' } });
        }
        await route.continue();
    });
    await add('Long');
    await p.locator('.toast [role=alert]').waitFor();
    assert.deepEqual(pages, [false, true]);
    assert.equal(await p.locator('.media-dock').count(), 0);
    fail = false;
    await add('Long');
    await current.getByText('1 of 201').waitFor();
    assert.deepEqual(pages, [false, true, false, true]);
    await button('Play audio').waitFor();
    await p.setViewportSize({ width: 1320, height: 840 });
    await button('Split view').click();
    const right = p.getByRole('region', { name: 'Second pane', exact: true });
    await right.getByLabel('Second drive').selectOption(volumes.find((v) => v.Name === 'Second').ID);
    await right.getByRole('button', { name: 'Actions for Disc', exact: true }).click();
    await action('Play next').click();
    await current.getByText('1 of 202').waitFor();
    await button('Next track').click();
    await current.getByText('Track.wav').waitFor();
    await button('Pause audio').waitFor();
});
