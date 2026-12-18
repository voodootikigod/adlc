// Tier 2 — Group A2: Boundary, Edge & Adversarial Corner Cases (F05–F08)
// Atomic lock races, provider-family normalization, llm/cli-providers defaults, lexical mutate scanner, manifest compaction.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { importTarget, importTargetOptional } from '../lib/target.mjs';
import { cleanupDir, makeTempDir } from '../lib/git-repo.mjs';
import { createSyntheticForest, generateSyntheticEd25519 } from '../lib/crypto.mjs';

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

describe('Tier 2 — F05–F08: Locks, Provider Normalization, LLM Defaults, Mutate Scanner & Compaction', () => {
  // ── F05: Atomic Locks & Provider-Family Unification ───────────────────────

  it('F05: releaseTicketLock does not evict a concurrent winner lock with identical pid and startedAt', async () => {
    const lockMod = await importTarget('packages/tickets/lib/lock.mjs');
    const dir = track(makeTempDir('adlc-e2e-t2-f05-rel-'));
    const fixedNow = Date.parse('2026-06-01T00:00:00.000Z');

    const lockA = lockMod.acquireTicketLock(dir, { now: () => fixedNow, command: 'holder-a', retries: 0 });
    // Simulate lockA being replaced by a concurrent holder B at the same millisecond and same PID
    rmSync(lockA.path, { recursive: true, force: true });
    const lockB = lockMod.acquireTicketLock(dir, { now: () => fixedNow, command: 'holder-b', retries: 0 });

    // Positive control: holder B currently owns the lock
    assert.equal(lockMod.readTicketLock(dir)?.command, 'holder-b', 'positive control: holder-b must own lock');

    // Bug assertion: stale handle lockA must NOT evict holder B
    const resA = lockMod.releaseTicketLock(lockA);
    assert.equal(resA.released, false, `stale lockA release must fail closed (got ${JSON.stringify(resA)})`);
    assert.equal(existsSync(lockB.path), true, 'holder B lock directory must still exist on disk');
    assert.equal(lockMod.readTicketLock(dir)?.command, 'holder-b', 'holder B owner metadata must remain intact');

    // Cleanup via real owner handle
    assert.equal(lockMod.releaseTicketLock(lockB).released, true, 'real owner lockB must release cleanly');
  });

  it('F05: acquireTicketLock stale reclaim race preserves concurrent winner whose owner.json token changed mid-check', async () => {
    const lockMod = await importTarget('packages/tickets/lib/lock.mjs');
    const dir = track(makeTempDir('adlc-e2e-t2-f05-reclaim-'));
    const host = hostname();
    const staleTime = Date.parse('2026-06-01T00:00:00.000Z');
    const lockDir = join(dir, '.adlc', 'tickets.lock');
    const ownerPath = join(lockDir, 'owner.json');
    mkdirSync(lockDir, { recursive: true });

    const staleToken = '11111111-1111-4111-8111-111111111111';
    const winnerToken = '22222222-2222-4222-8222-222222222222';
    writeFileSync(
      ownerPath,
      JSON.stringify({
        version: 1,
        pid: 999999,
        hostname: host,
        startedAt: new Date(staleTime).toISOString(),
        command: 'crashed-holder',
        transactionId: null,
        token: staleToken,
      }, null, 2),
      'utf8',
    );

    // Positive control: stale owner is readable before reclaim attempt
    assert.equal(lockMod.readTicketLock(dir)?.command, 'crashed-holder', 'positive control: stale owner readable');

    // Bug assertion: winner replaces owner.json with a new UUID token mid-check; acquire must NOT evict winner
    let acquired = false;
    try {
      lockMod.acquireTicketLock(dir, {
        retries: 0,
        delayMs: 0,
        staleMs: 10,
        host,
        now: () => staleTime + 5000,
        isPidAlive: () => {
          writeFileSync(
            ownerPath,
            JSON.stringify({
              version: 1,
              pid: 999999,
              hostname: host,
              startedAt: new Date(staleTime).toISOString(),
              command: 'concurrent-winner',
              transactionId: null,
              token: winnerToken,
            }, null, 2),
            'utf8',
          );
          return false;
        },
      });
      acquired = true;
    } catch {
      acquired = false;
    }

    assert.equal(acquired, false, 'stale-reclaim loser must NOT acquire lock after concurrent winner swapped token');
    assert.equal(existsSync(ownerPath), true, 'concurrent winner owner.json must survive reclaim race');
    assert.equal(
      JSON.parse(readFileSync(ownerPath, 'utf8')).token,
      winnerToken,
      'concurrent winner token must remain untouched on disk',
    );
  });

  it('F05: withDirLock releases cleanly on sync/async completion (positive control) and refuses to run callback or evict winner on stale-lock race', async () => {
    const prim = await importTarget('packages/core/lib/primitives.mjs');
    const dir = track(makeTempDir('adlc-e2e-t2-f05-dirlock-'));

    // Positive controls: uncontended sync return and async rejection both release lock
    const lockA = join(dir, 'a.lock');
    assert.equal(prim.withDirLock(lockA, () => 42), 42, 'positive control: sync withDirLock returns callback value');
    assert.equal(existsSync(lockA), false, 'positive control: sync withDirLock removes lock dir');
    await assert.rejects(
      () => prim.withDirLock(lockA, async () => { throw new Error('boom'); }),
      /boom/,
      'positive control: async withDirLock propagates rejection',
    );
    assert.equal(existsSync(lockA), false, 'positive control: async throw releases lock dir');

    // Bug assertion: stale-lock race during isPidAlive must not run fn or delete concurrent winner
    const lockB = join(dir, 'b.lock');
    const ownerPath = join(lockB, 'owner.json');
    const host = hostname();
    const staleTime = Date.parse('2026-06-01T00:00:00.000Z');
    mkdirSync(lockB, { recursive: true });
    writeFileSync(
      ownerPath,
      JSON.stringify({
        token: 'stale-tok-1111',
        pid: 999999,
        hostname: host,
        createdAt: staleTime,
        heartbeatAt: staleTime,
      }),
      'utf8',
    );

    let bodyRan = false;
    assert.throws(
      () => prim.withDirLock(
        lockB,
        () => { bodyRan = true; },
        {
          retries: 0,
          delayMs: 0,
          staleMs: 10,
          host,
          now: () => staleTime + 5000,
          isPidAlive: () => {
            writeFileSync(
              ownerPath,
              JSON.stringify({
                token: 'winner-tok-9999',
                pid: process.pid,
                hostname: host,
                createdAt: staleTime + 4999,
                heartbeatAt: staleTime + 4999,
              }),
            );
            return false;
          },
        },
      ),
      (err) => err && err.code === 'EEXIST',
      'withDirLock must throw EEXIST when stale reclaim races with concurrent winner',
    );
    assert.equal(bodyRan, false, 'callback must NOT execute when winner owns lock');
    assert.equal(existsSync(ownerPath), true, 'winner owner.json must survive stale-lock race');
    assert.equal(JSON.parse(readFileSync(ownerPath, 'utf8')).token, 'winner-tok-9999');
  });

  it('F05: normalizeProviderFamily handles uppercase/whitespace/scoped slugs, fails closed on antigravity/jetski, and disambiguates via { model }', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const famMod = await importTarget('packages/core/lib/model-family.mjs');

    // Positive controls: existing model-family inference works
    assert.equal(famMod.inferModelProviderFamily('claude-sonnet-4-6'), 'anthropic');
    assert.equal(famMod.inferModelProviderFamily('gemini-2.5-pro'), 'google');
    assert.equal(famMod.inferModelProviderFamily('gpt-5.1'), 'openai');

    // Bug assertions: unified normalizeProviderFamily
    const normalizeProviderFamily = famMod.normalizeProviderFamily ?? core.normalizeProviderFamily;
    assert.equal(typeof normalizeProviderFamily, 'function', 'normalizeProviderFamily must be exported');

    assert.equal(normalizeProviderFamily('  OpenAI/gpt-5  '), 'openai');
    assert.equal(normalizeProviderFamily('anthropic/claude-sonnet-4-6'), 'anthropic');
    assert.equal(normalizeProviderFamily('google/gemini-2.5-pro'), 'google');
    assert.equal(normalizeProviderFamily('OPENAI'), 'openai');
    assert.equal(normalizeProviderFamily('claude-cli'), 'anthropic');
    assert.equal(normalizeProviderFamily('codex-cli'), 'openai');

    // Fail closed on ambiguous / empty providers without model
    for (const ambig of ['agy', 'antigravity', 'jetski', '', null, undefined]) {
      assert.equal(
        normalizeProviderFamily(ambig),
        '',
        `ambiguous/empty provider ${JSON.stringify(ambig)} without model must fail closed to ""`,
      );
    }

    // Disambiguate via { model }
    assert.equal(normalizeProviderFamily('agy', { model: 'claude-sonnet-4-6' }), 'anthropic');
    assert.equal(normalizeProviderFamily('agy', { model: 'gemini-2.5-pro' }), 'google');
    assert.equal(normalizeProviderFamily('antigravity', { model: 'Claude Opus 4.6 (Thinking)' }), 'anthropic');
    assert.equal(normalizeProviderFamily('jetski', { model: 'Gemini 3.5 Flash (Medium)' }), 'google');
    assert.equal(normalizeProviderFamily('agy', { model: 'gpt-5.1' }), 'openai');
  });

  // ── F06: LLM & CLI Provider Default Model Alignment ───────────────────────

  it('F06: llm.mjs and cli-providers.mjs align across cheap/mid/frontier tiers while honoring env & explicit overrides', async () => {
    const llm = await importTarget('packages/core/lib/llm.mjs');
    const cliProv = await importTarget('packages/core/lib/cli-providers.mjs');

    const openaiApi = llm.detectProvider({ OPENAI_API_KEY: 'test-key' }, 'openai');
    const codexCli = llm.detectProvider({ ADLC_CODEX_CLI: '1' }, 'codex-cli');
    const anthropicApi = llm.detectProvider({ ANTHROPIC_API_KEY: 'test-key' }, 'anthropic');
    const claudeCli = llm.detectProvider({ ADLC_CLAUDE_CLI: '1' }, 'claude-cli');

    // Positive controls: openai/codex-cli tiers, anthropic cheap/mid, env & explicit overrides, unknown tier error
    for (const tier of ['cheap', 'mid', 'frontier']) {
      assert.equal(
        llm.resolveModel(openaiApi, { tier }, {}),
        llm.resolveModel(codexCli, { tier }, {}),
        `positive control: openai & codex-cli must match on ${tier}`,
      );
    }
    for (const tier of ['cheap', 'mid']) {
      assert.equal(
        llm.resolveModel(anthropicApi, { tier }, {}),
        llm.resolveModel(claudeCli, { tier }, {}),
        `positive control: anthropic & claude-cli must match on ${tier}`,
      );
    }
    assert.equal(
      llm.resolveModel(anthropicApi, { tier: 'frontier' }, { ADLC_MODEL_FRONTIER: 'custom-env-model' }),
      'custom-env-model',
      'positive control: ADLC_MODEL_FRONTIER env override works',
    );
    assert.equal(
      llm.resolveModel(anthropicApi, { tier: 'frontier', model: 'explicit-model' }, { ADLC_MODEL_FRONTIER: 'custom-env-model' }),
      'explicit-model',
      'positive control: explicit model overrides env',
    );
    assert.throws(
      () => llm.resolveModel(anthropicApi, { tier: 'nonexistent-tier' }, {}),
      /unknown|tier/i,
      'positive control: unknown tier throws',
    );

    // Bug assertion: anthropic frontier must align with claude-cli & CLAUDE_CLI_MODELS.frontier
    const apiFrontier = llm.resolveModel(anthropicApi, { tier: 'frontier' }, {});
    const cliFrontier = llm.resolveModel(claudeCli, { tier: 'frontier' }, {});
    assert.equal(
      apiFrontier,
      cliFrontier,
      `anthropic API frontier (${apiFrontier}) must match claude-cli frontier (${cliFrontier})`,
    );
    assert.equal(
      apiFrontier,
      cliProv.CLAUDE_CLI_MODELS.frontier,
      `anthropic frontier (${apiFrontier}) must match CLAUDE_CLI_MODELS.frontier (${cliProv.CLAUDE_CLI_MODELS.frontier})`,
    );
  });

  // ── F07: Full-File JS/TS Lexical Scanner in mutate.mjs ────────────────────

  it('F07: mutate.mjs mutates ${...} template expressions while emitting 0 mutants in multi-line template text', async () => {
    const { generateMutants } = await importTarget('packages/core/lib/mutate.mjs');
    const src = [
      'export function render(a, b) {',
      '  let t = `first \\` ${a === b}',
      '  second line a === b && true',
      '  third ${b > 0} end`;',
      '  return t;',
      '}',
    ].join('\n');

    const mutants = generateMutants(src, { maxMutants: 100 });
    const line2 = mutants.filter((m) => m.line === 2);
    const line3 = mutants.filter((m) => m.line === 3);
    const line4 = mutants.filter((m) => m.line === 4);

    // Positive controls: real ${...} expressions on lines 2 & 4 still mutate
    assert.ok(
      line2.some((m) => m.operator === 'invert-comparison' && m.mutated.includes('a !== b')),
      `positive control: line 2 \${a === b} must mutate (got ${JSON.stringify(line2)})`,
    );
    assert.ok(
      line4.some((m) => m.operator === 'invert-comparison' && m.mutated.includes('b <= 0')),
      `positive control: line 4 \${b > 0} must mutate (got ${JSON.stringify(line4)})`,
    );

    // Bug assertion: multi-line template text on line 3 must emit 0 mutants
    assert.equal(
      line3.length,
      0,
      `multi-line template text on line 3 must emit 0 mutants (got ${JSON.stringify(line3)})`,
    );
  });

  it('F07: mutate.mjs mutates division expressions while emitting 0 mutants inside regex literals (including [/] char class)', async () => {
    const { generateMutants } = await importTarget('packages/core/lib/mutate.mjs');
    const src = [
      'export function calc(a, b, c, d) {',
      '  let ratio = a / b === c / d;',
      '  let re = /[/]a === b && true/g;',
      '  return ratio ? re : null;',
      '}',
    ].join('\n');

    const mutants = generateMutants(src, { maxMutants: 100 });
    const line2 = mutants.filter((m) => m.line === 2);
    const line3 = mutants.filter((m) => m.line === 3);

    // Positive control: division expression on line 2 is not mistaken for regex, so === mutates
    assert.ok(
      line2.some((m) => m.operator === 'invert-comparison' && m.mutated.includes('a / b !== c / d')),
      `positive control: line 2 division comparison must mutate (got ${JSON.stringify(line2)})`,
    );

    // Bug assertion: regex literal with [/] character class on line 3 must emit 0 mutants
    assert.equal(
      line3.length,
      0,
      `regex literal on line 3 must emit 0 mutants (got ${JSON.stringify(line3)})`,
    );
  });

  it('F07: mutate.mjs array-literal-shrink mutates real [1, 2] array but emits 0 mutants on "[1, 2]" string literal', async () => {
    const { generateMutants } = await importTarget('packages/core/lib/mutate.mjs');
    const src = [
      'export function lists() {',
      "  let s = '[1, 2]';",
      '  let arr = [1, 2];',
      '  return { s, arr };',
      '}',
    ].join('\n');

    const mutants = generateMutants(src, { maxMutants: 100 });
    const line2 = mutants.filter((m) => m.line === 2);
    const line3 = mutants.filter((m) => m.line === 3);

    // Positive control: real array literal on line 3 still shrinks
    assert.ok(
      line3.some((m) => m.operator === 'array-literal-shrink' && m.mutated.includes('[1]')),
      `positive control: real array [1, 2] on line 3 must mutate (got ${JSON.stringify(line3)})`,
    );

    // Bug assertion: string literal '[1, 2]' on line 2 must emit 0 mutants
    assert.equal(
      line2.length,
      0,
      `string literal '[1, 2]' on line 2 must emit 0 mutants (got ${JSON.stringify(line2)})`,
    );
  });

  it('F07: mutate.mjs respects escaped quotes in strings, preserves code after http:// URL strings, and masks real trailing // comments', async () => {
    const { generateMutants } = await importTarget('packages/core/lib/mutate.mjs');
    const src = [
      'export function check(a, b, c) {',
      '  let s = "a \\" x ? 1 : 2";',
      '  let u = "https://example.com/a"; // trailing: a === b && true',
      '  let ok = "http://x" === a && b > 0; // trailing: c < 99 && true',
      '  return { s, u, ok };',
      '}',
    ].join('\n');

    const mutants = generateMutants(src, { maxMutants: 100 });
    const line2 = mutants.filter((m) => m.line === 2);
    const line3 = mutants.filter((m) => m.line === 3);
    const line4 = mutants.filter((m) => m.line === 4);

    // Positive controls: real code after "http://x" on line 4 still mutates
    assert.ok(
      line4.some((m) => m.operator === 'invert-comparison' && m.mutated.includes('"http://x" !== a')),
      `positive control: line 4 comparison after URL string must mutate (got ${JSON.stringify(line4)})`,
    );
    assert.ok(
      line4.some((m) => m.operator === 'logic-swap' && m.mutated.includes('||')),
      `positive control: line 4 logic operator after URL string must mutate (got ${JSON.stringify(line4)})`,
    );

    // Bug assertions
    assert.equal(
      line2.length,
      0,
      `escaped-quote string on line 2 must emit 0 mutants (got ${JSON.stringify(line2)})`,
    );
    assert.equal(
      line3.length,
      0,
      `trailing // comment after URL string on line 3 must emit 0 mutants (got ${JSON.stringify(line3)})`,
    );
    assert.ok(
      line4.every((m) => m.mutated.endsWith('// trailing: c < 99 && true')),
      `every line 4 mutant must preserve trailing // comment untouched (got ${JSON.stringify(line4)})`,
    );
  });

  // ── F08: ADR-0015 Manifest Compaction Boundaries ──────────────────────────

  it('F08: compactManifestSegments defaults to dry-run when options omit write/dryRun and leaves forest files byte-for-byte untouched', async () => {
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const compactMod = await importTargetOptional('packages/tickets/lib/manifest-compact.mjs');

    const dir = track(makeTempDir('adlc-e2e-t2-f08-dryrun-'));
    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [
        { slug: 'main-a', branch: 'main', mode: 'ed25519', entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }] },
        { slug: 'main-b', branch: 'main', mode: 'ed25519', entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }] },
      ],
    });

    // Positive control: fresh 2-segment Ed25519 forest verifies cleanly
    const verBefore = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(verBefore.valid, true, `positive control: forest must verify before compaction (got ${JSON.stringify(verBefore)})`);

    const rootBefore = readFileSync(join(forest.dir, 'manifest.jsonl'), 'utf8');
    const segNamesBefore = readdirSync(forest.segDir).sort();
    const segBytesBefore = Object.fromEntries(
      segNamesBefore.map((name) => [name, readFileSync(join(forest.segDir, name), 'utf8')]),
    );

    // Bug assertion: compactManifestSegments exists and defaults to dry-run when write/dryRun omitted
    const compactManifestSegments = compactMod?.compactManifestSegments;
    assert.equal(typeof compactManifestSegments, 'function', 'packages/tickets/lib/manifest-compact.mjs must export compactManifestSegments');

    const res = await compactManifestSegments(forest.dir, { key: ed.privateKeyEnv });
    assert.ok(res && typeof res === 'object', `compactManifestSegments must return a structured result (got ${JSON.stringify(res)})`);
    assert.equal(readFileSync(join(forest.dir, 'manifest.jsonl'), 'utf8'), rootBefore, 'default dry-run must not alter manifest.jsonl');
    assert.deepEqual(readdirSync(forest.segDir).sort(), segNamesBefore, 'default dry-run must not add or remove segments');
    for (const name of segNamesBefore) {
      assert.equal(
        readFileSync(join(forest.segDir, name), 'utf8'),
        segBytesBefore[name],
        `default dry-run must leave segment ${name} byte-for-byte untouched`,
      );
    }
  });

  it('F08: compactManifestSegments fails closed on a forest containing a tampered segment and never launders forgery', async () => {
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');
    const compactMod = await importTargetOptional('packages/tickets/lib/manifest-compact.mjs');

    const dir = track(makeTempDir('adlc-e2e-t2-f08-tamper-'));
    const ed = generateSyntheticEd25519();
    const forest = createSyntheticForest(dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      rootMode: 'ed25519',
      segments: [
        { slug: 'seg-a', branch: 'main', mode: 'ed25519', entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }] },
        { slug: 'seg-b', branch: 'main', mode: 'ed25519', entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'needs-attention' } }] },
      ],
    });

    // Tamper seg-b without re-signing
    const tamperedSeg = forest.segments[1];
    const tamperedContent = readFileSync(tamperedSeg.path, 'utf8').replace('"needs-attention"', '"approve"');
    writeFileSync(tamperedSeg.path, tamperedContent, 'utf8');

    // Positive control: verifier detects tampering
    const verBefore = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(verBefore.valid, false, `positive control: tampered forest must fail verification (got ${JSON.stringify(verBefore)})`);

    // Bug assertion: compaction must fail closed and never launder tampered segment
    const compactManifestSegments = compactMod?.compactManifestSegments;
    assert.equal(typeof compactManifestSegments, 'function', 'packages/tickets/lib/manifest-compact.mjs must export compactManifestSegments');

    let threw = false;
    let res = null;
    try {
      res = await compactManifestSegments(forest.dir, { key: ed.privateKeyEnv, write: true, dryRun: false });
    } catch {
      threw = true;
    }

    const returnedFailure = res !== null && (
      res.ok === false || res.valid === false || res.applied === false || res.compacted === false || res.written === false
    );
    assert.equal(
      threw || returnedFailure,
      true,
      `compactManifestSegments must throw or return failure on tampered forest (got threw=${threw}, res=${JSON.stringify(res)})`,
    );
    assert.equal(existsSync(tamperedSeg.path), true, 'tampered segment must remain on disk (never silently deleted)');
    const verAfter = prim.verifyManifestForest(forest.dir, { key: null, requireSignatures: true });
    assert.equal(verAfter.valid, false, `compaction must never launder a tampered forest into valid=true (got ${JSON.stringify(verAfter)})`);
  });
});
