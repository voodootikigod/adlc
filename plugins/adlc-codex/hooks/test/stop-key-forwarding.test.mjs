import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHook } from './helpers/run-hook.mjs';
import { computeRiskTier, deriveRiskSignals } from '../adlc-build-gate.mjs';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIFECYCLE = join(HOOKS_DIR, 'adlc-lifecycle.mjs');
const BUILD_GATE = join(HOOKS_DIR, 'adlc-build-gate.mjs');

function makeFakeAdlc(t, logFile, { verifyExit = 0, verifyStderr = '' } = {}) {
  const binDir = mkdtempSync(join(tmpdir(), 'adlc-codex-key-bin-'));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  const bin = join(binDir, 'adlc');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv, key: process.env.ADLC_MANIFEST_KEY ?? null }) + '\\n');
if (argv[0] === 'gate-manifest' && argv[1] === 'verify') {
  if (${JSON.stringify(verifyStderr)}) process.stderr.write(${JSON.stringify(verifyStderr)});
  process.exit(${verifyExit});
}
process.exit(0);
`,
    'utf8',
  );
  chmodSync(bin, 0o755);
  return bin;
}

function makeDegradedTranscript(dir, name = 'transcript.jsonl', count = 42) {
  const tp = join(dir, name);
  const lines = Array.from({ length: count }, () => JSON.stringify({ type: 'function_call', name: 'shell' }));
  writeFileSync(tp, lines.join('\n') + '\n', 'utf8');
  return tp;
}

describe('adlc-codex Stop key forwarding and build-gate parity', () => {
  it('forwards ADLC_MANIFEST_KEY to both record-session-usage and gate-manifest verify', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-codex-key-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(
      join(root, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-CX-K', title: 'Key test', status: 'in-progress', scope: [], rails: [] }] }),
      'utf8',
    );
    writeFileSync(join(root, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-CX-K' }), 'utf8');
    writeFileSync(join(root, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');

    const tp = join(root, 'transcript.jsonl');
    writeFileSync(tp, '{"message":{"id":"m1","usage":{"input_tokens":42}}}\n', 'utf8');
    const logFile = join(root, 'calls.jsonl');
    const fakeAdlc = makeFakeAdlc(t, logFile);

    const res = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root, transcript_path: tp, session_id: 'cx-key-1' }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeAdlc, ADLC_MANIFEST_KEY: 'test-manifest-key-value' },
    });
    assert.equal(res.status, 0, res.stderr);
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].argv[1], 'record-session-usage');
    assert.equal(calls[0].key, 'test-manifest-key-value');
    assert.equal(calls[1].argv[1], 'verify');
    assert.equal(calls[1].key, 'test-manifest-key-value');
  });

  it('falls back to exit code when verify exits non-zero with empty stderr, and preserves non-empty stderr', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-codex-empty-err-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });

    const log1 = join(root, 'calls1.jsonl');
    const fakeEmpty = makeFakeAdlc(t, log1, { verifyExit: 3, verifyStderr: '   \n' });
    const r1 = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeEmpty },
    });
    assert.equal(r1.status, 0, r1.stderr);
    const out1 = JSON.parse(r1.stdout);
    assert.match(out1.systemMessage, /\(exit 3\)/);

    const log2 = join(root, 'calls2.jsonl');
    const fakeWithMsg = makeFakeAdlc(t, log2, { verifyExit: 2, verifyStderr: 'chain tampered\n' });
    const r2 = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeWithMsg },
    });
    assert.equal(r2.status, 0, r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.match(out2.systemMessage, /\(chain tampered\)/);
  });

  it('matches .adlc/manifest.d/** and bidirectional globs in deriveRiskSignals', () => {
    assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.jsonl'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.d/seg-001.jsonl'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ rails: ['.adlc/manifest.d/**'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ scope: ['.adlc/**'] }).includes('mutates-manifest'));
    assert.equal(computeRiskTier({ scope: ['.adlc/manifest.d/seg-001.jsonl'] }).tier, 'high');
    assert.equal(computeRiskTier({ scope: ['src/app.mjs'] }).tier, 'normal');
  });

  it('emits distinct refusal diagnostic for signed-chain keyless bypass vs unsigned recorder failure', (t) => {
    const signedRoot = mkdtempSync(join(tmpdir(), 'adlc-codex-signed-'));
    t.after(() => rmSync(signedRoot, { recursive: true, force: true }));
    mkdirSync(join(signedRoot, '.adlc'), { recursive: true });
    writeFileSync(
      join(signedRoot, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-HR', title: 'High risk', status: 'in-progress', risk: 'high', scope: [], rails: [] }] }),
      'utf8',
    );
    writeFileSync(join(signedRoot, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-HR' }), 'utf8');
    writeFileSync(join(signedRoot, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","sig":"deadbeef"}\n', 'utf8');
    const tpSigned = makeDegradedTranscript(signedRoot);

    const resSigned = spawnHook([BUILD_GATE], {
      input: JSON.stringify({ cwd: signedRoot, tool_name: 'Edit', tool_input: { file_path: join(signedRoot, 'src/a.mjs') }, transcript_path: tpSigned }),
      env: { ...process.env, ADLC_BUILD_GATE_BYPASS: '1', PATH: '' },
    });
    assert.equal(resSigned.status, 2);
    assert.match(resSigned.stderr, /signed manifest chain/i);
    assert.match(resSigned.stderr, /Keyless hooks refuse/i);

    const unsignedRoot = mkdtempSync(join(tmpdir(), 'adlc-codex-unsigned-'));
    t.after(() => rmSync(unsignedRoot, { recursive: true, force: true }));
    mkdirSync(join(unsignedRoot, '.adlc'), { recursive: true });
    writeFileSync(
      join(unsignedRoot, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-HR', title: 'High risk', status: 'in-progress', risk: 'high', scope: [], rails: [] }] }),
      'utf8',
    );
    writeFileSync(join(unsignedRoot, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-HR' }), 'utf8');
    writeFileSync(join(unsignedRoot, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","prev":null}\n', 'utf8');
    const tpUnsigned = makeDegradedTranscript(unsignedRoot);

    const resUnsigned = spawnHook([BUILD_GATE], {
      input: JSON.stringify({ cwd: unsignedRoot, tool_name: 'Edit', tool_input: { file_path: join(unsignedRoot, 'src/a.mjs') }, transcript_path: tpUnsigned }),
      env: { ...process.env, ADLC_BUILD_GATE_BYPASS: '1', PATH: '', ADLC_CLI_COMMAND: '' },
    });
    assert.equal(resUnsigned.status, 2);
    assert.match(resUnsigned.stderr, /could not be recorded to the gate-manifest/i);
  });

  it('rejects relative and traversal ADLC_CLI_COMMAND overrides in compiled lifecycle hook', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-codex-bad-cmd-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });

    for (const badCmd of ['relative/adlc', `${root}/sub/../adlc`]) {
      const res = spawnHook([LIFECYCLE, 'verify'], {
        input: JSON.stringify({ cwd: root }),
        env: { ...process.env, PATH: '', ADLC_CLI_COMMAND: badCmd },
      });
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.match(out.systemMessage, /trusted adlc binary not found/i);
    }
  });
});
