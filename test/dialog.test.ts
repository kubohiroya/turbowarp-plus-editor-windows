import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {confirmDialog, createPlusDialog, dialogAction, PlusDialogActions, PlusDialogFrame} from '../dist/index.js';

const page = () => new JSDOM('<!doctype html><body></body>').window;
const cancelEvent = (window: Window) => new window.Event('cancel', {cancelable: true});

test('the frame has a titled header bar with one × that carries only a translated name', () => {
    const window = page();
    const frame = createPlusDialog(window.document, {title: 'プロジェクト一覧', closeLabel: '閉じる', size: 'large'});
    const {dialog} = frame;
    assert.equal(dialog.className, 'tw-plus-dialog');
    assert.equal(dialog.dataset.size, 'large');
    const heading = dialog.querySelector('header.tw-plus-dialog__header > h2.tw-plus-dialog__title')!;
    assert.equal(heading.textContent, 'プロジェクト一覧');
    assert.equal(dialog.getAttribute('aria-labelledby'), heading.id);
    const close = dialog.querySelector<HTMLButtonElement>('.tw-plus-dialog__header > .tw-plus-dialog__close')!;
    assert.equal(close.type, 'button');
    assert.equal(close.textContent, '');
    assert.equal(close.getAttribute('aria-label'), '閉じる');
    assert.equal(close.title, '閉じる');
    assert.ok(close.querySelector('svg[aria-hidden="true"]'));
    assert.equal(dialog.querySelectorAll('button').length, 1);
    window.close();
});

test('×, Esc and the action row: × and Esc close, the backdrop does not', () => {
    const window = page();
    const frame = createPlusDialog(window.document, {title: 'T', closeLabel: 'Close'});
    const ok = window.document.createElement('button');
    ok.textContent = 'OK';
    const row = frame.actions(dialogAction(ok, 'confirm'));
    assert.equal(row.parentElement, frame.body);
    assert.equal(row.className, 'tw-plus-dialog-actions');
    frame.showModal();
    assert.equal(frame.dialog.parentElement, window.document.body);
    assert.equal(frame.dialog.open, true);
    frame.dialog.click();
    assert.equal(frame.dialog.open, true, 'a click on the dialog or its backdrop keeps it open');
    frame.dialog.querySelector<HTMLButtonElement>('.tw-plus-dialog__close')!.click();
    assert.equal(frame.dialog.open, false);
    frame.showModal();
    const esc = cancelEvent(window);
    frame.dialog.dispatchEvent(esc);
    assert.equal(esc.defaultPrevented, true);
    assert.equal(frame.dialog.open, false);
    window.close();
});

test('onRequestClose takes over × and Esc, and a non-dismissible dialog has no × and ignores Esc', () => {
    const window = page();
    let requests = 0;
    const asking = createPlusDialog(window.document, {title: 'T', closeLabel: 'Close', onRequestClose() {requests++;}});
    asking.showModal();
    asking.dialog.querySelector<HTMLButtonElement>('.tw-plus-dialog__close')!.click();
    asking.dialog.dispatchEvent(cancelEvent(window));
    assert.equal(requests, 2);
    assert.equal(asking.dialog.open, true);

    const blocking = createPlusDialog(window.document, {title: 'Loading', dismissible: false});
    blocking.showModal();
    assert.equal(blocking.dialog.querySelector('.tw-plus-dialog__close'), null);
    blocking.dialog.dispatchEvent(cancelEvent(window));
    assert.equal(blocking.dialog.open, true);
    assert.throws(() => createPlusDialog(window.document, {title: 'T'}), TypeError);
    window.close();
});

test('confirmDialog resolves true only for the confirm button and removes itself', async () => {
    const window = page();
    const open = () => window.document.querySelector<HTMLDialogElement>('dialog.tw-plus-dialog')!;
    const options = {title: '削除しますか？', message: '元に戻せません。', confirmLabel: '削除', cancelLabel: 'キャンセル', closeLabel: '閉じる', destructive: true};

    const confirmed = confirmDialog(window.document, options);
    const buttons = [...open().querySelectorAll<HTMLButtonElement>('.tw-plus-dialog-actions > button')];
    assert.deepEqual(buttons.map(b => [b.textContent, b.dataset.dialogAction]), [['キャンセル', 'cancel'], ['削除', 'delete']]);
    assert.equal(window.document.activeElement, buttons[0]);
    buttons[1].click();
    open().dispatchEvent(new window.Event('close'));
    assert.equal(await confirmed, true);
    assert.equal(window.document.querySelector('dialog'), null);

    for (const dismiss of [
        (dialog: HTMLDialogElement) => dialog.querySelector<HTMLButtonElement>('[data-dialog-action="cancel"]')!.click(),
        (dialog: HTMLDialogElement) => dialog.querySelector<HTMLButtonElement>('.tw-plus-dialog__close')!.click(),
        (dialog: HTMLDialogElement) => dialog.dispatchEvent(cancelEvent(window))
    ]) {
        const answer = confirmDialog(window.document, options);
        const dialog = open();
        dismiss(dialog);
        dialog.dispatchEvent(new window.Event('close'));
        assert.equal(await answer, false);
    }
    window.close();
});

test('the React frame renders the same markup', () => {
    const markup = renderToStaticMarkup(React.createElement(PlusDialogFrame, {
        title: 'AI エージェント設定', closeLabel: '閉じる', size: 'small',
        actions: React.createElement(PlusDialogActions, null, React.createElement('button', {'data-dialog-action': 'cancel'}, 'キャンセル'))
    }, React.createElement('p', null, 'body')));
    assert.match(markup, /^<dialog class="tw-plus-dialog" data-size="small" aria-labelledby="(tw-plus-dialog-title-r\d+)"><header class="tw-plus-dialog__header"><h2 class="tw-plus-dialog__title" id="\1">AI エージェント設定<\/h2><button type="button" class="tw-plus-dialog__close" title="閉じる" aria-label="閉じる"><svg/);
    assert.match(markup, /<div class="tw-plus-dialog__body"><p>body<\/p><div class="tw-plus-dialog-actions"><button data-dialog-action="cancel">キャンセル<\/button><\/div><\/div><\/dialog>$/);
    const blocking = renderToStaticMarkup(React.createElement(PlusDialogFrame, {title: 'Loading', dismissible: false}));
    assert.doesNotMatch(blocking, /tw-plus-dialog__close/);
    // A busy frame keeps its × in place, disabled.
    const busy = renderToStaticMarkup(React.createElement(PlusDialogFrame, {title: 'Merge plans', closeLabel: 'Close', dismissible: false}));
    assert.match(busy, /<button type="button" class="tw-plus-dialog__close" title="Close" aria-label="Close" disabled="">/);
});

test('the frame takes its colours and shape from the GUI modal tokens', async () => {
    const css = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8');
    const rule = (selector: string) => {
        const start = css.indexOf(`\n${selector} {`);
        assert.notEqual(start, -1, selector);
        return css.slice(start, css.indexOf('}', start));
    };
    assert.match(rule('.tw-plus-dialog__header'), /background: var\(--ui-modal-header-background/);
    assert.match(rule('.tw-plus-dialog__header'), /block-size: 3\.125rem/);
    assert.match(rule('.tw-plus-dialog'), /border: 4px solid var\(--ui-white-transparent/);
    assert.match(rule('.tw-plus-dialog'), /border-radius: \.5rem/);
    assert.match(rule('.tw-plus-dialog__close'), /border-radius: 50%/);
});
