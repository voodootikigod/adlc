import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ticketHash } from '@adlc/tickets';
import { generateEd25519KeyPair } from '@adlc/gate-manifest/lib/sign.mjs';
import { record } from '@adlc/gate-manifest/lib/record.mjs';
import { parseMaxAgeDays } from '../lib/cli-options.mjs';
import {
  trustedCacheEntries,
  resolveCachePublicKey,
  buildCacheData,
  GATE_NAME,
} from '../lib/cache.mjs';
import { checkAll, cacheLookupState } from '../lib/gate.mjs';
import { TICKET_TEXT_MAX_CHARS, ticketToText } from '../lib/prompt.mjs';

const BIN = resolve(fileURLToPath(import.meta.url), '../../bin/coldstart.mjs');
const MODEL = 'claude-haiku-4-5';

function makeTicket(id, body = 'Implement endpoint with strict validation and tests.') {
  return { id, title: `Ticket ${id}`, body, scope: ['src/a.mjs'], rails: ['test/a.test.mjs'] };
}

function makeCachePayload(ticket, gaps = []) {
  return JSON.stringify({
    tier: 'cheap',
    cache: buildCacheData({
      ticketHash: ticketHash(ticket),
      model: MODEL,
      gaps,
      textChars: ticketToText(ticket).length,
      cap: TICKET_TEXT_MAX_CHARS,
    }),
  });
}

// ── --max-age empty/whitespace rejection ─────────────────────────────────────

test('parseMaxAgeDays rejects empty, whitespace, null, and undefined while keeping "0" valid', () => {
  for (const bad of ['', '   ', '\t\n', null, undefined]) {
    const res = parseMaxAgeDays(bad);
    assert.equal(res.ok, false, `expected parseMaxAgeDays(${JSON.stringify(bad)}) to fail`);
  }
  assert.deepEqual(parseMaxAgeDays('0'), { ok: true, maxAgeMs: 0 });
  assert.deepEqual(parseMaxAgeDays(' 7 '), { ok: true, maxAgeMs: 7 * 24 * 60 * 60 * 1000 });
});

test('CLI rejects empty --max-age "" with exit 1', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-empty-age-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc/tickets.json'), JSON.stringify({ tickets: [makeTicket('T1')] }));

  const res = spawnSync(process.execPath, [BIN, 'T1', '--max-age', '', '--offline'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /--max-age/);
});

// ── Forest skipped-line attribution (no N× multiplication) ─────────────────────

test('checkAll attributes forest skipped lines once even when ticket 0 is oversize', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-skipped-once-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });

  const { privateKey, publicKey } = generateEd25519KeyPair();
  writeFileSync(join(adlcDir, 'admin.pub'), publicKey);

  const over = { id: 'T-OVER', title: 'Huge', body: 'x'.repeat(TICKET_TEXT_MAX_CHARS + 200) };
  const t1 = makeTicket('T1');
  const t2 = makeTicket('T2');
  const t3 = makeTicket('T3');

  for (const tk of [t1, t2, t3]) {
    record({ dir: adlcDir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: privateKey });
  }
  // Append exactly 1 corrupt line to manifest.jsonl
  writeFileSync(join(adlcDir, 'manifest.jsonl'), '{corrupt-json-line\n', { flag: 'a' });

  let calls = 0;
  const results = await checkAll([over, t1, t2, t3], 'cheap', {
    dir: adlcDir,
    key: null,
    resolveModelFn: () => MODEL,
    checkTicketFn: async () => {
      calls += 1;
      return { id: 'unexpected', gaps: [], usage: null };
    },
  });

  assert.equal(calls, 0);
  assert.equal(results[0].oversize, true);
  assert.equal(results[0].cacheSkipped, 0);
  assert.equal(results[1].cached, true);
  assert.equal(results[1].cacheSkipped, 1);
  assert.equal(results[2].cached, true);
  assert.equal(results[2].cacheSkipped, 0);
  assert.equal(results[3].cached, true);
  assert.equal(results[3].cacheSkipped, 0);
  assert.equal(results.reduce((s, r) => s + r.cacheSkipped, 0), 1);
});

test('CLI --all reports exact 1 skipped manifest line across 3 cached tickets (zero secret key, Ed25519 admin.pub)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-cli-ed25519-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });

  const { privateKey, publicKey } = generateEd25519KeyPair();
  writeFileSync(join(adlcDir, 'admin.pub'), publicKey);

  const tickets = [makeTicket('T1'), makeTicket('T2'), makeTicket('T3')];
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets }));
  for (const tk of tickets) {
    record({ dir: adlcDir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: privateKey });
  }
  writeFileSync(join(adlcDir, 'manifest.jsonl'), '{not-json\n', { flag: 'a' });

  const res = spawnSync(process.execPath, [BIN, '--all'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: 'test-key-never-called-on-cache-hit',
      OPENAI_API_KEY: '',
      GEMINI_API_KEY: '',
      ADLC_PROVIDER: 'anthropic',
      ADLC_MODEL_CHEAP: MODEL,
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
    },
  });

  assert.equal(res.status, 0, `expected exit 0 on Ed25519 cache hit, got ${res.status}: ${res.stderr}`);
  assert.match(res.stdout, /\(cached\)/);
  assert.match(res.stderr, /coldstart: 1 unreadable manifest line\(s\) were skipped/);
  assert.doesNotMatch(res.stderr, /ADLC_MANIFEST_KEY is not set/);
});

// ── Ed25519 verification, dual-mode, fail-closed & hermeticity ───────────────

test('trustedCacheEntries verifies Ed25519 via publicKey/dir, dual-mode with HMAC, and rejects tampered/wrong-key/unsigned', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-ed25519-trust-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });

  const kp1 = generateEd25519KeyPair();
  const kp2 = generateEd25519KeyPair();
  const hmacKey = 'test-hmac-secret-key-0123456789abcdef';
  writeFileSync(join(adlcDir, 'admin.pub'), kp1.publicKey);

  const tk = makeTicket('T-TRUST');
  const edEntry = record({ dir: adlcDir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: kp1.privateKey });

  const kp2Dir = join(dir, 'kp2');
  const hmacDir = join(dir, 'hmac');
  mkdirSync(kp2Dir, { recursive: true });
  mkdirSync(hmacDir, { recursive: true });
  const wrongEdEntry = record({ dir: kp2Dir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: kp2.privateKey });
  const hmacEntry = record({ dir: hmacDir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: hmacKey });
  const unsignedEntry = { ...edEntry, sig: undefined, sigAlg: undefined, sigVersion: undefined };
  const tamperedEd = { ...edEntry, data: { ...edEntry.data, tampered: true } };

  const all = [edEntry, wrongEdEntry, hmacEntry, unsignedEntry, tamperedEd];

  // Zero-secret publicKey only: accepts ONLY kp1's untampered Ed25519 entry
  assert.deepEqual(trustedCacheEntries(all, { publicKey: kp1.publicKey }), [edEntry]);
  assert.deepEqual(trustedCacheEntries(all, { dir: adlcDir }), [edEntry]);

  // Dual-mode (HMAC key + Ed25519 publicKey): accepts both valid HMAC and valid Ed25519
  assert.deepEqual(trustedCacheEntries(all, { key: hmacKey, publicKey: kp1.publicKey }), [edEntry, hmacEntry]);

  // Omitting both key, publicKey, and dir returns [] even when process.cwd() has .adlc/admin.pub
  assert.deepEqual(trustedCacheEntries(all, { key: null }), []);
  assert.equal(cacheLookupState({ force: false, model: MODEL, key: null, publicKey: kp1.publicKey, mockSeamActive: false }), 'enabled');
  assert.equal(cacheLookupState({ force: false, model: MODEL, key: null, publicKey: null, mockSeamActive: false }), 'no-key');
});

test('corrupt or symlinked admin.pub fails closed in resolveCachePublicKey, checkAll, and CLI', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-bad-admin-pub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets: [makeTicket('T1')] }));

  // Corrupt PEM
  writeFileSync(join(adlcDir, 'admin.pub'), 'not a valid pem\n');
  assert.throws(() => resolveCachePublicKey(adlcDir), /invalid admin\.pub/);
  await assert.rejects(
    () => checkAll([makeTicket('T1')], 'cheap', { dir: adlcDir, resolveModelFn: () => MODEL }),
    /invalid admin\.pub/,
  );

  const cliRes = spawnSync(process.execPath, [BIN, 'T1'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: 'test-key-never-called',
      ADLC_PROVIDER: 'anthropic',
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
    },
  });
  assert.equal(cliRes.status, 1);
  assert.match(cliRes.stderr, /invalid admin\.pub/);

  // Symlinked admin.pub also fails closed
  const outside = join(dir, 'outside.pub');
  const { publicKey } = generateEd25519KeyPair();
  writeFileSync(outside, publicKey);
  rmSync(join(adlcDir, 'admin.pub'));
  symlinkSync(outside, join(adlcDir, 'admin.pub'));
  assert.throws(() => resolveCachePublicKey(adlcDir), /invalid admin\.pub/);
});

test('checkAll does not leak ambient process.env.ADLC_MANIFEST_KEY when key is omitted', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-hermetic-'));
  const prevKey = process.env.ADLC_MANIFEST_KEY;
  t.after(() => {
    if (prevKey === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevKey;
    rmSync(dir, { recursive: true, force: true });
  });

  const hmacKey = 'ambient-leak-hmac-key-0123456789abcdef';
  const tk = makeTicket('T-HERM');
  record({ dir, gate: GATE_NAME, ticket: tk.id, rawData: makeCachePayload(tk), key: hmacKey });

  process.env.ADLC_MANIFEST_KEY = hmacKey;
  let auditCalls = 0;
  const results = await checkAll([tk], 'cheap', {
    dir,
    resolveModelFn: () => MODEL,
    checkTicketFn: async (ticket) => {
      auditCalls += 1;
      return { id: ticket.id, gaps: [], usage: null };
    },
  });
  assert.equal(auditCalls, 1, 'checkAll must NOT implicitly read process.env.ADLC_MANIFEST_KEY');
  assert.equal(results[0].cached, false);
});

test('coldstart CLI with active ADLC_GATE_MOCK_RESPONSE skips cache lookup even with corrupt admin.pub', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-mock-seam-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  writeFileSync(join(adlcDir, 'tickets.json'), JSON.stringify({ tickets: [makeTicket('T1')] }));
  writeFileSync(join(adlcDir, 'admin.pub'), 'not a valid pem\n');

  const res = spawnSync(process.execPath, [BIN, 'T1'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ADLC_GATE_MOCK_RESPONSE: JSON.stringify({ gaps: [] }),
      ANTHROPIC_API_KEY: 'test-key-mocked',
      OPENAI_API_KEY: '',
      GEMINI_API_KEY: '',
      ADLC_PROVIDER: 'anthropic',
      ADLC_MODEL_CHEAP: MODEL,
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
    },
  });

  assert.equal(res.status, 0, `expected exit 0 with active mock seam, got ${res.status}: ${res.stderr}`);
  assert.doesNotMatch(res.stderr, /invalid admin\.pub/);
  assert.doesNotMatch(res.stderr, /ADLC_MANIFEST_KEY is not set/);
});

