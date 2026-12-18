import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBrowserHost} from '../dist/surfaces.js';

test('the browser host tells the editor closing apart from the user closing the window', () => {
    for (const [trigger, cause] of [['parent', 'parent-closed'], ['child', 'child-closed']]) {
        let tick = () => {};
        const parent = Object.assign(new EventTarget(), {
            location: {href: 'https://editor.test/index.html', origin: 'https://editor.test'},
            setInterval: (run: () => void) => {tick = run; return 1;},
            clearInterval() {},
            setTimeout: () => 2,
            clearTimeout() {}
        }) as unknown as Window;
        const child = {closed: false, document: {} as Document, close() {this.closed = true;}};
        const connection = createBrowserHost(parent, () => child as unknown as Window).open({});
        void connection.ready.catch(() => {});
        if (trigger === 'parent') parent.dispatchEvent(new Event('pagehide'));
        if (trigger === 'child') child.closed = true;
        tick();
        assert.equal(connection.disconnected.reason, cause);
        // A later signal does not overwrite the first cause.
        parent.dispatchEvent(new Event('pagehide'));
        assert.equal(connection.disconnected.reason, cause);
    }
});

// A parent and a child window that complete the ticketed handshake, as the surface page does.
function connectedWindows() {
    let tick = () => {};
    const parent = Object.assign(new EventTarget(), {
        location: {href: 'https://editor.test/index.html', origin: 'https://editor.test'},
        setInterval: (run: () => void) => {tick = run; return 1;},
        clearInterval() {},
        setTimeout: () => 2,
        clearTimeout() {}
    }) as unknown as Window;
    const mount = {id: 'mount'};
    const child = {
        closed: false,
        document: {URL: '', getElementById: (id: string) => id === 'mount' ? mount : null, defaultView: null as unknown},
        close() {this.closed = true;},
        postMessage(_message: unknown, _origin: string, [port]: MessagePort[]) {
            port.postMessage('stage2/connected');
        }
    };
    child.document.defaultView = child;
    const show = (url: URL, ticket: string) => {
        child.document.URL = url.href;
        queueMicrotask(() => parent.dispatchEvent(Object.assign(new Event('message'),
            {source: child, origin: 'https://editor.test', data: {type: 'stage2/ready', ticket}})));
        return child as unknown as Window;
    };
    return {parent, child, show, tick: () => tick()};
}

test('WN-01/02: onWindow gets the window once it is ready, and its cleanup runs once when it closes', async () => {
    const {parent, child, show, tick} = connectedWindows();
    const seen: unknown[] = [];
    let cleanups = 0;
    const connection = createBrowserHost(parent, show, 'code-popout.html', false, false, window => {
        seen.push(window);
        return () => {cleanups++;};
    }).open({});
    try {
        assert.equal(seen.length, 0, 'not before the window is ready');
        await connection.ready;
        assert.deepEqual(seen, [child]);
        child.closed = true;
        tick();
        connection.close();
        parent.dispatchEvent(new Event('pagehide'));
        assert.equal(cleanups, 1);
    } finally {
        connection.close();
    }
});

test('WN-02: closing from the editor side also runs the cleanup once', async () => {
    const {parent, show} = connectedWindows();
    let cleanups = 0;
    const connection = createBrowserHost(parent, show, 'code-popout.html', false, false, () => () => {cleanups++;}).open({});
    await connection.ready;
    connection.close();
    connection.close();
    assert.equal(cleanups, 1);
});

test('WN-02: a window closed before it is ready is never passed on', async () => {
    const {parent, child, show, tick} = connectedWindows();
    let calls = 0;
    const connection = createBrowserHost(parent, show, 'code-popout.html', false, false, () => {calls++; return () => {};}).open({});
    child.closed = true;
    tick();
    await connection.ready.catch(() => {});
    assert.equal(calls, 0);
});

test('WN-03: without onWindow the window opens and closes as before', async () => {
    const {parent, child, show, tick} = connectedWindows();
    const connection = createBrowserHost(parent, show).open({});
    const target = await connection.ready;
    assert.equal(target.mount, child.document.getElementById('mount'));
    child.closed = true;
    tick();
    assert.equal(connection.disconnected.reason, 'child-closed');
});
