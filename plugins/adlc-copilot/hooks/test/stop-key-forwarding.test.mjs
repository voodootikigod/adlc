import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnHook } from './helpers/run-hook.mjs';
import { computeRiskTier, deriveRiskSignals, manifestChainIsSigned } from '../adlc-build-gate.mjs';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIFECYCLE = join(HOOKS_DIR, 'adlc-lifecycle.mjs');
const BUILD_GATE = join(HOOKS_DIR, 'adlc-build-gate.mjs');

function makeFakeAdlc(t, logFile, { verifyExit = 0, verifyStderr = '' } = {}) {
  const binDir = mkdtempSync(join(tmpdir(), 'adlc-copilot-key-bin-'));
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
  const lines = Array.from({ length: count }, () => JSON.stringify({ type: 'tool_use', name: 'edit' }));
  writeFileSync(tp, lines.join('\n') + '\n', 'utf8');
  return tp;
}

describe('adlc-copilot Stop key forwarding, manifestChainIsSigned, and build-gate parity', () => {
  it('forwards ADLC_MANIFEST_KEY to both record-session-usage and gate-manifest verify', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-copilot-key-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(
      join(root, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-CP-K', title: 'Key test', status: 'in-progress', scope: [], rails: [] }] }),
      'utf8',
    );
    writeFileSync(join(root, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-CP-K' }), 'utf8');
    writeFileSync(join(root, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');

    const tp = join(root, 'transcript.jsonl');
    writeFileSync(tp, '{"message":{"id":"m1","usage":{"input_tokens":15}}}\n', 'utf8');
    const logFile = join(root, 'calls.jsonl');
    const fakeAdlc = makeFakeAdlc(t, logFile);

    const res = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root, transcript_path: tp, session_id: 'cp-key-1' }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeAdlc, ADLC_MANIFEST_KEY: 'copilot-manifest-key' },
    });
    assert.equal(res.status, 0, res.stderr);
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].argv[1], 'record-session-usage');
    assert.equal(calls[0].key, 'copilot-manifest-key');
    assert.equal(calls[1].argv[1], 'verify');
    assert.equal(calls[1].key, 'copilot-manifest-key');
  });

  it('falls back to exit code when verify exits non-zero with empty stderr, and preserves non-empty stderr', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-copilot-empty-err-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });

    const log1 = join(root, 'calls1.jsonl');
    const fakeEmpty = makeFakeAdlc(t, log1, { verifyExit: 4, verifyStderr: '  \n' });
    const r1 = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeEmpty },
    });
    assert.equal(r1.status, 0, r1.stderr);
    const out1 = JSON.parse(r1.stdout);
    assert.match(out1.additionalContext, /\(exit 4\)/);

    const log2 = join(root, 'calls2.jsonl');
    const fakeWithMsg = makeFakeAdlc(t, log2, { verifyExit: 2, verifyStderr: 'bad signature\n' });
    const r2 = spawnHook([LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: root }),
      env: { ...process.env, ADLC_CLI_COMMAND: fakeWithMsg },
    });
    assert.equal(r2.status, 0, r2.stderr);
    const out2 = JSON.parse(r2.stdout);
    assert.match(out2.additionalContext, /\(bad signature\)/);
  });

  it('matches .adlc/manifest.d/** and bidirectional globs in deriveRiskSignals', () => {
    assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.jsonl'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ scope: ['.adlc/manifest.d/seg-001.jsonl'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ rails: ['.adlc/manifest.d/**'] }).includes('mutates-manifest'));
    assert.ok(deriveRiskSignals({ scope: ['.adlc/**'] }).includes('mutates-manifest'));
    assert.equal(computeRiskTier({ scope: ['.adlc/manifest.d/seg-001.jsonl'] }).tier, 'high');
    assert.equal(computeRiskTier({ scope: ['src/app.mjs'] }).tier, 'normal');
  });

  it('manifestChainIsSigned handles unsigned, signed, segments, corrupt entries, symlinks, and directory entry bounds', (t) => {
    const mk = () => {
      const dir = mkdtempSync(join(tmpdir(), 'adlc-cp-chain-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      mkdirSync(join(dir, '.adlc'), { recursive: true });
      return dir;
    };

    // Missing manifest files -> unsigned
    const empty = mk();
    assert.equal(manifestChainIsSigned(empty), false);

    // Unsigned manifest.jsonl -> false
    const unsigned = mk();
    writeFileSync(join(unsigned, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart"}\n\n', 'utf8');
    assert.equal(manifestChainIsSigned(unsigned), false);

    // Signed manifest.jsonl -> true
    const signedRoot = mk();
    writeFileSync(join(signedRoot, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","sig":"abc123"}\n', 'utf8');
    assert.equal(manifestChainIsSigned(signedRoot), true);

    // Unsigned manifest.d segment -> false
    const unsignedSeg = mk();
    mkdirSync(join(unsignedSeg, '.adlc', 'manifest.d'), { recursive: true });
    writeFileSync(join(unsignedSeg, '.adlc', 'manifest.d', '001.jsonl'), '{"seq":1,"gate":"coldstart"}\n', 'utf8');
    writeFileSync(join(unsignedSeg, '.adlc', 'manifest.d', 'README.txt'), 'ignored\n', 'utf8');
    assert.equal(manifestChainIsSigned(unsignedSeg), false);

    // Signed manifest.d segment -> true
    const signedSeg = mk();
    mkdirSync(join(signedSeg, '.adlc', 'manifest.d'), { recursive: true });
    writeFileSync(join(signedSeg, '.adlc', 'manifest.d', '001.jsonl'), '{"seq":1,"gate":"coldstart","sig":"xyz"}\n', 'utf8');
    assert.equal(manifestChainIsSigned(signedSeg), true);

    // Corrupt JSON line -> fail closed (true)
    const corrupt = mk();
    writeFileSync(join(corrupt, '.adlc', 'manifest.jsonl'), '{not-json\n', 'utf8');
    assert.equal(manifestChainIsSigned(corrupt), true);

    // manifest.d is a regular file (not directory) -> fail closed (true)
    const badSegDir = mk();
    writeFileSync(join(badSegDir, '.adlc', 'manifest.d'), 'not a dir', 'utf8');
    assert.equal(manifestChainIsSigned(badSegDir), true);

    // manifest.jsonl is a symlink -> fail closed (true)
    const symFile = mk();
    const realTarget = join(symFile, 'real.jsonl');
    writeFileSync(realTarget, '{"seq":1}\n', 'utf8');
    symlinkSync(realTarget, join(symFile, '.adlc', 'manifest.jsonl'));
    assert.equal(manifestChainIsSigned(symFile), true);

    // Exactly 500 non-jsonl entries + manifest.jsonl -> still allowed (false)
    const atLimit = mk();
    writeFileSync(join(atLimit, '.adlc', 'manifest.jsonl'), '{"seq":1}\n', 'utf8');
    mkdirSync(join(atLimit, '.adlc', 'manifest.d'), { recursive: true });
    for (let i = 0; i < 500; i += 1) {
      writeFileSync(join(atLimit, '.adlc', 'manifest.d', `f-${i}.txt`), '', 'utf8');
    }
    assert.equal(manifestChainIsSigned(atLimit), false);

    // 501 entries in manifest.d -> exceeds MANIFEST_SCAN_MAX_FILES (true)
    const overLimit = mk();
    mkdirSync(join(overLimit, '.adlc', 'manifest.d'), { recursive: true });
    for (let i = 0; i < 501; i += 1) {
      writeFileSync(join(overLimit, '.adlc', 'manifest.d', `f-${i}.txt`), '', 'utf8');
    }
    assert.equal(manifestChainIsSigned(overLimit), true);

    // 500 jsonl segments + manifest.jsonl -> files.length === 501 > 500 (true)
    const overFilesLen = mk();
    writeFileSync(join(overFilesLen, '.adlc', 'manifest.jsonl'), '{"seq":1}\n', 'utf8');
    mkdirSync(join(overFilesLen, '.adlc', 'manifest.d'), { recursive: true });
    for (let i = 0; i < 500; i += 1) {
      writeFileSync(join(overFilesLen, '.adlc', 'manifest.d', `s-${i}.jsonl`), '{"seq":1}\n', 'utf8');
    }
    assert.equal(manifestChainIsSigned(overFilesLen), true);

    // Oversized manifest file (> 1 MiB) -> fail closed (true)
    const oversized = mk();
    writeFileSync(join(oversized, '.adlc', 'manifest.jsonl'), 'a'.repeat(1024 * 1024 + 1), 'utf8');
    assert.equal(manifestChainIsSigned(oversized), true);
  });

  it('emits distinct refusal diagnostic for signed-chain keyless bypass vs unsigned recorder failure', (t) => {
    const signedRoot = mkdtempSync(join(tmpdir(), 'adlc-cp-signed-'));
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
      input: JSON.stringify({ cwd: signedRoot, toolName: 'edit', toolArgs: '{}', transcriptPath: tpSigned }),
      env: { ...process.env, ADLC_BUILD_GATE_BYPASS: '1', PATH: '' },
    });
    assert.equal(resSigned.status, 0);
    const outSigned = JSON.parse(resSigned.stdout);
    assert.match(outSigned.reason, /signed manifest chain/i);
    assert.match(outSigned.reason, /Keyless hooks refuse/i);

    const unsignedRoot = mkdtempSync(join(tmpdir(), 'adlc-cp-unsigned-'));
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
      input: JSON.stringify({ cwd: unsignedRoot, toolName: 'edit', toolArgs: '{}', transcriptPath: tpUnsigned }),
      env: { ...process.env, ADLC_BUILD_GATE_BYPASS: '1', PATH: '', ADLC_CLI_COMMAND: '' },
    });
    assert.equal(resUnsigned.status, 0);
    const outUnsigned = JSON.parse(resUnsigned.stdout);
    assert.match(outUnsigned.reason, /could not be recorded to the gate-manifest/i);
  });

  it('rejects relative and traversal ADLC_CLI_COMMAND overrides in compiled lifecycle hook', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-copilot-bad-cmd-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });

    for (const badCmd of ['relative/adlc', `${root}/sub/../adlc`]) {
      const res = spawnHook([LIFECYCLE, 'verify'], {
        input: JSON.stringify({ cwd: root }),
        env: { ...process.env, PATH: '', ADLC_CLI_COMMAND: badCmd },
      });
      assert.equal(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.match(out.additionalContext, /trusted adlc binary not found/i);
    }
  });
});
