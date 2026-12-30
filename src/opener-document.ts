import React from 'react';
import ReactDOM from 'react-dom';
import {pendingSurfaceEdits, unsavedWork} from './surfaces.js';

/**
 * Connects a document in another window to the editor document that renders into it.
 *
 * Views moved to another window keep running in the editor's script realm, and parts of the
 * Scratch GUI wait for input on the editor's global `document` and `window`: the sprite list's
 * drag sorting, the paint editor's drawing (paper.js), and the context menus, which are portaled
 * into the editor's `document.body`, as are the GUI's dialogs (react-modal). React 16 also listens per document, and only on the
 * documents where an element with that handler was created. This connection fills those gaps
 * without changing the views:
 *
 * - mouse and touch input in the other document is repeated on the editor document,
 * - React 16 listens on the other document for every event it handles,
 * - a context menu opened from the other document is shown there while it is open,
 * - a dialog of the GUI that opens after input in the other document is shown there until it closes,
 * - Ctrl+S or Cmd+S in the other document reaches the editor's shortcut handler,
 * - an input being typed into there is committed before the project is saved and when the window closes,
 * - the other document still has a window, the editor's, after its own was closed by force,
 * - canvases created in the other document pass `instanceof HTMLCanvasElement` (paper.js checks it),
 * - canvases there that follow the window size (`resize`, as paper.js reads it) follow their size in that window,
 * - optionally, styles the editor adds after the window opened are copied to it.
 */
export interface OpenerDocumentOptions {
    /** The document that renders into `child`. Defaults to the global document. */
    opener?: Document;
    /**
     * Copy `<style>` and stylesheet `<link>` elements the opener adds to its head after this call,
     * and keep them in step. Use it when the styles present at open were copied by someone else.
     */
    mirrorNewStyles?: boolean;
}

const pointerEvents = ['mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
// The class react-contextmenu puts on a menu while it is shown.
const visibleMenu = 'react-contextmenu--visible';
// A menu that becomes visible this long after a context menu event in the other document is its menu.
const menuDelay = 1000;
const mirrored = 'data-tw-opener-style';
// The class react-modal puts on the element it adds to the body for each dialog.
const dialogPortal = 'ReactModalPortal';
// Input that tells which window the person is working in. Moving the pointer over a window does not.
const useEvents = ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown'] as const;
// The document used last, for each opener.
const lastUsed = new WeakMap<Document, Document>();
// Input repeated on an opener, which is not its own.
const repeated = new WeakSet<Event>();

// Every event React 16 handles through a document listener, as element properties.
const reactHandlers = [
    'onClick', 'onContextMenu', 'onDoubleClick', 'onMouseDown', 'onMouseUp', 'onMouseMove', 'onMouseOver',
    'onMouseOut', 'onMouseEnter', 'onMouseLeave', 'onDrag', 'onDragEnd', 'onDragEnter', 'onDragExit', 'onDragLeave',
    'onDragOver', 'onDragStart', 'onDrop', 'onTouchStart', 'onTouchMove', 'onTouchEnd', 'onTouchCancel',
    'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onPointerOver', 'onPointerOut',
    'onPointerEnter', 'onPointerLeave', 'onGotPointerCapture', 'onLostPointerCapture', 'onKeyDown', 'onKeyUp',
    'onKeyPress', 'onFocus', 'onBlur', 'onChange', 'onInput', 'onSubmit', 'onReset', 'onInvalid', 'onSelect',
    'onBeforeInput', 'onCompositionStart', 'onCompositionUpdate', 'onCompositionEnd', 'onCopy', 'onCut', 'onPaste',
    'onWheel', 'onScroll'
];

const isElement = (node: unknown): node is Element =>
    Boolean(node) && (node as Node).nodeType === 1;
const isStyle = (node: Node): node is HTMLStyleElement | HTMLLinkElement => isElement(node) &&
    (node.localName === 'style' || (node.localName === 'link' && /\bstylesheet\b/i.test(node.getAttribute('rel') ?? '')));

function copyMouseEvent(event: MouseEvent, view: Window & typeof globalThis): MouseEvent {
    return new view.MouseEvent(event.type, {
        bubbles: true, cancelable: event.cancelable, view, detail: event.detail,
        screenX: event.screenX, screenY: event.screenY, clientX: event.clientX, clientY: event.clientY,
        ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
        button: event.button, buttons: event.buttons
    });
}

function copyTouchEvent(event: TouchEvent, view: Window & typeof globalThis): TouchEvent | null {
    if (typeof view.Touch !== 'function' || typeof view.TouchEvent !== 'function') return null;
    const touches = (list: TouchList) => Array.from(list, touch => new view.Touch({
        identifier: touch.identifier, target: touch.target, clientX: touch.clientX, clientY: touch.clientY,
        screenX: touch.screenX, screenY: touch.screenY, pageX: touch.pageX, pageY: touch.pageY,
        radiusX: touch.radiusX, radiusY: touch.radiusY, rotationAngle: touch.rotationAngle, force: touch.force
    }));
    try {
        return new view.TouchEvent(event.type, {
            bubbles: true, cancelable: event.cancelable, view, touches: touches(event.touches),
            targetTouches: touches(event.targetTouches), changedTouches: touches(event.changedTouches),
            ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey
        });
    } catch (error) {
        // WebKit can expose Touch or TouchEvent but reject construction. Keep the input in the child.
        if (error instanceof view.TypeError) return null;
        throw error;
    }
}

function copyKeyboardEvent(event: KeyboardEvent, view: Window & typeof globalThis): KeyboardEvent {
    const copy = new view.KeyboardEvent(event.type, {
        bubbles: true, cancelable: event.cancelable, view, key: event.key, code: event.code,
        location: event.location, repeat: event.repeat,
        ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey
    });
    // Menus still read the legacy codes, which the constructor cannot set.
    for (const name of ['keyCode', 'which', 'charCode'] as const) {
        Object.defineProperty(copy, name, {value: event[name]});
    }
    return copy;
}

/** Copy the opener's later styles into `child`. Returns a function that stops copying. */
function mirrorStyles(child: Document, opener: Document): () => void {
    const view = opener.defaultView;
    if (!view?.MutationObserver) return () => {};
    const copies = new Map<Node, Element>();
    const add = (node: HTMLStyleElement | HTMLLinkElement) => {
        if (copies.has(node)) return;
        const copy = child.importNode(node, true) as Element;
        copy.setAttribute(mirrored, '');
        child.head.appendChild(copy);
        copies.set(node, copy);
    };
    const sync = (node: Node | null) => {
        for (let current = node; current; current = current.parentNode) {
            const copy = copies.get(current);
            if (copy) {
                copy.textContent = current.textContent;
                return;
            }
        }
    };
    const observer = new view.MutationObserver(records => {
        for (const record of records) {
            if (record.target === opener.head) {
                record.addedNodes.forEach(node => { if (isStyle(node)) add(node); });
                record.removedNodes.forEach(node => {
                    copies.get(node)?.remove();
                    copies.delete(node);
                });
            } else {
                sync(record.target);
            }
        }
    });
    observer.observe(opener.head, {childList: true, subtree: true, characterData: true});
    return () => {
        observer.disconnect();
        copies.clear();
    };
}

// The other windows whose canvases each opener window accepts as its own.
const canvasRealms = new WeakMap<Window, Set<Window>>();

/**
 * Let `instanceof view.HTMLCanvasElement` accept canvases from `child`'s window. paper.js draws on an
 * offscreen canvas instead of a canvas that fails the check, so the paint editor stays blank when it
 * is first opened in another window.
 */
function acceptCanvases(view: Window & typeof globalThis, child: Window | null): () => void {
    const Canvas = view.HTMLCanvasElement;
    if (!child || !Canvas || (child as Window & typeof globalThis).HTMLCanvasElement === Canvas) return () => {};
    let realms = canvasRealms.get(view);
    if (!realms) {
        const others = realms = new Set();
        canvasRealms.set(view, realms);
        const native = Function.prototype[Symbol.hasInstance];
        Object.defineProperty(Canvas, Symbol.hasInstance, {configurable: true, value(this: unknown, value: unknown) {
            if (native.call(this, value)) return true;
            if (this !== Canvas) return false;
            for (const other of others) {
                try {
                    if (native.call((other as Window & typeof globalThis).HTMLCanvasElement, value)) return true;
                } catch {
                    // A closed window has no constructors left.
                }
            }
            return false;
        }});
    }
    realms.add(child);
    return () => { realms.delete(child); };
}

/**
 * A window closed by force leaves its document without a window until the editor notices and takes the views back.
 * paper.js reads the canvas position from that window on every mouse move in the editor. Answer with the editor's
 * window meanwhile.
 */
function keepWindow(child: Document, view: Window & typeof globalThis): () => void {
    const prototype = Object.getPrototypeOf(child);
    Object.defineProperty(child, 'defaultView', {
        configurable: true, get: () => Reflect.get(prototype, 'defaultView', child) ?? view
    });
    return () => { delete (child as {defaultView?: unknown}).defaultView; };
}

/** Draw one pixel over itself. Chromium shows nothing of a canvas moved to another window until it is drawn on. */
function showAgain(canvas: HTMLCanvasElement): void {
    try {
        const context = canvas.getContext('2d');
        context?.putImageData(context.getImageData(0, 0, 1, 1), 0, 0);
    } catch {
        // An empty canvas has no pixels, and those of a canvas with foreign images cannot be read.
    }
}

/**
 * paper.js sizes a canvas with a `resize` attribute when the opener's window is resized, which says nothing about a
 * canvas in another window. Report a resize there when such a canvas arrives in `child`, changes its size, or returns.
 */
function followCanvasSizes(child: Document, opener: Document, view: Window & typeof globalThis): () => void {
    const childView = child.defaultView as (Window & typeof globalThis) | null;
    if (!childView?.ResizeObserver || !childView.MutationObserver || !view.ResizeObserver) return () => {};
    const canvases = new Set<HTMLCanvasElement>();
    const arrived = new Set<HTMLCanvasElement>();
    const report = (moved: HTMLCanvasElement[]) => {
        view.dispatchEvent(new view.Event('resize'));
        // A canvas that keeps its size is not drawn again by the resize.
        moved.forEach(showAgain);
    };
    // An observer reports every canvas once when it starts, after the layout around it is done.
    const sizes = new childView.ResizeObserver(() => {
        const moved = [...arrived];
        arrived.clear();
        report(moved);
    });
    const returned = new view.ResizeObserver(entries => {
        const home = entries.map(entry => entry.target as HTMLCanvasElement)
            .filter(canvas => canvas.isConnected && canvas.ownerDocument === opener);
        for (const canvas of home) returned.unobserve(canvas);
        if (home.length) report(home);
    });
    const update = () => {
        for (const canvas of canvases) {
            if (canvas.isConnected && canvas.ownerDocument === child) continue;
            canvases.delete(canvas);
            arrived.delete(canvas);
            sizes.unobserve(canvas);
            if (canvas.isConnected && canvas.ownerDocument === opener) returned.observe(canvas);
        }
        for (const canvas of child.querySelectorAll<HTMLCanvasElement>('canvas[resize]')) {
            if (canvases.has(canvas)) continue;
            canvases.add(canvas);
            arrived.add(canvas);
            returned.unobserve(canvas);
            sizes.observe(canvas);
        }
    };
    const content = new childView.MutationObserver(update);
    content.observe(child, {childList: true, subtree: true});
    update();
    return () => {
        content.disconnect();
        sizes.disconnect();
        // The content goes back to the opener only after this.
        for (const canvas of canvases) returned.observe(canvas);
        canvases.clear();
    };
}

// The dialogs of each opener's body that are shown in another window.
const awayDialogs = new WeakMap<HTMLElement, Set<Node>>();

/** react-modal removes a dialog from the opener's body, wherever it is shown. Let that work for `dialog`. */
function removableFromBody(body: HTMLElement, dialog: Node): () => void {
    let away = awayDialogs.get(body);
    if (!away) {
        const dialogs = away = new Set();
        awayDialogs.set(body, dialogs);
        body.removeChild = function<T extends Node>(node: T): T {
            const parent = dialogs.has(node) && node.parentNode;
            return parent && parent !== body ? parent.removeChild(node) :
                Object.getPrototypeOf(body).removeChild.call(body, node);
        };
    }
    away.add(dialog);
    return () => {
        away.delete(dialog);
        if (away.size || awayDialogs.get(body) !== away) return;
        awayDialogs.delete(body);
        delete (body as Partial<HTMLElement>).removeChild;
    };
}

/** Show the dialogs that open after input in `child` there. Returns a function that gives the open ones back. */
function showDialogs(child: Document, opener: Document, view: Window & typeof globalThis): () => void {
    const use = (event: Event) => {
        if (!repeated.has(event)) lastUsed.set(opener, event.currentTarget as Document);
    };
    for (const type of useEvents) {
        child.addEventListener(type, use, true);
        opener.addEventListener(type, use, true);
    }
    const shown = new Map<HTMLElement, {forget(): void; focused: Element | null}>();
    const observer = new view.MutationObserver(records => {
        if (lastUsed.get(opener) !== child) return;
        for (const node of records.flatMap(record => [...record.addedNodes])) {
            if (!isElement(node) || !node.classList.contains(dialogPortal) || node.parentNode !== opener.body) continue;
            const dialog = node as HTMLElement;
            // Moving an element to another document takes the focus from it.
            const inside = dialog.contains(opener.activeElement) ? opener.activeElement as HTMLElement : null;
            shown.set(dialog, {forget: removableFromBody(opener.body, dialog), focused: child.activeElement});
            child.body.appendChild(child.adoptNode(dialog));
            inside?.focus({preventScroll: true});
        }
    });
    observer.observe(opener.body, {childList: true});
    const closed = new (child.defaultView?.MutationObserver ?? view.MutationObserver)(() => {
        for (const [dialog, {forget, focused}] of shown) {
            if (dialog.parentNode === child.body) continue;
            shown.delete(dialog);
            forget();
            if (focused?.isConnected) (focused as HTMLElement).focus?.({preventScroll: true});
        }
    });
    closed.observe(child.body, {childList: true});
    return () => {
        observer.disconnect();
        closed.disconnect();
        for (const type of useEvents) {
            child.removeEventListener(type, use, true);
            opener.removeEventListener(type, use, true);
        }
        if (lastUsed.get(opener) === child) lastUsed.delete(opener);
        for (const [dialog, {forget}] of shown) {
            // A dialog still open, such as a recording, stays open in the editor.
            if (dialog.parentNode === child.body) {
                opener.body.appendChild(opener.adoptNode(dialog));
                // Its keys, such as Escape, work only while the focus is inside.
                dialog.querySelector<HTMLElement>('[tabindex]')?.focus({preventScroll: true});
            }
            forget();
        }
        shown.clear();
    };
}

/**
 * Tell the handlers of `element` in the opener that it lost the focus. All of the content around it moves there
 * for that moment, so that a handler that removes the element finds it where it was.
 */
function blurInOpener(element: HTMLElement, child: Document, view: Window & typeof globalThis): void {
    let content: Node = element;
    while (content.parentNode && content.parentNode !== child.body) content = content.parentNode;
    if (content.parentNode !== child.body) return;
    const place = child.createComment('');
    child.body.replaceChild(place, content);
    const {body} = view.document;
    try {
        body.appendChild(content);
        element.dispatchEvent(new view.FocusEvent('blur'));
    } finally {
        // A handler may have moved the content on already.
        if (content.parentNode === body) child.body.replaceChild(content, place);
        else place.remove();
    }
}

function focusAgain(element: HTMLElement): void {
    if (element.isConnected) element.focus({preventScroll: true});
}

/**
 * Go back to `element` once the person has decided to stay, unless they went elsewhere. Safari does not ask at all
 * when the focus moves back during `beforeunload`.
 */
function focusLater(element: HTMLElement): void {
    setTimeout(() => {
        const {activeElement, body} = element.ownerDocument;
        if (!activeElement || activeElement === body) focusAgain(element);
    });
}

// For each editor window, the checks for text that is typed there and in its other windows but not committed yet.
const typing = new WeakMap<Window, Set<() => boolean>>();

/** Whether React 16 handles `element` losing the focus, as inputs that commit their text then do. */
function commitsOnBlur(element: Element): boolean {
    const key = Object.keys(element).find(name => name.startsWith('__reactEventHandlers$'));
    return Boolean(key && (element as unknown as Record<string, {onBlur?: unknown}>)[key]?.onBlur);
}

/** Let `view` know whether an input in `document` holds typed text that it commits only when it loses the focus. */
function watchTyping(document: Document, view: Window): () => void {
    let input: HTMLInputElement | null = null;
    let committed = '';
    const start = (element: Element | null) => {
        input = element as HTMLInputElement | null;
        committed = input?.value ?? '';
    };
    const focus = (event: Event) => start(event.target as Element);
    const blur = () => start(null);
    const typed = () => Boolean(input && input === document.activeElement && typeof input.value === 'string' &&
        input.type !== 'search' && input.value !== committed && commitsOnBlur(input));
    start(document.activeElement);
    document.addEventListener('focus', focus, true);
    document.addEventListener('blur', blur, true);
    const checks = typing.get(view) ?? new Set();
    typing.set(view, checks);
    checks.add(typed);
    return () => {
        checks.delete(typed);
        document.removeEventListener('focus', focus, true);
        document.removeEventListener('blur', blur, true);
    };
}

/**
 * The inputs of the Scratch GUI keep what is typed until they lose the focus. Commit that text when the
 * project is about to be saved, and when the window closes, which does not always take the focus first.
 */
function commitInputs(child: Document, view: Window & typeof globalThis): () => void {
    let focused: HTMLElement | null = null;
    const focus = (event: Event) => { focused = event.target as HTMLElement; };
    const blur = () => { focused = null; };
    child.addEventListener('focus', focus, true);
    child.addEventListener('blur', blur, true);
    focused = child.activeElement === child.body ? null : child.activeElement as HTMLElement | null;
    const commit = () => {
        const element = focused;
        if (!element) return null;
        element.blur?.();
        // An element of a closed window has no focus left to lose, so its handlers are told directly.
        if (focused) element.dispatchEvent(new view.FocusEvent('blur'));
        // A window closed by force no longer delivers events, not even these.
        if (focused) blurInOpener(element, child, view);
        focused = null;
        return element;
    };
    const forget = pendingSurfaceEdits.register(options => {
        const element = commit();
        // Saving does not interrupt the typing.
        if (element) (options?.leaving ? focusLater : focusAgain)(element);
    });
    return () => {
        forget();
        commit();
        child.removeEventListener('focus', focus, true);
        child.removeEventListener('blur', blur, true);
    };
}

const typedInto = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

/**
 * Commit what is being typed in the editor itself when the project is about to be saved, and warn before the editor
 * closes while text is being typed there or in its other windows, or while there is other `unsavedWork`. The Scratch GUI keeps typed text until the input
 * loses the focus, and Ctrl+S or Cmd+S does not take it; it also decides in `beforeunload` whether to warn. The text
 * would be missing from the file, or lost without a warning.
 *
 * When the page is going to warn, it only asks. Dockview closes its windows on `beforeunload`, although the person may
 * stay, so the other listeners hear of it when the page really goes. Text being typed is committed once the person
 * stays. WebKit also closes the page without a warning when `beforeunload` takes longer than about 50 ms, which the
 * commit, drawing the editor again, and Dockview together can take.
 *
 * Call it once with the editor's window. Returns a function that stops it.
 */
export function commitBeforeLeaving(view: Window = window): () => void {
    const {document} = view;
    const forget = pendingSurfaceEdits.register(options => {
        // A window that lost the focus has already told its input. Saving from another window must not take it back.
        if (!options?.leaving && !document.hasFocus()) return;
        const element = document.activeElement as HTMLElement | null;
        if (!element?.matches(typedInto)) return;
        element.blur();
        (options?.leaving ? focusLater : focusAgain)(element);
    });
    const stopWatching = watchTyping(document, view);
    // Whether the other listeners have yet to hear that the page is left.
    let held = false;
    let delivering = false;
    const deliver = () => {
        if (!held) return;
        held = false;
        delivering = true;
        try {
            view.dispatchEvent(new (view as Window & typeof globalThis).Event('beforeunload', {cancelable: true}));
        } finally {
            delivering = false;
        }
    };
    const collect = () => pendingSurfaceEdits.collectNow();
    // The GUI answers through `onbeforeunload`, which only looks whether the project has changed.
    const unsaved = (event: BeforeUnloadEvent) =>
        (view.onbeforeunload?.(event) ?? null) !== null || event.defaultPrevented || unsavedWork.exists();
    const leave = (event: BeforeUnloadEvent) => {
        if (delivering) return;
        held = false;
        if ([...typing.get(view) ?? []].some(typed => typed()) || unsaved(event)) {
            setTimeout(collect);
        } else {
            collect();
            if (!unsaved(event)) return;
        }
        event.preventDefault();
        // Older browsers ask only for this.
        event.returnValue = true;
        event.stopImmediatePropagation();
        held = true;
    };
    // In the capture phase it runs before the page's own handlers, whichever was added first.
    view.addEventListener('beforeunload', leave, true);
    view.addEventListener('pagehide', deliver, true);
    return () => {
        forget();
        stopWatching();
        view.removeEventListener('beforeunload', leave, true);
        view.removeEventListener('pagehide', deliver, true);
    };
}

/** Make React 16 listen on `child` for every event it handles. */
function listenWithReact(child: Document): () => void {
    if (!/^16\./.test(ReactDOM.version ?? '')) return () => {};
    const container = child.createElement('div');
    container.hidden = true;
    container.setAttribute('aria-hidden', 'true');
    child.body.appendChild(container);
    const noop = () => {};
    // A legacy root's listeners stay on the document after it unmounts, so render it once.
    (ReactDOM as unknown as {render(element: React.ReactElement, container: Element): void})
        .render(React.createElement('div', Object.fromEntries(reactHandlers.map(name => [name, noop]))), container);
    return () => {
        (ReactDOM as unknown as {unmountComponentAtNode(container: Element): boolean}).unmountComponentAtNode(container);
        container.remove();
    };
}

export function connectOpenerDocument(child: Document, {
    opener = document, mirrorNewStyles = false
}: OpenerDocumentOptions = {}): () => void {
    const view = opener.defaultView as (Window & typeof globalThis) | null;
    if (child === opener || !view) return () => {};
    const stops: (() => void)[] = [];
    let menuRequested = -Infinity;
    // Menus from the opener's body that are shown in `child`.
    const menus = new Set<Element>();
    const inMenu = (target: EventTarget | null) => [...menus].some(menu => menu.contains(target as Node));

    const repeat = (event: Event) => {
        if (inMenu(event.target)) return;
        const copy = event.type.startsWith('touch') ?
            copyTouchEvent(event as TouchEvent, view) : copyMouseEvent(event as MouseEvent, view);
        if (!copy) return;
        repeated.add(copy);
        opener.dispatchEvent(copy);
        if (copy.defaultPrevented && event.cancelable) event.preventDefault();
    };
    for (const type of pointerEvents) child.addEventListener(type, repeat, {passive: false});
    stops.push(() => { for (const type of pointerEvents) child.removeEventListener(type, repeat); });

    // While a menu is shown here, keys reach the menu's handlers on the opener.
    const repeatKey = (event: KeyboardEvent) => {
        if (!menus.size) return;
        const copy = copyKeyboardEvent(event, view);
        repeated.add(copy);
        opener.dispatchEvent(copy);
        if (copy.defaultPrevented) event.preventDefault();
    };
    child.addEventListener('keydown', repeatKey);
    stops.push(() => child.removeEventListener('keydown', repeatKey));

    // The browser would save this window's page instead. The copy starts at the root element, because
    // the VM takes keys on the document and its body as input to the project.
    const repeatSave = (event: KeyboardEvent) => {
        if (menus.size || event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) ||
            event.key?.toLowerCase() !== 's') return;
        const copy = copyKeyboardEvent(event, view);
        opener.documentElement.dispatchEvent(copy);
        if (copy.defaultPrevented) event.preventDefault();
    };
    child.addEventListener('keydown', repeatSave);
    stops.push(() => child.removeEventListener('keydown', repeatSave));

    const requestMenu = () => { menuRequested = Date.now(); };
    child.addEventListener('contextmenu', requestMenu, true);
    stops.push(() => child.removeEventListener('contextmenu', requestMenu, true));

    // React removes a menu from the opener's body when its owner unmounts, so each goes back there.
    const returnMenu = (menu: Element) => {
        menus.delete(menu);
        if (menu.parentNode === child.body) opener.body.appendChild(opener.adoptNode(menu));
    };
    if (view.MutationObserver) {
        const observer = new view.MutationObserver(records => {
            for (const record of records) {
                const menu = record.target;
                if (!isElement(menu)) continue;
                const shown = menu.classList.contains(visibleMenu);
                if (shown && !menus.has(menu) && menu.parentNode === opener.body && Date.now() - menuRequested < menuDelay) {
                    menuRequested = -Infinity;
                    menus.add(menu);
                    child.body.appendChild(child.adoptNode(menu));
                } else if (!shown && menus.has(menu)) {
                    returnMenu(menu);
                }
            }
        });
        observer.observe(opener.body, {subtree: true, attributes: true, attributeFilter: ['class']});
        // Menus moved here are outside the opener's body, so watch them where they are now.
        const local = new (child.defaultView?.MutationObserver ?? view.MutationObserver)(records => {
            for (const record of records) {
                const menu = record.target;
                if (isElement(menu) && menus.has(menu) && !menu.classList.contains(visibleMenu)) returnMenu(menu);
            }
        });
        local.observe(child.body, {subtree: true, attributes: true, attributeFilter: ['class']});
        stops.push(() => {
            observer.disconnect();
            local.disconnect();
            for (const menu of [...menus]) returnMenu(menu);
        });
    }

    if (view.MutationObserver) stops.push(showDialogs(child, opener, view));
    stops.push(listenWithReact(child));
    stops.push(acceptCanvases(view, child.defaultView));
    stops.push(keepWindow(child, view));
    stops.push(followCanvasSizes(child, opener, view));
    if (mirrorNewStyles) stops.push(mirrorStyles(child, opener));
    stops.push(watchTyping(child, view));
    // Last, so that it is the first to stop: the editor still hears the input's events then.
    stops.push(commitInputs(child, view));
    let stopped = false;
    return () => {
        if (stopped) return;
        stopped = true;
        for (const stop of stops.reverse()) {
            try {
                stop();
            } catch {
                // The other window may already be gone.
            }
        }
    };
}
