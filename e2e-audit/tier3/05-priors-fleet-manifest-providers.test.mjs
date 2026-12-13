// Tier 3 — File 5: Fleet recordGate -> gate-manifest -> model-router Priors/Budgets & 6-Package Provider Parity
// Cross-feature boundary: fleet/lib/live-deps.mjs <-> real gate-manifest CLI <->
// model-router (priors.mjs, assign.mjs) <-> @adlc/core normalizeProviderFamily <->
// prosecute/cross-model + fleet/quartermaster + fleet/prosecutor-config + autopilot/review + review-calibration/judge.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget, importTargetOptional } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey } from '../lib/crypto.mjs';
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

function readManifestJsonl(repoDir) {
  const p = join(repoDir, '.adlc', 'manifest.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

describe('Tier 3 — File 5: Priors, Fleet Manifest Wiring & 6-Package Provider Normalization Parity', () => {
  it('T3-05.1: End-to-end fleet recordGate -> real gate-manifest CLI -> .adlc/manifest.jsonl -> model-router buildPriors -> assignTicket', async () => {
    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const priorsMod = await importTarget('packages/model-router/lib/priors.mjs');
    const assignMod = await importTarget('packages/model-router/lib/assign.mjs');

    // Positive controls (run FIRST):
    const posRepo = createScratchRepo({ prefix: 'adlc-e2e-t3-05-pos-' });
    track(posRepo.dir);
    const directRec = runTargetBin(
      'packages/gate-manifest/bin/gate-manifest.mjs',
      ['record', 'p4', '--ticket', 'T1', '--data', '{"ok":true}'],
      { cwd: posRepo.dir },
    );
    assert.equal(directRec.status, 0, `positive control: direct gate-manifest record exits 0 (stderr=${directRec.stderr})`);
    assert.equal(readManifestJsonl(posRepo.dir).length, 1, 'positive control: direct record writes 1 manifest entry');

    const legacyPriors = priorsMod.buildPriors([
      { seq: 1, ticket: 'L1', type: 'build', model: 'cheap', category: 'bugfix', firstPass: true },
      { seq: 2, ticket: 'L2', type: 'build', model: 'cheap', category: 'bugfix', firstPass: true },
      { seq: 3, ticket: 'L3', type: 'build', model: 'cheap', category: 'bugfix', firstPass: true },
    ]);
    const critBugfix = {
      id: 'T4',
      category: 'bugfix',
      rails: ['test/a.test.mjs', 'test/b.test.mjs'],
      scope: ['src/a.mjs', 'src/b.mjs'],
    };
    const legacyAssigned = assignMod.assignTicket(critBugfix, 0, legacyPriors);
    assert.equal(legacyAssigned.tier, 'cheap', 'positive control: legacy priors route critical-path bugfix to cheap');
    assert.equal(legacyAssigned.mode, 'direct', 'positive control: float===0 uses direct mode');

    // End-to-end cross-package pipeline (fleet recordGate -> real gate-manifest CLI -> buildPriors -> assignTicket):
    const repo = createScratchRepo({ prefix: 'adlc-e2e-t3-05-pipe-' });
    track(repo.dir);
    for (const [idx, id] of ['T1', 'T2', 'T3', 'T4'].entries()) {
      writeActiveTicket(repo.dir, {
        id,
        category: 'bugfix',
        rails: ['test/a.test.mjs', 'test/b.test.mjs'],
        scope: ['src/a.mjs', 'src/b.mjs'],
        setCurrentTicket: idx === 0,
      });
    }

    const invocations = [];
    const adlcAdapter = (argv, opts = {}) => {
      assert.equal(argv[0], 'gate-manifest', `expected gate-manifest subcommand, got ${JSON.stringify(argv)}`);
      const res = runTargetBin('packages/gate-manifest/bin/gate-manifest.mjs', argv.slice(1), {
        cwd: opts.cwd ?? repo.dir,
      });
      invocations.push({ argv, status: res.status, stderr: res.stderr.trim() });
      return res;
    };

    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { adapter: 'claude-code' },
      io: { git: () => () => '', adlc: adlcAdapter },
    });

    const failures = [];
    for (const id of ['T1', 'T2', 'T3']) {
      try {
        await deps.recordGate({
          ticket: { id, category: 'bugfix' },
          phase: 'p4',
          ok: true,
          data: { tier: 'cheap', category: 'bugfix', firstPass: true },
        });
      } catch (err) {
        failures.push(`recordGate(${id}) threw: ${err.message}`);
      }
    }

    if (invocations.length !== 3 || invocations.some((inv) => inv.status !== 0)) {
      failures.push(`fleet recordGate failed against real gate-manifest CLI: ${JSON.stringify(invocations)}`);
    }

    const recorded = readManifestJsonl(repo.dir);
    if (recorded.length !== 3) {
      failures.push(`expected 3 recorded entries in .adlc/manifest.jsonl, got ${recorded.length}`);
    }

    // Feed real recorded entries (or real-shape fallback if recordGate failed, so priors.mjs is never masked!)
    const entriesForPriors = recorded.length === 3
      ? recorded
      : ['T1', 'T2', 'T3'].map((id, i) => ({
        seq: i + 1,
        gate: 'p4',
        ticket: id,
        data: { ok: true, tier: 'cheap', category: 'bugfix', firstPass: true },
      }));

    const priors = priorsMod.buildPriors(entriesForPriors);
    const nBugfixCheap = priors.byCategory?.bugfix?.cheap?.n ?? priors.global?.cheap?.n ?? 0;
    if (nBugfixCheap < 3) {
      failures.push(`model-router buildPriors did not ingest real gate-manifest p4 entries (got priors=${JSON.stringify(priors)})`);
    }
    const assigned = assignMod.assignTicket(critBugfix, 0, priors);
    if (assigned.tier !== 'cheap' || assigned.mode !== 'direct') {
      failures.push(`assignTicket did not pick cheap/direct from real manifest priors (got ${JSON.stringify(assigned)})`);
    }

    assert.deepEqual(failures, [], `T3-05.1 fleet->manifest->model-router failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-05.2: Real gate-manifest p4-build usage/model entries -> model-router buildPriors -> assignTicket budget ordering (ladder <= frontier direct)', async () => {
    const priorsMod = await importTarget('packages/model-router/lib/priors.mjs');
    const assignMod = await importTarget('packages/model-router/lib/assign.mjs');

    const repo = createScratchRepo({ prefix: 'adlc-e2e-t3-05-budget-' });
    track(repo.dir);

    for (const id of ['T1', 'T2', 'T3']) {
      const payload = JSON.stringify({
        usage: {
          tier: 'cheap',
          model: 'claude-haiku-4-5',
          inputTokens: 100,
          outputTokens: 50,
          cachedTokens: 0,
        },
        category: 'refactor',
        firstPass: true,
      });
      const rec = runTargetBin(
        'packages/gate-manifest/bin/gate-manifest.mjs',
        ['record', 'p4-build', '--ticket', id, '--data', payload],
        { cwd: repo.dir },
      );
      assert.equal(rec.status, 0, `positive control: gate-manifest record p4-build for ${id} exits 0 (stderr=${rec.stderr})`);
    }

    const entries = readManifestJsonl(repo.dir);
    assert.equal(entries.length, 3, 'positive control: 3 p4-build entries written');

    const priors = priorsMod.buildPriors(entries);

    // Positive control: frontier-category ticket always gets frontier/direct with positive budget
    const frontierTicket = {
      id: 'T-ARCH',
      category: 'architecture',
      rails: ['a.test.mjs', 'b.test.mjs'],
      scope: ['a.mjs', 'b.mjs'],
    };
    const frontierAssigned = assignMod.assignTicket(frontierTicket, 0, priors);
    assert.equal(frontierAssigned.tier, 'frontier', 'positive control: architecture ticket gets frontier');
    assert.equal(frontierAssigned.mode, 'direct', 'positive control: architecture ticket uses direct mode');
    assert.ok(frontierAssigned.budget > 0, 'positive control: frontier budget is positive');

    // Cross-module assertions (non-masking):
    const failures = [];

    const critRefactor = {
      id: 'T-REF',
      category: 'refactor',
      rails: ['a.test.mjs', 'b.test.mjs'],
      scope: ['a.mjs', 'b.mjs'],
    };
    const refAssigned = assignMod.assignTicket(critRefactor, 0, priors);
    if (refAssigned.tier !== 'cheap') {
      failures.push(`buildPriors/assignTicket did not infer cheap tier from p4-build data.usage (priors=${JSON.stringify(priors)}, assigned=${JSON.stringify(refAssigned)})`);
    }

    const ladderTicket = {
      id: 'T-LAD',
      category: 'feature',
      rails: ['a.test.mjs', 'b.test.mjs'],
      scope: ['a.mjs', 'b.mjs'],
    };
    const ladderAssigned = assignMod.assignTicket(ladderTicket, 2, priors);
    if (ladderAssigned.mode !== 'ladder' || ladderAssigned.tier !== 'cheap') {
      failures.push(`expected ladder/cheap for slack ticket with density 1.0 (got ${JSON.stringify(ladderAssigned)})`);
    }
    if (!(ladderAssigned.budget <= frontierAssigned.budget)) {
      failures.push(
        `ladder budget (${ladderAssigned.budget}) exceeds frontier direct budget (${frontierAssigned.budget})`,
      );
    }

    assert.deepEqual(failures, [], `T3-05.2 p4-build priors & budget failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-05.3: 6-Package Provider-Family Normalization Parity (core, cross-model, quartermaster, prosecutor-config, autopilot/review, review-calibration/judge)', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const mfMod = await importTargetOptional('packages/core/lib/model-family.mjs');
    const crossModel = await importTarget('packages/prosecute/lib/cross-model.mjs');
    const quartermaster = await importTarget('packages/fleet/lib/quartermaster/registry.mjs');
    const prosecutorConfig = await importTarget('packages/fleet/lib/prosecutor-config.mjs');
    const autopilotReview = await importTarget('packages/autopilot/lib/review.mjs');
    const judge = await importTarget('packages/review-calibration/lib/judge.mjs');

    // Positive controls (run FIRST): canonical family tokens match identically across existing packages
    for (const fam of ['anthropic', 'openai', 'google']) {
      assert.equal(crossModel.normalizeProvider(fam), fam, `positive control: cross-model normalizes ${fam}`);
      assert.equal(autopilotReview.normalizeProvider(fam), fam, `positive control: autopilot/review normalizes ${fam}`);
      assert.equal(prosecutorConfig.inferProviderFamily(fam), fam, `positive control: prosecutor-config normalizes ${fam}`);
    }
    assert.equal(
      quartermaster.familyCapacity([
        { provider: 'anthropic', transport: 'api:anthropic' },
        { provider: 'openai', transport: 'api:openai' },
      ]),
      2,
      'positive control: anthropic + openai = 2 distinct families',
    );
    assert.equal(
      judge.checkProviderIndependence('claude', 'anthropic').same,
      true,
      'positive control: claude and anthropic are same family',
    );

    const failures = [];
    const normCore = core.normalizeProviderFamily ?? mfMod?.normalizeProviderFamily;
    if (typeof normCore !== 'function') {
      failures.push('@adlc/core does not export normalizeProviderFamily');
    } else {
      for (const fam of ['anthropic', 'openai', 'google']) {
        if (normCore(fam) !== fam) {
          failures.push(`core.normalizeProviderFamily("${fam}") returned "${normCore(fam)}"`);
        }
      }
      if (normCore('anthropic/claude-opus-4-6') !== 'anthropic') {
        failures.push(`core.normalizeProviderFamily("anthropic/claude-opus-4-6") returned "${normCore('anthropic/claude-opus-4-6')}"`);
      }
      if (normCore('codex') !== 'openai' || normCore('openai') !== 'openai') {
        failures.push(`core.normalizeProviderFamily("codex"|"openai") failed (${normCore('codex')}, ${normCore('openai')})`);
      }
    }

    // 1. Slash-prefixed slug "anthropic/claude-opus-4-6" across all 5 downstream packages
    if (crossModel.normalizeProvider('anthropic/claude-opus-4-6') !== 'anthropic') {
      failures.push(`cross-model.normalizeProvider("anthropic/claude-opus-4-6") returned "${crossModel.normalizeProvider('anthropic/claude-opus-4-6')}"`);
    }
    if (autopilotReview.normalizeProvider('anthropic/claude-opus-4-6') !== 'anthropic') {
      failures.push(`autopilot/review.normalizeProvider("anthropic/claude-opus-4-6") returned "${autopilotReview.normalizeProvider('anthropic/claude-opus-4-6')}"`);
    }
    if (prosecutorConfig.inferProviderFamily('anthropic/claude-opus-4-6') !== 'anthropic') {
      failures.push(`prosecutor-config.inferProviderFamily("anthropic/claude-opus-4-6") returned "${prosecutorConfig.inferProviderFamily('anthropic/claude-opus-4-6')}"`);
    }
    if (judge.checkProviderIndependence('anthropic/claude-opus-4-6', 'claude').same !== true) {
      failures.push('review-calibration/judge did not recognize "anthropic/claude-opus-4-6" and "claude" as same family');
    }
    const qmAnthropicCap = quartermaster.familyCapacity([
      { provider: 'anthropic/claude-opus-4-6', transport: 'api:anthropic' },
      { provider: 'claude', transport: 'subscription:claude' },
    ]);
    if (qmAnthropicCap !== 1) {
      failures.push(`quartermaster.familyCapacity counted anthropic/claude-opus-4-6 + claude as ${qmAnthropicCap} families instead of 1`);
    }

    // 2. Alias pair "codex" + "openai" across all 5 downstream packages
    if (crossModel.normalizeProvider('codex') !== 'openai') {
      failures.push(`cross-model.normalizeProvider("codex") returned "${crossModel.normalizeProvider('codex')}"`);
    }
    if (autopilotReview.normalizeProvider('codex') !== 'openai') {
      failures.push(`autopilot/review.normalizeProvider("codex") returned "${autopilotReview.normalizeProvider('codex')}"`);
    }
    if (prosecutorConfig.inferProviderFamily('codex') !== 'openai') {
      failures.push(`prosecutor-config.inferProviderFamily("codex") returned "${prosecutorConfig.inferProviderFamily('codex')}"`);
    }
    if (judge.checkProviderIndependence('codex', 'openai').same !== true) {
      failures.push('review-calibration/judge did not recognize "codex" and "openai" as same family');
    }
    const qmOpenaiCap = quartermaster.familyCapacity([
      { provider: 'codex', transport: 'subscription:codex' },
      { provider: 'openai', transport: 'api:openai' },
    ]);
    if (qmOpenaiCap !== 1) {
      failures.push(`quartermaster.familyCapacity counted codex + openai as ${qmOpenaiCap} families instead of 1`);
    }

    assert.deepEqual(failures, [], `T3-05.3 6-package provider parity failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-05.4: Multi-Family Router Ambiguity Fail-Closed Parity (agy / antigravity / jetski) across all 5 provider-consuming packages', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const mfMod = await importTargetOptional('packages/core/lib/model-family.mjs');
    const crossModel = await importTarget('packages/prosecute/lib/cross-model.mjs');
    const prosecutorConfig = await importTarget('packages/fleet/lib/prosecutor-config.mjs');
    const autopilotReview = await importTarget('packages/autopilot/lib/review.mjs');
    const judge = await importTarget('packages/review-calibration/lib/judge.mjs');

    // Positive controls (run FIRST — explicit model disambiguation works in cross-model):
    assert.equal(crossModel.normalizeProvider('agy:Claude Opus 4.6'), 'anthropic', 'positive control: agy:Claude Opus 4.6 -> anthropic');
    assert.equal(crossModel.normalizeProvider('agy:Gemini 2.5 Pro'), 'google', 'positive control: agy:Gemini 2.5 Pro -> google');

    const failures = [];
    const normCore = core.normalizeProviderFamily ?? mfMod?.normalizeProviderFamily;
    if (typeof normCore !== 'function') {
      failures.push('@adlc/core does not export normalizeProviderFamily');
    } else {
      if (normCore('agy', { model: 'Claude Sonnet 4.6 (Thinking)' }) !== 'anthropic') {
        failures.push(`core.normalizeProviderFamily("agy", { model: "Claude Sonnet 4.6 (Thinking)" }) != "anthropic"`);
      }
      if (normCore('agy', { model: 'Gemini 2.5 Pro' }) !== 'google') {
        failures.push(`core.normalizeProviderFamily("agy", { model: "Gemini 2.5 Pro" }) != "google"`);
      }
    }

    for (const ambig of ['agy', 'antigravity', 'jetski']) {
      if (typeof normCore === 'function' && normCore(ambig) !== '') {
        failures.push(`core.normalizeProviderFamily("${ambig}") returned "${normCore(ambig)}" instead of ""`);
      }
      if (crossModel.normalizeProvider(ambig) !== '') {
        failures.push(`cross-model.normalizeProvider("${ambig}") returned "${crossModel.normalizeProvider(ambig)}" instead of ""`);
      }
      const pc = prosecutorConfig.inferProviderFamily(ambig);
      if (pc) {
        failures.push(`prosecutor-config.inferProviderFamily("${ambig}") returned "${pc}" instead of null/""`);
      }
      const ar = autopilotReview.normalizeProvider(ambig);
      if (ar !== '') {
        failures.push(`autopilot/review.normalizeProvider("${ambig}") returned "${ar}" instead of ""`);
      }
    }

    for (const ambig of ['agy', 'antigravity', 'jetski']) {
      for (const concrete of ['anthropic', 'openai', 'google']) {
        const res = judge.checkProviderIndependence(ambig, concrete);
        if (res.same !== true || res.ambiguous !== true) {
          failures.push(
            `review-calibration/judge did not fail closed with ambiguous:true for bare "${ambig}" vs "${concrete}" (got ${JSON.stringify(res)})`,
          );
        }
      }
    }
    const agyClaudeVsGoogle = judge.checkProviderIndependence('agy:Claude Opus 4.6', 'google');
    const agyClaudeVsAnthropic = judge.checkProviderIndependence('agy:Claude Opus 4.6', 'anthropic');
    if (agyClaudeVsGoogle.same !== false || agyClaudeVsAnthropic.same !== true || agyClaudeVsAnthropic.ambiguous === true) {
      failures.push(
        `review-calibration/judge failed disambiguated agy:Claude Opus 4.6 independence check (vs google=${JSON.stringify(agyClaudeVsGoogle)}, vs anthropic=${JSON.stringify(agyClaudeVsAnthropic)})`,
      );
    }

    const tmpDir = track(makeTempDir('adlc-e2e-t3-05-cm-'));
    const hmacKey = generateSyntheticHmacKey();
    let bareAgyRejected = false;
    try {
      crossModel.recordCrossModelReview({
        ticket: 'T1',
        revision: 'a'.repeat(40),
        provider: 'agy',
        authorProvider: 'openai',
        verdict: 'approve',
        dir: tmpDir,
        key: hmacKey,
      });
    } catch {
      bareAgyRejected = true;
    }
    if (!bareAgyRejected) {
      failures.push('recordCrossModelReview did not reject ambiguous bare provider "agy"');
    }

    assert.deepEqual(failures, [], `T3-05.4 ambiguous router fail-closed failures:\n- ${failures.join('\n- ')}`);
  });
});
