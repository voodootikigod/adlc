// T5-B6 & T5-CB3 regression tests for @adlc/runner:
// - assertPhase verifies Ed25519 signatures via .adlc/admin.pub even when key is null/omitted
// - assertPhase fails closed on corrupt or symlinked .adlc/admin.pub
// - parallaxIntegrityErrors aligns failing verdict strings with parallax/live-manifest.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { generateEd25519KeyPair } from '@adlc/gate-manifest/lib/sign.mjs';
import { record } from '@adlc/gate-manifest/lib/record.mjs';
import { assertPhase } from '../lib/assertions.mjs';
import { ticketDefinitionBinding } from '../lib/p5-evidence.mjs';
import { parallaxIntegrityErrors } from '../lib/p1-p3-integrity.mjs';

const TEST_TICKET = { id: 'T1', title: 'ed25519 test', body: 'spec', status: 'in-progress', rails: [] };

function coldstartPayload(cwd, adlcDir) {
  const binding = ticketDefinitionBinding(cwd, 'T1', adlcDir);
  return JSON.stringify({
    promptOnly: true,
    ticketHash: binding.ticketHash,
    verdict: JSON.stringify({ gaps: [], ticketHash: binding.ticketHash }),
  });
}

function setupEd25519AdlcDir(t) {
  const dir = tmp(t, 'runner-t5-ed25519-');
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets: [TEST_TICKET] }));
  const kp = generateEd25519KeyPair();
  writeFileSync(join(adlcDir, 'admin.pub'), kp.publicKey, 'utf8');
  record({
    gate: 'coldstart',
    ticket: 'T1',
    rawData: coldstartPayload(dir, adlcDir),
    dir: adlcDir,
    key: kp.privateKey,
  });
  return { dir, adlcDir, kp };
}

test('T5-B6: assertPhase with key:null accepts valid Ed25519 manifest via admin.pub and rejects forged signature', (t) => {
  const { dir, adlcDir } = setupEd25519AdlcDir(t);

  // Valid Ed25519 signature verifies keyless
  const ok = assertPhase('p0', { dir: adlcDir, cwd: dir, ticket: 'T1', key: null });
  assert.equal(ok.ok, true, `expected valid Ed25519 manifest to pass keyless: ${JSON.stringify(ok.errors)}`);

  // Tamper the Ed25519 signature while keeping valid chain headers
  const manifestPath = join(adlcDir, 'manifest.jsonl');
  const entry = JSON.parse(readFileSync(manifestPath, 'utf8').trim());
  entry.sig = '00'.repeat(64);
  writeFileSync(manifestPath, JSON.stringify(entry) + '\n', 'utf8');

  const forged = assertPhase('p0', { dir: adlcDir, cwd: dir, ticket: 'T1', key: null });
  assert.equal(forged.ok, false, 'forged Ed25519 signature must fail keyless assertPhase');
  assert.equal(forged.operational, false);
  assert.match(forged.errors.join('\n'), /manifest verification failed/);
});

test('T5-B6: assertPhase fails closed when .adlc/admin.pub is corrupt or a symlink', (t) => {
  const { dir, adlcDir } = setupEd25519AdlcDir(t);
  writeFileSync(join(adlcDir, 'admin.pub'), 'NOT A VALID PEM\n', 'utf8');

  const corrupt = assertPhase('p0', { dir: adlcDir, cwd: dir, ticket: 'T1', key: null });
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.operational, false);
  assert.match(corrupt.errors.join('\n'), /admin\.pub/);

  const { dir: symDir, adlcDir: symAdlc, kp } = setupEd25519AdlcDir(t);
  const externalPub = join(symDir, 'outside.pub');
  writeFileSync(externalPub, kp.publicKey, 'utf8');
  unlinkSync(join(symAdlc, 'admin.pub'));
  symlinkSync(externalPub, join(symAdlc, 'admin.pub'));

  const symlinked = assertPhase('p0', { dir: symAdlc, cwd: symDir, ticket: 'T1', key: null });
  assert.equal(symlinked.ok, false);
  assert.equal(symlinked.operational, false);
  assert.match(symlinked.errors.join('\n'), /admin\.pub/);
});

test('T5-B6: 1-char HMAC key, unsigned entry with admin.pub, and malformed manifest skip guard', (t) => {
  // 1. Explicit 1-char HMAC key verifies valid HMAC and rejects forged HMAC (kills key.length > 1 & ternary-swap)
  const hmacDir = tmp(t, 'runner-t5-hmac1-');
  const hmacAdlc = join(hmacDir, '.adlc');
  mkdirSync(hmacAdlc, { recursive: true });
  writeFileSync(join(hmacAdlc, 'tickets.json'), JSON.stringify({ tickets: [TEST_TICKET] }));
  record({ gate: 'coldstart', ticket: 'T1', rawData: coldstartPayload(hmacDir, hmacAdlc), dir: hmacAdlc, key: 'k' });
  assert.equal(assertPhase('p0', { dir: hmacAdlc, cwd: hmacDir, ticket: 'T1', key: 'k' }).ok, true);
  assert.equal(assertPhase('p0', { dir: hmacAdlc, cwd: hmacDir, ticket: 'T1', key: 'w' }).ok, false);

  // 2. Valid admin.pub with an unsigned chain entry passes (requireSignatures: false)
  const unsDir = tmp(t, 'runner-t5-unsigned-pub-');
  const unsAdlc = join(unsDir, '.adlc');
  mkdirSync(unsAdlc, { recursive: true });
  writeFileSync(join(unsAdlc, 'tickets.json'), JSON.stringify({ tickets: [TEST_TICKET] }));
  const kp = generateEd25519KeyPair();
  writeFileSync(join(unsAdlc, 'admin.pub'), kp.publicKey, 'utf8');
  record({ gate: 'coldstart', ticket: 'T1', rawData: coldstartPayload(unsDir, unsAdlc), dir: unsAdlc, key: null });
  assert.equal(assertPhase('p0', { dir: unsAdlc, cwd: unsDir, ticket: 'T1', key: null }).ok, true);

  // 3. Malformed manifest line (skipped.length > 0) reports malformed-line error rather than verify() error
  const badDir = tmp(t, 'runner-t5-malformed-');
  const badAdlc = join(badDir, '.adlc');
  mkdirSync(badAdlc, { recursive: true });
  writeFileSync(join(badAdlc, 'tickets.json'), JSON.stringify({ tickets: [TEST_TICKET] }));
  writeFileSync(join(badAdlc, 'admin.pub'), kp.publicKey, 'utf8');
  writeFileSync(join(badAdlc, 'manifest.jsonl'), '{not-json\n', 'utf8');
  const badRes = assertPhase('p0', { dir: badAdlc, cwd: badDir, ticket: 'T1', key: null });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.skipped.length > 0, 'malformed line must be surfaced via skipped rather than preempted by verify()');
});

test('T5-B6: legacy fixture with neither key nor admin.pub stays accepted', (t) => {
  const dir = tmp(t, 'runner-t5-legacy-');
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets: [TEST_TICKET] }));
  record({
    gate: 'coldstart',
    ticket: 'T1',
    rawData: coldstartPayload(dir, adlcDir),
    dir: adlcDir,
    key: null,
  });

  const res = assertPhase('p0', { dir: adlcDir, cwd: dir, ticket: 'T1', key: null });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
});

test('T5-CB3: parallaxIntegrityErrors rejects clarify, reject, and FAIL:/verdict: prefix forms while accepting passing verdicts', () => {
  for (const verdict of [
    'clarify',
    'reject',
    'FAIL: 3 ambiguities',
    'verdict: fail',
    'verdict: clarify',
    'verdict: reject',
    'blocked: missing requirement',
    'divergent',
  ]) {
    const errs = parallaxIntegrityErrors(
      [{ gate: 'parallax', ticket: 'T1', data: { verdict } }],
      'T1',
      'p1',
    );
    assert.ok(errs.length > 0, `expected parallaxIntegrityErrors to reject verdict=${JSON.stringify(verdict)}`);
  }

  for (const verdict of ['pass', 'approve', 'clear', 'PASS: all clear']) {
    const errs = parallaxIntegrityErrors(
      [{ gate: 'parallax', ticket: 'T1', data: { verdict } }],
      'T1',
      'p1',
    );
    assert.deepEqual(errs, [], `expected passing verdict=${JSON.stringify(verdict)} to be accepted`);
  }
});
