// witness-validation.test.mjs — loadPlantsFile validates witness shape safely
// and restricts witness.cmd to bare node/npm/npx or safe out-of-repo absolutes.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPlantsFile } from '../lib/targets.mjs';

function makeFixture(t, witness) {
  const cwd = mkdtempSync(join(tmpdir(), 'rc-witness-val-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'src'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'a.mjs'), 'export const x = 1;\n');
  const plantsPath = join(cwd, 'plants.json');
  writeFileSync(plantsPath, JSON.stringify([{
    file: 'src/a.mjs',
    line: 1,
    original: 'export const x = 1;',
    mutated: 'export const x = 2;',
    witness,
  }]));
  return { cwd, plantsPath };
}

describe('loadPlantsFile witness validation', () => {
  it('rejects witness: null cleanly without throwing TypeError', (t) => {
    const { cwd, plantsPath } = makeFixture(t, null);
    const { plants, errors } = loadPlantsFile(plantsPath, cwd);
    assert.equal(plants.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /"witness" must be an object with a string "cmd"/);
  });

  it('rejects witness: [] cleanly without throwing TypeError', (t) => {
    const { cwd, plantsPath } = makeFixture(t, []);
    const { plants, errors } = loadPlantsFile(plantsPath, cwd);
    assert.equal(plants.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /"witness" must be an object with a string "cmd"/);
  });

  it('rejects relative and repo-local witness commands', (t) => {
    const probe = mkdtempSync(join(tmpdir(), 'rc-witness-rel-'));
    t.after(() => rmSync(probe, { recursive: true, force: true }));
    const cases = [
      './node',
      'evil/node',
      '..\\node',
      join(probe, 'node'),
      join(probe, 'sub', 'node'),
    ];
    for (const cmd of cases) {
      const plantsPath = join(probe, 'plants.json');
      mkdirSync(join(probe, 'src'), { recursive: true });
      writeFileSync(join(probe, 'src', 'a.mjs'), 'export const x = 1;\n');
      writeFileSync(plantsPath, JSON.stringify([{
        file: 'src/a.mjs',
        line: 1,
        original: 'export const x = 1;',
        mutated: 'export const x = 2;',
        witness: { cmd },
      }]));
      const { plants, errors } = loadPlantsFile(plantsPath, probe);
      assert.equal(plants.length, 0, `expected rejection for witness.cmd=${cmd}`);
      assert.equal(errors.length, 1, `expected error for witness.cmd=${cmd}`);
      assert.match(errors[0], /witness\.cmd must be node, npm, or npx/);
    }
  });

  it('rejects absolute paths containing dot-dot segments', (t) => {
    const { cwd, plantsPath } = makeFixture(t, { cmd: `${resolve(tmpdir())}/../tmp/node` });
    const { plants, errors } = loadPlantsFile(plantsPath, cwd);
    assert.equal(plants.length, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /witness\.cmd must be node, npm, or npx/);
  });

  it('accepts bare node/npm/npx and valid out-of-repo absolute process.execPath', (t) => {
    const cases = ['node', 'npm', 'npx', process.execPath];
    for (const cmd of cases) {
      const { cwd, plantsPath } = makeFixture(t, { cmd });
      const { plants, errors } = loadPlantsFile(plantsPath, cwd);
      assert.deepEqual(errors, [], `unexpected error for witness.cmd=${cmd}`);
      assert.equal(plants.length, 1, `expected acceptance for witness.cmd=${cmd}`);
    }
  });

  it('accepts valid out-of-repo absolute binary path distinct from process.execPath', (t) => {
    const outOfRepoDir = mkdtempSync(join(tmpdir(), 'rc-witness-ext-'));
    t.after(() => rmSync(outOfRepoDir, { recursive: true, force: true }));
    const { cwd, plantsPath } = makeFixture(t, { cmd: join(outOfRepoDir, 'npm') });
    const { plants, errors } = loadPlantsFile(plantsPath, cwd);
    assert.deepEqual(errors, []);
    assert.equal(plants.length, 1);
  });
});
