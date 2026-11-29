import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCustomTool } from '../lib/rails-checker.mjs';

describe('adlc-pi NON_FS_UI_TOOLS nested PATH_KEY depth bound', () => {
  it('detects an explicit PATH_KEY nested 5 levels deep and falls through to rail check', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-pi-depth-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const nestedInput = { a: { b: { c: { d: { e: { path: 'test/rail.test.mjs' } } } } } };
    const unbound = checkCustomTool('exit_plan_mode', nestedInput, null, root);
    assert.equal(unbound.decision, 'allow');
    assert.notEqual(unbound.reason, 'unbound non-fs ui tool');
  });
});
