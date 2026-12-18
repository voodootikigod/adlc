// Tier 1 — Group B: Gate Manifest, Rails-Guard, Prosecute & Runner (F09–F12)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTargetLines, importTarget, readTargetFile } from '../lib/target.mjs';
import { cleanupDir, computeTicketHash, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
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

  it('F09: gate-manifest migrate-branch contentKey excludes sigAlg (RESERVED)', async () => {
    const mb = await importTarget('packages/gate-manifest/lib/migrate-branch.mjs');
    assert.equal(
      mb.contentKey({ gate: 'p4', sigAlg: 'ed25519' }),
      mb.contentKey({ gate: 'p4' }),
      'migrate-branch contentKey must treat sigAlg as a reserved chain field',
    );
  });

  it('F09: gate-manifest migrate-branch salvages committed Ed25519 root-tail entry into a verified segment', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f09-mbranch-',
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
    const e1Raw = JSON.stringify(e1);
    const e2 = signEd25519Entry(
      { seq: 2, gate: 'p4', ts: '2026-06-01T00:00:02.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: sha256Hex(e1Raw) },
      ed.privateKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${e1Raw}\n${JSON.stringify(e2)}\n`, 'utf8');
    const sourceRef = repo.commit('pre-cutover branch with Ed25519 root-tail entry');

    // Working root diverges via main's manifest-cutover (shared prefix = [e1])
    const cutover = signEd25519Entry(
      {
        seq: 2,
        gate: 'manifest-cutover',
        ts: '2026-06-01T00:01:00.000Z',
        data: { reason: 'cutover', rootLines: 1, rootSha256: sha256Hex(`${e1Raw}\n`) },
        files: {},
        prev: sha256Hex(e1Raw),
      },
      ed.privateKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${e1Raw}\n${JSON.stringify(cutover)}\n`, 'utf8');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    writeFileSync(
      join(adlcDir, 'manifest.d', '.store.json'),
      `${JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth: 'keyed' })}\n`,
      'utf8',
    );
    repo.commit('main cutover to segmented manifest');

    const mb = await importTarget('packages/gate-manifest/lib/migrate-branch.mjs');
    const verifyMod = await importTarget('packages/gate-manifest/lib/verify.mjs');

    const plan = mb.planMigrateBranch(adlcDir, { cwd: repo.dir, sourceRef, key: ed.privateKeyEnv });
    assert.equal(plan.decision, 'plan', `expected planMigrateBranch decision="plan", got ${JSON.stringify(plan)}`);
    assert.equal(plan.entries.length, 1, 'expected 1 root-tail entry planned for salvage');

    const res = mb.migrateBranch(adlcDir, { cwd: repo.dir, sourceRef, key: ed.privateKeyEnv, write: true });
    assert.equal(res.decision, 'applied', `migrateBranch must apply cleanly (got ${JSON.stringify(res)})`);
    assert.equal(res.written, true, 'migrateBranch must set written=true');
    assert.equal(typeof res.segment, 'string', 'migrateBranch must report salvaged segment filename');

    const segEntries = readFileSync(join(adlcDir, 'manifest.d', res.segment), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(segEntries[0].gate, 'p4', 'first salvaged entry must be p4');
    assert.equal(segEntries[0].sigAlg, 'ed25519', 'salvaged entry must carry valid sigAlg="ed25519"');
    assert.equal(segEntries.at(-1).gate, 'manifest-salvage', 'terminal entry must be manifest-salvage');

    const ver = verifyMod.verify(adlcDir, { key: null, requireSignatures: true });
    assert.equal(ver.valid, true, `forest must verify cleanly after migrateBranch (got ${JSON.stringify(ver)})`);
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

  it('F11: verifyRepro forbids dash, ksh, fish, and env wrappers (operationalError, not ENOENT)', async () => {
    const vr = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f11-vr-forb-' });
    track(repo.dir);

    for (const forbidden of ['dash -c "exit 1"', 'ksh -c "exit 1"', 'fish -c "exit 1"', 'env node -e "process.exit(1)"']) {
      const res = vr.verifyRepro({
        cmd: forbidden,
        expectFail: true,
        root: repo.dir,
        unsafeNoSandbox: true,
      });
      assert.equal(
        res.reproduced,
        false,
        `verifyRepro must reject "${forbidden}" (got ${JSON.stringify(res)})`,
      );
      assert.equal(
        res.operationalError,
        true,
        `verifyRepro must flag operationalError on forbidden "${forbidden}" (got ${JSON.stringify(res)})`,
      );
      assert.doesNotMatch(
        String(res.error ?? ''),
        /ENOENT/i,
        `"${forbidden}" must be blocked by FORBIDDEN_COMMANDS, not spawnSync ENOENT (got: ${res.error})`,
      );
      assert.match(
        String(res.error ?? ''),
        /forbidden|disallowed/i,
        `expected forbidden command error for "${forbidden}" (got: ${res.error})`,
      );
    }
  });

  it('F11: verifyRepro rejects signal-killed child (SIGKILL) even with expectFail: true', async () => {
    const vr = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f11-vr-sig-' });
    track(repo.dir);

    const sigRes = vr.verifyRepro({
      cmd: `${process.execPath} -e "process.kill(process.pid,'SIGKILL')"`,
      expectFail: true,
      root: repo.dir,
      unsafeNoSandbox: true,
    });
    assert.equal(
      sigRes.reproduced,
      false,
      `signal-killed child must NOT count as reproduced:true (got ${JSON.stringify(sigRes)})`,
    );
  });

  it('F11: verifyRepro rejects exit 127 even with expectFail: true', async () => {
    const vr = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f11-vr-127-' });
    track(repo.dir);

    const e127 = vr.verifyRepro({
      cmd: `${process.execPath} -e "process.exit(127)"`,
      expectFail: true,
      root: repo.dir,
      unsafeNoSandbox: true,
    });
    assert.equal(
      e127.reproduced,
      false,
      `exit 127 must NOT count as reproduced:true (got ${JSON.stringify(e127)})`,
    );
  });

  it('F11: cross-model.mjs normalizeProvider collapses anthropic/claude-* slugs to "anthropic"', async () => {
    const cm = await importTarget('packages/prosecute/lib/cross-model.mjs');
    assert.equal(
      cm.normalizeProvider('anthropic/claude-opus-4-7'),
      'anthropic',
      'normalizeProvider must collapse anthropic/claude-* slugs to "anthropic"',
    );
  });

  it('F11: cross-model.mjs preserves unscoped observed revocations during truncation check', async () => {
    const cm = await importTarget('packages/prosecute/lib/cross-model.mjs');
    const hmacKey = generateSyntheticHmacKey();
    const rev = 'b'.repeat(40);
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

  it('F11: adlc-decision supports --prompt-only', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f11-decision-' });
    track(repo.dir);
    let decRes = runTargetBin('packages/prosecute/bin/adlc-decision.mjs', ['--prompt-only'], { cwd: repo.dir });
    if (decRes.status !== 0 && /missing command|expected "evaluate"/i.test(decRes.stderr)) {
      decRes = runTargetBin(
        'packages/prosecute/bin/adlc-decision.mjs',
        ['evaluate', '--pack', 'change-risk-v1', '--prompt-only'],
        { cwd: repo.dir },
      );
    }
    assert.equal(
      decRes.status,
      0,
      `adlc-decision --prompt-only must exit 0 (status=${decRes.status}, stderr=${decRes.stderr})`,
    );
    assert.ok(decRes.stdout.trim().length > 0, 'adlc-decision --prompt-only must emit non-empty prompt output');
  });

  it('F11: adlc-prosecute --help documents verify-repro', () => {
    const helpRes = runTargetBin('packages/prosecute/bin/adlc-prosecute.mjs', ['--help']);
    assert.equal(helpRes.status, 0, `adlc-prosecute --help should exit 0 (stderr=${helpRes.stderr})`);
    assert.match(helpRes.stdout, /verify-repro/, 'adlc-prosecute --help must document verify-repro');
  });

  it('F11: packages/prosecute/bin/adlc-prosecute.mjs is split to <= 400 lines', () => {
    const binLines = countTargetLines('packages/prosecute/bin/adlc-prosecute.mjs');
    assert.ok(binLines <= 400, `packages/prosecute/bin/adlc-prosecute.mjs must be <= 400 lines, got ${binLines}`);
  });

  it('F11: packages/prosecute/lib/consensus-fix/runner.mjs has zero timer.unref() calls', () => {
    const cfSrc = readTargetFile('packages/prosecute/lib/consensus-fix/runner.mjs');
    assert.doesNotMatch(
      cfSrc,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'consensus-fix/runner.mjs must not call timer/escalation .unref()',
    );
  });

  // ── F12: Runner evidence cwd, normalizedDir/Cwd & parallax verdict ───────

  it('F12: runner assertPhase("p5") resolves relative manifest evidence paths against cwd (not process.cwd())', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f12-cwd-' });
    track(repo.dir);

    const ticket = writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const tHash = computeTicketHash(ticket);
    const rev = repo.headSha();

    const relTranscript = '.adlc/p5-transcript.txt';
    const relPrompt = '.adlc/p5-prompt.txt';
    const relInputs = '.adlc/p5-inputs.txt';
    const tBody = 'transcript body for cwd test\n';
    const pBody = 'prompt body for cwd test\n';
    const iBody = 'inputs body for cwd test\n';
    repo.writeFile(relTranscript, tBody);
    repo.writeFile(relPrompt, pBody);
    repo.writeFile(relInputs, iBody);

    const items = [
      { gate: 'p5-pass-completed', type: 'p5-pass-completed', ticket: 'T1', revision: rev, lens: 'security', dry: true },
      { gate: 'p5-pass-completed', type: 'p5-pass-completed', ticket: 'T1', revision: rev, lens: 'correctness', dry: true },
      { gate: 'p5-pass-completed', type: 'p5-pass-completed', ticket: 'T1', revision: rev, lens: 'tests', dry: true },
      { gate: 'p5-dry-pass', type: 'p5-dry-pass', ticket: 'T1', revision: rev, lens: 'security', consecutiveDry: 1 },
      { gate: 'p5-dry-pass', type: 'p5-dry-pass', ticket: 'T1', revision: rev, lens: 'correctness', consecutiveDry: 2 },
      { gate: 'p5-dry-pass', type: 'p5-dry-pass', ticket: 'T1', revision: rev, lens: 'tests', consecutiveDry: 3 },
      {
        gate: 'p5-complete',
        type: 'p5-complete',
        ticket: 'T1',
        ticketHash: tHash,
        revision: rev,
        consecutiveDry: 3,
        dryLenses: ['security', 'correctness', 'tests'],
        provenance: { reviewer: 'rev', command: 'adlc-prosecute' },
        transcript: { path: relTranscript, hash: sha256Hex(tBody) },
        reviewPacket: {
          cleanWorktree: rev,
          prompt: { path: relPrompt, hash: sha256Hex(pBody) },
          inputs: { path: relInputs, hash: sha256Hex(iBody) },
        },
      },
    ];
    const rawLines = [];
    let prev = null;
    for (const [i, item] of items.entries()) {
      const e = { seq: i + 1, ts: `2026-06-01T00:00:0${i + 1}.000Z`, files: {}, prev: prev ? sha256Hex(prev) : null, ...item };
      const raw = JSON.stringify(e);
      rawLines.push(raw);
      prev = raw;
    }
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), `${rawLines.join('\n')}\n`, 'utf8');

    const assertions = await importTarget('packages/runner/lib/assertions.mjs');
    const res = assertions.assertPhase('p5', { dir: '.adlc', cwd: repo.dir, ticket: 'T1', revision: rev, key: null });
    assert.equal(res.ok, true, `assertPhase("p5") must resolve relative evidence paths against cwd (got ${JSON.stringify(res)})`);
    assert.deepEqual(res.errors, [], `expected 0 errors (got ${JSON.stringify(res.errors)})`);
  });

  it('F12: runner rejects failing parallax records for P1 architectural phase (with p6-acceptance-packet invariant)', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f12-parallax-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });

    const assertions = await importTarget('packages/runner/lib/assertions.mjs');

    // Baseline invariant guard (runs before bug check so it always executes):
    const p6Reqs = assertions.requirementsForPhase('p6');
    const reqList = Array.isArray(p6Reqs) ? p6Reqs : (p6Reqs?.gates ?? p6Reqs?.required ?? []);
    assert.ok(
      JSON.stringify(reqList).includes('p6-acceptance-packet'),
      `runner P6 contract must retain p6-acceptance-packet (got ${JSON.stringify(p6Reqs)})`,
    );

    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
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
  });
});
