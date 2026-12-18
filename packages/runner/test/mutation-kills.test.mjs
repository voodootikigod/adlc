import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTrivialPhase } from '../lib/trivial-phase.mjs';

const RUNNER_BIN = fileURLToPath(new URL('../bin/adlc.mjs', import.meta.url));

describe('@adlc/runner mutation kills', () => {
  it('adlc-runner --version exits 0 explicitly', () => {
    const res = spawnSync(process.execPath, [RUNNER_BIN, '--version'], { encoding: 'utf8' });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /\d+\.\d+\.\d+/);
  });

  it('assertTrivialPhase reports phase=trivial cleanly', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-triv-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const res = assertTrivialPhase({
      entries: [],
      skipped: [],
      identityError: null,
      ticket: 'T-1',
      explicitRevision: null,
      normalizedDir: join(dir, '.adlc'),
      normalizedCwd: dir,
      requirements: {},
    });
    assert.equal(res.phase, 'trivial');
    assert.equal(res.ok, false);
  });

  it('adlc-runner accept --json exits non-zero and operational run error with --json exits 1', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-cli-exit-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const acceptRes = spawnSync(
      process.execPath,
      [RUNNER_BIN, 'accept', '--json', '--dir', join(dir, '.adlc')],
      { encoding: 'utf8' },
    );
    assert.notEqual(acceptRes.status, 0);

    const opRes = spawnSync(
      process.execPath,
      [RUNNER_BIN, 'run', 'p1', '--json'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(opRes.status, 1);
  });
});
