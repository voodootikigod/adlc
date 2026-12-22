// record-verdict-fail-closed.test.mjs — --record-verdict must fail closed (exit 2)
// on bare non-empty JSON gap arrays and malformed JSON starting with '{' or '[',
// while allowing an empty JSON array '[]' (exit 0).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const fixtureDirs = new Set();
after(() => { for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true }); });

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'coldstart.mjs');

function runWithVerdict(input) {
  const dir = mkdtempSync(join(tmpdir(), 'coldstart-verdict-fc-'));
  fixtureDirs.add(dir);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T-1', title: 'Sample ticket', body: 'Do work.' }] }, null, 2),
  );
  return spawnSync(process.execPath, [CLI, 'T-1', '--prompt-only', '--record-verdict', '-'], {
    cwd: dir,
    input,
    encoding: 'utf8',
  });
}

test('bare non-empty JSON gap array fails with exit 2', () => {
  const res = runWithVerdict('[{"what":"missing spec","why_blocking":"cannot implement"}]\n');
  assert.equal(res.status, 2, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /gate-manifest: recorded/);
});

test('bare empty JSON array passes with exit 0', () => {
  const res = runWithVerdict('[]\n');
  assert.equal(res.status, 0, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /gate-manifest: recorded/);
});

test('malformed JSON starting with "{" fails closed with exit 2', () => {
  const res = runWithVerdict('{"gaps": [unterminated\n');
  assert.equal(res.status, 2, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /gate-manifest: recorded/);
});

test('malformed JSON starting with "[" fails closed with exit 2', () => {
  const res = runWithVerdict('[{"what": "broken"\n');
  assert.equal(res.status, 2, `stdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /gate-manifest: recorded/);
});
