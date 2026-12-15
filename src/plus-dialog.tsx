// SPDX-License-Identifier: MPL-2.0
import React from 'react';
import type {PlusDialogSize} from './dialog.js';

/**
 * The React form of {@link createPlusDialog}: the same markup and the same rules. It opens as a modal
 * when it mounts and closes when it unmounts, so a caller shows it by rendering it.
 */
export interface PlusDialogFrameProps {
    title: React.ReactNode;
    closeLabel?: string;
    size?: PlusDialogSize;
    /** false: Esc does nothing and the × (when there is a closeLabel) is disabled, e.g. while the dialog is busy. */
    dismissible?: boolean;
    /** × and Esc call this. The caller unmounts the frame (or keeps it, to ask first). */
    onRequestClose?(): void;
    className?: string;
    /** The action row, rendered after the body content. Use {@link PlusDialogActions}. */
    actions?: React.ReactNode;
    children?: React.ReactNode;
}

let nextId = 0;

const CloseIcon = () => <svg viewBox="0 0 16 16" aria-hidden={true} focusable={false}><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>;

export function PlusDialogFrame({title, closeLabel, size = 'medium', dismissible = true, onRequestClose, className, actions, children}: PlusDialogFrameProps) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    // React's own ID hook arrived in React 18; the GUI still runs React 16.
    const [titleId] = React.useState(() => `tw-plus-dialog-title-r${++nextId}`);
    const requestClose = React.useRef(onRequestClose);
    requestClose.current = onRequestClose;
    React.useLayoutEffect(() => {
        const node = dialog.current;
        if (!node) return;
        if (typeof node.showModal === 'function') {
            if (!node.open) node.showModal();
        } else node.setAttribute('open', '');
        node.querySelector<HTMLElement>('[autofocus], [data-initial-focus]')?.focus();
        return () => {
            if (node.open && typeof node.close === 'function') node.close();
        };
    }, []);
    return <dialog ref={dialog}
        className={className ? `tw-plus-dialog ${className}` : 'tw-plus-dialog'}
        data-size={size}
        aria-labelledby={titleId}
        onCancel={event => {
            event.preventDefault();
            if (dismissible) requestClose.current?.();
        }}>
        <header className="tw-plus-dialog__header">
            <h2 className="tw-plus-dialog__title" id={titleId}>{title}</h2>
            {/* A frame that cannot be closed for now (it is busy) keeps its × disabled, so the header does not change.
                Without a closeLabel it never had one. */}
            {dismissible || closeLabel ? <button type="button" className="tw-plus-dialog__close" title={closeLabel} aria-label={closeLabel}
                disabled={!dismissible} onClick={() => requestClose.current?.()}><CloseIcon /></button> : null}
        </header>
        <div className="tw-plus-dialog__body">
            {children}
            {actions}
        </div>
    </dialog>;
}

/** The action row: cancel on the left, the main action on the right. */
export function PlusDialogActions({children}: {children?: React.ReactNode}) {
    return <div className="tw-plus-dialog-actions">{children}</div>;
}
