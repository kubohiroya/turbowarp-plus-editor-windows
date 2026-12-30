import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {commitBeforeLeaving, connectOpenerDocument} from '../dist/opener-document.js';
import {flushPendingSurfaceEdits, pendingSurfaceEdits, unsavedWork} from '../dist/surfaces.js';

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

test('touch input is copied and cancellation reaches the child when construction is supported', () => {
    const {opener, child, view} = windows();
    opener.Touch = class {
        constructor(init: TouchInit) { Object.assign(this, init); }
    };
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const seen: TouchEvent[] = [];
    opener.document.addEventListener('touchend', event => {
        seen.push(event as TouchEvent);
        event.preventDefault();
    });
    const event = new child.TouchEvent('touchend', {
        bubbles: true, cancelable: true, changedTouches: [{identifier: 1, target: view, clientX: 34}]
    });
    view.dispatchEvent(event);
    disconnect();
    assert.equal(seen.length, 1);
    assert.ok(seen[0] instanceof opener.TouchEvent);
    assert.ok(seen[0].changedTouches[0] instanceof opener.Touch);
    assert.equal(seen[0].changedTouches[0].clientX, 34);
    assert.equal(event.defaultPrevented, true);
});

for (const type of ['Touch', 'TouchEvent']) {
    test(`touch stays in the child when WebKit exposes a non-constructible ${type}`, () => {
        const {opener, child, view} = windows();
        const errors: string[] = [];
        child.addEventListener('error', event => {
            errors.push(event.message);
            event.preventDefault();
        });
        opener.Touch = class {};
        opener[type] = class {
            constructor() { throw new opener.TypeError('Illegal constructor'); }
        };
        const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
        let forwarded = 0;
        opener.document.addEventListener('touchstart', () => forwarded++);
        const event = new child.TouchEvent('touchstart', {
            bubbles: true, cancelable: true, touches: [{identifier: 1, target: view}]
        });
        view.dispatchEvent(event);
        disconnect();
        assert.deepEqual(errors, []);
        assert.equal(forwarded, 0);
        assert.equal(event.defaultPrevented, false);
    });
}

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

// jsdom has no layout. This observer reports what it observes when the test says a frame has passed.
function withResizeObserver(window: InstanceType<typeof JSDOM>['window']) {
    const observers = new Set<{targets: Set<Element>; pending: Set<Element>; callback: ResizeObserverCallback}>();
    Object.assign(window, {ResizeObserver: class {
        targets = new Set<Element>();
        pending = new Set<Element>();
        callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
            this.callback = callback;
            observers.add(this);
        }
        observe(target: Element) { this.targets.add(target); this.pending.add(target); }
        unobserve(target: Element) { this.targets.delete(target); this.pending.delete(target); }
        disconnect() { this.targets.clear(); this.pending.clear(); }
    }});
    return {
        resize(target: Element) {
            for (const observer of observers) if (observer.targets.has(target)) observer.pending.add(target);
        },
        frame() {
            for (const observer of observers) {
                const entries = [...observer.pending].map(target => ({target}) as ResizeObserverEntry);
                observer.pending.clear();
                if (entries.length) observer.callback(entries, observer as unknown as ResizeObserver);
            }
        }
    };
}

function drawnCanvas(document: Document, resize = true) {
    const canvas = document.createElement('canvas');
    if (resize) canvas.setAttribute('resize', 'true');
    const pixel = {};
    const drawn: unknown[] = [];
    canvas.getContext = (() => ({getImageData: () => pixel, putImageData: (data: unknown) => drawn.push(data)})) as never;
    return {canvas, pixel, drawn};
}

test('a canvas that follows the window size follows its size in the other window, and again when it returns', async () => {
    const {opener, child, view} = windows();
    const openerLayout = withResizeObserver(opener);
    const childLayout = withResizeObserver(child);
    let resizes = 0;
    opener.addEventListener('resize', () => resizes++);
    const {canvas, pixel, drawn} = drawnCanvas(opener.document);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    childLayout.frame();
    assert.equal(resizes, 0);

    // Moving it there is a change of size, and it has to be drawn on to show there.
    view.append(child.document.adoptNode(canvas));
    await settle();
    childLayout.frame();
    assert.equal(resizes, 1);
    assert.deepEqual(drawn, [pixel]);

    childLayout.resize(canvas);
    childLayout.frame();
    assert.equal(resizes, 2);
    assert.equal(drawn.length, 1);

    // The panel returns after the connection has ended.
    disconnect();
    opener.document.body.append(opener.document.adoptNode(canvas));
    openerLayout.frame();
    assert.equal(resizes, 3);
    assert.equal(drawn.length, 2);
    openerLayout.resize(canvas);
    openerLayout.frame();
    childLayout.resize(canvas);
    childLayout.frame();
    assert.equal(resizes, 3);
});

test('a canvas that returns while the other window stays open is updated in the opener', async () => {
    const {opener, child, view} = windows();
    const openerLayout = withResizeObserver(opener);
    withResizeObserver(child);
    let resizes = 0;
    opener.addEventListener('resize', () => resizes++);
    const {canvas, drawn} = drawnCanvas(child.document);
    view.append(canvas);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    opener.document.body.append(opener.document.adoptNode(canvas));
    await settle();
    openerLayout.frame();
    assert.equal(resizes, 1);
    assert.equal(drawn.length, 1);
    disconnect();
});

test('a canvas that keeps its own size does not resize the opener', async () => {
    const {opener, child, view} = windows();
    withResizeObserver(opener);
    const childLayout = withResizeObserver(child);
    let resizes = 0;
    opener.addEventListener('resize', () => resizes++);
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const {canvas, drawn} = drawnCanvas(child.document, false);
    view.append(canvas);
    await settle();
    childLayout.frame();
    assert.equal(resizes, 0);
    assert.equal(drawn.length, 0);
    disconnect();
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

test('typed text is committed in every window before the page decides whether to warn', async () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    let changed = false;
    const asked: boolean[] = [];
    // The GUI's own handler is there first.
    opener.onbeforeunload = () => changed ? true : undefined;
    const stop = commitBeforeLeaving(opener as unknown as Window);
    const inputs = [opener.document.body, view].map(parent => {
        const input = parent.appendChild(parent.ownerDocument!.createElement('input'));
        input.addEventListener('blur', () => { changed = true; });
        return input;
    });
    for (const input of inputs) {
        changed = false;
        input.focus();
        const event = new opener.Event('beforeunload', {cancelable: true});
        opener.dispatchEvent(event);
        asked.push(event.defaultPrevented);
        assert.equal(changed, true);
        // Safari does not ask when the focus moves back before the page is left; typing goes on after that.
        assert.notEqual(input.ownerDocument.activeElement, input);
        await new Promise(resolve => setTimeout(resolve));
        assert.equal(input.ownerDocument.activeElement, input);
        input.blur();
    }
    assert.deepEqual(asked, [true, true]);

    changed = false;
    stop();
    inputs[0].focus();
    opener.dispatchEvent(new opener.Event('beforeunload', {cancelable: true}));
    assert.equal(changed, false);
    disconnect();
});

test('typed text that is not committed yet is warned about at once, and committed after that', async () => {
    const {opener, child, view} = windows();
    const disconnect = connectOpenerDocument(child.document, {opener: opener.document});
    const stop = commitBeforeLeaving(opener as unknown as Window);
    const committed: string[] = [];
    // Dockview closes its windows here, which takes a while.
    let others = 0;
    opener.addEventListener('beforeunload', () => { others++; });
    const leave = () => {
        const event = new opener.Event('beforeunload', {cancelable: true});
        opener.dispatchEvent(event);
        return event.defaultPrevented;
    };
    for (const parent of [opener.document.body, view]) {
        committed.length = 0;
        const input = parent.appendChild(parent.ownerDocument!.createElement('input'));
        // As React 16 keeps the handlers of an element.
        Object.assign(input, {__reactEventHandlers$test: {onBlur() {}}});
        input.addEventListener('blur', () => committed.push(input.value));
        input.focus();
        input.value = 'typed';
        assert.equal(leave(), true);
        // Safari does not wait for a page that draws itself again first.
        assert.deepEqual([committed, others], [[], 0]);
        await new Promise(resolve => setTimeout(resolve));
        // The person stayed, so the windows stay as well.
        assert.deepEqual([committed, others], [['typed'], 0]);
        await new Promise(resolve => setTimeout(resolve));
        assert.equal(input.ownerDocument.activeElement, input);

        // It is committed now, so the editor's own handler decides.
        assert.equal(leave(), false);
        assert.equal(others, 1);
        await new Promise(resolve => setTimeout(resolve));

        // The page really goes: the others still hear of it, once.
        input.value = 'typed again';
        assert.equal(leave(), true);
        opener.dispatchEvent(new opener.Event('pagehide'));
        assert.equal(others, 2);
        await new Promise(resolve => setTimeout(resolve));
        assert.deepEqual([committed.at(-1), others], ['typed again', 2]);
        others = 0;
        input.remove();
    }
    // A search, or a field that does nothing when it loses the focus, is no reason to warn.
    for (const properties of [{type: 'search', __reactEventHandlers$test: {onBlur() {}}}, {}]) {
        const field = Object.assign(view.appendChild(child.document.createElement('input')), properties);
        field.focus();
        field.value = 'typed';
        assert.equal(leave(), false);
        await new Promise(resolve => setTimeout(resolve));
        field.remove();
    }
    stop();
    disconnect();
});

test('the other listeners hear of leaving a changed project only when the page really goes', () => {
    const {opener} = windows();
    let changed = true;
    let others = 0;
    opener.onbeforeunload = () => changed ? true : undefined;
    const stop = commitBeforeLeaving(opener as unknown as Window);
    opener.addEventListener('beforeunload', () => { others++; });
    const leave = () => {
        const event = new opener.Event('beforeunload', {cancelable: true});
        opener.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.deepEqual([leave(), others], [true, 0]);
    // The person stayed, and leaves later.
    assert.deepEqual([leave(), others], [true, 0]);
    opener.dispatchEvent(new opener.Event('pagehide'));
    opener.dispatchEvent(new opener.Event('pagehide'));
    assert.equal(others, 1);

    // Stayed, saved, and left without a warning: the listeners hear it at once and not again.
    assert.deepEqual([leave(), others], [true, 1]);
    changed = false;
    assert.deepEqual([leave(), others], [false, 2]);
    opener.dispatchEvent(new opener.Event('pagehide'));
    assert.equal(others, 2);
    stop();
});

test('leaving with other unsaved work warns, and the other listeners hear of it only when the page really goes', () => {
    const {opener} = windows();
    const stop = commitBeforeLeaving(opener as unknown as Window);
    let others = 0;
    let dirty = false;
    opener.addEventListener('beforeunload', () => { others++; });
    const forget = [unsavedWork.register(() => false), unsavedWork.register(() => dirty)];
    const leave = () => {
        const event = new opener.Event('beforeunload', {cancelable: true});
        opener.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.deepEqual([leave(), others], [false, 1]);
    dirty = true;
    assert.deepEqual([leave(), others], [true, 1]);
    opener.dispatchEvent(new opener.Event('pagehide'));
    assert.equal(others, 2);
    for (const run of forget) run();
    assert.deepEqual([leave(), others], [false, 3]);
    stop();
});

test('a failing collector does not keep the others from running before leaving', () => {
    const {opener} = windows();
    const stop = commitBeforeLeaving(opener as unknown as Window);
    let collected = 0;
    const forget = [
        pendingSurfaceEdits.register(() => { throw new Error('sync'); }),
        pendingSurfaceEdits.register(async () => { throw new Error('async'); }),
        pendingSurfaceEdits.register(() => { collected++; })
    ];
    opener.dispatchEvent(new opener.Event('beforeunload'));
    assert.equal(collected, 1);
    for (const stopSource of forget) stopSource();
    stop();
});

test('an input of the editor itself is committed before saving, and keeps the focus', async () => {
    const {opener} = windows();
    const stop = commitBeforeLeaving(opener as unknown as Window);
    const input = opener.document.body.appendChild(opener.document.createElement('input'));
    const committed: string[] = [];
    input.addEventListener('blur', () => committed.push(input.value));
    input.focus();
    input.value = 'typed';
    await flushPendingSurfaceEdits();
    assert.deepEqual(committed, ['typed']);
    assert.equal(opener.document.activeElement, input);

    // The person is working in another window, which keeps the focus.
    opener.document.hasFocus = () => false;
    await flushPendingSurfaceEdits();
    assert.deepEqual(committed, ['typed']);

    stop();
    assert.equal(pendingSurfaceEdits.size, 0);
});

test('saving leaves a button of the editor alone', async () => {
    const {opener} = windows();
    const stop = commitBeforeLeaving(opener as unknown as Window);
    const button = opener.document.body.appendChild(opener.document.createElement('button'));
    let blurred = 0;
    button.addEventListener('blur', () => blurred++);
    button.focus();
    await flushPendingSurfaceEdits();
    assert.equal(blurred, 0);
    stop();
});
