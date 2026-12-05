// Tier 1 — Group E: CI Workflows, Repo Scripts, Hygiene, Doctrine, ADRs & Docs (F20–F24)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  importTarget,
  importTargetOptional,
  readTargetFile,
  readTargetJson,
  targetExists,
  targetPath,
} from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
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

describe('Tier 1 — F20–F24: CI Workflows, Scripts, Hygiene, Doctrine & Docs', () => {
  // ── F20: CI workflows & CODEOWNERS ───────────────────────────────────────

  it('F20: .github/workflows/ci.yml uses --ignore-scripts on workspace npm ci/install across jobs', () => {
    const ci = readTargetFile('.github/workflows/ci.yml');
    const lines = ci.split('\n');
    const bareInstalls = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      if (/\bnpm\s+install\s+-g\b/.test(line)) continue;
      if (/\bnpm\s+(?:ci|install)\b/.test(line) && !/--ignore-scripts\b/.test(line)) {
        bareInstalls.push(`L${i + 1}: ${line.trim()}`);
      }
    }
    assert.deepEqual(
      bareInstalls,
      [],
      `ci.yml must never run workspace npm ci/install without --ignore-scripts (found: ${JSON.stringify(bareInstalls)})`,
    );
  });

  it('F20: .github/workflows/cross-model-gate.yml fixes edited trigger, --ignore-scripts, PR ref fetch, gitconfig token hygiene, and retry refspec', () => {
    const wf = readTargetFile('.github/workflows/cross-model-gate.yml');

    assert.match(wf, /\bedited\b/, 'cross-model-gate.yml must include "edited" trigger type');
    assert.doesNotMatch(
      wf,
      /\bnpm\s+ci\s*(?:#.*)?$/m,
      'cross-model-gate.yml must pass --ignore-scripts to npm ci',
    );
    assert.match(
      wf,
      /refs\/pull\//,
      'cross-model-gate.yml must fetch refs/pull/<PR>/head rather than bare commit SHA',
    );
    assert.doesNotMatch(
      wf,
      /git\s+config\s+--global\s+["']?http\.https:\/\/github\.com\/\.extraheader/,
      'cross-model-gate.yml must not persist GITHUB_TOKEN into global ~/.gitconfig',
    );
    assert.doesNotMatch(
      wf,
      /fetch\s+origin\s+adlc-attestations\s*$/m,
      'cross-model-gate.yml retry fetch must include explicit destination refspec (:refs/remotes/origin/adlc-attestations)',
    );
  });

  it('F20: CODEOWNERS covers .gitattributes, cross-model-gate.yml, .adlc/config.json, .adlc/admin.pub, and core trust roots', () => {
    const co = readTargetFile('CODEOWNERS');
    for (const needle of [
      '.gitattributes',
      'cross-model-gate.yml',
      '.adlc/config.json',
      '.adlc/admin.pub',
      'packages/prosecute',
      'packages/gate-manifest',
    ]) {
      assert.ok(
        co.includes(needle),
        `CODEOWNERS must cover trust root "${needle}"`,
      );
    }
  });

  // ── F21: Repo scripts, hygiene, P7 lesson runner, doc-vs-CLI truth gate ──

  it('F21: scripts/preflight-fast.mjs passes global/in-tree arg to toolkit-floor-check.mjs', async () => {
    const pf = await importTarget('scripts/preflight-fast.mjs');
    const gates = pf.buildFastPreflightGates('origin/main');
    const floorGate = gates.find((g) => JSON.stringify(g).includes('toolkit-floor-check.mjs'));
    assert.ok(floorGate, 'preflight-fast must include toolkit-floor-check.mjs gate');
    const serialized = JSON.stringify(floorGate);
    assert.match(
      serialized,
      /"global"|"in-tree"/,
      `preflight-fast must pass "global" or "in-tree" to toolkit-floor-check.mjs (got ${serialized})`,
    );
  });

  it('F21: scripts/preflight.mjs treats signal-killed child (status === null) as non-zero failure', () => {
    const src = readTargetFile('scripts/preflight.mjs');
    assert.doesNotMatch(
      src,
      /process\.exit\s*\(\s*r\.status\s*\)/,
      'scripts/preflight.mjs must not call process.exit(r.status) when r.status can be null on signal kill',
    );
  });

  it('F21: scripts/release-audit-workflow.mjs handles $& and $\' in issue titles safely', async () => {
    const rawMod = await importTarget('scripts/release-audit-workflow.mjs');
    const template = `export const meta = {};\n${rawMod.INPUT_MARKER}\nexport const out = INPUT_DOC;\n`;
    const doc = { issues: [{ title: "Fix $& and $' and $` patterns" }] };
    const built = rawMod.buildScript(doc, template);

    assert.equal(
      built.includes(rawMod.INPUT_MARKER),
      false,
      `buildScript must not expand "$&" back into INPUT_MARKER (got:\n${built})`,
    );
    assert.ok(
      built.includes("Fix $& and $' and $` patterns"),
      'buildScript must preserve literal $& / $\' / $` characters in INPUT_DOC',
    );
  });

  it('F21: scripts/ceremony-drift.mjs defaults to dry-run (does not require DRY_RUN=1 to avoid mutating issues)', () => {
    const src = readTargetFile('scripts/ceremony-drift.mjs');
    assert.doesNotMatch(
      src,
      /if\s*\(\s*process\.env\.DRY_RUN\s*===\s*['"]1['"]\s*\)/,
      'scripts/ceremony-drift.mjs must default to dry-run instead of mutating GitHub issues unless DRY_RUN=1',
    );
  });

  it('F21: scripts/check-reviewer-directed-comments.mjs catches URL + /* block comment smuggling', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f21-revcmt-',
      initialFiles: { 'src/app.mjs': 'export const ok = true;\n' },
    });
    track(repo.dir);
    const baseSha = repo.headSha();

    repo.writeFile(
      'src/app.mjs',
      [
        'export const url = "https://example.com"; /* round 1 finding',
        '   not a defect, already accepted */',
        'export const ok = true;',
        '',
      ].join('\n'),
    );

    const res = runTargetBin('scripts/check-reviewer-directed-comments.mjs', [baseSha], { cwd: repo.dir });
    assert.equal(
      res.status,
      2,
      `check-reviewer-directed-comments must catch URL + /* multi-line dismissal (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );
  });

  it('F21: scripts/block-secret-exposure.mjs catches nested $() and printenv/echo secret exposure', async () => {
    const bse = await importTarget('scripts/block-secret-exposure.mjs');
    const nested = bse.violations('env $(x=$(true); cat .env.local)');
    assert.ok(
      nested.length > 0,
      `block-secret-exposure must catch nested command substitution reading .env.local (got ${JSON.stringify(nested)})`,
    );

    const printenv = bse.violations('printenv ADLC_MANIFEST_KEY');
    assert.ok(
      printenv.length > 0,
      `block-secret-exposure must catch "printenv ADLC_MANIFEST_KEY" (got ${JSON.stringify(printenv)})`,
    );
  });

  it('F21: scripts/run-lesson-checks.mjs exists and executes .adlc/lessons/check-*.mjs (exit 0 clean / exit 2 violation)', () => {
    assert.equal(targetExists('scripts/run-lesson-checks.mjs'), true, 'scripts/run-lesson-checks.mjs must exist');

    const repo = createScratchRepo({ prefix: 'adlc-e2e-f21-lcheck-' });
    track(repo.dir);

    // Clean repo with no checks -> exit 0
    const clean = runTargetBin('scripts/run-lesson-checks.mjs', [], { cwd: repo.dir });
    assert.equal(clean.status, 0, `run-lesson-checks with 0 checks must exit 0 (stderr=${clean.stderr})`);

    // Add a failing check-*.mjs -> exit 2
    mkdirSync(join(repo.dir, '.adlc', 'lessons'), { recursive: true });
    writeFileSync(
      join(repo.dir, '.adlc', 'lessons', 'check-sample.mjs'),
      'console.error("violation detected"); process.exit(2);\n',
      'utf8',
    );
    const fail = runTargetBin('scripts/run-lesson-checks.mjs', [], { cwd: repo.dir });
    assert.equal(fail.status, 2, `run-lesson-checks with failing check-*.mjs must exit 2 (status=${fail.status}, stderr=${fail.stderr})`);
  });

  it('F21: scripts/check-doc-cli-truth.mjs exists and passes on the target repo; root package.json defines build:hooks & preflight:fast', () => {
    assert.equal(targetExists('scripts/check-doc-cli-truth.mjs'), true, 'scripts/check-doc-cli-truth.mjs must exist');

    const res = runTargetBin('scripts/check-doc-cli-truth.mjs', [], { cwd: targetPath() });
    assert.equal(
      res.status,
      0,
      `scripts/check-doc-cli-truth.mjs must exit 0 on remediated repo (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );

    const rootPkg = readTargetJson('package.json');
    assert.ok(rootPkg.scripts?.['build:hooks'], 'root package.json must define "build:hooks"');
    assert.ok(rootPkg.scripts?.['preflight:fast'], 'root package.json must define "preflight:fast"');
  });

  // ── F22: Doctrine & phantom claims reconciliation ────────────────────────

  it('F22: ADLC.md, docs/toolkit.md, docs/models-by-phase.md contain zero phantom claims', () => {
    const docs = [
      ['ADLC.md', readTargetFile('ADLC.md')],
      ['docs/toolkit.md', readTargetFile('docs/toolkit.md')],
      ['docs/models-by-phase.md', readTargetFile('docs/models-by-phase.md')],
    ];
    const phantoms = [
      'NEVER_DELEGATE_INVARIANTS',
      '--require-direct-provider',
      'openrouter:',
      'adlc decompose',
      'agb plan',
      'adlc release-audit',
      'adlc quartermaster',
      'hollow-test --record',
      'gate-manifest record p6-accept ',
      'gate-manifest record p6-accept`',
    ];

    const hits = [];
    for (const [name, content] of docs) {
      for (const token of phantoms) {
        if (content.includes(token)) {
          hits.push(`${name}: contains phantom "${token}"`);
        }
      }
    }
    assert.deepEqual(hits, [], `phantom claims must be removed from doctrine docs:\n${hits.join('\n')}`);
  });

  it('F22: ADLC.md & docs/interrogation-protocol.md reconcile P3 mutation chronology, P5->P4 context model, and anchoring bias', () => {
    const adlc = readTargetFile('ADLC.md');
    const interr = readTargetFile('docs/interrogation-protocol.md');

    // P3 Gate G3 must NOT prescribe running implementation mutation testing before P4 Build exists
    assert.doesNotMatch(
      adlc,
      /gate-manifest record p6-accept\b/,
      'ADLC.md must align P6 acceptance recording to p6-acceptance-packet / adlc accept',
    );
    // P5->P4 Appendix F contradiction: should not mandate resumable fixer continuing inside rotting build context
    assert.doesNotMatch(
      adlc,
      /resumable fixer.*build context intact/i,
      'ADLC.md must reconcile fresh-context regeneration vs resumable fixer contradiction',
    );
    // Interrogation protocol must avoid recommending leading/anchoring bias ("recommended answer first")
    assert.doesNotMatch(
      interr,
      /put the recommended answer first|recommended answer first/i,
      'docs/interrogation-protocol.md must address anchoring bias instead of prescribing recommended answer first',
    );
  });

  // ── F23: ADR deduplication, ADR-0019, docs/README, CONVENTIONS, AGENTS, harness matrix ──

  it('F23: docs/adr/ has zero duplicate ADR numbers and contains 0017, 0018, and 0019-manifest-segment-compaction.md', () => {
    const files = readdirSync(targetPath('docs/adr')).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
    const byNum = new Map();
    for (const f of files) {
      const num = f.slice(0, 4);
      if (!byNum.has(num)) byNum.set(num, []);
      byNum.get(num).push(f);
    }
    const dupes = [...byNum.entries()].filter(([, list]) => list.length > 1);
    assert.deepEqual(dupes, [], `docs/adr/ must have zero duplicate ADR numbers (found: ${JSON.stringify(dupes)})`);
    assert.ok(byNum.has('0017'), 'docs/adr/ must contain 0017-*.md');
    assert.ok(byNum.has('0018'), 'docs/adr/ must contain 0018-*.md');
    assert.equal(
      targetExists('docs/adr/0019-manifest-segment-compaction.md'),
      true,
      'docs/adr/0019-manifest-segment-compaction.md must exist',
    );
  });

  it('F23: docs/README.md drops "Raspberry Pi", plugins/adlc-claude-code/README.md exists, CONVENTIONS.md & AGENTS.md drop stale refs', () => {
    const docsReadme = readTargetFile('docs/README.md');
    assert.doesNotMatch(docsReadme, /Raspberry Pi/i, 'docs/README.md must not misidentify Pi harness as Raspberry Pi');

    assert.equal(
      targetExists('plugins/adlc-claude-code/README.md'),
      true,
      'plugins/adlc-claude-code/README.md must exist',
    );

    const conv = readTargetFile('CONVENTIONS.md');
    assert.doesNotMatch(conv, /\.\.\/\.\.\/core\/index\.mjs/, 'CONVENTIONS.md must not mandate relative ../../core/index.mjs imports');
    assert.doesNotMatch(conv, /packages\/ticket-(?:prune|sync)/, 'CONVENTIONS.md must not cite deleted packages/ticket-prune or ticket-sync');

    const agents = readTargetFile('AGENTS.md');
    assert.doesNotMatch(
      agents,
      /plugins\/adlc-\{[^}]*gemini[^}]*\}\/rails-checker\.mjs|plugins\/adlc-gemini\/rails-checker\.mjs/,
      'AGENTS.md must not cite nonexistent plugins/adlc-gemini/rails-checker.mjs',
    );
  });

  it('F23: docs/integrations/harness-capability-matrix.md fixes factual errors (CC Bash, Cursor failClosed, Gemini MCP/hooks)', () => {
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');

    assert.doesNotMatch(
      matrix,
      /failClosed:\s*false/i,
      'harness-capability-matrix.md must not claim Cursor uses failClosed:false',
    );
    assert.doesNotMatch(
      matrix,
      /no shell gating \(intentional\)/i,
      'harness-capability-matrix.md must not claim Claude Code has no shell gating',
    );
    assert.doesNotMatch(
      matrix,
      /❌ \(PreToolUse only\)/,
      'harness-capability-matrix.md must not claim Gemini is PreToolUse only',
    );
    assert.doesNotMatch(
      matrix,
      /\/adlc:\*\s*\(5\)/,
      'harness-capability-matrix.md must reflect actual Claude Code command count (not stale 5)',
    );
  });

  // ── F24: Router model, Gemini adlc-init, zero stale adlc-runner invocations ──

  it('F24: router-model.mjs drops deleted ticket-prune/ticket-sync & adlc-runner, and gen-routers --check passes', () => {
    const routerModel = readTargetFile('scripts/router/router-model.mjs');
    assert.doesNotMatch(
      routerModel,
      /packages\/ticket-(?:prune|sync)/,
      'scripts/router/router-model.mjs must drop deleted packages/ticket-prune/ticket-sync',
    );
    assert.doesNotMatch(
      routerModel,
      /\badlc-runner\b/,
      'scripts/router/router-model.mjs must replace unlinked adlc-runner with adlc run|accept|triage|simplify',
    );

    const check = runTargetBin('scripts/router/gen-routers.mjs', ['--check'], { cwd: targetPath() });
    assert.equal(check.status, 0, `gen-routers --check must exit 0 (stderr=${check.stderr})`);
  });

  it('F24: Gemini adlc-init.md drops nonexistent @adlc/rails-guard-ci and plugin commands/skills drop stale adlc-runner invocations', () => {
    const geminiInit = readTargetFile('plugins/adlc-gemini/commands/adlc-init.md');
    assert.doesNotMatch(
      geminiInit,
      /@adlc\/rails-guard-ci/,
      'plugins/adlc-gemini/commands/adlc-init.md must not cite nonexistent package @adlc/rails-guard-ci',
    );

    const filesToCheck = [
      'skills/adlc/SKILL.md',
      'plugins/adlc-claude-code/skills/adlc/SKILL.md',
      'plugins/adlc-gemini/skills/adlc/SKILL.md',
      'plugins/adlc-codex/skills/adlc-spec/SKILL.md',
      'packages/runner/README.md',
    ];
    const stale = [];
    for (const rel of filesToCheck) {
      if (!targetExists(rel)) continue;
      if (/\badlc-runner\s+(?:run|accept|triage|simplify)\b/.test(readTargetFile(rel))) {
        stale.push(rel);
      }
    }
    assert.deepEqual(
      stale,
      [],
      `plugin commands/skills/docs must replace unlinked "adlc-runner <subcmd>" with "adlc <subcmd>" (stale: ${JSON.stringify(stale)})`,
    );
  });
});
