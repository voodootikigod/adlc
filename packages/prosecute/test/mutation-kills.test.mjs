import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateEd25519KeyPair, signEntryEd25519 } from '@adlc/gate-manifest/lib/sign.mjs';
import { sha256 } from '@adlc/tickets/lib/canonical.mjs';
import { assertNoTruncation } from '../lib/attestation-store.mjs';
import { changesetKey } from '../lib/consensus-fix/agreement.mjs';
import { buildPrompt } from '../lib/consensus-fix/prompt.mjs';
import { carryForwardCrossModelReview, hasCrossModelApprove } from '../lib/cross-model.mjs';
import { runEvaluate } from '../lib/decision-layer/evaluate.mjs';
import { appendRecord } from '../lib/decision-layer/record.mjs';
import { loadCustomLenses } from '../lib/lenses.mjs';
import { isFindingLine, parseFindingLine } from '../lib/model-ratchet/run-review.mjs';
import { verifyRepro } from '../lib/verify-repro.mjs';

const MODEL_RATCHET_BIN = fileURLToPath(new URL('../bin/model-ratchet.mjs', import.meta.url));

describe('@adlc/prosecute mutation kills', () => {
  it('model-ratchet --help exits 0 explicitly', () => {
    const res = spawnSync(process.execPath, [MODEL_RATCHET_BIN, '--help'], { encoding: 'utf8' });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /model-ratchet/);
  });

  it('assertNoTruncation ignores ed25519-tagged carry links when classifying legacy HMAC entries', () => {
    const { privateKey, publicKey } = generateEd25519KeyPair();
    const revEntry = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-01-01T00:00:00.000Z',
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: 'rev-old' },
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: 'ed25519',
    };
    revEntry.sig = signEntryEd25519(privateKey, revEntry);

    const forgedEdCarryLink = {
      seq: 2,
      gate: 'cross-model-review',
      ts: '2026-01-01T00:01:00.000Z',
      ticket: 'T-1',
      data: { carriedFrom: 'rev-old', revision: 'rev-cur' },
      sigAlg: 'ed25519',
      sig: 'invalid-sig',
    };

    const res = assertNoTruncation({
      prEntries: [],
      observedEntries: [revEntry],
      carryLinkEntries: [forgedEdCarryLink],
      ticket: 'T-1',
      revision: 'rev-cur',
      key: null,
      publicKey,
    });
    assert.equal(res.ok, true);
  });

  it('changesetKey produces order-independent keys regardless of input file order', () => {
    const k1 = changesetKey([
      { file: 'b.mjs', hunks: [{ startLine: 1, endLine: 1, replacement: 'x' }] },
      { file: 'a.mjs', hunks: [{ startLine: 2, endLine: 2, replacement: 'y' }] },
    ]);
    const k2 = changesetKey([
      { file: 'a.mjs', hunks: [{ startLine: 2, endLine: 2, replacement: 'y' }] },
      { file: 'b.mjs', hunks: [{ startLine: 1, endLine: 1, replacement: 'x' }] },
    ]);
    assert.equal(k1, k2);
  });

  it('buildPrompt includes custom lenses section when customLenses are supplied', () => {
    const out = buildPrompt({
      testCmd: 'npm test',
      testOutput: 'failed',
      snapshot: { 'src/a.mjs': 'export const a = 1;\n' },
      customLenses: [{
        name: 'sec',
        path: '.adlc/lenses/sec.md',
        content: 'verify bounds',
        fenced: '<<<LENS:sec>>>\nverify bounds\n<<<END>>>',
      }],
    });
    assert.ok(out.includes('verify bounds'));
    assert.ok(out.includes('<<<LENS:sec>>>'));
  });

  it('hasCrossModelApprove honors Ed25519-signed needs-attention revocation in pure Ed25519 mode', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-ed-rev-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const { privateKey, publicKey } = generateEd25519KeyPair();
    writeFileSync(join(adlcDir, 'admin.pub'), publicKey);

    const e1 = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-01-01T00:00:00.000Z',
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'approve', revision: 'rev-1' },
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: 'ed25519',
    };
    e1.sig = signEntryEd25519(privateKey, e1);
    const l1 = JSON.stringify(e1);

    const e2 = {
      seq: 2,
      gate: 'cross-model-review',
      ts: '2026-01-01T00:01:00.000Z',
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: 'rev-1' },
      files: {},
      prev: sha256(l1),
      sigVersion: 2,
      sigAlg: 'ed25519',
    };
    e2.sig = signEntryEd25519(privateKey, e2);
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${l1}\n${JSON.stringify(e2)}\n`);

    const ok = hasCrossModelApprove({
      dir: adlcDir,
      ticket: 'T-1',
      revision: 'rev-1',
      authorProvider: 'anthropic',
      key: null,
      publicKey,
      observedEntries: [e2],
    });
    assert.equal(ok, false);
  });

  it('carryForwardCrossModelReview rejects Ed25519-signed same-digest revocation in another segment', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-cf-rev-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t.co', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'init'], { cwd: dir });
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    const { privateKey, publicKey } = generateEd25519KeyPair();
    writeFileSync(join(adlcDir, 'admin.pub'), publicKey);
    writeFileSync(join(adlcDir, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));

    const digest = 'd'.repeat(64);
    const fromRevision = `git-change:${'a'.repeat(40)}:${digest}`;
    const e1 = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-01-01T00:00:00.000Z',
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'approve', revision: fromRevision },
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: 'ed25519',
    };
    e1.sig = signEntryEd25519(privateKey, e1);
    const l1 = JSON.stringify(e1);
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${l1}\n`);

    const e2 = {
      seq: 1,
      anchor: { segment: 'root', seq: 1, lineHash: sha256(l1) },
      branch: 'other-branch',
      gate: 'cross-model-review',
      ts: '2026-01-01T00:01:00.000Z',
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: `git-change:${'c'.repeat(40)}:${digest}` },
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: 'ed25519',
    };
    e2.sig = signEntryEd25519(privateKey, e2);
    writeFileSync(join(adlcDir, 'manifest.d', 'other-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl'), `${JSON.stringify(e2)}\n`);

    assert.throws(
      () => carryForwardCrossModelReview({
        dir: adlcDir,
        ticket: 'T-1',
        fromRevision,
        revision: `git-change:${'b'.repeat(40)}:${digest}`,
        key: privateKey,
        publicKey,
      }),
      /needs-attention/i,
    );
  });

  it('prompt-only runEvaluate defaults linesAdded and linesDeleted to 0 outside git repos', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-eval-empty-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const res = await runEvaluate({
      mode: 'prompt-only',
      promptOnly: true,
      pack: 'change-risk-v1',
      provider: 'mock',
      model: 'mock-1',
      ticket: null,
      explicitRevision: false,
    }, { cwd: dir });
    assert.equal(res.exitCode, 0);
    assert.ok(res.prompt.includes('"linesAdded":0'));
    assert.ok(res.prompt.includes('"linesDeleted":0'));
  });

  it('appendRecord retries lock acquisition 200 times before failing closed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-rec-lock-'));
    const origWait = Atomics.wait;
    let waitCalls = 0;
    try {
      mkdirSync(join(dir, '.adlc', 'decisions', 'runs.jsonl.lock'), { recursive: true });
      Atomics.wait = () => { waitCalls += 1; return 'timed-out'; };
      assert.throws(() => appendRecord(dir, { ticketId: 'T-1' }), /could not write the run record/i);
      assert.equal(waitCalls, 200);
    } finally {
      Atomics.wait = origWait;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loadCustomLenses caps at 32 files and rejects files larger than 64 KiB', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-lenses-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const d33 = join(dir, 'many');
    mkdirSync(join(d33, '.adlc', 'lenses'), { recursive: true });
    for (let i = 1; i <= 33; i += 1) {
      writeFileSync(join(d33, '.adlc', 'lenses', `lens-${String(i).padStart(2, '0')}.md`), `rule ${i}\n`);
    }
    const loaded = loadCustomLenses({ cwd: d33 });
    assert.equal(loaded.length, 32);

    const dBig = join(dir, 'big');
    mkdirSync(join(dBig, '.adlc', 'lenses'), { recursive: true });
    writeFileSync(join(dBig, '.adlc', 'lenses', 'big.md'), 'x'.repeat(64 * 1024 + 1));
    assert.throws(() => loadCustomLenses({ cwd: dBig }), /65537|bytes|exceeds/i);
  });

  it('run-review strips URI scheme tokens before matching file:line locations', () => {
    assert.equal(isFindingLine('See https://example.com/(src/a.js:12) for details'), false);
    assert.equal(parseFindingLine('See https://example.com/path/file.js:12 for details', 'a.mjs').location, null);
  });

  it('verifyRepro emits signal and sandbox fields cleanly when defined', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-repro-sig-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const res = verifyRepro({
      cmd: `node -e "process.kill(process.pid, 'SIGKILL')"`,
      unsafeNoSandbox: true,
      sandboxType: null,
      root: dir,
    });
    assert.equal(res.operationalError, true);
    assert.equal(Object.prototype.hasOwnProperty.call(res, 'signal'), true);
    assert.equal(res.signal, 'SIGKILL');
    assert.equal(Object.prototype.hasOwnProperty.call(res, 'sandbox'), true);
    assert.equal(res.sandbox, 'none');
  });

  it('model-ratchet --review-cmd exits 2 when invoked in a git repository with no source files', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pros-mr-empty-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    writeFileSync(join(dir, 'README.md'), '# empty\n');
    execFileSync('git', ['add', 'README.md'], { cwd: dir });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init'], { cwd: dir });
    const res = spawnSync(
      process.execPath,
      [MODEL_RATCHET_BIN, '--review-cmd', 'echo ok'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(res.status, 2);
  });

  it('changesetKey breaks startLine ties consistently using endLine across input orders', () => {
    assert.equal(
      changesetKey([{ file: 'a.mjs', hunks: [{ startLine: 1, endLine: 5, replacement: 'b' }, { startLine: 1, endLine: 2, replacement: 'a' }] }]),
      changesetKey([{ file: 'a.mjs', hunks: [{ startLine: 1, endLine: 2, replacement: 'a' }, { startLine: 1, endLine: 5, replacement: 'b' }] }]),
    );
  });
});
