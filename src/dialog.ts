// SPDX-License-Identifier: MPL-2.0
import {dialogAction, dialogActions} from './dialog-actions.js';
export {dialogAction, dialogActions, type DialogAction} from './dialog-actions.js';

/**
 * The one dialog frame every TurboWarp Plus Editor feature uses. It takes the shape of the GUI's own
 * modal, so a feature dialog and a GUI dialog look alike: a header bar in the modal header colour with
 * the title in the middle and a round × at the end, a body, and the action row at the foot.
 *
 * Rules the frame keeps for every caller:
 * - The × in the header is the only close control. It has no visible text; `closeLabel` becomes its
 *   title and accessible name. Esc does what the × does.
 * - Clicking the backdrop does nothing, so a stray click never throws away what someone typed.
 * - A dialog that must not be dismissed (`dismissible: false`) has no × and ignores Esc.
 */
export type PlusDialogSize = 'small' | 'medium' | 'large' | 'full';

export interface PlusDialogOptions {
    title: string;
    /** Translated name of the × button. Required whenever the dialog is dismissible. */
    closeLabel?: string;
    size?: PlusDialogSize;
    /** Defaults to true. False removes the × and ignores Esc. */
    dismissible?: boolean;
    /** Runs on × and Esc instead of closing at once, so a caller can ask before discarding work. */
    onRequestClose?(): void;
    className?: string;
}

export interface PlusDialog {
    dialog: HTMLDialogElement;
    title: HTMLHeadingElement;
    body: HTMLDivElement;
    /** Adds the action row at the foot of the dialog and returns it. */
    actions(...buttons: HTMLButtonElement[]): HTMLDivElement;
    showModal(): void;
    close(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const documentIds = new WeakMap<Document, number>();

function nextTitleId(document: Document) {
    let counter = documentIds.get(document) ?? 0;
    let id: string;
    do {
        id = `tw-plus-dialog-title-${++counter}`;
    } while (document.getElementById?.(id));
    documentIds.set(document, counter);
    return id;
}

/** The × drawn in the header: two strokes, so it follows the header text colour. */
export function closeIcon(document: Document) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M4.5 4.5l7 7M11.5 4.5l-7 7');
    svg.append(path);
    return svg;
}

export function createPlusDialog(document: Document, options: PlusDialogOptions): PlusDialog {
    const {title, closeLabel, size = 'medium', dismissible = true, onRequestClose, className} = options;
    if (dismissible && !closeLabel) throw new TypeError('closeLabel is required for a dismissible dialog.');
    const dialog = document.createElement('dialog');
    dialog.className = className ? `tw-plus-dialog ${className}` : 'tw-plus-dialog';
    dialog.dataset.size = size;
    const titleId = nextTitleId(document);
    dialog.setAttribute('aria-labelledby', titleId);

    const header = document.createElement('header');
    header.className = 'tw-plus-dialog__header';
    const heading = document.createElement('h2');
    heading.className = 'tw-plus-dialog__title';
    heading.id = titleId;
    heading.textContent = title;
    header.append(heading);

    const close = () => {
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    };
    const requestClose = () => {
        if (onRequestClose) onRequestClose();
        else close();
    };
    if (dismissible) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tw-plus-dialog__close';
        button.title = closeLabel!;
        button.setAttribute('aria-label', closeLabel!);
        button.append(closeIcon(document));
        button.addEventListener('click', requestClose);
        header.append(button);
    }
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (dismissible) requestClose();
    });

    const body = document.createElement('div');
    body.className = 'tw-plus-dialog__body';
    dialog.append(header, body);

    return {
        dialog,
        title: heading,
        body,
        actions(...buttons) {
            const row = dialogActions(document, ...buttons);
            body.append(row);
            return row;
        },
        showModal() {
            if (!dialog.isConnected) document.body.append(dialog);
            if (typeof dialog.showModal === 'function') dialog.showModal();
            else dialog.setAttribute('open', '');
        },
        close
    };
}

export interface ConfirmDialogOptions {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    closeLabel: string;
    /** Marks the confirm button as a deletion. */
    destructive?: boolean;
}

/**
 * The replacement for `window.confirm`: resolves true only when the confirm button is pressed.
 * Cancel, ×, and Esc resolve false. The dialog removes itself when it closes.
 */
export function confirmDialog(document: Document, options: ConfirmDialogOptions): Promise<boolean> {
    return new Promise(resolve => {
        let result = false;
        const frame = createPlusDialog(document, {title: options.title, closeLabel: options.closeLabel, size: 'small'});
        const message = document.createElement('p');
        message.className = 'tw-plus-dialog__message';
        message.textContent = options.message;
        const button = (label: string) => {
            const element = document.createElement('button');
            element.type = 'button';
            element.textContent = label;
            return element;
        };
        const cancel = dialogAction(button(options.cancelLabel), 'cancel');
        const confirm = dialogAction(button(options.confirmLabel), options.destructive ? 'delete' : 'confirm');
        cancel.addEventListener('click', () => frame.close());
        confirm.addEventListener('click', () => {result = true; frame.close();});
        frame.body.append(message);
        frame.actions(cancel, confirm);
        frame.dialog.addEventListener('close', () => {frame.dialog.remove(); resolve(result);}, {once: true});
        frame.showModal();
        cancel.focus();
    });
}
