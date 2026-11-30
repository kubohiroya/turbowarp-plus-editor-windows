export type DialogAction = 'cancel' | 'close' | 'confirm' | 'delete';

export function dialogAction(button: HTMLButtonElement, action: DialogAction) {
    if (action === 'close') {
        const label = button.getAttribute('aria-label') || button.textContent?.trim();
        if (label) button.setAttribute('aria-label', label);
        button.textContent = '×';
    }
    button.dataset.dialogAction = action;
    return button;
}

export function dialogActions(document: Document, ...buttons: HTMLButtonElement[]) {
    const footer = document.createElement('div');
    footer.className = 'tw-plus-dialog-actions';
    footer.append(...buttons);
    return footer;
}
