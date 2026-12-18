// Tier 1 — Group A: Core Trust Roots, Cryptography, Shell, Locks, Mutate & Compaction (F01–F08)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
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

    repo.writeFile('src/app.mjs', 'export const ok = true;\n// eslint-' + 'disable-next-line\nexport const smuggled = 1;\n');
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

  it('F03: classifyShellCommand marks command substitution "ls $(./evil.sh)" as NOT readOnly', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const cls = core.classifyShellCommand('ls $(./evil.sh)');
    assert.equal(
      cls.readOnly,
      false,
      `expected classifyShellCommand("ls $(./evil.sh)").readOnly === false, got ${JSON.stringify(cls)}`,
    );
  });

  it('F03: classifyShellCommand marks process substitution "cat <(bash evil.sh)" as NOT readOnly', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const cls = core.classifyShellCommand('cat <(bash evil.sh)');
    assert.equal(
      cls.readOnly,
      false,
      `expected classifyShellCommand("cat <(bash evil.sh)").readOnly === false, got ${JSON.stringify(cls)}`,
    );
  });

  it('F03: classifyShellCommand marks sed write/exec scripts ("sed -n w..." and "sed -n 1e") as NOT readOnly', async () => {
    const core = await importTarget('packages/core/index.mjs');
    for (const cmd of ['sed -n wsrc/frozen.mjs a', 'sed -n "1e id" a']) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(
        cls.readOnly,
        false,
        `expected classifyShellCommand(${JSON.stringify(cmd)}).readOnly === false, got ${JSON.stringify(cls)}`,
      );
    }
  });

  it('F03: classifyShellCommand marks "env -C" and "\\cd" as changesCwd or opaque', async () => {
    const core = await importTarget('packages/core/index.mjs');
    for (const cmd of ['env -C test rm frozen.test.mjs', '\\cd test && rm frozen.test.mjs']) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(
        Boolean(cls.changesCwd || cls.opaque),
        true,
        `expected classifyShellCommand(${JSON.stringify(cmd)}) to set changesCwd or opaque, got ${JSON.stringify(cls)}`,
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

  it('F03: risk-tier decideAdversarialReviewNotice rejects undefined verdict on risk-gated path', async () => {
    const riskTier = await importTarget('packages/core/lib/risk-tier.mjs');
    const gatedPaths = ['src/auth/login.mjs'];

    // Positive control: explicit approve on a risk-gated path satisfies adversarial review
    const approved = riskTier.decideAdversarialReviewNotice({
      changedPaths: gatedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } }],
    });
    assert.ok(approved.matches.length > 0, 'src/auth/login.mjs must match RISK_TIER_PATTERNS');
    assert.equal(approved.needed, false, 'explicit approve verdict should satisfy adversarial review');

    const withUndefinedVerdict = riskTier.decideAdversarialReviewNotice({
      changedPaths: gatedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1', data: { provider: 'openai' } }],
    });
    assert.ok(withUndefinedVerdict.matches.length > 0, 'src/auth/login.mjs must be risk-gated');
    assert.equal(
      withUndefinedVerdict.needed,
      true,
      `adversarial-review entry with undefined verdict must NOT satisfy review (got ${JSON.stringify(withUndefinedVerdict)})`,
    );
  });

  it('F03: risk-tier decideAdversarialReviewNotice requires review after needs-attention revokes prior approve', async () => {
    const riskTier = await importTarget('packages/core/lib/risk-tier.mjs');
    const gatedPaths = ['src/auth/login.mjs'];

    const approved = riskTier.decideAdversarialReviewNotice({
      changedPaths: gatedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } }],
    });
    assert.ok(approved.matches.length > 0 && approved.needed === false, 'positive control must hold');

    const withRevocation = riskTier.decideAdversarialReviewNotice({
      changedPaths: gatedPaths,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention' } },
      ],
    });
    assert.equal(
      withRevocation.needed,
      true,
      `later needs-attention entry must revoke prior approve (got ${JSON.stringify(withRevocation)})`,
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
      allEntries.some((entry) => {
        const prefix = entry.replace(/\*+$/, '');
        return entry === needle || entry.startsWith(needle) || (prefix.length > 0 && needle.startsWith(prefix));
      });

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

  it('F04: @adlc/core exports scrubHookSecrets (stripping signing keys) alongside behavioral resolveTrustedBinary', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const tb = await importTargetOptional('packages/core/lib/trusted-binary.mjs');

    // Companion behavioral check (runs first so it always executes on origin/main)
    const resolveTrustedBinary = core.resolveTrustedBinary ?? tb?.resolveTrustedBinary;
    assert.equal(typeof resolveTrustedBinary, 'function', '@adlc/core must export resolveTrustedBinary');
    const binDir = track(makeTempDir('adlc-e2e-f04-bin-'));
    chmodSync(binDir, 0o700);
    const stubPath = join(binDir, 'adlc');
    writeFileSync(stubPath, '#!/usr/bin/env sh\nexit 0\n', 'utf8');
    chmodSync(stubPath, 0o700);
    assert.equal(
      resolveTrustedBinary('adlc', binDir),
      realpathSync(stubPath),
      'resolveTrustedBinary must resolve owner-only executable in binDir',
    );
    assert.equal(resolveTrustedBinary('adlc', ''), null, 'resolveTrustedBinary must return null on empty PATH');

    // Missing on origin/main: scrubHookSecrets stripping all signing keys
    const scrubHookSecrets = core.scrubHookSecrets ?? tb?.scrubHookSecrets;
    assert.equal(typeof scrubHookSecrets, 'function', '@adlc/core must export scrubHookSecrets');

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

  it('F05: acquireDirLock stale-lock recovery does not evict a concurrent live winner', async () => {
    const dir = track(makeTempDir('adlc-e2e-f05-race-'));
    const core = await importTarget('packages/core/index.mjs');
    const lockDir = join(dir, 'core.lock');
    const host = hostname();
    mkdirSync(lockDir);
    writeFileSync(
      join(lockDir, 'owner.json'),
      JSON.stringify({
        pid: 999999,
        hostname: host,
        token: 'stale-token-00000000',
        createdAt: 1000,
      }),
      'utf8',
    );

    let swapped = false;
    let acquired = false;
    try {
      const release = core.acquireDirLock(lockDir, {
        staleMs: 10,
        retries: 0,
        host,
        now: () => 10_000,
        isPidAlive: () => {
          if (!swapped) {
            swapped = true;
            rmSync(lockDir, { recursive: true, force: true });
            mkdirSync(lockDir);
            writeFileSync(
              join(lockDir, 'owner.json'),
              JSON.stringify({
                pid: process.pid,
                hostname: host,
                token: 'live-winner-token-12345678',
                createdAt: 10_000,
              }),
              'utf8',
            );
          }
          return false;
        },
      });
      acquired = true;
      release();
    } catch (err) {
      assert.equal(err.code, 'EEXIST', `expected EEXIST when concurrent winner replaced stale lock, got ${err.message}`);
    }
    assert.equal(acquired, false, 'stale-lock recovery must NOT evict and steal a lock replaced by a live winner');
    assert.equal(existsSync(join(lockDir, 'owner.json')), true, 'concurrent live winner lock must be restored intact');
    const winner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
    assert.equal(winner.token, 'live-winner-token-12345678', 'concurrent winner token must remain untouched');
  });

  it('F05: acquireTicketLock stores UUID token in owner.json and rejects forged release token', async () => {
    const dir = track(makeTempDir('adlc-e2e-f05-tlock-'));
    const ticketLock = await importTarget('packages/tickets/lib/lock.mjs');

    const lockHandle = ticketLock.acquireTicketLock(dir, { retries: 2, delayMs: 5, command: 'e2e-test' });
    try {
      const owner = JSON.parse(readFileSync(join(lockHandle.path, 'owner.json'), 'utf8'));
      assert.equal(typeof owner.token, 'string', 'tickets lock owner.json must contain UUID token');
      assert.ok(owner.token.length >= 16, 'tickets lock token must be non-empty UUID');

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
    const mf = await importTargetOptional('packages/core/lib/model-family.mjs');
    const normalizeProviderFamily = core.normalizeProviderFamily ?? mf?.normalizeProviderFamily;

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

  it('F06: packages/core/lib/llm.mjs has zero timer.unref() calls', () => {
    const llmSrc = readTargetFile('packages/core/lib/llm.mjs');
    assert.doesNotMatch(
      llmSrc,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'packages/core/lib/llm.mjs must not call timer.unref() (AGENTS.md Node 18/20/22 rule)',
    );
  });

  it('F06: packages/core/lib/llm.mjs anthropic frontier model aligns with cli-providers.mjs', async () => {
    const llm = await importTarget('packages/core/lib/llm.mjs');
    const cliProv = await importTarget('packages/core/lib/cli-providers.mjs');
    const provider = llm.detectProvider({ ANTHROPIC_API_KEY: 'synthetic-e2e-key' }, 'anthropic');
    assert.ok(provider, 'detectProvider must resolve anthropic provider when ANTHROPIC_API_KEY is supplied');
    const anthropicFrontier = llm.resolveModel(provider, { tier: 'frontier' }, {});
    assert.equal(
      anthropicFrontier,
      cliProv.CLAUDE_CLI_MODELS.frontier,
      `llm.mjs frontier (${anthropicFrontier}) and cli-providers.mjs CLAUDE_CLI_MODELS.frontier (${cliProv.CLAUDE_CLI_MODELS.frontier}) must align`,
    );
  });

  // ── F07: Full-file JS/TS lexical scanner in mutate.mjs ───────────────────

  it('F07: mutate.mjs exports scanJsLexemes lexical scanner', async () => {
    const mutate = await importTarget('packages/core/lib/mutate.mjs');
    assert.equal(typeof mutate.scanJsLexemes, 'function', 'packages/core/lib/mutate.mjs must export scanJsLexemes');
  });

  it('F07: mutate.mjs produces 0 mutants in comments, multi-line templates, and regexes while mutating live code', async () => {
    const mutate = await importTarget('packages/core/lib/mutate.mjs');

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
    // Exclude pre-existing #1013 binding-level `value-substitute` (`const re/str = undefined;`),
    // which mutates the `const` declaration rather than the regex/string literal interior.
    const line9 = mutants.filter((m) => m.line === 9 && m.operator !== 'value-substitute');
    const line10 = mutants.filter((m) => m.line === 10 && m.operator !== 'value-substitute');
    const origLine2 = sample.split('\n')[1];
    const origComment = origLine2.slice(origLine2.indexOf('//'));
    const line2TrailingComment = mutants.filter((m) => {
      if (m.line !== 2) return false;
      const mutatedLine = mutate.applyMutant(sample, m).split('\n')[1];
      const mutCommentStart = mutatedLine.indexOf('//');
      return mutCommentStart === -1 || mutatedLine.slice(mutCommentStart) !== origComment;
    });
    const liveLine2 = mutants.filter((m) => m.line === 2 && !line2TrailingComment.includes(m));

    assert.ok(liveLine2.length > 0, 'positive control: must emit genuine mutants on live executable code');
    assert.equal(line2TrailingComment.length, 0, 'must emit 0 mutants inside trailing // comment');
    assert.equal(line4.length, 0, 'must emit 0 mutants inside /* */ block comment');
    assert.equal(line7.length, 0, 'must emit 0 mutants inside multi-line template literal');
    assert.equal(line9.length, 0, 'must emit 0 mutants inside regex literal');
    assert.equal(line10.length, 0, 'must emit 0 mutants inside string literal');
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

    const listJsonl = (d) => readdirSync(d).filter((f) => f.endsWith('.jsonl')).sort();
    const readAllForestEntries = (manifestDir, segDir) => {
      const files = [join(manifestDir, 'manifest.jsonl'), ...listJsonl(segDir).map((f) => join(segDir, f))];
      const entries = [];
      for (const f of files) {
        if (!existsSync(f)) continue;
        for (const line of readFileSync(f, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          entries.push(JSON.parse(line));
        }
      }
      return entries;
    };

    // Dry-run: must not remove or alter existing segments
    const dry = compactManifestSegments(forest.dir, { key: ed.privateKeyEnv, write: false, dryRun: true });
    assert.ok(dry && typeof dry === 'object', 'dry-run compaction must return a structured result');
    assert.equal(existsSync(forest.segments[0].path), true, 'dry-run must not delete segment 0');
    assert.equal(existsSync(forest.segments[1].path), true, 'dry-run must not delete segment 1');
    assert.equal(listJsonl(forest.segDir).length, 2, 'dry-run must leave segment count unchanged');

    // Apply: pass both write: true and dryRun: false for option-convention compatibility
    const applied = compactManifestSegments(forest.dir, { key: ed.privateKeyEnv, write: true, dryRun: false });
    assert.ok(applied && typeof applied === 'object', 'write compaction must return a structured result');

    // 1) Prove actual compaction occurred (segments reduced or original segments archived/replaced)
    const afterSegFiles = listJsonl(forest.segDir);
    const compactedOnDisk = afterSegFiles.length < 2
      || !existsSync(forest.segments[0].path)
      || !existsSync(forest.segments[1].path);
    assert.equal(
      compactedOnDisk,
      true,
      `apply compaction must reduce or replace original segments (afterSegFiles=${JSON.stringify(afterSegFiles)})`,
    );

    // 2) Prove an Ed25519-signed compaction checkpoint entry was written to the forest
    const allEntries = readAllForestEntries(forest.dir, forest.segDir);
    const checkpoint = allEntries.find(
      (e) => /compact|checkpoint/i.test(String(e.gate ?? e.type ?? ''))
        && e.sigAlg === 'ed25519'
        && typeof e.sig === 'string'
        && e.sig.length > 0,
    );
    assert.ok(
      checkpoint,
      `apply compaction must emit an Ed25519-signed compaction checkpoint entry (gates=${JSON.stringify(allEntries.map((e) => e.gate ?? e.type))})`,
    );

    // 3) Prove verifyManifestForest still verifies cleanly under zero-secret Ed25519
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const verifyRes = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(
      verifyRes.valid,
      true,
      `verifyManifestForest must remain valid after compaction (got ${JSON.stringify(verifyRes)})`,
    );
  });
});
