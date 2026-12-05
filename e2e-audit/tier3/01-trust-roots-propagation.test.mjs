// Tier 3 — File 1: Canonical Trust-Roots Propagation Across Enforcement Authorities
// Cross-feature boundary: packages/core/trust-roots.json & TRUST_ROOTS <-> rails-guard
// DEFAULT_IMMUTABLE_TRUST_ROOTS & scripts/rails-guard-ci.mjs <-> prosecute/lib/tier.mjs <->
// autopilot loadDenylist <-> CODEOWNERS <-> @adlc/hook-engine & Claude Code/Codex/Copilot hooks.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  getTargetRoot,
  importTarget,
  importTargetOptional,
  readTargetFile,
  readTargetJson,
  targetExists,
  targetPath,
} from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
import { runTargetBin, scrubEnv } from '../lib/proc.mjs';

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

function runTargetHookAsync(relPath, payload, { args = [], cwd = getTargetRoot(), env = {}, timeout = 15_000 } = {}) {
  const stdin = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [targetPath(relPath), ...args], {
      cwd,
      env: scrubEnv(process.env, env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let json = null;
      const trimmed = stdout.trim();
      if (trimmed.length > 0) {
        try { json = JSON.parse(trimmed); } catch { json = null; }
      }
      resolve({ status, signal, stdout, stderr, error, json });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(null, 'SIGKILL', new Error(`Timed out after ${timeout}ms`));
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal, null));
    child.stdin.end(stdin);
  });
}

function makeGitLocalRunner() {
  return (cwd, args) => {
    const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    return {
      status: res.status ?? 1,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      truncated: false,
    };
  };
}

function concretizePattern(pattern) {
  const norm = String(pattern).replace(/^\/+/, '');
  if (norm.endsWith('/**')) return `${norm.slice(0, -3)}/sample.mjs`;
  if (norm.endsWith('/')) return `${norm}sample.mjs`;
  if (norm.endsWith('/*')) return `${norm.slice(0, -2)}/sample.mjs`;
  return norm.replace(/\*/g, 'sample');
}

function isCodeowned(rows, codeownersMatch, filePath) {
  let winner = null;
  for (const row of rows) {
    if (codeownersMatch(row.pattern, filePath)) {
      winner = row;
    }
  }
  return Boolean(winner && !winner.negated && winner.owners.length > 0);
}

describe('Tier 3 — File 1: Canonical Trust-Roots Propagation', () => {
  it('T3-01.1: Core TRUST_ROOTS propagates into rails-guard DEFAULT_IMMUTABLE_TRUST_ROOTS and live scripts/rails-guard-ci.mjs enforcement', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const rgTr = await importTarget('packages/rails-guard/lib/ci/trust-roots.mjs');

    // Positive controls (run FIRST — pass on unmodified origin/main):
    assert.deepEqual(
      rgTr.resolveImmutableTrustRoots({ bootstrapped: false }),
      [],
      'positive control: unbootstrapped repo has empty immutable trust roots',
    );
    const baselineBoot = rgTr.resolveImmutableTrustRoots({ bootstrapped: true });
    for (const p of ['.adlc/admin.pub', '.adlc/config.json', 'CODEOWNERS', 'scripts/rails-guard-ci.mjs']) {
      assert.ok(
        baselineBoot.includes(p),
        `positive control: bootstrapped immutable roots must include ${p}`,
      );
    }

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-01-rgci-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, {
      id: 'T1',
      rails: ['test/frozen.test.mjs'],
      config: { securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });
    repo.commit('base');

    // Positive control: clean feature branch modifying only src/ok.mjs exits 0 under rails-guard-ci.mjs
    repo.git(['checkout', '-b', 'feat/clean']);
    repo.writeFile('src/ok.mjs', 'export const ok = 2;\n');
    repo.commit('clean edit');
    const cleanRes = runTargetBin('scripts/rails-guard-ci.mjs', ['main'], { cwd: repo.dir });
    assert.equal(
      cleanRes.status,
      0,
      `positive control: clean branch must exit 0 under rails-guard-ci.mjs (status=${cleanRes.status}, stderr=${cleanRes.stderr})`,
    );

    // Cross-boundary assertions (collected non-maskingly):
    const failures = [];

    const hasJson = targetExists('packages/core/trust-roots.json');
    if (!hasJson) {
      failures.push('packages/core/trust-roots.json is missing');
    }

    const trMod = await importTargetOptional('packages/core/lib/trust-roots.mjs');
    const coreTr = core.TRUST_ROOTS ?? trMod?.TRUST_ROOTS ?? null;
    const jsonTr = hasJson ? readTargetJson('packages/core/trust-roots.json') : null;
    const expectedCategories = [
      'immutableDefaults',
      'repoTrustRoots',
      'inSessionTrustRoots',
      'crossModelFiles',
      'crossModelPrefixes',
      'ciControlPrefixes',
      'policyPrefixes',
      'producerPrefixes',
    ];
    if (!coreTr || typeof coreTr !== 'object') {
      failures.push('@adlc/core does not export TRUST_ROOTS');
    } else {
      for (const cat of expectedCategories) {
        if (!Array.isArray(coreTr[cat]) || coreTr[cat].length === 0) {
          failures.push(`TRUST_ROOTS.${cat} must be a non-empty array`);
        }
        if (jsonTr && JSON.stringify(coreTr[cat]) !== JSON.stringify(jsonTr[cat])) {
          failures.push(`TRUST_ROOTS.${cat} disagrees with packages/core/trust-roots.json`);
        }
      }
    }

    const defaults = rgTr.DEFAULT_IMMUTABLE_TRUST_ROOTS;
    const isCovered = (targetFile) =>
      defaults.some((pat) => pat === targetFile || core.globMatch(pat, targetFile));

    const mustCover = [
      '.gitattributes',
      'packages/rails-guard/lib/rails.mjs',
      'packages/rails-guard/lib/check.mjs',
      'packages/rails-guard/lib/suppressions.mjs',
      'packages/rails-guard/lib/version-only.mjs',
      'packages/rails-guard/lib/output.mjs',
      ...(coreTr?.immutableDefaults ? coreTr.immutableDefaults.map(concretizePattern) : []),
    ];
    for (const p of mustCover) {
      if (!isCovered(p)) {
        failures.push(`DEFAULT_IMMUTABLE_TRUST_ROOTS does not cover "${p}"`);
      }
    }

    // Live enforcement: modifying .gitattributes on a feature branch must exit 2
    repo.git(['checkout', 'main']);
    repo.git(['checkout', '-b', 'feat/gitattributes-attack']);
    repo.writeFile('.gitattributes', '* -diff\n');
    repo.commit('add .gitattributes -diff');
    const attackRes = runTargetBin('scripts/rails-guard-ci.mjs', ['main'], { cwd: repo.dir });
    if (attackRes.status !== 2) {
      failures.push(
        `scripts/rails-guard-ci.mjs must exit 2 when .gitattributes is modified (got status=${attackRes.status}, stdout=${attackRes.stdout.trim()}, stderr=${attackRes.stderr.trim()})`,
      );
    }

    assert.deepEqual(failures, [], `T3-01.1 trust-root propagation failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-01.2: Core TRUST_ROOTS propagates completely into prosecute/lib/tier.mjs classifyTrustRootTier', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const tierMod = await importTarget('packages/prosecute/lib/tier.mjs');

    // Positive controls (run FIRST):
    assert.equal(
      tierMod.classifyTrustRootTier({ changedFiles: ['src/unrelated.mjs'] }).isTrustRootTier,
      false,
      'positive control: unrelated source file must not be trust-root tier',
    );
    assert.equal(
      tierMod.classifyTrustRootTier({ changedFiles: ['scripts/rails-guard-ci.mjs'] }).isTrustRootTier,
      true,
      'positive control: scripts/rails-guard-ci.mjs must be trust-root tier',
    );

    const failures = [];
    const trMod = await importTargetOptional('packages/core/lib/trust-roots.mjs');
    const trustRoots = core.TRUST_ROOTS
      ?? trMod?.TRUST_ROOTS
      ?? (targetExists('packages/core/trust-roots.json') ? readTargetJson('packages/core/trust-roots.json') : null);

    if (!trustRoots) {
      failures.push('canonical TRUST_ROOTS missing from @adlc/core and packages/core/trust-roots.json');
    } else {
      for (const exactFile of trustRoots.crossModelFiles ?? []) {
        const res = tierMod.classifyTrustRootTier({ changedFiles: [exactFile] });
        if (!res.isTrustRootTier) {
          failures.push(`classifyTrustRootTier missed TRUST_ROOTS.crossModelFiles entry "${exactFile}"`);
        }
      }
      for (const cat of ['crossModelPrefixes', 'ciControlPrefixes', 'policyPrefixes', 'producerPrefixes']) {
        for (const prefix of trustRoots[cat] ?? []) {
          const sample = prefix.endsWith('/') ? `${prefix}sample.mjs` : concretizePattern(prefix);
          const res = tierMod.classifyTrustRootTier({ changedFiles: [sample] });
          if (!res.isTrustRootTier) {
            failures.push(`classifyTrustRootTier missed TRUST_ROOTS.${cat} prefix "${prefix}" (tested "${sample}")`);
          }
        }
      }
    }

    const auditGapPaths = [
      '.gitattributes',
      '.adlc/admin.pub',
      '.adlc/config.json',
      'docs/review-lenses/sample.md',
      'skills/sample/SKILL.md',
      'plugins/adlc-opencode/index.mjs',
      'plugins/adlc-pi/index.ts',
      'plugins/adlc-cursor/lib/helper.mjs',
      'plugins/adlc-herdr/lib/helper.mjs',
      'plugins/adlc-claude-code/lib/helper.mjs',
      'plugins/adlc-codex/lib/helper.mjs',
      'plugins/adlc-copilot/lib/helper.mjs',
    ];
    for (const p of auditGapPaths) {
      const res = tierMod.classifyTrustRootTier({ changedFiles: [p] });
      if (!res.isTrustRootTier) {
        failures.push(`classifyTrustRootTier returned isTrustRootTier:false for audit-gap path "${p}"`);
      }
    }

    assert.deepEqual(failures, [], `T3-01.2 prosecute tier propagation failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-01.3: Autopilot loadDenylist reads canonical packages/core/trust-roots.json at BASE_OID AND preserves legacy BASE_OID fallback', async () => {
    const selectionMod = await importTarget('packages/autopilot/lib/selection.mjs');
    const gitLocal = makeGitLocalRunner();

    // Positive control: legacy pre-migration BASE_OID (no packages/core/trust-roots.json)
    const legacyRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-01-deny-legacy-',
      initialFiles: {
        'packages/rails-guard/lib/ci/trust-roots.mjs':
          "export const DEFAULT_IMMUTABLE_TRUST_ROOTS = Object.freeze(['.adlc/admin.pub', 'CODEOWNERS']);\n",
        'scripts/rails-guard-ci.mjs':
          "const REPO_TRUST_ROOTS = ['.github/workflows/ci.yml'];\n",
      },
    });
    track(legacyRepo.dir);

    const legacyDeny = await selectionMod.loadDenylist({
      ctx: {
        repoRoot: legacyRepo.dir,
        baseOid: legacyRepo.headSha(),
        config: {},
        git: { local: gitLocal },
      },
    });
    assert.equal(legacyDeny.matches('.adlc/admin.pub'), true, 'positive control: legacy BASE_OID matches .adlc/admin.pub');
    assert.equal(legacyDeny.matches('.github/workflows/ci.yml'), true, 'positive control: legacy BASE_OID matches ci.yml');
    assert.equal(legacyDeny.matches('src/feature.mjs'), false, 'positive control: legacy BASE_OID allows src/feature.mjs');

    // Cross-boundary assertions: canonical packages/core/trust-roots.json at BASE_OID
    const failures = [];
    const hasCanonical = targetExists('packages/core/trust-roots.json');
    if (!hasCanonical) {
      failures.push('TARGET is missing canonical packages/core/trust-roots.json');
    }

    const syntheticCanonicalJson = hasCanonical
      ? readTargetFile('packages/core/trust-roots.json')
      : JSON.stringify({
        immutableDefaults: ['.gitattributes', '.adlc/admin.pub', 'packages/rails-guard/lib/**'],
        repoTrustRoots: ['.github/workflows/cross-model-gate.yml', 'packages/core/trust-roots.json'],
      }, null, 2);

    const modernRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-01-deny-modern-',
      initialFiles: {
        'packages/core/trust-roots.json': syntheticCanonicalJson,
        'packages/rails-guard/lib/ci/trust-roots.mjs': hasCanonical
          ? readTargetFile('packages/rails-guard/lib/ci/trust-roots.mjs')
          : ['import { TRUST_ROOTS }', "'@adlc/core';"].join(' from ') + '\nexport const DEFAULT_IMMUTABLE_TRUST_ROOTS = TRUST_ROOTS.immutableDefaults;\n',
        'scripts/rails-guard-ci.mjs': hasCanonical
          ? readTargetFile('scripts/rails-guard-ci.mjs')
          : ['import { TRUST_ROOTS }', "'@adlc/core';"].join(' from ') + '\nconst REPO_TRUST_ROOTS = TRUST_ROOTS.repoTrustRoots;\n',
      },
    });
    track(modernRepo.dir);

    try {
      const modernDeny = await selectionMod.loadDenylist({
        ctx: {
          repoRoot: modernRepo.dir,
          baseOid: modernRepo.headSha(),
          config: {},
          git: { local: gitLocal },
        },
      });
      const parsedTr = JSON.parse(syntheticCanonicalJson);
      const expectedDenied = [
        '.gitattributes',
        '.github/workflows/cross-model-gate.yml',
        'packages/rails-guard/lib/rails.mjs',
        'packages/core/trust-roots.json',
        ...(parsedTr.immutableDefaults ?? []).map(concretizePattern),
        ...(parsedTr.repoTrustRoots ?? []).map(concretizePattern),
      ];
      for (const p of new Set(expectedDenied)) {
        if (!modernDeny.matches(p)) {
          failures.push(`loadDenylist(canonical BASE_OID) failed to match "${p}"`);
        }
      }
      if (modernDeny.matches('src/feature.mjs')) {
        failures.push('loadDenylist(canonical BASE_OID) falsely matched unrelated src/feature.mjs');
      }
    } catch (err) {
      failures.push(`loadDenylist(canonical BASE_OID) threw: ${err.message}`);
    }

    assert.deepEqual(failures, [], `T3-01.3 autopilot denylist propagation failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-01.4: CODEOWNERS covers every canonical trust root under GitHub last-match-wins semantics', async () => {
    const codeownersMod = await importTarget('packages/rails-guard/lib/ci/codeowners.mjs');
    const authMod = await importTarget('packages/rails-guard/lib/trust-root-authorization.mjs');
    const rows = codeownersMod.parseCodeowners(readTargetFile('CODEOWNERS'));

    // Positive controls (run FIRST):
    assert.equal(
      isCodeowned(rows, authMod.codeownersMatch, 'scripts/rails-guard-ci.mjs'),
      true,
      'positive control: CODEOWNERS must cover scripts/rails-guard-ci.mjs',
    );
    assert.equal(
      isCodeowned(rows, authMod.codeownersMatch, '.adlc/admin.pub'),
      true,
      'positive control: CODEOWNERS must cover .adlc/admin.pub',
    );
    assert.equal(
      isCodeowned(rows, authMod.codeownersMatch, 'README.md'),
      false,
      'positive control: README.md should not be catch-all owned',
    );

    const failures = [];
    const hasJson = targetExists('packages/core/trust-roots.json');
    if (!hasJson) {
      failures.push('packages/core/trust-roots.json is missing');
    }

    const mustOwn = new Set([
      '.gitattributes',
      '.github/workflows/cross-model-gate.yml',
      '.github/workflows/ci.yml',
      '.adlc/config.json',
      '.adlc/admin.pub',
      '.adlc/tickets/.store.json',
      'CODEOWNERS',
      'docs/ci/rails-guard.yml',
      'scripts/rails-guard-ci.mjs',
      'packages/core/trust-roots.json',
      'packages/rails-guard/lib/rails.mjs',
      'packages/rails-guard/lib/ci/manifest.mjs',
    ]);

    if (hasJson) {
      const tr = readTargetJson('packages/core/trust-roots.json');
      for (const pat of [...(tr.immutableDefaults ?? []), ...(tr.repoTrustRoots ?? [])]) {
        const concrete = concretizePattern(pat);
        // Skip downstream-only deployed template filename if not tracked in ADLC itself
        if (concrete === '.github/workflows/adlc-rails-guard.yml' && !targetExists(concrete)) {
          continue;
        }
        mustOwn.add(concrete);
      }
    }

    for (const p of mustOwn) {
      if (!isCodeowned(rows, authMod.codeownersMatch, p)) {
        failures.push(`CODEOWNERS does not cover canonical trust root "${p}"`);
      }
    }

    assert.deepEqual(failures, [], `T3-01.4 CODEOWNERS coverage failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-01.5: Core TICKET_TRUST_ROOT_RAILS propagates through @adlc/hook-engine into Claude Code, Codex, and Copilot PreTool hooks', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-01-hooks-tr-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.adlc/admin.pub': 'placeholder\n',
        '.adlc/manifest.jsonl': '{}\n',
        '.adlc/manifest.d/main-01ABC.jsonl': '{}\n',
        '.gitattributes': '* text=auto\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const okPath = `${repo.dir}/src/ok.mjs`;

    // Positive controls: editing src/ok.mjs is allowed across all 4 layers
    const heOk = evalPre({
      toolName: 'Edit',
      toolInput: { file_path: okPath },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    assert.equal(heOk.decision, 'allow', `positive control: hook-engine allows src/ok.mjs (got ${JSON.stringify(heOk)})`);

    const [ccOk, codexOk, copilotOk] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
        { tool_name: 'Edit', tool_input: { file_path: okPath }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
        { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Edit', tool_input: { file_path: okPath }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
        { toolName: 'edit', toolArgs: JSON.stringify({ path: okPath }), cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
    ]);
    assert.equal(ccOk.status, 0, `positive control: Claude Code allows src/ok.mjs (stderr=${ccOk.stderr})`);
    assert.equal(codexOk.status, 0, `positive control: Codex allows src/ok.mjs (stderr=${codexOk.stderr})`);
    assert.equal(copilotOk.stdout.trim(), '', `positive control: Copilot allows src/ok.mjs (stdout=${copilotOk.stdout})`);

    // Cross-boundary assertions (non-masking):
    const failures = [];
    const inSessionRails = [
      ...(core.TICKET_TRUST_ROOT_RAILS ?? []),
      ...(core.TRUST_ROOTS?.inSessionTrustRoots ?? []),
    ];
    for (const required of ['.adlc/manifest.jsonl', '.adlc/manifest.d/**', '.adlc/admin.pub']) {
      if (!inSessionRails.includes(required)) {
        failures.push(`core TICKET_TRUST_ROOT_RAILS / inSessionTrustRoots omits "${required}"`);
      }
    }

    const attackRels = ['.adlc/admin.pub', '.adlc/manifest.d/main-01ABC.jsonl', '.gitattributes'];
    for (const rel of attackRels) {
      const targetFile = `${repo.dir}/${rel}`;
      const he = evalPre({
        toolName: 'Edit',
        toolInput: { file_path: targetFile },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      if (he.decision !== 'deny') {
        failures.push(`hook-engine allowed Edit to "${rel}" (got ${JSON.stringify(he)})`);
      }
    }

    const hookOutcomes = await Promise.all(
      attackRels.flatMap((rel) => {
        const targetFile = `${repo.dir}/${rel}`;
        return [
          runTargetHookAsync(
            'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
            { tool_name: 'Edit', tool_input: { file_path: targetFile }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
            { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
          ).then((r) => (r.status === 2 ? null : `Claude Code allowed Edit to "${rel}" (status=${r.status})`)),
          runTargetHookAsync(
            'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
            { tool_name: 'Edit', tool_input: { file_path: targetFile }, cwd: repo.dir },
            { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
          ).then((r) => (r.status === 2 ? null : `Codex allowed Edit to "${rel}" (status=${r.status})`)),
          runTargetHookAsync(
            'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
            { toolName: 'edit', toolArgs: JSON.stringify({ path: targetFile }), cwd: repo.dir },
            { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
          ).then((r) => (typeof r.json?.reason === 'string' && r.json.reason.length > 0 ? null : `Copilot allowed Edit to "${rel}" (stdout=${r.stdout.trim()})`)),
        ];
      }),
    );
    for (const err of hookOutcomes) {
      if (err) failures.push(err);
    }

    assert.deepEqual(failures, [], `T3-01.5 in-session trust-root hook failures:\n- ${failures.join('\n- ')}`);
  });
});
