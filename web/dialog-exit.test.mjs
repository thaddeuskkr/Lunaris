import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('dialog-exit', async ({ p, api, url, vid, storage }) => {
    const { id } = await api('admin/user', { name: 'reader', password: 'temporary reader password' });
    const files = ['A.txt', 'B.txt', 'C.txt'].map((name) => ({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(name),
    }));
    await mkdir(join(storage, 'Prints'));
    for (const file of files) await writeFile(join(storage, 'Prints', file.name), file.buffer);
    const { items } = await api('files?volume=' + vid);
    await api('direct-shares', { ids: [items[0].ID], recipients: [id], rights: { [id]: 1 } });
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await p.goto(url + '/drive/' + vid);
    const button = (name) => p.getByRole('button', { name, exact: true });
    async function checkExit(title, action, update) {
        const dialog = p.getByRole('dialog', { name: title, exact: true });
        await dialog.waitFor();
        await p.waitForFunction(() => document.querySelector('dialog[open]')?.getAnimations().length === 0);
        const exit = await dialog
            .getByRole('button', { name: action, exact: true })
            .evaluateHandle(async (el) => {
                const panel = el.closest('dialog');
                el.click();
                await Promise.resolve();
                const shade = document.querySelector('.dialog-shade');
                const animations = [...panel.getAnimations(), ...shade.getAnimations()];
                for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = animation.effect.getTiming().duration / 2;
                }
                return { panel, shade, animations };
            });
        await update();
        const steady = await exit.evaluate(({ panel, shade, animations }) => {
            const opacity = +getComputedStyle(shade).opacity;
            const intact =
                panel.inert &&
                shade.isConnected &&
                opacity > 0 &&
                opacity < 1 &&
                animations.every((animation) => animation.playState === 'paused');
            for (const animation of animations) animation.play();
            return intact;
        });
        await exit.dispose();
        assert(steady, title + ' restarted its fade during a workspace update');
        await p.waitForFunction(() => !document.querySelector('dialog, .dialog-shade'));
    }

    for (const [name, title] of [
        ['Share', 'Share folder'],
        ['Delete', 'Delete folder?'],
    ]) {
        await button('Actions for Prints').click();
        await p.getByRole('menuitem', { name, exact: true }).click();
        await checkExit(title, 'Cancel', () => button('Toggle details').click());
    }
    await p.locator('.listing .filename').filter({ hasText: 'Prints' }).click();
    await button('A.txt').waitFor();
    await p.locator('.body > input[type=file]').first().setInputFiles(files);
    await checkExit('Review sharing changes', 'Upload', () =>
        p.getByText('Identical file already present', { exact: true }).waitFor(),
    );
});
