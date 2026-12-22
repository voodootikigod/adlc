import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeReproArtifact } from '../../lib/gate-fuzzing/record.mjs';

test('writeReproArtifact sanitizes scaffold comments and string literals against JS injection', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-scaffold-inject-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const defeat = {
    id: 'ignored-id',
    target: 'safe-target',
    strategy: "strat' + process.exit(99) //\n\r\u2028\u2029globalThis.injected = 1;",
    claimKind: 'claim\nprocess.exit(98)\rprocess.exit(97)\u2028foo\u2029bar',
    diff: 'diff',
    witnessProposal: { cmd: 'echo', args: ['hi'] },
    hash: 'abcdef0123456789'.repeat(4),
  };

  const reproPath = writeReproArtifact(defeat, dir);
  const artifact = JSON.parse(readFileSync(reproPath, 'utf8'));
  const scaffold = artifact.redTestScaffold;

  assert.equal(defeat.scaffoldPath, join(dir, 'packages', 'safe-target', 'test', 'bypass-abcdef0123456789.test.mjs'));
  assert.equal(readFileSync(defeat.scaffoldPath, 'utf8'), scaffold);

  const commentLines = scaffold.split(/\r?\n/).filter((line) => line.trimStart().startsWith('//'));
  assert.ok(commentLines.length >= 6);
  for (const line of commentLines) {
    assert.equal(/[\r\n\u2028\u2029]/.test(line), false, `comment line must not contain line terminators: ${JSON.stringify(line)}`);
  }
  assert.equal(/[\u2028\u2029]/.test(scaffold), false, 'scaffold must not contain Unicode line terminators');

  const testLine = scaffold.split('\n').find((line) => line.startsWith('test('));
  assert.ok(testLine, 'expected test(...) line');
  assert.match(testLine, /^test\(".*", \(t\) => \{$/, 'test name must be a JSON string literal');
  assert.ok(testLine.includes('abcdef0123456789'));
  assert.ok(testLine.includes("strat' + process.exit(99)"));

  const todoLine = scaffold.split('\n').find((line) => line.trimStart().startsWith('t.todo('));
  assert.ok(todoLine, 'expected t.todo(...) line');
  assert.match(todoLine.trim(), /^t\.todo\(".*"\);$/, 't.todo message must be a JSON string literal');
  assert.ok(todoLine.includes('abcdef0123456789'));

  // Verify the generated file parses cleanly as ESM JavaScript with no injected top-level statements.
  const check = spawnSync(process.execPath, ['--check', defeat.scaffoldPath], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(scaffold.split('\n').filter((line) => line.includes('globalThis.injected')).length, 2, 'payload appears only inside header comment and quoted test name');
  assert.equal(scaffold.includes('\nprocess.exit(98)'), false);
  assert.equal(scaffold.includes('\nprocess.exit(97)'), false);
});

test('writeReproArtifact strips line terminators from unsafe target names in JSON scaffold', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-scaffold-target-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const warnings = [];
  const reproPath = writeReproArtifact({
    target: 'bad\ntarget\rline\u2028sep\u2029end',
    strategy: 'edge',
    claimKind: 'claim',
    hash: '1111222233334444'.repeat(4),
  }, dir, { warn: (line) => warnings.push(line) });

  const artifact = JSON.parse(readFileSync(reproPath, 'utf8'));
  assert.equal(warnings.length, 1);
  assert.equal(/[\u2028\u2029]/.test(artifact.redTestScaffold), false);
  assert.equal(artifact.redTestScaffold.includes('bad\ntarget'), false);
  assert.equal(artifact.redTestScaffold.includes('// Target: bad target line sep end | Strategy: edge | Claim: claim'), true);
});
