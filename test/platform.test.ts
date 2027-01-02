import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isMacPlatform} from '@kubohiroya/turbowarp-plus-editor-windows/platform';

test('window-specific modifiers use platform first and fall back to the user agent', () => {
    for (const platform of ['MacIntel', 'iPhone', 'iPad', 'iPod']) assert.equal(isMacPlatform({platform}), true);
    for (const platform of ['Win32', 'Linux x86_64']) assert.equal(isMacPlatform({platform, userAgent: 'Mac'}), false);
    assert.equal(isMacPlatform({platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)'}), true);
    assert.equal(isMacPlatform({}), false);
    assert.equal(isMacPlatform(), false);
});
