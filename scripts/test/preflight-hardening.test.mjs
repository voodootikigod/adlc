import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { buildGates, buildLessonGates, isDirectEntry, refreshBase, runGateList } from '../preflight.mjs';
import { gateOrderFromPreflight, checkGateOrder, r13Present } from '../../packages/autopilot/lib/gates.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PREFLIGHT = join(ROOT, 'scripts/preflight.mjs');

test('buildLessonGates wires scripts/run-lesson-checks.mjs while preserving buildGates 6-gate CI order', () => {
  const ciGates = buildGates('main');
  assert.equal(ciGates.length, 6);
  const src = readFileSync(PREFLIGHT, 'utf8');
  const parsed = gateOrderFromPreflight(src);
  assert.equal(checkGateOrder(parsed).ok, true);
  assert.equal(r13Present(src), false);

  const lessonGates = buildLessonGates();
  assert.equal(lessonGates.length, 1);
  assert.equal(lessonGates[0].name, 'lesson-checks');
  assert.deepEqual(lessonGates[0].argv, ['node', ['scripts/run-lesson-checks.mjs']]);
});

test('runGateList fails closed with exit 1 on signal-killed children (status === null or status === 0)', () => {
  const gates = [{ name: 'tests', why: 'suite', argv: ['node', ['scripts/run-tests.mjs']] }];

  const killedErrors = [];
  const codeSigkill = runGateList(gates, {
    spawn: () => ({ status: null, signal: 'SIGKILL' }),
    log: () => {},
    error: (m) => killedErrors.push(m),
  });
  assert.equal(codeSigkill, 1, 'SIGKILL with status:null must never exit 0');
  assert.match(killedErrors.join('\n'), /signal SIGKILL/);

  const codeSigterm = runGateList(gates, {
    spawn: () => ({ status: 0, signal: 'SIGTERM' }),
    log: () => {},
    error: () => {},
  });
  assert.equal(codeSigterm, 1, 'SIGTERM with status:0 must fail closed with 1');

  const codeSpawnErr = runGateList(gates, {
    spawn: () => ({ error: new Error('ENOENT'), status: null }),
    log: () => {},
    error: () => {},
  });
  assert.equal(codeSpawnErr, 1);

  const railErrors = [];
  const codeExit2 = runGateList(
    [{ name: 'rail-freeze', why: 'rails', argv: ['node', ['scripts/rails-guard-ci.mjs', 'origin/main']] }],
    {
      spawn: () => ({ status: 2, signal: null }),
      log: () => {},
      error: (m) => railErrors.push(m),
    }
  );
  assert.equal(codeExit2, 2);
  assert.match(railErrors.join('\n'), /STRICTER than `adlc rails-guard`/);

  const codePass = runGateList(gates, {
    spawn: () => ({ status: 0, signal: null }),
    log: () => {},
    error: () => {},
  });
  assert.equal(codePass, 0);
});

test('isDirectEntry resolves symlinks and spaced paths safely', (t) => {
  const dir = tmp(t, 'adlc-preflight-entry-');
  const link = join(dir, 'preflight-link.mjs');
  symlinkSync(PREFLIGHT, link);

  const spacedDir = join(dir, 'dir with space');
  mkdirSync(spacedDir, { recursive: true });
  const spacedCopy = join(spacedDir, 'preflight.mjs');
  copyFileSync(PREFLIGHT, spacedCopy);

  const preflightUrl = new URL('../preflight.mjs', import.meta.url).href;
  assert.equal(isDirectEntry(preflightUrl, PREFLIGHT), true);
  assert.equal(isDirectEntry(preflightUrl, link), true);
  assert.equal(isDirectEntry(preflightUrl, undefined), false);
  assert.equal(isDirectEntry(preflightUrl, fileURLToPath(import.meta.url)), false);
  assert.equal(isDirectEntry(new URL(`file://${encodeURI(spacedCopy)}`).href, spacedCopy), true);
});

test('refreshBase rejects empty or leading-dash branch refs without invoking fetch (NB-C2-02)', () => {
  const calls = [];
  const mock = (b) => calls.push(b);
  assert.equal(refreshBase('-flag', mock), false);
  assert.equal(refreshBase('origin/-evil', mock), false);
  assert.equal(refreshBase('', mock), false);
  assert.equal(refreshBase('origin/', mock), false);
  assert.deepEqual(calls, [], 'fetch callback must never run on rejected refs');

  assert.equal(refreshBase('main', mock), true);
  assert.deepEqual(calls, ['main']);
});

