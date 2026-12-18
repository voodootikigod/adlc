import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PKGS, workspacePackageNames } from '../lib/release-order.mjs';

describe('release-order mutation kills', () => {
  it('exports PKGS path ending in packages and discovers core package', () => {
    assert.equal(typeof PKGS, 'string');
    assert.ok(PKGS.endsWith('packages'));
    assert.ok(workspacePackageNames().includes('core'));
  });
});
