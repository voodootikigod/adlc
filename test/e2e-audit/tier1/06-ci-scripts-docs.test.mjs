// Tier 1 — Group E: CI Workflows, Repo Scripts, Hygiene, Doctrine, ADRs & Docs (F20–F24)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  importTarget,
  readTargetFile,
  readTargetJson,
  targetExists,
  targetPath,
} from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import { runNode, runTargetBin } from '../lib/proc.mjs';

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

function extractMarkdownSection(text, heading) {
  const start = text.indexOf(heading);
  assert.notEqual(start, -1, `expected heading not found: ${heading}`);
  const level = heading.match(/^#+/)[0].length;
  const rest = text.slice(start + heading.length);
  const nextHeading = rest.search(new RegExp(`\\n#{1,${level}} `, 'm'));
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading);
}

function parseCodeownersPatterns(raw) {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .map((l) => l.split(/\s+/)[0])
    .filter(Boolean);
}

function codeownersCovers(patterns, relPath) {
  const norm = relPath.replace(/^\/+/, '');
  return patterns.some((pat) => {
    const p = pat.replace(/^\/+/, '');
    if (p === norm) return true;
    if (p.endsWith('/') && norm.startsWith(p)) return true;
    if (p.endsWith('/**') && norm.startsWith(p.slice(0, -2))) return true;
    if (p.endsWith('/*') && norm.startsWith(p.slice(0, -1)) && !norm.slice(p.length - 1).includes('/')) return true;
    return false;
  });
}

function stripYamlComments(raw) {
  return raw
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ''))
    .join('\n');
}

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

  it('F20: .github/workflows/cross-model-gate.yml pull_request_target includes "edited" trigger type', () => {
    const wf = stripYamlComments(readTargetFile('.github/workflows/cross-model-gate.yml'));
    const onMatch = wf.match(/^on:\s*\n([\s\S]*?)(?=^\S+:)/m);
    assert.ok(onMatch, 'cross-model-gate.yml must define an on: trigger block');
    const onBlock = onMatch[1];
    assert.match(
      onBlock,
      /pull_request_target:[\s\S]*\btypes\s*:[\s\S]*\bedited\b/,
      `cross-model-gate.yml pull_request_target trigger must include "edited" in types: (got:\n${onBlock})`,
    );
  });

  it('F20: .github/workflows/cross-model-gate.yml passes --ignore-scripts to every npm ci invocation', () => {
    const lines = readTargetFile('.github/workflows/cross-model-gate.yml').split('\n');
    const bare = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      if (/\bnpm\s+ci\b/.test(line) && !/--ignore-scripts\b/.test(line)) {
        bare.push(`L${i + 1}: ${line.trim()}`);
      }
    }
    assert.deepEqual(
      bare,
      [],
      `cross-model-gate.yml must pass --ignore-scripts to every npm ci (found: ${JSON.stringify(bare)})`,
    );
  });

  it('F20: .github/workflows/cross-model-gate.yml fetches refs/pull/<PR>/head rather than bare SHA', () => {
    const wf = stripYamlComments(readTargetFile('.github/workflows/cross-model-gate.yml'));
    assert.match(
      wf,
      /refs\/pull\//,
      'cross-model-gate.yml must fetch refs/pull/<PR>/head rather than bare commit SHA',
    );
  });

  it('F20: .github/workflows/cross-model-gate.yml does not leave global ~/.gitconfig extraheader persisted', () => {
    const wf = stripYamlComments(readTargetFile('.github/workflows/cross-model-gate.yml'));
    const setsGlobalHeader = /git\s+config\s+--global\s+(?!--unset)[^\n]*extraheader/.test(wf);
    const unsetsGlobalHeader = /git\s+config\s+--global\s+--unset(?:-all)?[^\n]*extraheader/.test(wf);
    assert.ok(
      !setsGlobalHeader || unsetsGlobalHeader,
      'cross-model-gate.yml must either avoid setting --global extraheader or explicitly unset it after push',
    );
  });

  it('F20: .github/workflows/cross-model-gate.yml retry fetch includes explicit destination refspec', () => {
    const wf = stripYamlComments(readTargetFile('.github/workflows/cross-model-gate.yml'));
    assert.doesNotMatch(
      wf,
      /fetch\s+origin\s+adlc-attestations\s*$/m,
      'cross-model-gate.yml retry fetch must include explicit destination refspec (:refs/remotes/origin/adlc-attestations)',
    );
  });

  it('F20: CODEOWNERS covers .gitattributes, cross-model-gate.yml, .adlc/config.json, packages/prosecute, and packages/gate-manifest', () => {
    const patterns = parseCodeownersPatterns(readTargetFile('CODEOWNERS'));

    // Positive regression guard (already covered on origin/main, runs first so it always executes):
    assert.equal(
      codeownersCovers(patterns, '.adlc/admin.pub'),
      true,
      'CODEOWNERS positive guard: must continue covering .adlc/admin.pub',
    );

    const missing = [];
    for (const relPath of [
      '.gitattributes',
      '.github/workflows/cross-model-gate.yml',
      '.adlc/config.json',
      'packages/prosecute/lib/tier.mjs',
      'packages/gate-manifest/lib/verify.mjs',
    ]) {
      if (!codeownersCovers(patterns, relPath)) {
        missing.push(relPath);
      }
    }
    assert.deepEqual(
      missing,
      [],
      `CODEOWNERS must cover canonical trust-root paths (missing: ${JSON.stringify(missing)})`,
    );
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

  it('F21: scripts/ceremony-drift.mjs defaults to dry-run without mutating GitHub issues or invoking gh', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f21-ceremony-repo-',
      initialFiles: {
        'packages/core/a.mjs': 'export const a = 1;\n',
        '.adlc/tickets.json': JSON.stringify({
          tickets: [
            {
              id: 'T1',
              title: 'shipped fixture',
              scope: ['packages/core/**'],
              rails: ['packages/core/**'],
            },
          ],
        }),
      },
    });
    track(repo.dir);

    const binDir = track(makeTempDir('adlc-e2e-f21-ceremony-bin-'));
    const callLog = join(binDir, 'gh-calls.log');
    const ghStub = join(binDir, 'gh');
    writeFileSync(
      ghStub,
      `#!/bin/sh\ncat >/dev/null 2>&1\necho "$*" >> "${callLog}"\necho "stub gh must not be called in default dry-run mode" >&2\nexit 1\n`,
      'utf8',
    );
    chmodSync(ghStub, 0o755);

    const res = runTargetBin('scripts/ceremony-drift.mjs', [], {
      cwd: repo.dir,
      env: {
        DRY_RUN: undefined,
        APPLY: undefined,
        WRITE: undefined,
        CEREMONY_DRIFT_APPLY: undefined,
        CEREMONY_DRIFT_WRITE: undefined,
        BASE_REF: 'HEAD',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
    });
    const ghCalls = existsSync(callLog) ? readFileSync(callLog, 'utf8').trim() : '';

    assert.equal(
      res.status,
      0,
      `ceremony-drift.mjs invoked with no flags/env must default to dry-run and exit 0 (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );
    assert.equal(
      ghCalls,
      '',
      `ceremony-drift.mjs default dry-run must not invoke gh (called: ${ghCalls})`,
    );
    assert.match(
      res.stdout,
      /1 ticket\(s\) awaiting the completion ceremony/,
      `ceremony-drift.mjs default dry-run must still compute and print drift (stdout=${res.stdout})`,
    );
  });

  it('F21: scripts/ceremony-drift.mjs executes cleanly when invoked via symlink (realpathSync entry guard)', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f21-ceremony-sym-repo-',
      initialFiles: {
        'packages/core/a.mjs': 'export const a = 1;\n',
        '.adlc/tickets.json': JSON.stringify({
          tickets: [
            {
              id: 'T1',
              title: 'shipped fixture',
              scope: ['packages/core/**'],
              rails: ['packages/core/**'],
            },
          ],
        }),
      },
    });
    track(repo.dir);

    const linkDir = track(makeTempDir('adlc-e2e-f21-ceremony-link-'));
    const linkPath = join(linkDir, 'ceremony-drift-link.mjs');
    symlinkSync(targetPath('scripts/ceremony-drift.mjs'), linkPath);

    const res = runNode(linkPath, [], {
      cwd: repo.dir,
      env: {
        DRY_RUN: '1',
        BASE_REF: 'HEAD',
      },
    });

    assert.equal(res.status, 0, `symlinked ceremony-drift.mjs should exit 0 (stderr=${res.stderr})`);
    assert.match(
      res.stdout,
      /1 ticket\(s\) awaiting the completion ceremony/,
      `symlinked ceremony-drift.mjs must execute main() via realpathSync entry guard (stdout=${JSON.stringify(res.stdout)})`,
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

  it('F21: scripts/block-secret-exposure.mjs catches nested $() reading .env.local', async () => {
    const bse = await importTarget('scripts/block-secret-exposure.mjs');
    const nested = bse.violations('env $(x=$(true); cat .env.local)');
    assert.ok(
      nested.length > 0,
      `block-secret-exposure must catch nested command substitution reading .env.local (got ${JSON.stringify(nested)})`,
    );
  });

  it('F21: scripts/block-secret-exposure.mjs catches "printenv ADLC_MANIFEST_KEY"', async () => {
    const bse = await importTarget('scripts/block-secret-exposure.mjs');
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

    const clean = runTargetBin('scripts/run-lesson-checks.mjs', [], { cwd: repo.dir });
    assert.equal(clean.status, 0, `run-lesson-checks with 0 checks must exit 0 (stderr=${clean.stderr})`);

    mkdirSync(join(repo.dir, '.adlc', 'lessons'), { recursive: true });
    writeFileSync(
      join(repo.dir, '.adlc', 'lessons', 'check-sample.mjs'),
      'console.error("violation detected"); process.exit(2);\n',
      'utf8',
    );
    const fail = runTargetBin('scripts/run-lesson-checks.mjs', [], { cwd: repo.dir });
    assert.equal(fail.status, 2, `run-lesson-checks with failing check-*.mjs must exit 2 (status=${fail.status}, stderr=${fail.stderr})`);
  });

  it('F21: scripts/check-doc-cli-truth.mjs exists and passes on the target repo', () => {
    assert.equal(targetExists('scripts/check-doc-cli-truth.mjs'), true, 'scripts/check-doc-cli-truth.mjs must exist');

    const res = runTargetBin('scripts/check-doc-cli-truth.mjs', [], { cwd: targetPath() });
    assert.equal(
      res.status,
      0,
      `scripts/check-doc-cli-truth.mjs must exit 0 on remediated repo (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );
  });

  it('F21: root package.json defines "build:hooks" and "preflight:fast" scripts', () => {
    const rootPkg = readTargetJson('package.json');
    assert.ok(rootPkg.scripts?.['build:hooks'], 'root package.json must define "build:hooks"');
    assert.ok(rootPkg.scripts?.['preflight:fast'], 'root package.json must define "preflight:fast"');
  });

  // ── F22: Doctrine & 7 internal contradictions reconciliation ─────────────

  it('F22: ADLC.md, docs/toolkit.md, docs/models-by-phase.md contain zero phantom claims', () => {
    const docs = [
      ['ADLC.md', readTargetFile('ADLC.md')],
      ['docs/toolkit.md', readTargetFile('docs/toolkit.md')],
      ['docs/models-by-phase.md', readTargetFile('docs/models-by-phase.md')],
    ];
    const phantomChecks = [
      ['NEVER_DELEGATE_INVARIANTS', /NEVER_DELEGATE_INVARIANTS/],
      ['--require-direct-provider', /--require-direct-provider/],
      ['0.5x weight', /0\.5x weight/i],
      ['openrouter:', /openrouter:/],
      ['adlc decompose', /\badlc decompose\b/],
      ['agb plan', /\bagb plan\b/],
      ['adlc release-audit', /\badlc release-audit\b/],
      ['adlc quartermaster', /\badlc quartermaster\b/],
      ['hollow-test --record', /hollow-test\s+--record/],
      ['gate-manifest record p6-accept', /gate-manifest record p6-accept(?![a-z0-9-])/],
    ];

    const hits = [];
    for (const [name, content] of docs) {
      for (const [label, re] of phantomChecks) {
        if (re.test(content)) {
          hits.push(`${name}: contains phantom "${label}"`);
        }
      }
    }
    assert.deepEqual(hits, [], `phantom claims must be removed from doctrine docs:\n${hits.join('\n')}`);
  });

  it('F22: ADLC.md reconciles P3 hollow-test implementation-mutation chronology paradox', () => {
    const adlc = readTargetFile('ADLC.md');
    assert.doesNotMatch(
      adlc,
      /###\s+C4\.\s+`hollow-test`\s+[—–-]\s+P3 gate\s*\(diff-scoped mutation\)/,
      'ADLC.md C4 must not classify diff-scoped implementation mutation as a pre-P4 "P3 gate (diff-scoped mutation)"',
    );
    assert.doesNotMatch(
      adlc,
      /LLM-authored semantic mutants/i,
      'ADLC.md C4 must not overstate hollow-test as generating LLM-authored semantic mutants',
    );
  });

  it('F22: ADLC.md Appendix F reconciles fresh-context regeneration vs resumable fixer contradiction', () => {
    const adlc = readTargetFile('ADLC.md');
    assert.doesNotMatch(
      adlc,
      /fixers\s+\*continue\*\s*\(they need the build context\)/i,
      'ADLC.md Appendix F must not blanket-prescribe continuing fixers inside the build context in contradiction to F3/F13 two-strike regeneration',
    );
  });

  it('F22: docs/interrogation-protocol.md removes anchoring-bias "recommended answer stated first" rule', () => {
    const interr = readTargetFile('docs/interrogation-protocol.md');
    assert.doesNotMatch(
      interr,
      /recommended answer stated first/i,
      'docs/interrogation-protocol.md must not prescribe stating a recommended answer first (anchoring bias)',
    );
  });

  it('F22: ADLC.md D3 parallax reconciles shared-prior false convergence (F10 at P1)', () => {
    const adlc = readTargetFile('ADLC.md');
    assert.doesNotMatch(
      adlc,
      /Where all N agree,\s*the request is demonstrably\s+unambiguous\s+[—–-]\s+ask the human \*nothing\* there/i,
      'ADLC.md D3 must not claim unanimous N-reader agreement makes a request demonstrably unambiguous with zero human review (ignores F10 shared-family priors)',
    );
  });

  it('F22: ADLC.md D3 reconciles uncritical 5-second multiple-choice rubber-stamp framing', () => {
    const adlc = readTargetFile('ADLC.md');
    assert.doesNotMatch(
      adlc,
      /Picking reading B\s+takes five seconds[\s\S]{0,160}the rare free\s+lunch/i,
      'ADLC.md D3 must qualify multiple-choice ergonomics against human anchoring/automation bias rather than framing 5-second selection as a free lunch',
    );
  });

  it('F22: ADLC.md P5 reconciles binary "reproduce or kill" for non-deterministic/TOCTOU/architectural defects', () => {
    const adlc = readTargetFile('ADLC.md');
    const p5 = extractMarkdownSection(adlc, '### P5 — Prosecute');
    const hasUnqualifiedReproOrKill = /Every finding goes to a \*verifier\*\s+agent:\s*reproduce it or kill it/i.test(p5);
    const addressesNonDet = /(?:non[- ]?deterministic|TOCTOU|concurrency|race|architectural|unreproducible|hard[- ]to[- ]repro)/i.test(p5);
    assert.ok(
      !hasUnqualifiedReproOrKill || addressesNonDet,
      'ADLC.md P5 must either rewrite binary "reproduce it or kill it" or explicitly carve out non-deterministic/concurrency/TOCTOU/architectural defects',
    );
  });

  it('F22: ADLC.md D1 reconciles metered ladder math with ADR-0016 flat-rate subscription quota', () => {
    const adlc = readTargetFile('ADLC.md');
    const d1 = extractMarkdownSection(adlc, '### D1. The cost dial: model routing');
    const hasToyMath = /Toy math:\s*Haiku at\s+0\.1 cost-units/i.test(d1);
    const addressesQuota = /(?:ADR[- ]?0016|flat[- ]rate|quota start[- ]gate|subscription quota)/i.test(d1);
    assert.ok(
      !hasToyMath || addressesQuota,
      'ADLC.md D1 must reconcile metered ladder toy math with flat-rate subscription quota start-gates (ADR-0016)',
    );
  });

  it('F22: ADLC.md D2 reconciles linear width formula with O(W^2) rebase/re-attestation cascades', () => {
    const adlc = readTargetFile('ADLC.md');
    const d2 = extractMarkdownSection(adlc, '### D2. The time dial: fan-out mechanics');
    const hasLinearFormula = /width\s*≈\s*mean ticket build time\s*÷\s*mean merge-rebase-regreen time/i.test(d2);
    const addressesCascades = /(?:O\s*\(\s*W\s*(?:\^2|²)\s*\)|quadratic|super[- ]?linear|re-?attest|carry[- ]?forward|cascade)/i.test(d2);
    assert.ok(
      !hasLinearFormula || addressesCascades,
      'ADLC.md D2 must reconcile the linear width ratio with O(W^2) rebase/regreen/re-attestation cascades',
    );
  });

  it('F22: ADLC.md Principle 1 reconciles deterministic-between-every-phase claim with probabilistic/LLM boundaries', () => {
    const adlc = readTargetFile('ADLC.md');
    const principles = extractMarkdownSection(adlc, '## 2. Principles');
    const p1 = principles.split(/\n2\.\s/)[0];
    const hasAbsolute = /Between any two phases there must be something that\s+cannot hallucinate/i.test(p1);
    const acknowledgesStochastic = /(?:probabilistic|stochastic|LLM[- ]backed|non[- ]?deterministic|coldstart|parallax)/i.test(p1);
    assert.ok(
      !hasAbsolute || acknowledgesStochastic,
      'ADLC.md Principle 1 must qualify deterministic checkpoints against probabilistic/LLM phase boundaries (P1/P2 coldstart/parallax, P5)',
    );
  });

  // ── F23: ADR deduplication, ADR-0019, docs/README, CONVENTIONS, AGENTS, harness matrix ──

  it('F23: docs/adr/ has zero duplicate ADR numbers and contains 0017-*.md and 0018-*.md', () => {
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
  });

  it('F23: docs/adr/0019-manifest-segment-compaction.md exists', () => {
    assert.equal(
      targetExists('docs/adr/0019-manifest-segment-compaction.md'),
      true,
      'docs/adr/0019-manifest-segment-compaction.md must exist',
    );
  });

  it('F23: docs/README.md drops "Raspberry Pi" misidentification', () => {
    const docsReadme = readTargetFile('docs/README.md');
    assert.doesNotMatch(docsReadme, /Raspberry Pi/i, 'docs/README.md must not misidentify Pi harness as Raspberry Pi');
  });

  it('F23: plugins/adlc-claude-code/README.md exists', () => {
    assert.equal(
      targetExists('plugins/adlc-claude-code/README.md'),
      true,
      'plugins/adlc-claude-code/README.md must exist',
    );
  });

  it('F23: CONVENTIONS.md drops stale ../../core/index.mjs and deleted packages/ticket-prune|sync refs', () => {
    const conv = readTargetFile('CONVENTIONS.md');
    assert.doesNotMatch(conv, /\.\.\/\.\.\/core\/index\.mjs/, 'CONVENTIONS.md must not mandate relative ../../core/index.mjs imports');
    assert.doesNotMatch(conv, /packages\/ticket-(?:prune|sync)/, 'CONVENTIONS.md must not cite deleted packages/ticket-prune or ticket-sync');
  });

  it('F23: AGENTS.md drops nonexistent plugins/adlc-gemini/rails-checker.mjs reference', () => {
    const agents = readTargetFile('AGENTS.md');
    assert.doesNotMatch(
      agents,
      /plugins\/adlc-\{[^}]*gemini[^}]*\}\/rails-checker\.mjs|plugins\/adlc-gemini\/rails-checker\.mjs/,
      'AGENTS.md must not cite nonexistent plugins/adlc-gemini/rails-checker.mjs',
    );
  });

  it('F23: harness-capability-matrix.md fixes Claude Code Bash gating and command count (not stale 5)', () => {
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');
    assert.doesNotMatch(
      matrix,
      /\|\s*Shell \(Bash\) gating in-session\s*\|\s*❌\s*intentional\s*\(CI catches\)\s*\|/i,
      'harness-capability-matrix.md table must not claim Claude Code has no Bash gating',
    );
    assert.doesNotMatch(
      matrix,
      /no shell gating\s*\(intentional\)/i,
      'harness-capability-matrix.md summary must not claim Claude Code has no shell gating',
    );
    assert.doesNotMatch(
      matrix,
      /\/adlc:\*`?\s*\(5\)/,
      'harness-capability-matrix.md must reflect actual Claude Code command count (8, not stale 5)',
    );
  });

  it('F23: harness-capability-matrix.md fixes Cursor failClosed, preCompact, and multi-agent P5 facts', () => {
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');
    assert.doesNotMatch(
      matrix,
      /fail-open by config\s*\(`?failClosed:\s*false`?\)/i,
      'harness-capability-matrix.md must not claim Cursor preToolUse is fail-open by config (failClosed:false)',
    );
    const compactionRow = matrix.split('\n').find((l) => l.startsWith('| Compaction survival defense |'));
    assert.ok(compactionRow, 'harness-capability-matrix.md must contain Compaction survival defense row');
    const cursorCol = compactionRow.split('|').slice(1, -1)[5]?.trim();
    assert.notEqual(
      cursorCol,
      '❌',
      'harness-capability-matrix.md must reflect Cursor preCompact hook instead of bare ❌',
    );
    assert.doesNotMatch(
      matrix,
      /sequential,\s*one context\s*\(weakest independence\)/i,
      'harness-capability-matrix.md must reflect Cursor multi-agent prosecutor roster',
    );
    assert.doesNotMatch(
      matrix,
      /P5 runs in one context/i,
      'harness-capability-matrix.md summary must not claim Cursor P5 runs in one context',
    );
  });

  it('F23: harness-capability-matrix.md fixes Gemini hook events, MCP server, and multi-lens P5 facts', () => {
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');
    assert.doesNotMatch(
      matrix,
      /❌\s*\(PreToolUse only\)/,
      'harness-capability-matrix.md must not claim Gemini hooks are PreToolUse only (4 events wired)',
    );
    assert.doesNotMatch(
      matrix,
      /❌\s*skill\/CLI only/i,
      'harness-capability-matrix.md must reflect plugins/adlc-gemini/mcp.json rather than claiming skill/CLI only',
    );
    assert.doesNotMatch(
      matrix,
      /single\s*`?prosecutor`?\s*agent,\s*deterministic gates only/i,
      'harness-capability-matrix.md must reflect Gemini multi-lens prosecutor agents (7 agents)',
    );
  });

  it('F23: harness-capability-matrix.md qualifies ADLC_P4_ENFORCEMENT=1 shared-invariant scope', () => {
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');
    assert.doesNotMatch(
      matrix,
      /\(conflict fails closed\),\s*scopes enforcement to\s*`ADLC_P4_ENFORCEMENT=1`,\s*freezes the trust-root files/,
      'harness-capability-matrix.md shared-invariants paragraph must qualify ADLC_P4_ENFORCEMENT=1 (OpenCode enforces by default)',
    );
  });

  // ── F24: Router model, Gemini adlc-init, zero stale adlc-runner invocations ──

  it('F24: router-model.mjs drops deleted ticket-prune/ticket-sync & adlc-runner (with gen-routers --check guard)', () => {
    // Post-edit sync invariant guard (runs first so it always executes):
    const check = runTargetBin('scripts/router/gen-routers.mjs', ['--check'], { cwd: targetPath() });
    assert.equal(check.status, 0, `gen-routers --check must exit 0 (stderr=${check.stderr})`);

    const routerModel = readTargetFile('scripts/router/router-model.mjs');
    const stale = [];
    if (/packages\/ticket-(?:prune|sync)/.test(routerModel)) {
      stale.push('packages/ticket-(prune|sync)');
    }
    if (/\badlc-runner\b/.test(routerModel)) {
      stale.push('adlc-runner');
    }
    assert.deepEqual(
      stale,
      [],
      `scripts/router/router-model.mjs must drop stale references (found: ${JSON.stringify(stale)})`,
    );
  });

  it('F24: plugins/adlc-gemini/commands/adlc-init.md drops nonexistent @adlc/rails-guard-ci', () => {
    const geminiInit = readTargetFile('plugins/adlc-gemini/commands/adlc-init.md');
    assert.doesNotMatch(
      geminiInit,
      /@adlc\/rails-guard-ci/,
      'plugins/adlc-gemini/commands/adlc-init.md must not cite nonexistent package @adlc/rails-guard-ci',
    );
  });

  it('F24: plugin commands, skills, and runner README drop stale "adlc-runner <subcmd>" invocations', () => {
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
