import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TRUST_ROOTS, TRUST_ROOT_CATEGORIES, parseTrustRootsJson } from '../lib/trust-roots.mjs';
import { MANIFEST_TRUST_ROOT_RAILS, TICKET_TRUST_ROOT_RAILS } from '../lib/tickets.mjs';

const RAW_JSON = readFileSync(new URL('../trust-roots.json', import.meta.url), 'utf8');

test('packages/core/trust-roots.json and lib/trust-roots.mjs TRUST_ROOTS are strictly identical and deeply frozen', () => {
  const parsed = JSON.parse(RAW_JSON);
  assert.deepEqual(TRUST_ROOTS, parsed);
  assert.deepEqual(Object.keys(TRUST_ROOTS), [...TRUST_ROOT_CATEGORIES]);
  assert.equal(Object.isFrozen(TRUST_ROOTS), true);
  assert.equal(Object.isFrozen(TRUST_ROOT_CATEGORIES), true);
  for (const cat of TRUST_ROOT_CATEGORIES) {
    assert.equal(Object.isFrozen(TRUST_ROOTS[cat]), true, `${cat} must be frozen`);
    assert.equal(new Set(TRUST_ROOTS[cat]).size, TRUST_ROOTS[cat].length, `${cat} must have no duplicates`);
  }
});

test('TRUST_ROOTS categories include required security paths and keep package.json/.npmrc in repoTrustRoots', () => {
  for (const req of [
    '.gitattributes',
    '.adlc/admin.pub',
    '.adlc/config.json',
    'packages/rails-guard/lib/ci/**',
    'packages/rails-guard/lib/**',
    'packages/core/trust-roots.json',
    'packages/core/lib/trust-roots.mjs',
  ]) {
    assert.ok(TRUST_ROOTS.immutableDefaults.includes(req), `immutableDefaults missing ${req}`);
  }
  assert.equal(TRUST_ROOTS.immutableDefaults.includes('package.json'), false);
  assert.equal(TRUST_ROOTS.immutableDefaults.includes('.npmrc'), false);

  assert.ok(TRUST_ROOTS.repoTrustRoots.includes('.github/workflows/cross-model-gate.yml'));
  assert.ok(TRUST_ROOTS.repoTrustRoots.includes('package.json'));
  assert.ok(TRUST_ROOTS.repoTrustRoots.includes('.npmrc'));

  for (const req of ['.adlc/manifest.jsonl', '.adlc/manifest.d/**', '.adlc/admin.pub', '.adlc/config.json', '.gitattributes']) {
    assert.ok(TRUST_ROOTS.inSessionTrustRoots.includes(req), `inSessionTrustRoots missing ${req}`);
  }
  for (const req of ['.adlc/admin.pub', '.adlc/config.json', '.gitattributes', 'plugins/adlc-opencode/index.mjs', 'plugins/adlc-pi/index.ts']) {
    assert.ok(TRUST_ROOTS.crossModelFiles.includes(req), `crossModelFiles missing ${req}`);
  }
  for (const req of ['docs/review-lenses/', 'skills/']) {
    assert.ok(TRUST_ROOTS.policyPrefixes.includes(req), `policyPrefixes missing ${req}`);
  }
});

test('parseTrustRootsJson parses and freezes valid payloads and rejects malformed entries', () => {
  const fromStr = parseTrustRootsJson(RAW_JSON);
  assert.deepEqual(fromStr, TRUST_ROOTS);
  assert.equal(Object.isFrozen(fromStr), true);
  assert.equal(Object.isFrozen(fromStr.immutableDefaults), true);

  const fromObj = parseTrustRootsJson(JSON.parse(RAW_JSON));
  assert.deepEqual(fromObj, TRUST_ROOTS);

  assert.throws(() => parseTrustRootsJson('not-json'));
  assert.throws(() => parseTrustRootsJson(null));
  assert.throws(() => parseTrustRootsJson([]));
  assert.throws(() => parseTrustRootsJson('{}'));

  const base = JSON.parse(RAW_JSON);
  for (const bad of [
    { ...base, immutableDefaults: [] },
    { ...base, immutableDefaults: ['/etc/passwd'] },
    { ...base, immutableDefaults: ['a\\b'] },
    { ...base, immutableDefaults: ['../escape'] },
    { ...base, immutableDefaults: ['./rel'] },
    { ...base, immutableDefaults: ['bad space'] },
    { ...base, immutableDefaults: [123] },
    { ...base, immutableDefaults: ['CODEOWNERS', 'CODEOWNERS'] },
    { ...base, extraUnknownCategory: ['a.txt'] },
    Object.create(base),
  ]) {
    assert.throws(() => parseTrustRootsJson(bad));
  }

  const protoJson = `{"__proto__":{"polluted":true},${RAW_JSON.trim().slice(1)}`;
  assert.throws(() => parseTrustRootsJson(protoJson), /__proto__|unknown/);

  const nullProto = Object.assign(Object.create(null), base);
  assert.deepEqual(parseTrustRootsJson(nullProto), TRUST_ROOTS);
});

test('TICKET_TRUST_ROOT_RAILS and MANIFEST_TRUST_ROOT_RAILS cover ticket store, admin pubkey, config, gitattributes, and manifest ledgers', () => {
  for (const req of [
    '.adlc/tickets.json',
    '.adlc/tickets/.store.json',
    '.adlc/tickets/**',
    '.adlc/current-ticket.json',
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d/**',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.gitattributes',
  ]) {
    assert.ok(TICKET_TRUST_ROOT_RAILS.includes(req), `TICKET_TRUST_ROOT_RAILS missing ${req}`);
  }
  assert.deepEqual(MANIFEST_TRUST_ROOT_RAILS, ['.adlc/manifest.jsonl', '.adlc/manifest.d/**']);
  assert.equal(Object.isFrozen(MANIFEST_TRUST_ROOT_RAILS), true);
});
