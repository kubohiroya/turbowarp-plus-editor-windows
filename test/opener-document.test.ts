import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {connectOpenerDocument} from '../dist/opener-document.js';
import {flushPendingSurfaceEdits, pendingSurfaceEdits} from '../dist/surfaces.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

// Two windows, as the editor and a window it renders views into. Each has its own constructors.
function windows() {
    const opener = new JSDOM('<!doctype html><html><head></head><body></body></html>').window;
    const child = new JSDOM('<!doctype html><html><head></head><body><div id="view"></div></body></html>').window;
    return {opener, child, view: child.document.getElementById('view')!};
}

test('mouse input in the other window is repeated on the opener document', () => {
    const {opener, child, view} = windows();
    const seen: MouseEvent[] = [];
    opener.document.addEventListener('mousemove', event => {
        seen.push(event as MouseEvent);
        event.preventDefault();
    });
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const event = new child.MouseEvent('mousemove', {bubbles: true, cancelable: true, clientX: 12, clientY: 34, buttons: 1});
    view.dispatchEvent(event);
    assert.equal(seen.length, 1);
    assert.ok(seen[0] instanceof opener.MouseEvent);
    assert.deepEqual([seen[0].clientX, seen[0].clientY, seen[0].buttons], [12, 34, 1]);
    // A handler on the opener that cancels the copy cancels the input, as it would in one window.
    assert.equal(event.defaultPrevented, true);

    disconnect();
    view.dispatchEvent(new child.MouseEvent('mousemove', {bubbles: true}));
    assert.equal(seen.length, 1);
});

test('input in the opener document itself is not repeated', () => {
    const {opener} = windows();
    let count = 0;
    opener.document.addEventListener('mouseup', () => count++);
    const disconnect = connectOpenerDocument(opener.document, {opener: opener.document});
    opener.document.body.dispatchEvent(new opener.MouseEvent('mouseup', {bubbles: true}));
    assert.equal(count, 1);
    disconnect();
});

test('a context menu opened from the other window is shown there until it closes', async () => {
    const {opener, child, view} = windows();
    const menu = opener.document.createElement('nav');
    menu.className = 'react-contextmenu';
    menu.innerHTML = '<div class="react-contextmenu-item">large readout</div>';
    opener.document.body.appendChild(menu);
    const keys: number[] = [];
    let mousedowns = 0;
    opener.document.addEventListener('keydown', event => keys.push((event as KeyboardEvent).keyCode));
    opener.document.addEventListener('mousedown', () => mousedowns++);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});

    // Keys are not repeated while no menu is shown here.
    view.dispatchEvent(new child.KeyboardEvent('keydown', {bubbles: true, key: 'Escape', keyCode: 27}));
    view.dispatchEvent(new child.MouseEvent('contextmenu', {bubbles: true}));
    menu.classList.add('react-contextmenu--visible');
    await settle();
    assert.equal(menu.parentNode, child.document.body);

    // Pressing an item does not reach the opener, where it would count as a click outside the menu.
    menu.firstElementChild!.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    assert.equal(mousedowns, 0);
    view.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    assert.equal(mousedowns, 1);
    const escape = new child.KeyboardEvent('keydown', {bubbles: true, key: 'Escape'});
    Object.defineProperty(escape, 'keyCode', {value: 27});
    view.dispatchEvent(escape);
    assert.deepEqual(keys, [27]);

    menu.classList.remove('react-contextmenu--visible');
    await settle();
    assert.equal(menu.parentNode, opener.document.body);
    disconnect();
});

test('a menu shown without a context menu event in the other window stays in the opener', async () => {
    const {opener, child} = windows();
    const menu = opener.document.createElement('nav');
    menu.className = 'react-contextmenu';
    opener.document.body.appendChild(menu);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    menu.classList.add('react-contextmenu--visible');
    await settle();
    assert.equal(menu.parentNode, opener.document.body);
    disconnect();
});

test('a menu shown here goes back to the opener on disconnect', async () => {
    const {opener, child, view} = windows();
    const menu = opener.document.createElement('nav');
    menu.className = 'react-contextmenu';
    opener.document.body.appendChild(menu);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    view.dispatchEvent(new child.MouseEvent('contextmenu', {bubbles: true}));
    menu.classList.add('react-contextmenu--visible');
    await settle();
    assert.equal(menu.parentNode, child.document.body);
    disconnect();
    assert.equal(menu.parentNode, opener.document.body);
});

test('styles the opener adds later are copied and kept in step only when asked', async () => {
    const {opener, child} = windows();
    const present = opener.document.createElement('style');
    present.textContent = '.present {}';
    opener.document.head.appendChild(present);
    const copied = () => [...child.document.head.querySelectorAll('[data-tw-opener-style]')].map(node => node.textContent);

    const plain = connectOpenerDocument(child.document, {opener: opener.document});
    const ignored = opener.document.createElement('style');
    ignored.textContent = '.ignored {}';
    opener.document.head.appendChild(ignored);
    await settle();
    assert.deepEqual(copied(), []);
    plain();

    const disconnect = connectOpenerDocument(child.document, {opener: opener.document, mirrorNewStyles: true});
    const later = opener.document.createElement('style');
    later.textContent = '.paint {}';
    opener.document.head.appendChild(later);
    const notStyle = opener.document.createElement('meta');
    opener.document.head.appendChild(notStyle);
    await settle();
    // The styles present when the window opened are left to whoever copied them then.
    assert.deepEqual(copied(), ['.paint {}']);
    later.textContent = '.paint { color: red }';
    await settle();
    assert.deepEqual(copied(), ['.paint { color: red }']);
    later.remove();
    await settle();
    assert.deepEqual(copied(), []);

    disconnect();
    opener.document.head.appendChild(later);
    await settle();
    assert.deepEqual(copied(), []);
});

test('canvases from the other window count as canvases of the opener while it is connected', () => {
    const {opener, child} = windows();
    const canvas = child.document.createElement('canvas');
    assert.equal(canvas instanceof opener.HTMLCanvasElement, false);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    assert.equal(canvas instanceof opener.HTMLCanvasElement, true);
    assert.equal(opener.document.createElement('canvas') instanceof opener.HTMLCanvasElement, true);
    assert.equal(child.document.createElement('div') instanceof opener.HTMLCanvasElement, false);
    disconnect();
    assert.equal(canvas instanceof opener.HTMLCanvasElement, false);
});

// react-modal adds an element to the opener's body for each dialog, and removes it from there.
function dialogOf(opener: InstanceType<typeof JSDOM>['window']) {
    const dialog = opener.document.createElement('div');
    dialog.className = 'ReactModalPortal';
    dialog.innerHTML = '<div tabindex="-1">Record</div>';
    opener.document.body.appendChild(dialog);
    (dialog.firstChild as HTMLElement).focus();
    return dialog;
}

test('a dialog that opens after input in the other window is shown there until it closes', async () => {
    const {opener, child, view} = windows();
    const button = child.document.createElement('button');
    view.append(button);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    button.focus();
    button.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    button.click();
    const dialog = dialogOf(opener);
    await settle();
    assert.equal(dialog.parentNode, child.document.body);
    assert.equal(child.document.activeElement, dialog.firstChild);

    // react-modal removes it from the opener's body, and focus goes back to where the person was.
    opener.document.body.removeChild(dialog);
    await settle();
    assert.equal(dialog.isConnected, false);
    assert.equal(child.document.activeElement, button);
    assert.equal(Object.hasOwn(opener.document.body, 'removeChild'), false);
    disconnect();
});

test('a dialog that opens after input in the editor stays there', async () => {
    const {opener, child, view} = windows();
    const other = windows().child;
    const stops = [child, other].map(window => connectOpenerDocument(window.document, {opener: opener.document}));
    view.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    opener.document.body.dispatchEvent(new opener.MouseEvent('mousedown', {bubbles: true}));
    // Moving the pointer over the other window is not working in it.
    view.dispatchEvent(new child.MouseEvent('mousemove', {bubbles: true}));
    const dialog = dialogOf(opener);
    await settle();
    assert.equal(dialog.parentNode, opener.document.body);
    dialog.remove();

    // Of two other windows, the one used last shows the dialog.
    view.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    other.document.body.dispatchEvent(new other.MouseEvent('mousedown', {bubbles: true}));
    const second = dialogOf(opener);
    await settle();
    assert.equal(second.parentNode, other.document.body);
    for (const stop of stops) stop();
});

test('a dialog still open when the other window closes stays open in the editor', async () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    view.dispatchEvent(new child.MouseEvent('mousedown', {bubbles: true}));
    const dialog = dialogOf(opener);
    await settle();
    assert.equal(dialog.parentNode, child.document.body);
    disconnect();
    assert.equal(dialog.parentNode, opener.document.body);
    assert.equal(opener.document.activeElement, dialog.firstChild);
    opener.document.body.removeChild(dialog);
    assert.equal(dialog.isConnected, false);
});

test('the save shortcut in the other window reaches the editor, and other keys stay there', () => {
    const {opener, child, view} = windows();
    const seen: string[] = [];
    let handled = true;
    opener.document.addEventListener('keydown', event => {
        // The VM takes keys aimed at the document or its body as input to the project.
        assert.equal(event.target, opener.document.documentElement);
        seen.push(`${event.metaKey ? 'meta' : 'ctrl'}+${event.key}`);
        if (handled) event.preventDefault();
    });
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const press = (init: KeyboardEventInit) => {
        const event = new child.KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init});
        view.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.equal(press({key: 's', metaKey: true}), true);
    assert.equal(press({key: 'S', ctrlKey: true}), true);
    handled = false;
    assert.equal(press({key: 's', ctrlKey: true}), false);
    press({key: 's'});
    press({key: 'z', metaKey: true});
    press({key: 's', metaKey: true, altKey: true});
    assert.deepEqual(seen, ['meta+s', 'ctrl+S', 'ctrl+s']);
    disconnect();
    press({key: 's', metaKey: true});
    assert.equal(seen.length, 3);
});

test('an input in the other window is committed before saving, and keeps the focus', async () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const input = view.appendChild(child.document.createElement('input'));
    const committed: string[] = [];
    input.addEventListener('blur', () => committed.push(input.value));
    input.focus();
    input.value = 'typed';
    await flushPendingSurfaceEdits();
    assert.deepEqual(committed, ['typed']);
    assert.equal(child.document.activeElement, input);

    input.value = 'typed more';
    disconnect();
    assert.deepEqual(committed, ['typed', 'typed more']);
    assert.equal(pendingSurfaceEdits.size, 0);
});

test('an input is committed once when the closing window has already lost its focus state', () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const input = view.appendChild(child.document.createElement('input'));
    let commits = 0;
    input.addEventListener('blur', () => commits++);
    input.focus();
    input.blur = () => {};
    disconnect();
    assert.equal(commits, 1);
});

test('an input is committed in the opener when its window was closed by force', () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const row = view.appendChild(child.document.createElement('p'));
    const input = row.appendChild(child.document.createElement('input'));
    // A window closed by force delivers no events. Its elements work again once they are in the opener.
    const dispatch = input.dispatchEvent;
    input.blur = () => {};
    input.dispatchEvent = event => input.ownerDocument === opener.document && dispatch.call(input, event);
    const committed: string[] = [];
    // React hears the event on the document, and an input for renaming goes away once it is committed.
    opener.document.addEventListener('blur', event => {
        committed.push((event.target as HTMLInputElement).value);
        row.removeChild(input);
    }, true);
    dispatch.call(input, new child.FocusEvent('focus'));
    input.value = 'typed';
    disconnect();
    assert.deepEqual(committed, ['typed']);
    assert.equal(view.parentNode, child.document.body);
    assert.equal(view.ownerDocument, child.document);
    assert.equal(row.childNodes.length, 0);
    assert.equal(opener.document.body.childNodes.length, 0);
});

test('a document whose window was closed by force answers with the opener window until it is disconnected', () => {
    const {opener, child} = windows();
    let own: unknown = child;
    Object.defineProperty(Object.getPrototypeOf(child.document), 'defaultView', {configurable: true, get: () => own});
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    assert.equal(child.document.defaultView, child);
    own = null;
    assert.equal(child.document.defaultView, opener);
    disconnect();
    assert.equal(child.document.defaultView, null);
});
