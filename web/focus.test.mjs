import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exercise } from './testserver.mjs';

await exercise('focus', async ({ p, storage, vid, url, makePage, shot }) => {
    await writeFile(join(storage, 'Notes.txt'), 'Notes');
    const drive = url + '/drive/' + vid;
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    async function checkFocus(control, keyboard) {
        await control.waitFor();
        const style = await control.evaluate((el) => {
            const { outlineStyle, boxShadow } = getComputedStyle(el);
            return { focused: el === document.activeElement, outlineStyle, boxShadow };
        });
        assert(style.focused, 'The control must keep real focus');
        assert.equal(style.outlineStyle, keyboard ? 'solid' : 'none');
        if (!keyboard) assert.equal(style.boxShadow, 'none');
    }

    await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await p.goto(drive);
    await button(p, 'Split view').click();
    const select = p.getByLabel('Second drive', { exact: true });
    await select.selectOption({ label: 'Second' });
    // Simulate the native picker returning focus to its select after a click.
    await select.focus();
    await checkFocus(select, false);
    await shot(p, 'pointer');
    await p.keyboard.press('Shift+Tab');
    await p.keyboard.press('Tab');
    await checkFocus(select, true);
    await shot(p, 'keyboard');

    // The menu renders outside the workspace. Arrow navigation should still
    // reveal focus, and a click should return to pointer mode before autofocus.
    await button(p, 'Actions for Notes.txt').click();
    await checkFocus(p.getByRole('menuitem', { name: 'Open', exact: true }), false);
    await p.keyboard.press('ArrowDown');
    await checkFocus(p.getByRole('menuitem', { name: 'Download', exact: true }), true);
    await p.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const name = p.getByRole('textbox', { name: 'File name' });
    await checkFocus(name, false);
    await p.keyboard.type('Draft');
    await checkFocus(name, false);

    const phone = await makePage({
        isMobile: true,
        hasTouch: true,
        viewport: { width: 375, height: 667 },
        storageState: await p.context().storageState(),
    });
    await phone.goto(drive);
    await button(phone, 'Split view').tap();
    await button(phone, 'Search second pane').tap();
    await checkFocus(phone.getByLabel('Search files in second pane'), false);
    await shot(phone, 'touch');
});
