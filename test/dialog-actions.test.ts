import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {dialogAction} from '../dist/dialog-actions.js';

test('a close action shows one cross but keeps its accessible name and handler', () => {
    const dom = new JSDOM('<button type="button">閉じる</button><button type="button">Cancel</button>');
    const [close, cancel] = dom.window.document.querySelectorAll('button');
    let closed = false;
    close.addEventListener('click', () => {closed = true;});
    assert.equal(dialogAction(close, 'close'), close);
    dialogAction(close, 'close');
    assert.equal(close.textContent, '×');
    assert.equal(close.getAttribute('aria-label'), '閉じる');
    assert.equal(close.type, 'button');
    close.click();
    assert.equal(closed, true);
    assert.equal(dialogAction(cancel, 'cancel').textContent, 'Cancel');
    dom.window.close();
});
