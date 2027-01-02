// SPDX-License-Identifier: MPL-2.0
/** Use the navigator of the window handling the event. */
export function isMacPlatform(navigator?: {platform?: string; userAgent?: string}): boolean {
    return /Mac|iPhone|iPad|iPod/.test(navigator?.platform || navigator?.userAgent || '');
}
