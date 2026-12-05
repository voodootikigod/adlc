// Tier 2 — Group B: Adversarial Cases for Gate Manifest, Rails-Guard, Prosecute & Runner (F09–F12)
// Repair Ed25519 sigAlg, adopt admin.pub auth, attestation-store pure-Ed25519 revocations,
// trustedBase:.adlc/admin.pub with #141 auth, suppressions, rails-guard-ci --json,
// severity downgrade, --attestation-store, verifyRepro signals/126/forbidden shells,
// cross-model ticketless cutover seals & provider slugs, consensus-fix, model-ratchet, runner p4/p5.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget } from '../lib/target.mjs';
import { cleanupDir, computeTicketHash, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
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
  const adlcDir = join(repoDir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  const transcriptPath = join(adlcDir, 'transcript.log');
  const transcriptBody = [
    'ticket: T1',
    `revision: ${revision}`,
    'Prosecution session transcript for Ticket T1 — independent review of diff and invariants.',
    'Pass 1 (security, T1): inspected auth boundaries and finding verification evidence.',
    'Pass 2 (correctness, T1): re-evaluated finding status and invariants.',
    'Pass 3 (security, T1): clean dry pass.',
    'Pass 4 (correctness, T1): clean dry pass.',
    'Pass 5 (tests, T1): clean dry pass.',
    '',
  ].join('\n');
  writeFileSync(transcriptPath, transcriptBody, 'utf8');
  const promptText = 'Prosecute diff across security, correctness, and tests lenses.\n';
  const inputsText = 'diff --git a/packages/prosecute/lib/dummy.mjs b/packages/prosecute/lib/dummy.mjs\n+export const ok = true;\n';
  const promptPath = join(adlcDir, 'prompt.txt');
  const inputsPath = join(adlcDir, 'inputs.txt');
  writeFileSync(promptPath, promptText, 'utf8');
  writeFileSync(inputsPath, inputsText, 'utf8');
  return {
    provenance: {
      reviewer: 'test-reviewer',
      session: 'sess-e2e-t2',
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
    no_findings_attestation: {
      reason: 'all changed lines inspected across mandatory lenses with zero open defects',
      method: 'line-by-line diff review',
      evidence: 'security, correctness, and tests lenses all returned dry passes',
    },
    passes,
  };
}

describe('Tier 2 — F09–F12: Gates, Rails-Guard, Prosecute & Runner Adversarial Boundaries', () => {
  // ── F09: Ed25519 Repair, Adopt, Attestation Store & CI Manifest Auth ──────

  it('F09: gate-manifest repairChain preserves sigAlg: "ed25519" on repair entry (attestUnsigned: false) and passes verifyManifestForest', async () => {
    const dir = track(makeTempDir('adlc-e2e-t2-f09-repair-'));

    const ed = generateSyntheticEd25519();
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');

    const e1 = signEd25519Entry(
      { seq: 1, gate: 'p0', ts: '2026-06-01T00:00:01.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: null },
      ed.privateKey,
    );
    // Valid JSON + valid Ed25519 signature, but broken prev hash link
    const e2 = signEd25519Entry(
      { seq: 2, gate: 'p4', ts: '2026-06-01T00:00:02.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: '0'.repeat(64) },
      ed.privateKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(e1)}\n${JSON.stringify(e2)}\n`, 'utf8');

    const repairMod = await importTarget('packages/gate-manifest/lib/repair.mjs');
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');

    // Positive control: repairChain writes 3rd repair entry successfully
    const repRes = repairMod.repairChain({
      dir: adlcDir,
      reason: 'e2e tier2 broken-prev ed25519 repair',
      write: true,
      attestUnsigned: false,
      key: ed.privateKeyEnv,
    });
    assert.equal(repRes.ok, true, `positive control: repairChain must return ok:true (got ${JSON.stringify(repRes)})`);
    assert.equal(repRes.repairedEntries, 3, `positive control: repairChain must emit 3 entries (got ${JSON.stringify(repRes)})`);

    // Bug assertions: every entry (including line 3 manifest-chain-repair) carries sigAlg:"ed25519" and forest verifies
    const lines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.ok(
      lines.every((entry) => entry.sigAlg === 'ed25519'),
      `all 3 entries must carry sigAlg:"ed25519" (got ${JSON.stringify(lines.map((l) => l.sigAlg))})`,
    );
    const ver = prim.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
    assert.equal(ver.valid, true, `verifyManifestForest must pass after repairChain (got ${JSON.stringify(ver)})`);
  });

  it('F09: gate-manifest adopt authenticates valid Ed25519 segment via .adlc/admin.pub and rejects tampered/unsigned segments', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-t2-f09-adopt-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'main-valid',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
        {
          slug: 'main-unsigned',
          branch: 'main',
          mode: 'unsigned',
          entries: [{ gate: 'p4', ticket: 'T2', data: { ok: true } }],
        },
      ],
    });
    const segValid = forest.segments[0];
    const segUnsigned = forest.segments[1];

    // Write a 3rd segment with tampered Ed25519 signature (all-zero sig)
    const tamperedUlid = generateSyntheticUlid(Date.now() + 100);
    const tamperedName = `main-tampered-${tamperedUlid}.jsonl`;
    const tamperedEntry = {
      seq: 1,
      gate: 'p4',
      ts: '2026-06-02T00:00:01.000Z',
      ticket: 'T3',
      data: { ok: true },
      files: {},
      prev: null,
      anchor: forest.rootAnchor,
      branch: 'main',
      sigVersion: 2,
      sigAlg: 'ed25519',
      sig: '00'.repeat(64),
    };
    writeFileSync(join(forest.segDir, tamperedName), `${JSON.stringify(tamperedEntry)}\n`, 'utf8');
    repo.commit('commit valid, tampered, and unsigned segments');

    const adoptMod = await importTarget('packages/gate-manifest/lib/adopt.mjs');

    // Positive control: adopting unsigned segment never writes .lineage
    const posUnsig = adoptMod.adopt(forest.dir, { cwd: repo.dir, key: null, segment: segUnsigned.name, write: true });
    assert.equal(posUnsig.written, false, 'positive control: unsigned segment adopt must not write');

    // Bug assertions: planAdopt authenticates via .adlc/admin.pub without private key and differentiates valid vs tampered/unsigned
    const plan = adoptMod.planAdopt(forest.dir, { cwd: repo.dir, key: null });
    assert.equal(plan.decision, 'list', `planAdopt must list candidates using .adlc/admin.pub (got ${JSON.stringify(plan)})`);

    const byName = new Map((plan.candidates ?? []).map((c) => [c.segment ?? c.name, c]));
    assert.equal(byName.get(segValid.name)?.authenticated, true, `valid Ed25519 segment must be authenticated:true (got ${JSON.stringify(plan.candidates)})`);
    assert.equal(byName.get(tamperedName)?.authenticated, false, `tampered Ed25519 segment must be authenticated:false (got ${JSON.stringify(plan.candidates)})`);
    assert.equal(byName.get(segUnsigned.name)?.authenticated, false, `unsigned segment must be authenticated:false (got ${JSON.stringify(plan.candidates)})`);

    const refuseTampered = adoptMod.adopt(forest.dir, { cwd: repo.dir, key: null, segment: tamperedName, write: true });
    assert.equal(refuseTampered.decision, 'refuse-unauthenticated', `tampered segment must return refuse-unauthenticated (got ${JSON.stringify(refuseTampered)})`);
    assert.equal(refuseTampered.written, false);
    assert.equal(posUnsig.decision, 'refuse-unauthenticated', `unsigned segment must return refuse-unauthenticated (got ${JSON.stringify(posUnsig)})`);
    assert.equal(existsSync(join(forest.segDir, '.lineage')), false, 'refused adopt must not create .lineage');
  });

  it('F09: attestation-store pure-Ed25519 mode preserves historical HMAC needs-attention revocation across unrelated-ticket and same-ticket Ed25519 entries', async () => {
    const dir = track(makeTempDir('adlc-e2e-t2-f09-attest-'));
    const storePath = join(dir, 'attestations.jsonl');
    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const revision = 'a'.repeat(40);

    const hmacRevT1 = signHmacEntry(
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
    const edApproveT2 = signEd25519Entry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T2',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: sha256Hex(JSON.stringify(hmacRevT1)),
      },
      ed.privateKey,
    );
    const edApproveT1 = signEd25519Entry(
      {
        seq: 3,
        gate: 'cross-model-review',
        ts: '2026-06-03T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: sha256Hex(JSON.stringify(edApproveT2)),
      },
      ed.privateKey,
    );
    writeFileSync(
      storePath,
      `${JSON.stringify(hmacRevT1)}\n${JSON.stringify(edApproveT2)}\n${JSON.stringify(edApproveT1)}\n`,
      'utf8',
    );

    const store = await importTarget('packages/prosecute/lib/attestation-store.mjs');

    // Positive controls: readObservedAttestations reads all 3 entries, and non-truncated PR passes
    const observed = store.readObservedAttestations(storePath, { key: null, publicKey: ed.publicKeyPem });
    assert.equal(observed.length, 3, `positive control: expected 3 observed entries (got ${observed.length})`);
    const caseA = store.assertNoTruncation({
      prEntries: [hmacRevT1, edApproveT2],
      observedEntries: [hmacRevT1],
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    assert.equal(caseA.ok, true, `positive control: intact revocation in prEntries must pass (got ${JSON.stringify(caseA)})`);

    // Bug assertion Case B: dropped historical HMAC revocation + unrelated T2 Ed25519 entry
    const caseB = store.assertNoTruncation({
      prEntries: [edApproveT2],
      observedEntries: [hmacRevT1],
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    assert.equal(caseB.ok, false, `Case B: dropped historical HMAC revocation must fail truncation check (got ${JSON.stringify(caseB)})`);
    assert.ok(caseB.missing?.includes(hmacRevT1.sig), `Case B: missing must cite dropped HMAC sig (got ${JSON.stringify(caseB)})`);

    // Bug assertion Case C: dropped historical HMAC revocation + newer same-ticket T1 Ed25519 approve (from real store file)
    const caseC = store.assertNoTruncation({
      prEntries: [edApproveT1],
      observedEntries: observed,
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    assert.equal(caseC.ok, false, `Case C: dropped historical HMAC revocation despite newer Ed25519 approve must fail (got ${JSON.stringify(caseC)})`);
    assert.ok(caseC.missing?.includes(hmacRevT1.sig), `Case C: missing must cite dropped HMAC sig (got ${JSON.stringify(caseC)})`);
  });

  it('F09: rails-guard-ci enforces trustedBase:.adlc/admin.pub when PR swaps .adlc/admin.pub (even with #141 authorization) and signs segment with attacker key', async () => {
    const legitEd = generateSyntheticEd25519();
    const attackerEd = generateSyntheticEd25519();

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f09-rgci-',
      initialFiles: {
        'README.md': '# scratch\n',
        CODEOWNERS: '* @maintainer\n',
        'test/frozen.test.mjs': 'import { it } from "node:test";\nit("ok", () => {});\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, {
      id: 'T1',
      rails: ['test/frozen.test.mjs'],
      config: { version: 1, securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: legitEd,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p0', ticket: 'T1', data: { ok: true } }],
        },
      ],
    });
    const baseSha = repo.commit('base with legit admin.pub and Ed25519 forest');

    // Positive control: PR adding a segment signed by legitEd without touching admin.pub exits 0
    const legitSegName = `main-${generateSyntheticUlid(Date.now() + 200)}.jsonl`;
    const legitEntry = signEd25519Entry(
      {
        seq: 1,
        gate: 'p4',
        ts: '2026-06-03T00:00:01.000Z',
        ticket: 'T1',
        data: { ok: true },
        files: {},
        prev: null,
        anchor: forest.rootAnchor,
        branch: 'main',
      },
      legitEd.privateKey,
    );
    writeFileSync(join(forest.segDir, legitSegName), `${JSON.stringify(legitEntry)}\n`, 'utf8');
    repo.commit('PR with legit Ed25519 segment');

    const posCli = runTargetBin(
      'packages/rails-guard/bin/rails-guard-ci.mjs',
      ['--base', baseSha],
      { cwd: repo.dir },
    );
    assert.equal(
      posCli.status,
      0,
      `positive control: legit Ed25519 segment must pass rails-guard-ci (status=${posCli.status}, stderr=${posCli.stderr})`,
    );

    // Reset to baseSha, then commit hostile PR swapping .adlc/admin.pub to attackerEd + attackerEd-signed segment
    repo.git(['reset', '--hard', baseSha]);
    writeFileSync(join(forest.dir, 'admin.pub'), attackerEd.publicKeyPem, 'utf8');
    const atkSegName = `main-${generateSyntheticUlid(Date.now() + 300)}.jsonl`;
    const atkEntry = signEd25519Entry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-03T00:00:02.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai' },
        files: {},
        prev: null,
        anchor: forest.rootAnchor,
        branch: 'main',
      },
      attackerEd.privateKey,
    );
    writeFileSync(join(forest.segDir, atkSegName), `${JSON.stringify(atkEntry)}\n`, 'utf8');
    repo.commit('hostile PR swapping admin.pub and adding attacker-signed segment');
    const atk = { repo, forest, baseSha };

    const eventDir = track(makeTempDir('adlc-e2e-t2-f09-evt-'));
    const eventPath = join(eventDir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          user: { login: 'pr-author' },
          labels: [{ name: 'trust-root-change' }],
        },
      }),
      'utf8',
    );
    const prReviews = JSON.stringify([
      { user: { login: 'maintainer' }, state: 'APPROVED', submitted_at: '2026-06-03T00:01:00Z' },
    ]);

    const atkCli = runTargetBin(
      'packages/rails-guard/bin/rails-guard-ci.mjs',
      ['--base', atk.baseSha],
      {
        cwd: atk.repo.dir,
        env: { GITHUB_EVENT_PATH: eventPath, ADLC_PR_REVIEWS: prReviews },
      },
    );
    assert.equal(
      atkCli.status,
      2,
      `rails-guard-ci MUST exit 2 when PR signs segment with swapped attacker key even under #141 auth (status=${atkCli.status}, stdout=${atkCli.stdout}, stderr=${atkCli.stderr})`,
    );

    // Direct verifyManifest call must also reject attacker-signed segment against trustedBase:.adlc/admin.pub
    const rfMod = await importTarget('packages/rails-guard/lib/ci/rail-freeze.mjs');
    const gitMod = await importTarget('packages/rails-guard/lib/ci/git.mjs');
    const git = gitMod.createGit(atk.repo.dir);
    assert.throws(
      () => rfMod.verifyManifest({ git, trustedBase: atk.baseSha, base: atk.baseSha, migration: { verified: false } }),
      /signature|ed25519|admin\.pub|invalid|unverified|forged/i,
      'verifyManifest must reject attacker-signed segment against trustedBase:.adlc/admin.pub',
    );
  });

  // ── F10: Suppressions & rails-guard-ci --json ─────────────────────────────

  it('F10: rails-guard suppressions catches node:test { skip/only/todo } and xdescribe/ftest/fdescribe without flagging clean controls', async () => {
    const sup = await importTarget('packages/rails-guard/lib/suppressions.mjs');

    // Positive controls: clean identifiers, strings, and markdown docs must produce 0 hits
    const cleanLines = [
      { file: 'test/a.test.mjs', lineNo: 1, content: "it('handles skip cleanly', () => {});" },
      { file: 'test/a.test.mjs', lineNo: 2, content: "describe('todo list formatting', () => {});" },
      { file: 'test/a.test.mjs', lineNo: 3, content: 'const opts = { skipCount: 0, onlyOnce: false };' },
      { file: 'test/a.test.mjs', lineNo: 4, content: "profit('revenue', () => {});" },
      { file: 'docs/notes.md', lineNo: 5, content: "it('x', { skip: 'reason' }, () => {});" },
    ];
    const cleanHits = sup.findSuppressions(cleanLines);
    assert.equal(cleanHits.length, 0, `positive control: clean lines must produce 0 hits (got ${JSON.stringify(cleanHits)})`);

    // Bug assertions: all 6 suppression markers must be caught
    const suppressedLines = [
      "it('x', { skip: 'reason' }, () => {});",
      "describe('x', { only: true }, () => {});",
      "test('x', { todo: true }, () => {});",
      "xdescribe('suite', () => {});",
      "ftest('focused', () => {});",
      "fdescribe('focused', () => {});",
    ];
    for (const content of suppressedLines) {
      const hits = sup.findSuppressions([{ file: 'test/a.test.mjs', lineNo: 10, content }]);
      assert.ok(hits.length > 0, `findSuppressions must flag "${content}" (got 0 hits)`);
    }
  });

  it('F10: rails-guard-ci --json on a violating frozen-rail diff exits 2 with valid machine-readable JSON', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f10-rgci-json-',
      initialFiles: {
        'test/frozen.test.mjs': 'import { it } from "node:test";\nit("rail", () => {});\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const baseSha = repo.commit('base with frozen rail');

    repo.writeFile('test/frozen.test.mjs', 'import { it } from "node:test";\nit("tampered", () => {});\n');
    repo.commit('violate frozen rail');

    // Positive control: plain rails-guard-ci exits 2 on frozen-rail edit
    const plainRes = runTargetBin(
      'packages/rails-guard/bin/rails-guard-ci.mjs',
      ['--base', baseSha],
      { cwd: repo.dir },
    );
    assert.equal(plainRes.status, 2, `positive control: plain rails-guard-ci must exit 2 (got ${plainRes.status})`);

    // Bug assertion: --json exits 2 and emits valid parseable JSON with failing status
    const jsonRes = runTargetBin(
      'packages/rails-guard/bin/rails-guard-ci.mjs',
      ['--base', baseSha, '--json'],
      { cwd: repo.dir },
    );
    assert.equal(
      jsonRes.status,
      2,
      `rails-guard-ci --json on violation must exit 2 (got status=${jsonRes.status}, stderr=${jsonRes.stderr})`,
    );
    assert.ok(jsonRes.stdout.trim().length > 0, 'rails-guard-ci --json must emit JSON to stdout');
    let parsed;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(jsonRes.stdout);
    }, `rails-guard-ci --json stdout must be valid JSON (got ${JSON.stringify(jsonRes.stdout)})`);
    assert.ok(parsed && typeof parsed === 'object', 'parsed JSON must be an object');
    assert.notEqual(parsed.ok, true, `violating diff JSON must not report ok:true (got ${JSON.stringify(parsed)})`);
    assert.notEqual(parsed.passed, true, `violating diff JSON must not report passed:true (got ${JSON.stringify(parsed)})`);
  });

  // ── F11: Prosecution Security, verifyRepro, Cross-Model, Consensus & Ratchet

  it('F11: runProsecution rejects Pass 2 severity downgrade (high -> low + deferred) while allowing genuine low -> low + deferred', async () => {
    const runMod = await importTarget('packages/prosecute/lib/run.mjs');

    const makePassFixture = (pass1Severity, pass2Reason) => {
      const repo = createScratchRepo({ prefix: 'adlc-e2e-t2-f11-sev-' });
      track(repo.dir);
      writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
      repo.commit('seed');
      const rev = repo.headSha();
      const baseFinding = {
        id: 'F-1',
        file: 'src/auth.mjs',
        line_start: 10,
        line_end: 12,
        category: 'security',
        claim: 'missing auth guard',
        evidence: 'function check() returns true unconditionally',
        repro: 'node -e "check()"',
        recommendation: 'enforce authentication check before returning',
        confidence: 0.9,
      };
      const pkt = buildProsecutePacket(
        [
          {
            lens: 'security',
            findings: [
              {
                ...baseFinding,
                severity: pass1Severity,
                verified_status: 'verified',
                verification: { method: 'repro', evidence: 'confirmed' },
              },
            ],
          },
          {
            lens: 'correctness',
            findings: [
              {
                ...baseFinding,
                severity: 'low',
                verified_status: 'deferred',
                follow_up: 'T999',
                reason: pass2Reason,
                verification: { method: 'review', evidence: 'deferred' },
              },
            ],
          },
          { lens: 'security', findings: [], dry_evidence: 'inspected all changed files; 0 security findings remain' },
          { lens: 'correctness', findings: [], dry_evidence: 'inspected all changed files; 0 correctness findings remain' },
          { lens: 'tests', findings: [], dry_evidence: 'inspected all changed files; 0 test findings remain' },
        ],
        repo.dir,
        rev,
      );
      return { repo, rev, pkt };
    };

    // Positive control: genuine low -> low + deferred passes
    const pos = makePassFixture('low', 'minor low-severity cleanup');
    const posRes = runMod.runProsecution(pos.pkt, {
      ticket: 'T1',
      revision: pos.rev,
      cwd: pos.repo.dir,
      dir: '.adlc',
      key: null,
      requireCrossModel: false,
    });
    assert.equal(posRes.exitCode, 0, `positive control: low -> low + deferred must pass (got ${JSON.stringify(posRes)})`);
    assert.equal(posRes.status, 'pass');

    // Bug assertion: high -> low + deferred severity downgrade must be rejected
    const atk = makePassFixture('high', 'downgraded to bypass fix');
    const atkRes = runMod.runProsecution(atk.pkt, {
      ticket: 'T1',
      revision: atk.rev,
      cwd: atk.repo.dir,
      dir: '.adlc',
      key: null,
      requireCrossModel: false,
    });
    assert.equal(
      atkRes.exitCode,
      2,
      `high -> low + deferred severity downgrade must return exitCode:2 (got ${JSON.stringify(atkRes)})`,
    );
    assert.equal(atkRes.status, 'gate-fail', `expected status:"gate-fail" (got ${JSON.stringify(atkRes)})`);
  });

  it('F11: adlc-prosecute CLI and runProsecution enforce --attestation-store / observedEntries against truncated cross-model revocations', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f11-store-',
      initialFiles: {
        'packages/prosecute/lib/dummy.mjs': 'export const ok = false;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const baseSha = repo.commit('base');

    // Modify a trust-root file so adlc-prosecute triggers requireCrossModel = true
    repo.writeFile('packages/prosecute/lib/dummy.mjs', 'export const ok = true;\n');
    repo.commit('touch trust-root file');

    const runMod = await importTarget('packages/prosecute/lib/run.mjs');
    const hmacKey = generateSyntheticHmacKey();

    // Build dry prosecution packet bound to exact revision resolved by prosecute
    const dryPasses = [
      { lens: 'security', findings: [], dry_evidence: 'inspected all changed files; 0 security findings remain' },
      { lens: 'correctness', findings: [], dry_evidence: 'inspected all changed files; 0 correctness findings remain' },
      { lens: 'tests', findings: [], dry_evidence: 'inspected all changed files; 0 test findings remain' },
    ];
    const tmpPktPath = join(repo.dir, '.adlc', 'packet.json');
    const placeholderPkt = buildProsecutePacket(dryPasses, repo.dir, 'placeholder');
    const resolvedRev = runMod.resolveProsecutionRevision({
      cwd: repo.dir,
      dir: '.adlc',
      base: baseSha,
      input: placeholderPkt,
      inputPath: tmpPktPath,
    });
    const pkt = buildProsecutePacket(dryPasses, repo.dir, resolvedRev);
    writeFileSync(tmpPktPath, JSON.stringify(pkt, null, 2), 'utf8');

    // PR manifest contains ONLY the earlier approve (revocation was truncated by PR author)
    const approveEntry = signHmacEntry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: resolvedRev },
        files: {},
        prev: null,
      },
      hmacKey,
    );
    const revokedEntry = signHmacEntry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:02.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', provider: 'openai', authorProvider: 'anthropic', revision: resolvedRev },
        files: {},
        prev: sha256Hex(JSON.stringify(approveEntry)),
      },
      hmacKey,
    );
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), `${JSON.stringify(approveEntry)}\n`, 'utf8');

    // External attestation store remembers BOTH approve and the truncated revocation
    const storeDir = track(makeTempDir('adlc-e2e-t2-f11-extstore-'));
    const storePath = join(storeDir, 'attestations.jsonl');
    writeFileSync(storePath, `${JSON.stringify(approveEntry)}\n${JSON.stringify(revokedEntry)}\n`, 'utf8');

    // Positive control: CLI WITHOUT --attestation-store passes against intact approve
    const posCli = runTargetBin(
      'packages/prosecute/bin/adlc-prosecute.mjs',
      ['--input', tmpPktPath, '--ticket', 'T1', '--base', baseSha, '--author-provider', 'anthropic', '--json'],
      { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: hmacKey } },
    );
    assert.equal(
      posCli.status,
      0,
      `positive control: CLI without --attestation-store must pass (status=${posCli.status}, stdout=${posCli.stdout}, stderr=${posCli.stderr})`,
    );

    // Restore clean single-entry manifest before testing --attestation-store
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), `${JSON.stringify(approveEntry)}\n`, 'utf8');

    // Bug assertion (a): CLI WITH --attestation-store must fail closed (exit 2) on truncated revocation
    const cliWithStore = runTargetBin(
      'packages/prosecute/bin/adlc-prosecute.mjs',
      [
        '--input', tmpPktPath,
        '--ticket', 'T1',
        '--base', baseSha,
        '--author-provider', 'anthropic',
        '--attestation-store', storePath,
        '--json',
      ],
      { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: hmacKey } },
    );
    assert.equal(
      cliWithStore.status,
      2,
      `CLI with --attestation-store must exit 2 on truncated revocation (status=${cliWithStore.status}, stdout=${cliWithStore.stdout}, stderr=${cliWithStore.stderr})`,
    );
    const cliJson = JSON.parse(cliWithStore.stdout);
    assert.equal(cliJson.status, 'gate-fail', `CLI JSON status must be "gate-fail" (got ${JSON.stringify(cliJson)})`);

    // Bug assertion (b): direct runProsecution with observedEntries must return exitCode 2
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), `${JSON.stringify(approveEntry)}\n`, 'utf8');
    const directRes = runMod.runProsecution(pkt, {
      ticket: 'T1',
      revision: resolvedRev,
      cwd: repo.dir,
      dir: '.adlc',
      base: baseSha,
      key: hmacKey,
      requireCrossModel: true,
      authorProvider: 'anthropic',
      observedEntries: [approveEntry, revokedEntry],
    });
    assert.equal(
      directRes.exitCode,
      2,
      `runProsecution with observedEntries truncation must return exitCode:2 (got ${JSON.stringify(directRes)})`,
    );
  });

  it('F11: verifyRepro rejects SIGTERM, SIGSEGV, and exit 126 with expectFail: true while normal exit 1 still counts as reproduced', async () => {
    const { verifyRepro } = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const root = track(makeTempDir('adlc-e2e-t2-f11-repro-sig-'));

    // Positive control: normal exit 1 reproduces the bug
    const pos = verifyRepro({
      cmd: `${process.execPath} -e "process.exit(1)"`,
      expectFail: true,
      root,
      unsafeNoSandbox: true,
    });
    assert.equal(pos.reproduced, true, `positive control: exit 1 must count as reproduced (got ${JSON.stringify(pos)})`);
    assert.equal(pos.exitCode, 0);
    assert.equal(pos.operationalError, false);
    assert.equal(pos.status, 1);

    // Bug assertions: SIGTERM, SIGSEGV, and exit 126 must NOT count as reproduced
    for (const [label, code] of [
      ['SIGTERM', "process.kill(process.pid, 'SIGTERM')"],
      ['SIGSEGV', "process.kill(process.pid, 'SIGSEGV')"],
      ['exit 126', 'process.exit(126)'],
    ]) {
      const res = verifyRepro({
        cmd: `${process.execPath} -e "${code}"`,
        expectFail: true,
        root,
        unsafeNoSandbox: true,
      });
      assert.equal(res.reproduced, false, `${label} must NOT count as reproduced:true (got ${JSON.stringify(res)})`);
      assert.notEqual(res.exitCode, 0, `${label} must NOT return exitCode:0 (got ${JSON.stringify(res)})`);
    }
  });

  it('F11: verifyRepro blocks cmd, powershell, pwsh, and /usr/bin/env via FORBIDDEN_COMMANDS (operationalError, not ENOENT)', async () => {
    const { verifyRepro } = await importTarget('packages/prosecute/lib/verify-repro.mjs');
    const root = track(makeTempDir('adlc-e2e-t2-f11-repro-forbid-'));

    // Positive control: sh -c is already blocked by FORBIDDEN_COMMANDS
    const pos = verifyRepro({
      cmd: 'sh -c "exit 1"',
      expectFail: true,
      root,
      unsafeNoSandbox: true,
    });
    assert.equal(pos.reproduced, false);
    assert.equal(pos.operationalError, true);
    assert.match(String(pos.error ?? pos.message ?? ''), /forbidden|disallowed/i, `positive control: sh must be forbidden (got ${JSON.stringify(pos)})`);

    // Bug assertions: cmd, powershell, pwsh, and /usr/bin/env must all be explicitly forbidden (never ENOENT or executed)
    for (const cmd of [
      'cmd /c exit 1',
      'powershell -c exit 1',
      'pwsh -c exit 1',
      `/usr/bin/env ${process.execPath} -e "process.exit(1)"`,
    ]) {
      const res = verifyRepro({ cmd, expectFail: true, root, unsafeNoSandbox: true });
      const msg = String(res.error ?? res.message ?? '');
      assert.equal(res.reproduced, false, `forbidden command must not reproduce: ${cmd} (got ${JSON.stringify(res)})`);
      assert.equal(res.operationalError, true, `forbidden command must set operationalError:true: ${cmd} (got ${JSON.stringify(res)})`);
      assert.doesNotMatch(msg, /ENOENT/i, `forbidden command must be blocked pre-spawn, not ENOENT: ${cmd} (got ${JSON.stringify(res)})`);
      assert.match(msg, /forbidden|disallowed/i, `forbidden command must explain forbidden/disallowed: ${cmd} (got ${JSON.stringify(res)})`);
    }
  });

  it('F11: cross-model.mjs preserves ticketless unscoped observed revocations (cutover seals) and rejects anthropic/claude-opus-4-7 vs claude-code same-family reviews', async () => {
    const cm = await importTarget('packages/prosecute/lib/cross-model.mjs');
    const dir = track(makeTempDir('adlc-e2e-t2-f11-cm-'));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const hmacKey = generateSyntheticHmacKey();
    const rev = 'c'.repeat(40);

    // Positive control: distinct family openai vs claude-code succeeds
    const posRec = cm.recordCrossModelReview({
      ticket: 'T1',
      revision: rev,
      provider: 'openai',
      authorProvider: 'claude-code',
      verdict: 'approve',
      dir: adlcDir,
      key: hmacKey,
    });
    assert.ok(posRec && typeof posRec === 'object', 'positive control: distinct provider cross-model record succeeds');

    // Bug assertion (a): ticketless (ticket: undefined) unscoped cutover seal observed revocation must NOT be dropped
    const cutoverSealNoAuthor = signHmacEntry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        data: { verdict: 'needs-attention', provider: 'openai', revision: rev, sealedByCutover: true },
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
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: rev },
        files: {},
        prev: sha256Hex(JSON.stringify(cutoverSealNoAuthor)),
      },
      hmacKey,
    );
    const evalRes = cm.evaluateCrossModelRevision({
      prEntries: [approve],
      observedEntries: [cutoverSealNoAuthor],
      revision: rev,
      authorProvider: 'anthropic',
      key: hmacKey,
    });
    assert.equal(evalRes.satisfied, false, `ticketless unscoped observed revocation must fail check (got ${JSON.stringify(evalRes)})`);
    assert.equal(evalRes.truncationDetected, true, `ticketless unscoped observed revocation must set truncationDetected:true (got ${JSON.stringify(evalRes)})`);

    // Bug assertion (b): anthropic/claude-opus-4-7 vs claude-code is same family and must throw
    assert.throws(
      () => cm.recordCrossModelReview({
        ticket: 'T1',
        revision: rev,
        provider: 'anthropic/claude-opus-4-7',
        authorProvider: 'claude-code',
        verdict: 'approve',
        dir: adlcDir,
        key: hmacKey,
      }),
      /distinct from the author/i,
      'anthropic/claude-opus-4-7 vs claude-code must be rejected as same family',
    );
  });

  it('F11: consensus-fix rejects empty-survivor isAllDivergent(new Map(), 3) and duplicate-file validateCandidate', async () => {
    const agreement = await importTarget('packages/prosecute/lib/consensus-fix/agreement.mjs');
    const runner = await importTarget('packages/prosecute/lib/consensus-fix/runner.mjs');

    // Positive controls
    assert.equal(
      agreement.isAllDivergent(new Map([['a', [1]], ['b', [2]], ['c', [3]]]), 3),
      true,
      'positive control: 3 distinct singletons for n=3 is all-divergent',
    );
    assert.equal(
      agreement.isAllDivergent(new Map([['a', [1]]]), 3),
      false,
      'positive control: 1 singleton for n=3 is not all-divergent',
    );
    const validHunk = { startLine: 1, endLine: 1, replacement: 'const a = 1;' };
    assert.equal(
      runner.validateCandidate({ changes: [{ file: 'a.mjs', hunks: [validHunk] }] }, ['a.mjs']).valid,
      true,
      'positive control: single-file valid candidate passes',
    );
    assert.equal(
      runner.validateCandidate({ changes: [{ file: 'evil.mjs', hunks: [validHunk] }] }, ['a.mjs']).valid,
      false,
      'positive control: unlisted file candidate fails',
    );

    // Bug assertions
    assert.equal(
      agreement.isAllDivergent(new Map(), 3),
      false,
      'empty survivor map (0 survivors) must NOT be classified as all-divergent',
    );
    const dupRes = runner.validateCandidate(
      {
        changes: [
          { file: 'a.mjs', hunks: [{ startLine: 1, endLine: 1, replacement: 'const a = 1;' }] },
          { file: 'a.mjs', hunks: [{ startLine: 2, endLine: 2, replacement: 'const b = 2;' }] },
        ],
      },
      ['a.mjs'],
    );
    assert.equal(
      dupRes.valid,
      false,
      `validateCandidate must reject duplicate file entries in changes (got ${JSON.stringify(dupRes)})`,
    );
  });

  it('F11: model-ratchet ignores ISO timestamps, clock timestamps, and JSON colons while parsing real findings', async () => {
    const ratchet = await importTarget('packages/prosecute/lib/model-ratchet/run-review.mjs');

    // Positive controls: real file:line and bullet findings are recognized
    assert.equal(ratchet.isFindingLine('src/foo.js:42: null pointer'), true, 'positive control: file:line finding');
    assert.equal(ratchet.isFindingLine('- missing check'), true, 'positive control: bullet finding');

    // Bug assertions: ISO timestamps, HH:MM:SS logs, and JSON key:number objects are NOT findings
    assert.equal(ratchet.isFindingLine('2026-06-01T12:34:56Z Analysis complete'), false, 'ISO timestamp must not be a finding');
    assert.equal(ratchet.isFindingLine('12:34:56 INFO done'), false, 'clock timestamp must not be a finding');
    assert.equal(ratchet.isFindingLine('{"findings":0}'), false, 'JSON object with colon-digit must not be a finding');

    const parsed = ratchet.parseFindingsFromOutput(
      '2026-06-01T12:34:56Z Analysis complete\n{"findings":0}\n',
      'src/a.mjs',
    );
    assert.equal(parsed.length, 0, `noise lines must yield 0 findings (got ${JSON.stringify(parsed)})`);
  });

  // ── F12: Runner normalizedCwd/Dir & Severity-Aware P5 Finding Closure ─────

  it('F12: runner assertPhase("p4") uses normalizedCwd/normalizedDir when process.cwd() differs from target repo', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f12-p4cwd-',
      initialFiles: {
        'src/app.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'import { it } from "node:test";\nit("ok", () => {});\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const core = await importTarget('packages/core/index.mjs');
    const assertions = await importTarget('packages/runner/lib/assertions.mjs');

    const fileHashes = core.hashFiles(
      ['src/app.mjs', 'test/frozen.test.mjs'],
      (p) => readFileSync(join(repo.dir, p)),
    );
    const items = [
      { gate: 'p4-build', type: 'p4-build', ticket: 'T1', files: fileHashes, data: { ok: true } },
      {
        gate: 'rails-check',
        type: 'rails-check',
        ticket: 'T1',
        railsDiffEmpty: true,
        suppressionsClean: true,
        railFiles: { 'test/frozen.test.mjs': fileHashes['test/frozen.test.mjs'] },
        files: { 'test/frozen.test.mjs': fileHashes['test/frozen.test.mjs'] },
        data: {
          railsDiffEmpty: true,
          suppressionsClean: true,
          railFiles: { 'test/frozen.test.mjs': fileHashes['test/frozen.test.mjs'] },
        },
      },
      { gate: 'flail-check', type: 'flail-check', ticket: 'T1', files: { 'src/app.mjs': fileHashes['src/app.mjs'] }, data: { ok: true } },
    ];
    const lines = [];
    let prev = null;
    for (const [i, item] of items.entries()) {
      const e = { seq: i + 1, ts: `2026-06-01T00:00:0${i + 1}.000Z`, prev: prev ? sha256Hex(prev) : null, ...item };
      const raw = JSON.stringify(e);
      lines.push(raw);
      prev = raw;
    }
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    // Positive control: passing explicit cwd: repo.dir succeeds
    const posRes = assertions.assertPhase('p4', {
      dir: join(repo.dir, '.adlc'),
      cwd: repo.dir,
      ticket: 'T1',
      key: null,
    });
    assert.equal(posRes.ok, true, `positive control: assertPhase("p4") with explicit cwd must pass (got ${JSON.stringify(posRes)})`);
    assert.deepEqual(posRes.errors, []);

    // Bug assertion: omitting cwd (so process.cwd() differs from repo.dir) must use normalizedCwd derived from dir
    const bugRes = assertions.assertPhase('p4', {
      dir: join(repo.dir, '.adlc'),
      ticket: 'T1',
      key: null,
    });
    assert.equal(
      bugRes.ok,
      true,
      `assertPhase("p4") must resolve bound files against normalizedCwd when dir is absolute and cwd is omitted (got ${JSON.stringify(bugRes)})`,
    );
    assert.deepEqual(bugRes.errors, []);
  });

  it('F12: runner assertPhase("p5") enforces severity-aware finding closure (high verified cannot be closed by low killed)', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-t2-f12-p5sev-' });
    track(repo.dir);
    const ticket = writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const tHash = computeTicketHash(ticket);
    const rev = repo.headSha();

    const transcriptPath = join(repo.dir, '.adlc', 'p5-transcript.txt');
    const promptPath = join(repo.dir, '.adlc', 'p5-prompt.txt');
    const inputsPath = join(repo.dir, '.adlc', 'p5-inputs.txt');
    const tBody = 'p5 transcript\n';
    const pBody = 'p5 prompt\n';
    const iBody = 'p5 inputs\n';
    writeFileSync(transcriptPath, tBody, 'utf8');
    writeFileSync(promptPath, pBody, 'utf8');
    writeFileSync(inputsPath, iBody, 'utf8');

    const baseFinding = {
      id: 'F-1',
      file: 'src/auth.mjs',
      line_start: 10,
      line_end: 12,
      category: 'security',
      claim: 'auth bypass',
      evidence: 'missing check',
    };

    const writeManifestWithKilledSeverity = (killedSeverity) => {
      const items = [
        { gate: 'p5-finding-verified', type: 'p5-finding-verified', ticket: 'T1', revision: rev, finding: { ...baseFinding, severity: 'high' } },
        { gate: 'p5-finding-killed', type: 'p5-finding-killed', ticket: 'T1', revision: rev, finding: { ...baseFinding, severity: killedSeverity } },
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
          transcript: { path: transcriptPath, hash: sha256Hex(tBody) },
          reviewPacket: {
            cleanWorktree: rev,
            prompt: { path: promptPath, hash: sha256Hex(pBody) },
            inputs: { path: inputsPath, hash: sha256Hex(iBody) },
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
    };

    const assertions = await importTarget('packages/runner/lib/assertions.mjs');

    // Positive control: high verified closed by high killed passes
    writeManifestWithKilledSeverity('high');
    const posRes = assertions.assertPhase('p5', { dir: '.adlc', cwd: repo.dir, ticket: 'T1', revision: rev, key: null });
    assert.equal(posRes.ok, true, `positive control: matching high severity kill must pass (got ${JSON.stringify(posRes)})`);
    assert.deepEqual(posRes.errors, []);

    // Bug assertion: high verified cannot be closed by low killed
    writeManifestWithKilledSeverity('low');
    const bugRes = assertions.assertPhase('p5', { dir: '.adlc', cwd: repo.dir, ticket: 'T1', revision: rev, key: null });
    assert.equal(
      bugRes.ok,
      false,
      `high verified finding must NOT be closed by a downgraded low killed entry (got ${JSON.stringify(bugRes)})`,
    );
    assert.ok(
      (bugRes.errors ?? []).some((e) => /unresolved|F-1|severity/i.test(String(e))),
      `expected unresolved finding error (got ${JSON.stringify(bugRes.errors)})`,
    );
  });
});
