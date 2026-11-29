import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { harvestTranscriptUsage, recordSessionUsage } from '../index.mjs';
import { loadFiltered } from '../lib/show.mjs';
import { record } from '../lib/record.mjs';

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(PKG_DIR, 'bin', 'gate-manifest.mjs');

function makeTempDir(t, prefix = 'adlc-session-usage-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJsonlTranscript(filePath, rows) {
  writeFileSync(filePath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

describe('recordSessionUsage library contract', () => {
  it('enforces explicit { key } hermeticity (rejects undefined and empty string)', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const tp = join(dir, 'transcript.jsonl');
    writeJsonlTranscript(tp, [{ message: { id: 'm1', usage: { input_tokens: 100, output_tokens: 20 } } }]);

    assert.throws(() => recordSessionUsage({ transcriptPath: tp, dir: adlcDir, key: undefined }), /key/i);
    assert.throws(() => recordSessionUsage({ transcriptPath: tp, dir: adlcDir, key: '' }), /key/i);
  });

  it('records unsigned session usage with key: null and deduplicates identical transcriptSha256', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const tp = join(dir, 'transcript.jsonl');
    writeJsonlTranscript(tp, [
      { message: { id: 'm1', model: 'claude-sonnet-4', usage: { input_tokens: 200, output_tokens: 50, cache_read_input_tokens: 40 } } },
    ]);

    const first = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-1', dir: adlcDir, key: null });
    assert.equal(first.recorded, true);
    assert.equal(first.reason, 'recorded');
    assert.deepEqual(first.delta, { inputTokens: 200, outputTokens: 50, cachedTokens: 40 });

    const second = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-1', dir: adlcDir, key: null });
    assert.equal(second.recorded, false);
    assert.equal(second.reason, 'duplicate-or-zero-delta');

    const { entries } = loadFiltered({ dir: adlcDir });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].gate, 'p4');
    assert.equal(entries[0].data.sessionTelemetry, true);
    assert.equal(entries[0].data.usage.inputTokens, 200);
    assert.equal(entries[0].data.usage.outputTokens, 50);
    assert.equal(entries[0].data.usage.cachedTokens, 40);
  });

  it('computes monotonic per-session token deltas across growing transcripts', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const tp = join(dir, 'transcript.jsonl');

    writeJsonlTranscript(tp, [
      { message: { id: 'm1', usage: { input_tokens: 100, output_tokens: 30 } } },
    ]);
    const r1 = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-delta', dir: adlcDir, key: null });
    assert.equal(r1.recorded, true);
    assert.deepEqual(r1.delta, { inputTokens: 100, outputTokens: 30, cachedTokens: 0 });

    writeJsonlTranscript(tp, [
      { message: { id: 'm1', usage: { input_tokens: 100, output_tokens: 30 } } },
      { message: { id: 'm2', usage: { input_tokens: 150, output_tokens: 45, cache_read_input_tokens: 20 } } },
    ]);
    const r2 = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-delta', dir: adlcDir, key: null });
    assert.equal(r2.recorded, true);
    assert.deepEqual(r2.delta, { inputTokens: 150, outputTokens: 45, cachedTokens: 20 });

    const { entries } = loadFiltered({ dir: adlcDir });
    assert.equal(entries.length, 2);
    assert.equal(entries[1].data.usage.inputTokens, 150);
    assert.equal(entries[1].data.usage.outputTokens, 45);
    assert.equal(entries[1].data.usage.cachedTokens, 20);
  });

  it('signs entries with HMAC key and refuses unsigned appends into signed or keyed ledgers', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const secret = 'test-hmac-secret-key-for-session-usage';
    record({ gate: 'coldstart', dir: adlcDir, key: secret });

    const tp = join(dir, 'transcript.jsonl');
    writeJsonlTranscript(tp, [{ message: { id: 'm1', usage: { input_tokens: 300, output_tokens: 60 } } }]);

    const refused = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-signed', dir: adlcDir, key: null });
    assert.equal(refused.recorded, false);
    assert.equal(refused.reason, 'key-required');

    const signed = recordSessionUsage({ transcriptPath: tp, sessionId: 'sess-signed', dir: adlcDir, key: secret });
    assert.equal(signed.recorded, true);
    const { entries } = loadFiltered({ dir: adlcDir });
    assert.equal(entries.length, 2);
    assert.equal(typeof entries[1].sig, 'string');
    assert.ok(entries[1].sig.length > 0);
  });

  it('refuses unsigned appends into a keyed manifest.d forest', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    writeFileSync(join(adlcDir, 'manifest.d', '.store.json'), JSON.stringify({ version: 1, auth: 'keyed' }), 'utf8');
    const tp = join(dir, 'transcript.jsonl');
    writeJsonlTranscript(tp, [{ message: { id: 'm1', usage: { input_tokens: 50, output_tokens: 10 } } }]);

    const refused = recordSessionUsage({ transcriptPath: tp, dir: adlcDir, key: null });
    assert.equal(refused.recorded, false);
    assert.equal(refused.reason, 'key-required');
  });

  it('returns no-usage for missing or empty transcripts', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    assert.equal(harvestTranscriptUsage(join(dir, 'missing.jsonl')), null);

    const res = recordSessionUsage({ transcriptPath: join(dir, 'missing.jsonl'), dir: adlcDir, key: null });
    assert.equal(res.recorded, false);
    assert.equal(res.reason, 'no-usage');
    assert.equal(res.delta, null);
  });
});

describe('gate-manifest record-session-usage CLI subprocess', () => {
  it('exits 1 when --transcript is missing or empty', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const r1 = spawnSync(process.execPath, [BIN, 'record-session-usage', '--dir', adlcDir], {
      encoding: 'utf8',
      env: { ...process.env, ADLC_MANIFEST_KEY: '' },
    });
    assert.equal(r1.status, 1);

    const r2 = spawnSync(process.execPath, [BIN, 'record-session-usage', '--transcript', '   ', '--dir', adlcDir], {
      encoding: 'utf8',
      env: { ...process.env, ADLC_MANIFEST_KEY: '' },
    });
    assert.equal(r2.status, 1);
  });

  it('records usage via CLI, degrades stale --ticket pointers, and deduplicates repeat invocations', (t) => {
    const dir = makeTempDir(t);
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'tickets'), { recursive: true });
    writeFileSync(
      join(adlcDir, 'tickets', 'T-REAL-1.json'),
      JSON.stringify({ id: 'T-REAL-1', title: 'Real ticket', status: 'in-progress', scope: [], rails: [] }),
      'utf8'
    );
    const tp = join(dir, 'session.jsonl');
    writeJsonlTranscript(tp, [
      { message: { id: 'msg-1', usage: { input_tokens: 400, output_tokens: 80, cache_read_input_tokens: 25 } } },
    ]);

    const cleanEnv = { ...process.env };
    delete cleanEnv.ADLC_MANIFEST_KEY;
    delete cleanEnv.ADLC_MANIFEST_KEY_FILE;

    const r1 = spawnSync(
      process.execPath,
      [BIN, 'record-session-usage', '--transcript', tp, '--session-id', 'cli-s1', '--ticket', 'T-STALE-999', '--dir', adlcDir, '--json'],
      { encoding: 'utf8', env: cleanEnv }
    );
    assert.equal(r1.status, 0, r1.stderr);
    const parsed = JSON.parse(r1.stdout);
    assert.equal(parsed.recorded, true);
    assert.deepEqual(parsed.delta, { inputTokens: 400, outputTokens: 80, cachedTokens: 25 });

    const { entries } = loadFiltered({ dir: adlcDir });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].ticket, undefined);

    const r2 = spawnSync(
      process.execPath,
      [BIN, 'record-session-usage', '--transcript', tp, '--session-id', 'cli-s1', '--dir', adlcDir],
      { encoding: 'utf8', env: cleanEnv }
    );
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /session usage not recorded \(duplicate-or-zero-delta\)/);
  });
});
