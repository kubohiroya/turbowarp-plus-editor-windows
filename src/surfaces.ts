export interface SurfaceConnection<T> {
    ready: Promise<T>;
    disconnected: AbortSignal;
    close(): void;
}

export interface SurfaceHost<Request, Target> {
    // Call synchronously from the initiating user gesture.
    open(request: Request): SurfaceConnection<Target> | null;
}

// Hosts abort `disconnected` with one of these reasons so callers can tell a window the user
// closed from one that disappeared because the editor itself was closing or reloading.
export type DisconnectCause = 'child-closed' | 'parent-closed' | 'navigated' | 'peer-disconnected';
const disconnectCauses: readonly string[] = ['child-closed', 'parent-closed', 'navigated', 'peer-disconnected'];
export const disconnectCause = (signal: AbortSignal): DisconnectCause | undefined =>
    disconnectCauses.includes(signal.reason) ? signal.reason as DisconnectCause : undefined;

export type SurfaceState<T> =
    | {kind: 'docked'; reason?: 'returned' | 'blocked' | 'failed' | 'disconnected'; cause?: DisconnectCause}
    | {kind: 'opening'}
    | {kind: 'external'; target: T};

export function createSurface<Request, Target>(
    host: SurfaceHost<Request, Target>,
    onState: (state: SurfaceState<Target>) => void
) {
    let current: {connection: SurfaceConnection<Target>; disconnect: () => void} | undefined;

    function dock(reason: Extract<SurfaceState<Target>, {kind: 'docked'}>['reason'] = 'returned') {
        const active = current;
        if (!active) return;
        current = undefined;
        active.connection.disconnected.removeEventListener('abort', active.disconnect);
        const cause = reason === 'disconnected' ? disconnectCause(active.connection.disconnected) : undefined;
        try {
            onState(cause ? {kind: 'docked', reason, cause} : {kind: 'docked', reason});
        } finally {
            active.connection.close();
        }
    }

    function undock(request: Request) {
        if (current) return;
        let connection;
        try {
            connection = host.open(request);
        } catch {
            onState({kind: 'docked', reason: 'failed'});
            return;
        }
        if (!connection) {
            onState({kind: 'docked', reason: 'blocked'});
            return;
        }
        const disconnect = () => dock('disconnected');
        const active = {connection, disconnect};
        current = active;
        connection.disconnected.addEventListener('abort', disconnect, {once: true});
        connection.ready.then(target => {
            if (current !== active) return;
            try {
                onState({kind: 'external', target});
            } catch {
                dock('failed');
            }
        }, () => {
            if (current === active) dock('failed');
        });
        if (connection.disconnected.aborted) {
            disconnect();
        } else {
            onState({kind: 'opening'});
        }
    }

    return {undock, dock};
}

/** `leaving` is set while the page is being closed, when the focus must not move back at once. */
export type PendingEditSource = (options?: {leaving?: boolean}) => unknown;

// Views that hold edits or transfers outside the main document register a collector here.
// Saving, returning to the normal layout and quitting call `flush` first. A failed collector
// stays registered, so the caller can report the failure and retry without losing the edit.
export function createPendingEdits() {
    const sources = new Set<PendingEditSource>();
    return {
        register(source: PendingEditSource) {
            sources.add(source);
            return () => {sources.delete(source);};
        },
        get size() {return sources.size;},
        /**
         * Start every collector at once, for a moment that cannot wait, such as `beforeunload`. What a collector
         * does synchronously is done on return; its failure does not stop the others.
         */
        collectNow() {
            for (const source of [...sources]) {
                try {
                    Promise.resolve(source({leaving: true})).catch(() => {});
                } catch { /* The next `flush` reports it. */ }
            }
        },
        async flush({timeoutMs = 5000}: {timeoutMs?: number} = {}) {
            const results = await Promise.allSettled([...sources].map(source => new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Pending edits were not collected in time')), timeoutMs);
                Promise.resolve().then(() => source()).then(resolve, reject).finally(() => clearTimeout(timer));
            })));
            const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
            if (errors.length) throw new AggregateError(errors, 'Pending edits in other windows could not be collected');
        }
    };
}

export const pendingSurfaceEdits = createPendingEdits();
export const flushPendingSurfaceEdits = (options?: {timeoutMs?: number}) => pendingSurfaceEdits.flush(options);

const unsavedChecks = new Set<() => boolean>();
/**
 * Work that the project does not hold, such as a file being edited in a panel. `commitBeforeLeaving` asks here whether
 * to warn before the editor closes, so register a quick check. It counts in whichever window the work is shown.
 */
export const unsavedWork = {
    register(check: () => boolean): () => void {
        const own = () => check();
        unsavedChecks.add(own);
        return () => { unsavedChecks.delete(own); };
    },
    exists: () => [...unsavedChecks].some(check => check())
};

export interface RecoveryStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

const recoveryVersion = 1;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w:.-]{1,64}$/.test(id);

// Remembers which panels were open in an external window when the editor closed. Browsers only
// open windows from a user gesture, so after a restart the panels stay docked and these ids mark
// the windows the user can reopen one at a time.
export function createSurfaceRecovery(storage: RecoveryStorage | null | undefined, {
    key = 'tw-plus:external-surfaces', graceMs = 1000,
    schedule = (run: () => void, ms: number) => setTimeout(run, ms) as unknown,
    cancel = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
} = {}) {
    let stored: string[] = [];
    try {
        const value = JSON.parse(storage?.getItem(key) ?? 'null');
        if (value?.version === recoveryVersion && Array.isArray(value.ids)) stored = value.ids.filter(validId).slice(0, 32);
    } catch {
        // A damaged record only loses the reopen hints.
    }
    const open = new Set(stored);
    const lost = new Set(stored);
    const removals = new Map<string, unknown>();
    const listeners = new Set<() => void>();
    let closing = false;
    let version = 0;

    const changed = () => {
        version++;
        try {
            storage?.setItem(key, JSON.stringify({version: recoveryVersion, ids: [...open]}));
        } catch {
            // Storage can be full or disabled. The current session still works.
        }
        for (const listener of [...listeners]) listener();
    };
    const keep = (id: string) => {
        const removal = removals.get(id);
        if (removal === undefined) return;
        removals.delete(id);
        cancel(removal);
    };
    const forget = (id: string) => {
        keep(id);
        lost.delete(id);
        open.delete(id);
        changed();
    };

    return {
        lost: () => [...lost],
        isLost: (id: string) => lost.has(id),
        version: () => version,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {listeners.delete(listener);};
        },
        opened(id: string) {
            if (!validId(id)) return;
            keep(id);
            lost.delete(id);
            open.add(id);
            changed();
        },
        closed(id: string, cause?: DisconnectCause) {
            if (!validId(id) || !open.has(id)) return;
            // The editor is closing: keep the window so the user can reopen it after restart.
            if (cause === 'parent-closed' || closing) {
                closing = true;
                for (const pending of [...removals.keys()]) keep(pending);
                return;
            }
            if (cause !== 'child-closed') {
                forget(id);
                return;
            }
            // Quitting can close the child windows just before the editor. Forget a closed child
            // only when the editor survives the grace period.
            keep(id);
            removals.set(id, schedule(() => {
                removals.delete(id);
                if (!closing) forget(id);
            }, graceMs));
        },
        dismiss: forget
    };
}

export type SurfaceRecovery = ReturnType<typeof createSurfaceRecovery>;

// Connects a surface's state to the recovery record. Only external windows are recorded:
// the layout package already restores in-app windows.
export function recordSurface<T>(recovery: SurfaceRecovery | null | undefined, id: string, state: SurfaceState<T>,
    external: (target: T) => boolean) {
    if (!recovery) return;
    if (state.kind === 'external' && external(state.target)) recovery.opened(id);
    else if (state.kind === 'docked') recovery.closed(id, state.cause);
}

/*
 * A surface in a browser window or tab: the page at `page` (with a ticket in its hash) announces
 * itself with `stage2/ready`, receives a `MessagePort` with `stage2/connect`, and replies
 * `stage2/connected` once its `#mount` exists. Closing either window, or navigating the child away,
 * disconnects with the cause. `onWindow`, when given, receives the child window once it is ready and
 * returns a cleanup that runs once when the surface closes for any reason. Moved from the Plus Editor's `site/editor-backpack/browser-host.ts`
 * (kubohiroya/turbowarp-plus-editor#741).
 */
export interface MountedSurface {
    mount: HTMLElement;
    port: MessagePort;
}
export interface OpenRequest {
    timeoutMs?: number;
    skipHandshake?: boolean;
}

export function createBrowserHost(
    parent: Window,
    show: (url: URL, ticket: string) => Window | null,
    page = 'code-popout.html',
    detachOpener = false,
    synchronousPageHide = false,
    onWindow?: (window: Window) => () => void
): SurfaceHost<OpenRequest, MountedSurface> {
    return {
        open({timeoutMs = 5000, skipHandshake = false} = {}): SurfaceConnection<MountedSurface> | null {
            const ticket = crypto.randomUUID();
            const url = new URL(page, parent.location.href);
            url.hash = ticket;
            const child = show(url, ticket);
            if (!child) return null;

            const disconnected = new AbortController();
            const channel = new MessageChannel();
            let connectedDocument: Document | undefined;
            let mounted = false;
            let closed = false;
            let release: (() => void) | undefined;
            let resolve!: (target: MountedSurface) => void;
            let reject!: (error: Error) => void;
            const ready = new Promise<MountedSurface>((ok, fail) => {
                resolve = ok;
                reject = fail;
            });

            function close() {
                if (closed) return;
                closed = true;
                parent.removeEventListener('message', handshake);
                parent.removeEventListener('pagehide', parentClosed);
                if (synchronousPageHide) connectedDocument?.defaultView?.removeEventListener('pagehide', childClosed);
                parent.clearInterval(watcher);
                parent.clearTimeout(deadline);
                channel.port1.removeEventListener('message', handlePort);
                channel.port1.close();
                channel.port2.close();
                reject(new Error('Surface closed'));
                child?.close();
                const done = release;
                release = undefined;
                done?.();
            }

            function disconnect(cause: DisconnectCause) {
                if (closed) return;
                disconnected.abort(cause);
                close();
            }
            const parentClosed = () => disconnect('parent-closed');
            const childClosed = () => disconnect('child-closed');

            function handshake(event: MessageEvent) {
                if (skipHandshake || !child || event.source !== child || event.origin !== parent.location.origin ||
                    event.data?.type !== 'stage2/ready' || event.data.ticket !== ticket || connectedDocument) return;
                try {
                    if (child.document.URL !== url.href) return;
                    connectedDocument = child.document;
                    child.postMessage({type: 'stage2/connect', ticket}, parent.location.origin, [channel.port2]);
                } catch {
                    reject(new Error('Surface connection unavailable'));
                }
            }

            function handlePort(event: MessageEvent) {
                if (event.data === 'stage2/disconnect') {
                    childClosed();
                    return;
                }
                if (mounted || !connectedDocument || event.data !== 'stage2/connected') return;
                const mount = connectedDocument.getElementById('mount');
                if (!mount) {
                    reject(new Error('Surface mount missing'));
                    return;
                }
                if (detachOpener && child) {
                    try {
                        child.opener = null;
                        if (child.opener !== null) throw new Error('Opener still accessible');
                    } catch {
                        reject(new Error('Surface opener could not be detached'));
                        return;
                    }
                }
                if (synchronousPageHide) connectedDocument.defaultView?.addEventListener('pagehide', childClosed, {once: true});
                mounted = true;
                parent.clearTimeout(deadline);
                // The caller learns about the window once it is usable, and its cleanup runs once on close.
                const opened = connectedDocument.defaultView;
                if (onWindow && opened) release = onWindow(opened);
                resolve({mount, port: channel.port1});
            }
            channel.port1.addEventListener('message', handlePort);
            channel.port1.start();
            const watcher = parent.setInterval(() => {
                try {
                    if (child.closed) childClosed();
                    else if (connectedDocument && child.document !== connectedDocument) disconnect('navigated');
                } catch {
                    disconnect('navigated');
                }
            }, 100);
            const deadline = parent.setTimeout(() => reject(new Error('Surface readiness timed out')), timeoutMs);
            parent.addEventListener('message', handshake);
            parent.addEventListener('pagehide', parentClosed, {once: true});
            return {ready, disconnected: disconnected.signal, close};
        }
    };
}
