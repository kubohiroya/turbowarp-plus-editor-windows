import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

test('the public DOM entry needs no React and shares dialog identity with the package root', async () => {
    const hooks = registerHooks({resolve(specifier, context, next) {
        assert.doesNotMatch(specifier, /^react(?:-dom)?(?:\/|$)/);
        return next(specifier, context);
    }});
    const dom = await import('@kubohiroya/turbowarp-plus-editor-windows/dialog').finally(() => hooks.deregister());
    const root = await import('@kubohiroya/turbowarp-plus-editor-windows');
    assert.equal(dom.createPlusDialog, root.createPlusDialog);
    assert.equal(dom.dialogAction, root.dialogAction);
    assert.equal(dom.dialogActions, root.dialogActions);
    for (const html of ['<body></body>', '<body><span id="tw-plus-dialog-title-1"></span></body>']) {
        const {window} = new JSDOM(html);
        const {document} = window;
        const first = dom.createPlusDialog(document, {title: 'Folder', closeLabel: 'Close'});
        const second = root.createPlusDialog(document, {title: 'Other', closeLabel: 'Close'});
        assert.notEqual(first.title.id, second.title.id);
        for (const frame of [first, second]) {
            frame.showModal();
            assert.equal(document.getElementById(frame.dialog.getAttribute('aria-labelledby')!), frame.title);
        }
        second.close();
        first.close();
        window.close();
    }
});
