import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKFLOW_BIN = fileURLToPath(new URL('../release-audit-workflow.mjs', import.meta.url));

describe('release-audit-workflow mutation kills', () => {
  it('exits 1 and prints usage when invoked directly without arguments', () => {
    const res = spawnSync(process.execPath, [WORKFLOW_BIN], { encoding: 'utf8' });
    assert.equal(res.status, 1);
    assert.ok(res.stdout.includes('usage: release-audit-workflow'));
  });
});
