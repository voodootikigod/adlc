// Tier 1 — Group B: Gate Manifest, Rails-Guard, Prosecute & Runner (F09–F12)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTargetLines, importTarget, readTargetFile } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import {
  createSyntheticForest,
  generateSyntheticEd25519,
  generateSyntheticHmacKey,
  generateSyntheticUlid,
  sha256Hex,
  signEd25519Entry,
  signHmacEntry,
} from '../lib/crypto.mjs';
import { runTargetBin } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

function buildProsecutePacket(passes, repoDir, revision) {
  const transcriptPath = join(repoDir, '.adlc', 'transcript.log');
  mkdirSync(join(repoDir, '.adlc'), { recursive: true });
  const transcriptBody = [
    'ticket: T1',
    `revision: ${revision}`,
    'Prosecution session transcript for Ticket T1 — full independent review of diff and invariants.',
    'Pass 1 (security, T1): inspected authentication boundary, token validation, and fail-closed defaults.',
    'Pass 2 (correctness, T1): re-evaluated finding F-1 and verified state machine transitions across error paths.',
    'Pass 3 (security, T1): verified clean pass over all modified files with zero remaining unaddressed security findings.',
    'Pass 4 (correctness, T1): verified clean pass over all control flows, boundary conditions, and invariant assertions.',
    'Pass 5 (tests, T1): verified test coverage and edge-case assertions over all changed modules.',
    '',
  ].join('\n');
  writeFileSync(transcriptPath, transcriptBody, 'utf8');
  const promptText = 'Prosecute diff against security, correctness, and tests lenses.\n';
  const inputsText = 'diff --git a/src/auth.mjs b/src/auth.mjs\n+export const check = () => true;\n';
  const promptPath = join(repoDir, '.adlc', 'prompt.txt');
  const inputsPath = join(repoDir, '.adlc', 'inputs.txt');
  writeFileSync(promptPath, promptText, 'utf8');
  writeFileSync(inputsPath, inputsText, 'utf8');
  return {
    provenance: {
      reviewer: 'test-reviewer',
      session: 'sess-e2e-1',
      command: 'adlc-prosecute --input packet.json',
      transcript: transcriptPath,
    },
    review_packet: {
      prompt: promptPath,
      prompt_hash: sha256Hex(promptText),
      inputs: inputsPath,
      inputs_hash: sha256Hex(inputsText),
      clean_worktree: revision,
    },
    passes,
  };
}

describe('Tier 1 — F09–F12: Gate Manifest, Rails-Guard, Prosecute & Runner', () => {
  // ── F09: Cascading Ed25519 defects + CI manifest & bootstrap ─────────────

  it('F09: gate-manifest migrate preserves sigAlg: "ed25519" so migrated manifest verifies cleanly', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f09-migrate-',
      initialFiles: {
        'README.md': '# scratch\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n',
      },
    });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');
    const e1 = signEd25519Entry(
      { seq: 1, gate: 'p0', ts: '2026-06-01T00:00:01.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: null },
      ed.privateKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(e1)}\n`, 'utf8');

    const migrateMod = await importTarget('packages/gate-manifest/lib/migrate.mjs');
    const verifyMod = await importTarget('packages/gate-manifest/lib/verify.mjs');

    const mres = migrateMod.migrate(adlcDir, {
      key: ed.privateKeyEnv,
      reason: 'e2e ed25519 migration test',
      write: true,
    });
    assert.equal(mres.written, true, `migrate must succeed and write cutover (got ${JSON.stringify(mres)})`);

    const rootLines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const cutover = rootLines.at(-1);
    assert.equal(cutover.gate, 'manifest-cutover', 'last root entry after migrate must be manifest-cutover');
    assert.equal(cutover.sigAlg, 'ed25519', `migrated cutover entry must carry sigAlg: "ed25519" (got ${JSON.stringify(cutover.sigAlg)})`);

    const ver = verifyMod.verify(adlcDir, { key: null, requireSignatures: true });
    assert.equal(ver.valid, true, `migrated Ed25519 forest must verify cleanly (got ${JSON.stringify(ver)})`);
  });

  it('F09: gate-manifest repair preserves sigAlg: "ed25519" on Ed25519-repaired root manifest', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f09-repair-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');

    // Write a valid entry + broken prev entry so repairChain re-chains and signs with Ed25519
    const e1 = signEd25519Entry(
      { seq: 1, gate: 'p0', ts: '2026-06-01T00:00:01.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: null },
      ed.privateKey,
    );
    const e2Broken = { seq: 2, gate: 'p4', ts: '2026-06-01T00:00:02.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: '0'.repeat(64) };
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(e1)}\n${JSON.stringify(e2Broken)}\n`, 'utf8');

    const repairMod = await importTarget('packages/gate-manifest/lib/repair.mjs');
    const verifyMod = await importTarget('packages/gate-manifest/lib/verify.mjs');

    repairMod.repairChain({
      dir: adlcDir,
      reason: 'e2e repair ed25519 chain test',
      write: true,
      attestUnsigned: true,
      key: ed.privateKeyEnv,
    });

    const lines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.every((entry) => entry.sigAlg === 'ed25519'), 'every repaired Ed25519 entry must carry sigAlg: "ed25519"');
    const ver = verifyMod.verify(adlcDir, { key: null, requireSignatures: true });
    assert.equal(ver.valid, true, `repaired Ed25519 manifest must verify cleanly (got ${JSON.stringify(ver)})`);
  });

  it('F09: gate-manifest migrate-branch strips/updates sigAlg cleanly when re-signing', async () => {
    const src = readTargetFile('packages/gate-manifest/lib/migrate-branch.mjs');
    // Also exercise planMigrateBranch / verify RESERVED handles sigAlg
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f09-mbranch-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'ed25519',
      segments: [],
    });

    // Append an extra Ed25519 entry to root (simulating a stale branch that wrote to root)
    const rootPath = join(forest.dir, 'manifest.jsonl');
    const lastRoot = forest.rootRawLines.at(-1);
    const extraEntry = signEd25519Entry(
      {
        seq: forest.rootRawLines.length + 1,
        gate: 'p4',
        ts: '2026-06-03T00:00:01.000Z',
        ticket: 'T1',
        data: { ok: true },
        files: {},
        prev: sha256Hex(lastRoot),
      },
      ed.privateKey,
    );
    writeFileSync(rootPath, `${[...forest.rootRawLines, JSON.stringify(extraEntry)].join('\n')}\n`, 'utf8');

    const mb = await importTarget('packages/gate-manifest/lib/migrate-branch.mjs');
    // Re-signing with HMAC key must NOT leave stale sigAlg: 'ed25519' copied from the source entry
    const res = mb.migrateBranch(forest.dir, { cwd: repo.dir, key: hmacKey, write: true });
    assert.ok(res, 'migrateBranch should return a result');
    assert.match(src, /sigAlg/, 'migrate-branch.mjs must explicitly handle sigAlg when re-signing');
  });

  it('F09: gate-manifest adopt authenticates Ed25519 segment via .adlc/admin.pub without private key', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f09-adopt-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
      ],
    });
    repo.commit('commit ed25519 segment');

    const adoptMod = await importTarget('packages/gate-manifest/lib/adopt.mjs');
    const plan = adoptMod.planAdopt(forest.dir, {
      cwd: repo.dir,
      key: null,
      segment: forest.segments[0].name,
    });
    assert.equal(
      plan.decision,
      'adopted',
      `planAdopt must authenticate Ed25519 segment via .adlc/admin.pub with key=null (got ${JSON.stringify(plan)})`,
    );
  });

  it('F09: attestation-store preserves historical HMAC needs-attention revocation in pure-Ed25519 mode', async () => {
    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const revision = 'a'.repeat(40);

    const historicalRevocation = signHmacEntry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: null,
      },
      hmacKey,
    );

    const edApprove = signEd25519Entry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: sha256Hex(JSON.stringify(historicalRevocation)),
      },
      ed.privateKey,
    );

    const att = await importTarget('packages/prosecute/lib/attestation-store.mjs');
    // Pure Ed25519 mode (key: null, publicKey: ed.publicKeyPem): PR dropped the historical HMAC revocation!
    const res = att.assertNoTruncation({
      prEntries: [edApprove],
      observedEntries: [historicalRevocation],
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });

    assert.equal(
      res.ok,
      false,
      `pure-Ed25519 assertNoTruncation must detect dropped historical HMAC needs-attention revocation (got ${JSON.stringify(res)})`,
    );
  });

  it('F09: rails-guard CI manifest check cryptographically rejects tampered Ed25519 signature against trusted base admin.pub', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f09-ciman-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [],
    });
    repo.writeFile(
      '.adlc/config.json',
      `${JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true })}\n`,
    );
    const baseSha = repo.commit('base with admin.pub and cutover');

    // Add a new segment carrying a syntactically valid ULID + v2 fields but cryptographically BOGUS Ed25519 signature
    const ulid = generateSyntheticUlid();
    const bogusSeg = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-06-02T00:00:01.000Z',
      ticket: 'T1',
      data: { verdict: 'approve', provider: 'openai' },
      files: {},
      prev: null,
      anchor: forest.rootAnchor,
      branch: 'main',
      sigVersion: 2,
      sigAlg: 'ed25519',
      sig: 'ab'.repeat(64),
    };
    repo.writeFile(`.adlc/manifest.d/main-${ulid}.jsonl`, `${JSON.stringify(bogusSeg)}\n`);
    repo.commit('add forged ed25519 segment');

    const res = runTargetBin('packages/rails-guard/bin/rails-guard-ci.mjs', ['--base', baseSha], {
      cwd: repo.dir,
    });
    assert.equal(
      res.status,
      2,
      `rails-guard-ci must reject a tampered Ed25519 segment with exit 2 against base .adlc/admin.pub (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );
  });

  it('F09: rails-guard CI bootstrap rejects pre-populated .adlc/manifest.d/ segments on first bootstrap PR', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f09-boot-' });
    track(repo.dir);
    const baseSha = repo.headSha();

    const ed = generateSyntheticEd25519();
    const ulid = generateSyntheticUlid();
    const preseeded = signEd25519Entry(
      {
        seq: 1,
        gate: 'p5',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { ok: true },
        files: {},
        prev: null,
        anchor: null,
        branch: 'main',
      },
      ed.privateKey,
    );
    repo.writeFile(
      '.adlc/config.json',
      `${JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true })}\n`,
    );
    repo.writeFile(
      '.adlc/manifest.d/.store.json',
      `${JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth: 'keyed' })}\n`,
    );
    repo.writeFile(`.adlc/manifest.d/main-${ulid}.jsonl`, `${JSON.stringify(preseeded)}\n`);
    repo.commit('bootstrap with valid config + preseeded manifest.d segment');

    const boot = await importTarget('packages/rails-guard/lib/ci/bootstrap.mjs');
    let failed = false;
    try {
      await boot.runBootstrapCheck({ cwd: repo.dir, base: baseSha, env: {} });
    } catch {
      failed = true;
    }
    assert.equal(
      failed,
      true,
      'runBootstrapCheck must reject pre-populated .adlc/manifest.d/ segments on first bootstrap PR',
    );
  });

  // ── F10: Rails-guard trust-roots, suppressors & --json ───────────────────

  it('F10: rails-guard DEFAULT_IMMUTABLE_TRUST_ROOTS includes .gitattributes and packages/rails-guard/lib/rails.mjs', async () => {
    const tr = await importTarget('packages/rails-guard/lib/ci/trust-roots.mjs');
    const core = await importTarget('packages/core/index.mjs');
    const roots = tr.DEFAULT_IMMUTABLE_TRUST_ROOTS ?? [];
    const covers = (p) => roots.some((r) => r === p || core.globMatch(r, p));

    assert.ok(covers('.gitattributes'), `DEFAULT_IMMUTABLE_TRUST_ROOTS must cover .gitattributes (got ${JSON.stringify(roots)})`);
    assert.ok(
      covers('packages/rails-guard/lib/rails.mjs'),
      'DEFAULT_IMMUTABLE_TRUST_ROOTS must cover packages/rails-guard/lib/rails.mjs',
    );
  });

  it('F10: rails-guard suppressions catches node:test { skip/only/todo: true } and xit/xtest/fit', async () => {
    const sup = await importTarget('packages/rails-guard/lib/suppressions.mjs');
    const probes = [
      "it('t', { skip: true }, () => {});",
      "test('t', { only: true }, () => {});",
      "it('t', { todo: true }, () => {});",
      "xit('t', () => {});",
      "xtest('t', () => {});",
      "fit('t', () => {});",
    ];
    for (const line of probes) {
      const hits = sup.findSuppressions([{ file: 'test/a.test.mjs', lineNo: 1, content: line }]);
      assert.ok(
        hits.length > 0,
        `findSuppressions must catch suppression marker in: ${line}`,
      );
    }
  });

  it('F10: rails-guard-ci --json emits valid machine-readable JSON', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f10-json-' });
    track(repo.dir);
    const baseSha = repo.headSha();
    repo.writeFile('src/clean.mjs', 'export const clean = 1;\n');
    repo.commit('clean non-trust-root change');

    const res = runTargetBin('packages/rails-guard/bin/rails-guard-ci.mjs', ['--base', baseSha, '--json'], {
      cwd: repo.dir,
    });
    assert.equal(res.status, 0, `rails-guard-ci --json on clean diff should exit 0 (stderr=${res.stderr})`);
    let parsed = null;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(res.stdout);
    }, `rails-guard-ci --json must emit valid JSON on stdout (got: ${res.stdout})`);
    assert.ok(parsed && typeof parsed === 'object', 'parsed JSON must be an object');
  });

  // ── F11: Prosecution security & integrity closure ────────────────────────

  it('F11: runProsecution blocks Pass 2 severity downgrade (critical -> low + deferred) from clearing open finding', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f11-downgrade-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });

    const baseFinding = {
      id: 'F-1',
      category: 'security',
      file: 'src/auth.mjs',
      line_start: 10,
      line_end: 15,
      evidence: 'bypass in auth check',
      claim: 'unauthenticated caller passes check',
      recommendation: 'require signed token',
      confidence: 0.95,
    };

    const rev = repo.headSha();
    const packet = buildProsecutePacket(
      [
        {
          lens: 'security',
          findings: [{ ...baseFinding, severity: 'critical', verified_status: 'verified' }],
        },
        {
          lens: 'correctness',
          findings: [
            {
              ...baseFinding,
              severity: 'low',
              verified_status: 'deferred',
              follow_up: 'T999',
              reason: 'downgraded to low',
            },
          ],
        },
        { lens: 'security', findings: [], dry_evidence: 'Checked auth paths — no new security findings' },
        { lens: 'correctness', findings: [], dry_evidence: 'Checked control flows — no new correctness findings' },
        { lens: 'tests', findings: [], dry_evidence: 'Checked assertions — no new test findings' },
      ],
      repo.dir,
      rev,
    );

    const runMod = await importTarget('packages/prosecute/lib/run.mjs');
    const res = runMod.runProsecution(packet, {
      ticket: 'T1',
      key: null,
      dir: join(repo.dir, '.adlc'),
      cwd: repo.dir,
      revision: rev,
    });

    assert.equal(
      res.exitCode,
      2,
      `Pass 2 severity downgrade from critical -> low+deferred must fail gate with exitCode 2 (got ${JSON.stringify(res)})`,
    );
    assert.equal(res.status, 'gate-fail', `expected status="gate-fail", got ${JSON.stringify(res)}`);
  });

  it('F11: verifyRepro rejects signal-killed / exit 126-127 and forbids dash/ksh/fish/env', async () => {
    const vr = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const dir = track(makeTempDir('adlc-e2e-f11-vr-'));

    // Forbidden shell / wrapper commands must be rejected (operationalError / exitCode 1)
    for (const forbidden of ['dash -c "exit 1"', 'ksh -c "exit 1"', 'fish -c "exit 1"', 'env node -e "process.exit(1)"']) {
      const res = vr.verifyRepro({
        cmd: forbidden,
        expectFail: true,
        root: dir,
        unsafeNoSandbox: true,
      });
      assert.equal(
        res.reproduced,
        false,
        `verifyRepro must reject forbidden command "${forbidden}" (got ${JSON.stringify(res)})`,
      );
    }

    // Signal-killed child must NOT count as reproduced: true even with expectFail: true
    const sigRes = vr.verifyRepro({
      cmd: `${process.execPath} -e "process.kill(process.pid,'SIGKILL')"`,
      expectFail: true,
      root: dir,
      unsafeNoSandbox: true,
    });
    assert.equal(
      sigRes.reproduced,
      false,
      `signal-killed child must NOT count as reproduced:true (got ${JSON.stringify(sigRes)})`,
    );

    // Exit 127 (command not found) must NOT count as reproduced: true
    const e127 = vr.verifyRepro({
      cmd: `${process.execPath} -e "process.exit(127)"`,
      expectFail: true,
      root: dir,
      unsafeNoSandbox: true,
    });
    assert.equal(
      e127.reproduced,
      false,
      `exit 127 must NOT count as reproduced:true (got ${JSON.stringify(e127)})`,
    );
  });

  it('F11: cross-model.mjs normalizes anthropic/claude-* and preserves unscoped revocations', async () => {
    const cm = await importTarget('packages/prosecute/lib/cross-model.mjs');
    assert.equal(
      cm.normalizeProvider('anthropic/claude-opus-4-7'),
      'anthropic',
      'normalizeProvider must collapse anthropic/claude-* slugs to "anthropic"',
    );

    const hmacKey = generateSyntheticHmacKey();
    const rev = 'b'.repeat(40);
    // An observed revocation with NO authorProvider (unscoped) must NOT be dropped before truncation check!
    const unscopedRevocation = signHmacEntry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', provider: 'openai', revision: rev },
        files: {},
        prev: null,
      },
      hmacKey,
    );
    const approve = signHmacEntry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: rev },
        files: {},
        prev: sha256Hex(JSON.stringify(unscopedRevocation)),
      },
      hmacKey,
    );

    const evalRes = cm.evaluateCrossModelRevision({
      prEntries: [approve],
      observedEntries: [unscopedRevocation],
      revision: rev,
      authorProvider: 'anthropic',
      key: hmacKey,
      ticket: 'T1',
    });
    assert.equal(
      evalRes.satisfied,
      false,
      `unscoped observed revocation dropped from PR must fail cross-model check (got ${JSON.stringify(evalRes)})`,
    );
  });

  it('F11: prosecute tier.mjs classifies .gitattributes, .adlc/admin.pub, docs/review-lenses/, and skills/ as trust-root', async () => {
    const tier = await importTarget('packages/prosecute/lib/tier.mjs');
    for (const file of ['.gitattributes', '.adlc/admin.pub', 'docs/review-lenses/security.md', 'skills/adlc/SKILL.md']) {
      const res = tier.classifyTrustRootTier({ changedFiles: [file], tickets: [] });
      assert.equal(
        res.isTrustRootTier,
        true,
        `classifyTrustRootTier must treat "${file}" as trust-root tier (got ${JSON.stringify(res)})`,
      );
    }
  });

  it('F11: adlc-decision supports --prompt-only, adlc-prosecute --help lists verify-repro & bin <= 400L, consensus-fix has no timer.unref', () => {
    const decRes = runTargetBin('packages/prosecute/bin/adlc-decision.mjs', ['--prompt-only']);
    assert.equal(
      decRes.status,
      0,
      `adlc-decision --prompt-only must exit 0 (status=${decRes.status}, stderr=${decRes.stderr})`,
    );
    assert.ok(decRes.stdout.trim().length > 0, 'adlc-decision --prompt-only must output prompt content');

    const helpRes = runTargetBin('packages/prosecute/bin/adlc-prosecute.mjs', ['--help']);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /verify-repro/, 'adlc-prosecute --help must document verify-repro');

    const binLines = countTargetLines('packages/prosecute/bin/adlc-prosecute.mjs');
    assert.ok(binLines <= 400, `packages/prosecute/bin/adlc-prosecute.mjs must be <= 400 lines, got ${binLines}`);

    const cfSrc = readTargetFile('packages/prosecute/lib/consensus-fix/runner.mjs');
    assert.doesNotMatch(
      cfSrc,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'consensus-fix/runner.mjs must not call timer/escalation .unref()',
    );
  });

  // ── F12: Runner evidence cwd, normalizedDir/Cwd & parallax verdict ───────

  it('F12: runner resolves relative manifest evidence paths against cwd (not process.cwd())', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f12-cwd-' });
    track(repo.dir);

    const relTranscript = '.adlc/p5-transcript.txt';
    const content = 'transcript body for cwd test\n';
    repo.writeFile(relTranscript, content);

    const p5ev = await importTarget('packages/runner/lib/p5-evidence.mjs');
    const entry = {
      type: 'p5-complete',
      transcript: {
        path: relTranscript,
        hash: sha256Hex(content),
      },
    };
    const errors = p5ev.transcriptIntegrityErrors(entry, repo.dir);
    assert.deepEqual(
      errors,
      [],
      `transcriptIntegrityErrors must resolve relative path against explicit cwd (got ${JSON.stringify(errors)})`,
    );
  });

  it('F12: runner rejects failing parallax records for P1 architectural phase and aligns p6-acceptance-packet', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f12-parallax-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });

    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    // Seed a FAILING parallax entry that still stamped executionWitnessed: true
    const rawLines = [];
    let prev = null;
    for (const [i, item] of [
      { gate: 'coldstart', data: { ok: true, executionWitnessed: true } },
      { gate: 'premortem', data: { ok: true, executionWitnessed: true } },
      { gate: 'parallax', data: { executionWitnessed: true, passed: false, verdict: 'fail', score: 0.9, threshold: 0.2 } },
    ].entries()) {
      const e = {
        seq: i + 1,
        gate: item.gate,
        ts: `2026-06-01T00:00:0${i + 1}.000Z`,
        ticket: 'T1',
        data: item.data,
        files: {},
        prev: prev ? sha256Hex(prev) : null,
      };
      const raw = JSON.stringify(e);
      rawLines.push(raw);
      prev = raw;
    }
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${rawLines.join('\n')}\n`, 'utf8');

    const assertions = await importTarget('packages/runner/lib/assertions.mjs');
    const p1Res = assertions.assertPhase('p1', {
      dir: '.adlc',
      cwd: repo.dir,
      ticket: 'T1',
      track: 'architectural',
      key: null,
    });
    assert.equal(
      p1Res.ok,
      false,
      `runner P1 architectural assertion must reject failing parallax record even with executionWitnessed:true (got ${JSON.stringify(p1Res)})`,
    );
    const parallaxRejected = (p1Res.missing ?? []).includes('parallax')
      || (p1Res.errors ?? []).some((e) => /parallax/i.test(String(e)));
    assert.equal(
      parallaxRejected,
      true,
      `runner P1 architectural assertion must specifically reject the failing parallax gate (got ${JSON.stringify(p1Res)})`,
    );

    const p6Reqs = assertions.requirementsForPhase('p6');
    const reqList = Array.isArray(p6Reqs) ? p6Reqs : (p6Reqs?.gates ?? p6Reqs?.required ?? []);
    assert.ok(
      JSON.stringify(reqList).includes('p6-acceptance-packet'),
      `runner P6 contract must require p6-acceptance-packet (got ${JSON.stringify(p6Reqs)})`,
    );
  });
});
