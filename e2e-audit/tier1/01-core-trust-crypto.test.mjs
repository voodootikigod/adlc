// Tier 1 — Group A: Core Trust Roots, Cryptography, Shell, Locks, Mutate & Compaction (F01–F08)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  countTargetLines,
  importTarget,
  importTargetOptional,
  readTargetFile,
  readTargetJson,
  targetExists,
} from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import {
  createSyntheticForest,
  generateSyntheticEd25519,
  generateSyntheticHmacKey,
  signEd25519Entry,
  signHmacEntry,
} from '../lib/crypto.mjs';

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

describe('Tier 1 — F01–F08: Core Trust, Crypto, Shell, Locks, Mutate & Compaction', () => {
  // ── F01: Ed25519 forest verifier & readOwnChains ─────────────────────────

  it('F01: verifyManifestForest rejects forged unsigned sibling segment once Ed25519 is active', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f01-unsig-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'valid-ed',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
        {
          slug: 'forged-unsigned',
          branch: 'feat/attack',
          mode: 'unsigned',
          entries: [{ gate: 'cross-model-review', ticket: 'T1', data: { verdict: 'approve', provider: 'openai' } }],
        },
      ],
    });

    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const res = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(
      res.valid,
      false,
      `forged unsigned sibling segment anchored to frozen HMAC root must be rejected once Ed25519 is active (got ${JSON.stringify(res)})`,
    );
  });

  it('F01: verifyManifestForest rejects forged bogus-HMAC sibling segment once Ed25519 is active', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f01-bogus-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'valid-ed',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
        {
          slug: 'forged-hmac',
          branch: 'feat/attack',
          mode: 'bogus-hmac',
          entries: [{ gate: 'cross-model-review', ticket: 'T1', data: { verdict: 'approve', provider: 'openai' } }],
        },
      ],
    });

    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const res = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(
      res.valid,
      false,
      `forged bogus-HMAC sibling segment must be rejected in zero-secret Ed25519 verification (got ${JSON.stringify(res)})`,
    );
  });

  it('F01: readOwnChains handles zero-secret mode cleanly on legacy HMAC root + admin.pub without crashing', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f01-own-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
      ],
    });
    repo.commit('seed forest');

    const segs = await importTarget('packages/tickets/lib/manifest-segments.mjs');
    let chains;
    assert.doesNotThrow(() => {
      chains = segs.readOwnChains(forest.dir, { cwd: repo.dir, key: null });
    }, 'readOwnChains must not crash in zero-secret mode on legacy HMAC root + admin.pub');
    assert.ok(Array.isArray(chains), 'readOwnChains must return an array of chains');
    assert.ok(chains.length >= 1, 'readOwnChains should return at least the root chain');
  });

  it('F01: evidence.mjs verifies Ed25519 via .adlc/admin.pub during idempotency check', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f01-ev-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');

    const txId = 'tx-ed25519-idemp-001';
    const rev = repo.headSha();
    // First record a valid Ed25519-signed ticket-mutation entry using the Ed25519 private key
    const ev = await importTarget('packages/tickets/lib/evidence.mjs');
    const params = {
      transactionId: txId,
      operation: 'create',
      action: 'apply',
      ticketId: 'T1',
      ticketHash: 'h-ticket',
      storeHash: 'h-store',
      archiveHash: null,
      revision: rev,
      gate: 'ticket-mutation',
      bypass: false,
      storeHashBefore: null,
      ticketIds: null,
    };
    const first = ev.recordTicketEvidence(repo.dir, { ...params, key: ed.privateKeyEnv });
    assert.equal(first.seq, 1, 'initial Ed25519 evidence write should be seq 1');
    assert.equal(first.sigAlg, 'ed25519', 'initial entry should be Ed25519 signed');

    // Now replay the identical transaction with an HMAC key while .adlc/admin.pub is present:
    // evidence.mjs must verify the existing Ed25519 entry via .adlc/admin.pub and return it (seq 1)
    // rather than failing to verify and appending a duplicate seq 2 entry.
    const replay = ev.recordTicketEvidence(repo.dir, { ...params, key: hmacKey });
    assert.equal(
      replay.seq,
      1,
      `evidence.mjs must verify existing Ed25519 entry via .adlc/admin.pub and return seq 1 idempotently (got seq=${replay.seq})`,
    );
  });

  it('F01: packages/tickets/lib/manifest-primitives.mjs is split to <= 400 lines', () => {
    const lines = countTargetLines('packages/tickets/lib/manifest-primitives.mjs');
    assert.ok(
      lines <= 400,
      `expected packages/tickets/lib/manifest-primitives.mjs <= 400 lines, got ${lines}`,
    );
  });

  // ── F02: .gitattributes -diff / binary defense ───────────────────────────

  it('F02: gitDiff detects added lines despite .gitattributes "*.mjs -diff"', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f02-nodiff-',
      initialFiles: {
        '.gitattributes': '*.mjs -diff\n',
        'src/app.mjs': 'export const ok = true;\n',
      },
    });
    track(repo.dir);

    repo.writeFile('src/app.mjs', 'export const ok = true;\n// eslint-disable-next-line\nexport const smuggled = 1;\n');
    const core = await importTarget('packages/core/index.mjs');
    const diff = core.gitDiff('HEAD', repo.dir);

    assert.match(
      diff,
      /\+.*smuggled/,
      `gitDiff must inspect text additions despite .gitattributes "-diff" (got: ${diff.slice(0, 200)})`,
    );
  });

  it('F02: gitDiff detects added lines despite .gitattributes "*.mjs binary"', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f02-binary-',
      initialFiles: {
        '.gitattributes': '*.mjs binary\n',
        'src/app.mjs': 'export const ok = true;\n',
      },
    });
    track(repo.dir);

    repo.writeFile('src/app.mjs', 'export const ok = true;\nexport const binarySmuggled = 42;\n');
    const core = await importTarget('packages/core/index.mjs');
    const diff = core.gitDiff('HEAD', repo.dir);

    assert.match(
      diff,
      /\+.*binarySmuggled/,
      `gitDiff must inspect text additions despite .gitattributes "binary" (got: ${diff.slice(0, 200)})`,
    );
  });

  // ── F03: Shell classifier, railpath & risk-tier hardening ────────────────

  it('F03: classifyShellCommand marks command-subst, process-subst, sed-w, and env -C as NOT readOnly', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const payloads = [
      'ls $(./evil.sh)',
      'cat <(bash evil.sh)',
      'sed -n wsrc/frozen.mjs a',
      'env -C src rm a',
    ];
    for (const cmd of payloads) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(
        cls.readOnly,
        false,
        `expected classifyShellCommand(${JSON.stringify(cmd)}).readOnly === false, got ${JSON.stringify(cls)}`,
      );
    }
  });

  it('F03: resolveRailPath resolves nonexistent/../<symlink-to-rail> without latching exists=false', async () => {
    const dir = track(makeTempDir('adlc-e2e-f03-railpath-'));
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'test', 'frozen.test.mjs'), 'export default 1;\n', 'utf8');
    symlinkSync(join(dir, 'test', 'frozen.test.mjs'), join(dir, 'link-to-rail'));

    const core = await importTarget('packages/core/index.mjs');
    const resolved = core.resolveRailPath('nonexistent/../link-to-rail', dir);
    assert.equal(
      resolved,
      'test/frozen.test.mjs',
      `expected resolveRailPath("nonexistent/../link-to-rail") -> "test/frozen.test.mjs", got ${JSON.stringify(resolved)}`,
    );
  });

  it('F03: risk-tier decideAdversarialReviewNotice rejects undefined verdict and revoked needs-attention entries', async () => {
    const riskTier = await importTarget('packages/core/lib/risk-tier.mjs');

    const withUndefinedVerdict = riskTier.decideAdversarialReviewNotice({
      changedPaths: ['packages/prosecute/lib/run.mjs'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'cross-model-review', ticket: 'T1', data: { provider: 'openai' } },
      ],
    });
    assert.equal(
      withUndefinedVerdict.needed,
      true,
      'an entry with undefined verdict must NOT satisfy adversarial review',
    );

    const withRevocation = riskTier.decideAdversarialReviewNotice({
      changedPaths: ['packages/prosecute/lib/run.mjs'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'cross-model-review', ticket: 'T1', data: { verdict: 'approve', provider: 'openai' } },
        { gate: 'cross-model-review', ticket: 'T1', data: { verdict: 'needs-attention', provider: 'openai' } },
      ],
    });
    assert.equal(
      withRevocation.needed,
      true,
      'a revoked needs-attention entry after approve must require adversarial review again',
    );
  });

  // ── F04: Canonical trust-roots, TICKET_TRUST_ROOT_RAILS, isRailMatch, scrubHookSecrets ──

  it('F04: canonical packages/core/trust-roots.json & lib/trust-roots.mjs cover all required trust roots', async () => {
    assert.equal(targetExists('packages/core/trust-roots.json'), true, 'packages/core/trust-roots.json must exist');
    const mod = await importTargetOptional('packages/core/lib/trust-roots.mjs');
    assert.ok(mod && mod.TRUST_ROOTS, 'packages/core/lib/trust-roots.mjs must export TRUST_ROOTS');

    const json = readTargetJson('packages/core/trust-roots.json');
    const allEntries = Object.values(json)
      .flatMap((v) => (Array.isArray(v) ? v : []))
      .map(String);

    const hasMatch = (needle) =>
      allEntries.some((entry) => entry === needle || entry.startsWith(needle) || needle.startsWith(entry.replace(/\*+$/, '')));

    for (const required of [
      '.gitattributes',
      '.adlc/admin.pub',
      '.adlc/config.json',
      'docs/review-lenses/',
      'skills/',
      'packages/rails-guard/lib/',
      '.github/workflows/cross-model-gate.yml',
    ]) {
      assert.ok(
        hasMatch(required),
        `canonical trust-roots.json must cover ${required}`,
      );
    }
  });

  it('F04: TICKET_TRUST_ROOT_RAILS covers .adlc/manifest.jsonl, .adlc/manifest.d/**, and .adlc/admin.pub', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const rails = core.TICKET_TRUST_ROOT_RAILS ?? [];
    for (const sample of ['.adlc/manifest.jsonl', '.adlc/manifest.d/seg-01.jsonl', '.adlc/admin.pub']) {
      const covered = rails.some((pattern) => core.globMatch(pattern, sample));
      assert.ok(covered, `TICKET_TRUST_ROOT_RAILS must match ${sample} (rails=${JSON.stringify(rails)})`);
    }
  });

  it('F04: isRailMatch fixes "**" prefix over-block while still matching real rail targets', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const railpath = await importTarget('packages/core/lib/railpath.mjs');
    const isRailMatch = core.isRailMatch ?? railpath.isRailMatch;
    assert.equal(typeof isRailMatch, 'function', '@adlc/core must export isRailMatch');

    assert.equal(isRailMatch('**/frozen.test.mjs', 'pkg/frozen.test.mjs'), true, 'must match actual rail target');
    assert.equal(
      isRailMatch('**/frozen.test.mjs', 'src/unrelated.mjs', { checkAncestorDir: true }),
      false,
      '**/frozen.test.mjs must NOT match unrelated file src/unrelated.mjs',
    );
    assert.equal(
      isRailMatch('test/frozen.test.mjs', 'test', { checkAncestorDir: true }),
      true,
      'ancestor directory of a concrete rail should still match when checkAncestorDir=true',
    );
  });

  it('F04: scrubHookSecrets and resolveTrustedBinary are exported from @adlc/core and strip signing keys', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const tb = await importTarget('packages/core/lib/trusted-binary.mjs');
    const scrubHookSecrets = core.scrubHookSecrets ?? tb.scrubHookSecrets;
    const resolveTrustedBinary = core.resolveTrustedBinary ?? tb.resolveTrustedBinary;

    assert.equal(typeof scrubHookSecrets, 'function', '@adlc/core must export scrubHookSecrets');
    assert.equal(typeof resolveTrustedBinary, 'function', '@adlc/core must export resolveTrustedBinary');

    const scrubbed = scrubHookSecrets({
      PATH: '/usr/bin',
      SAFE_VAR: 'keep-me',
      ADLC_MANIFEST_KEY: 'secret-hmac',
      ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:secret',
      ADLC_ADMIN_KEY: 'secret-admin',
      ADLC_SIGNING_KEY: 'secret-signing',
    });

    assert.equal(scrubbed.SAFE_VAR, 'keep-me');
    for (const secretKey of ['ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY', 'ADLC_ADMIN_KEY', 'ADLC_SIGNING_KEY']) {
      assert.equal(scrubbed[secretKey], undefined, `scrubHookSecrets must strip ${secretKey}`);
    }
  });

  // ── F05: Atomic owner-token locks & provider-family unification ──────────

  it('F05: acquireDirLock and acquireTicketLock store UUID token in owner.json and preserve live locks', async () => {
    const dir = track(makeTempDir('adlc-e2e-f05-lock-'));
    const core = await importTarget('packages/core/index.mjs');
    const ticketLock = await importTarget('packages/tickets/lib/lock.mjs');

    const coreLockDir = join(dir, 'core.lock');
    const releaseCore = core.acquireDirLock(coreLockDir, { retries: 2, delayMs: 5 });
    try {
      const owner = JSON.parse(readFileSync(join(coreLockDir, 'owner.json'), 'utf8'));
      assert.equal(typeof owner.token, 'string', 'core acquireDirLock owner.json must contain string token');
      assert.ok(owner.token.length >= 16, 'core lock token must be a non-trivial unique token');
    } finally {
      releaseCore();
    }
    assert.equal(existsSync(coreLockDir), false, 'core lock dir must be removed on release');

    const lockHandle = ticketLock.acquireTicketLock(dir, { retries: 2, delayMs: 5, command: 'e2e-test' });
    try {
      const owner = JSON.parse(readFileSync(join(lockHandle.path, 'owner.json'), 'utf8'));
      assert.equal(typeof owner.token, 'string', 'tickets lock owner.json must contain UUID token');
      assert.ok(owner.token.length >= 16, 'tickets lock token must be non-empty UUID');

      // A forged handle with a different token must NOT release the live lock
      const wrongRelease = ticketLock.releaseTicketLock({
        ...lockHandle,
        metadata: { ...lockHandle.metadata, token: '00000000-0000-0000-0000-000000000000' },
      });
      assert.equal(wrongRelease.released, false, 'wrong token must not release another owner\'s live lock');
      assert.equal(existsSync(lockHandle.path), true, 'live lock directory must remain intact');
    } finally {
      const ok = ticketLock.releaseTicketLock(lockHandle);
      assert.equal(ok.released, true, 'real owner must cleanly release ticket lock');
    }
  });

  it('F05: normalizeProviderFamily collapses aliases and fails closed on bare "agy"', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const mf = await importTarget('packages/core/lib/model-family.mjs');
    const normalizeProviderFamily = core.normalizeProviderFamily ?? mf.normalizeProviderFamily;

    assert.equal(typeof normalizeProviderFamily, 'function', '@adlc/core must export normalizeProviderFamily');
    assert.equal(normalizeProviderFamily('codex'), 'openai');
    assert.equal(normalizeProviderFamily('openai'), 'openai');
    assert.equal(normalizeProviderFamily('anthropic/claude-opus-4-7'), 'anthropic');
    assert.equal(normalizeProviderFamily('claude-code'), 'anthropic');
    assert.equal(
      normalizeProviderFamily('agy'),
      '',
      'bare "agy" without model must fail closed ("") rather than misclassifying as google',
    );
  });

  // ── F06: Core llm.mjs / cli-providers.mjs alignment & no timer.unref ─────

  it('F06: packages/core/lib/llm.mjs has zero timer.unref calls and aligns frontier model with cli-providers.mjs', async () => {
    const llmSrc = readTargetFile('packages/core/lib/llm.mjs');
    assert.doesNotMatch(
      llmSrc,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'packages/core/lib/llm.mjs must not call timer.unref() (AGENTS.md Node 18/20/22 rule)',
    );

    const llm = await importTarget('packages/core/lib/llm.mjs');
    const cliProv = await importTarget('packages/core/lib/cli-providers.mjs');
    const anthropicFrontier = llm.resolveModel('anthropic', { tier: 'frontier' }, {});
    assert.equal(
      anthropicFrontier,
      cliProv.CLAUDE_CLI_MODELS.frontier,
      `llm.mjs frontier (${anthropicFrontier}) and cli-providers.mjs CLAUDE_CLI_MODELS.frontier (${cliProv.CLAUDE_CLI_MODELS.frontier}) must align`,
    );
  });

  // ── F07: Full-file JS/TS lexical scanner in mutate.mjs ───────────────────

  it('F07: mutate.mjs produces 0 mutants in comments, multi-line templates, and regexes while mutating live code', async () => {
    const mutate = await importTarget('packages/core/lib/mutate.mjs');
    assert.equal(typeof mutate.scanJsLexemes, 'function', 'packages/core/lib/mutate.mjs must export scanJsLexemes');

    const sample = [
      'export function liveCheck(a, b) {',
      '  const x = a === b && true; // trailing comment: a === b && true || 1',
      '  /* block comment',
      '     if (a === b && true) return 1;',
      '  */',
      '  const tpl = `line1',
      '    if (a === b && true) return 1;',
      '  `;',
      '  const re = /true|false|<1|[a, b]/g;',
      '  const str = "[a, b, c]";',
      '  return x ? [1, 2] : [3];',
      '}',
    ].join('\n');

    const mutants = mutate.generateMutants(sample, { maxMutants: 100 });
    const line4 = mutants.filter((m) => m.line === 4);
    const line7 = mutants.filter((m) => m.line === 7);
    const line9 = mutants.filter((m) => m.line === 9);
    const line10 = mutants.filter((m) => m.line === 10);
    const line2TrailingComment = mutants.filter((m) => {
      if (m.line !== 2) return false;
      const commentStart = sample.split('\n')[1].indexOf('//');
      const mutatedLine = mutate.applyMutant(sample, m).split('\n')[1];
      return mutatedLine.slice(commentStart) !== sample.split('\n')[1].slice(commentStart);
    });
    const liveLine2 = mutants.filter((m) => m.line === 2 && !line2TrailingComment.includes(m));

    assert.equal(line2TrailingComment.length, 0, 'must emit 0 mutants inside trailing // comment');
    assert.equal(line4.length, 0, 'must emit 0 mutants inside /* */ block comment');
    assert.equal(line7.length, 0, 'must emit 0 mutants inside multi-line template literal');
    assert.equal(line9.length, 0, 'must emit 0 mutants inside regex literal');
    assert.equal(line10.length, 0, 'must emit 0 mutants inside string literal');
    assert.ok(liveLine2.length > 0, 'must still emit genuine mutants on live executable code');
  });

  // ── F08: ADR-0015 manifest compaction primitive ──────────────────────────

  it('F08: compactManifestSegments compacts segments in dry-run & write mode while preserving verifyManifestForest', async () => {
    const compactMod = await importTargetOptional('packages/tickets/lib/manifest-compact.mjs');
    const ticketsPkg = await importTarget('packages/tickets/index.mjs');
    const compactManifestSegments = compactMod?.compactManifestSegments ?? ticketsPkg?.compactManifestSegments;
    assert.equal(
      typeof compactManifestSegments,
      'function',
      'packages/tickets/lib/manifest-compact.mjs (or @adlc/tickets) must export compactManifestSegments',
    );

    const repo = createScratchRepo({ prefix: 'adlc-e2e-f08-compact-' });
    track(repo.dir);

    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'seg-a',
          branch: 'feat/a',
          mode: 'ed25519',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
        {
          slug: 'seg-b',
          branch: 'feat/b',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T2', data: { verdict: 'approve' } }],
        },
      ],
    });

    const dry = compactManifestSegments(forest.dir, { key: ed.privateKeyEnv, write: false });
    assert.ok(dry && typeof dry === 'object', 'dry-run compaction must return a structured result');
    assert.equal(existsSync(forest.segments[0].path), true, 'dry-run must not delete segments');

    const applied = compactManifestSegments(forest.dir, { key: ed.privateKeyEnv, write: true });
    assert.ok(applied && typeof applied === 'object', 'write compaction must return a structured result');

    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const verifyRes = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(
      verifyRes.valid,
      true,
      `verifyManifestForest must remain valid after compaction (got ${JSON.stringify(verifyRes)})`,
    );
  });
});
