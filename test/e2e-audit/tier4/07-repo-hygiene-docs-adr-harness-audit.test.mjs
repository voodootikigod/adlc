// Tier 4 — Scenario 7: Full Repo Hygiene, CODEOWNERS, CI Hardening, ADR Uniqueness, Harness Matrix, Routers & Doc-vs-CLI Audit
// Exercises F04, F20, F21, F22, F23, F24 end-to-end against TARGET.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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

function walkDocs(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDocs(full, out);
    } else if (entry.isFile() && (entry.name.endsWith('.md') || entry.name.endsWith('.mdc'))) {
      out.push(full);
    }
  }
  return out;
}

function concretize(pat) {
  const norm = String(pat).replace(/^\/+/, '');
  if (norm.endsWith('/**')) return `${norm.slice(0, -3)}/sample.mjs`;
  if (norm.endsWith('/')) return `${norm}sample.mjs`;
  if (norm.endsWith('/*')) return `${norm.slice(0, -2)}/sample.mjs`;
  return norm.replace(/\*/g, 'sample');
}

describe('Tier 4 — Scenario 7: Repo Hygiene, CI Hardening, ADRs, Docs & Harness Matrix Audit', () => {
  it('Scenario 7a: canonical TRUST_ROOTS <-> CODEOWNERS coverage, CI workflow hardening (ci.yml + cross-model-gate.yml), and ceremony-drift safe dry-run default', async () => {
    const patterns = parseCodeownersPatterns(readTargetFile('CODEOWNERS'));
    const ciRaw = readTargetFile('.github/workflows/ci.yml');
    const cmgRaw = readTargetFile('.github/workflows/cross-model-gate.yml');

    // Positive controls (run FIRST — all pass GREEN on origin/main):
    assert.equal(codeownersCovers(patterns, '.adlc/admin.pub'), true, 'positive control: CODEOWNERS covers .adlc/admin.pub');
    assert.ok(ciRaw.includes('mutation-gate'), 'positive control: ci.yml defines mutation-gate');
    assert.ok(ciRaw.includes('opencode-live-latest'), 'positive control: ci.yml defines opencode-live-latest');
    assert.ok(ciRaw.includes('codex-live-latest'), 'positive control: ci.yml defines codex-live-latest');
    assert.ok(cmgRaw.includes('PR_HEAD'), 'positive control: cross-model-gate.yml defines PR_HEAD');

    const failures = [];

    // 1. Canonical TRUST_ROOTS <-> CODEOWNERS
    const trMod = await importTargetOptional('packages/core/lib/trust-roots.mjs');
    const trustRoots = targetExists('packages/core/trust-roots.json')
      ? readTargetJson('packages/core/trust-roots.json')
      : trMod?.TRUST_ROOTS ?? null;

    if (!trustRoots) {
      failures.push('F04 canonical packages/core/trust-roots.json / TRUST_ROOTS missing');
    }

    const mustCover = new Set([
      '.gitattributes',
      '.github/workflows/cross-model-gate.yml',
      '.adlc/config.json',
      'packages/prosecute/lib/tier.mjs',
      'packages/gate-manifest/lib/verify.mjs',
    ]);
    if (trustRoots) {
      for (const pat of [...(trustRoots.immutableDefaults ?? []), ...(trustRoots.repoTrustRoots ?? [])]) {
        const c = concretize(pat);
        if (c === '.github/workflows/adlc-rails-guard.yml' && !targetExists(c)) continue;
        mustCover.add(c);
      }
    }
    for (const rel of mustCover) {
      if (!codeownersCovers(patterns, rel)) {
        failures.push(`F20 CODEOWNERS omits canonical trust root "${rel}"`);
      }
    }

    // 2. CI workflow security: ci.yml & cross-model-gate.yml
    const ciLines = ciRaw.split('\n');
    for (let i = 0; i < ciLines.length; i += 1) {
      const line = ciLines[i];
      if (/^\s*#/.test(line) || /\bnpm\s+install\s+-g\b/.test(line)) continue;
      if (/\bnpm\s+(?:ci|install)\b/.test(line) && !/--ignore-scripts\b/.test(line)) {
        failures.push(`F20 ci.yml L${i + 1} runs workspace npm ci/install without --ignore-scripts: ${line.trim()}`);
      }
    }

    const cmgStripped = stripYamlComments(cmgRaw);
    const onMatch = cmgStripped.match(/^on:\s*\n([\s\S]*?)(?=^\S+:)/m);
    if (!onMatch || !/pull_request_target:[\s\S]*\btypes\s*:[\s\S]*\bedited\b/.test(onMatch[1])) {
      failures.push('F20 cross-model-gate.yml pull_request_target trigger omits "edited"');
    }
    for (const [idx, line] of cmgRaw.split('\n').entries()) {
      if (/^\s*#/.test(line)) continue;
      if (/\bnpm\s+ci\b/.test(line) && !/--ignore-scripts\b/.test(line)) {
        failures.push(`F20 cross-model-gate.yml L${idx + 1} runs npm ci without --ignore-scripts`);
      }
    }
    if (!/refs\/pull\//.test(cmgStripped) || /git\s+fetch\b[^\n]*\$[{]?PR_HEAD\}?/.test(cmgStripped)) {
      failures.push('F20 cross-model-gate.yml must fetch refs/pull/.../head rather than bare $PR_HEAD');
    }
    const setsGlobal = /git\s+config\s+--global\s+(?!--unset)[^\n]*extraheader/.test(cmgStripped);
    const unsetsGlobal = /git\s+config\s+--global\s+--unset(?:-all)?[^\n]*extraheader/.test(cmgStripped);
    if (setsGlobal && !unsetsGlobal) {
      failures.push('F20 cross-model-gate.yml persists global ~/.gitconfig extraheader without unsetting');
    }
    if (/fetch\s+origin\s+adlc-attestations\s*$/m.test(cmgStripped)) {
      failures.push('F20 cross-model-gate.yml retry fetch omits explicit :refs/remotes/origin/adlc-attestations refspec');
    }

    // 3. scripts/ceremony-drift.mjs safe dry-run default
    const cdRepo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s7-ceremony-',
      initialFiles: {
        'packages/core/a.mjs': 'export const a = 1;\n',
        '.adlc/tickets.json': `${JSON.stringify({
          tickets: [
            {
              id: 'T-DRIFT-1',
              title: 'Shipped open ticket awaiting ceremony',
              completed: false,
              scope: ['packages/core/**'],
              rails: ['packages/core/a.mjs'],
            },
          ],
        }, null, 2)}\n`,
      },
    });
    track(cdRepo.dir);

    const binDir = track(makeTempDir('adlc-e2e-t4-s7-gh-'));
    const ghLog = join(binDir, 'gh-calls.log');
    const ghStub = join(binDir, 'gh');
    writeFileSync(
      ghStub,
      `#!${process.execPath}\nconst { appendFileSync } = require('node:fs');\nappendFileSync(${JSON.stringify(ghLog)}, process.argv.slice(2).join(' ') + '\\n');\nprocess.exit(1);\n`,
      'utf8',
    );
    chmodSync(ghStub, 0o755);

    // Positive control (passes GREEN on origin/main): explicit DRY_RUN=1 detects T-DRIFT-1 without invoking gh
    const cdDryPosRes = runTargetBin('scripts/ceremony-drift.mjs', [], {
      cwd: cdRepo.dir,
      env: {
        DRY_RUN: '1',
        APPLY: undefined,
        WRITE: undefined,
        CEREMONY_DRIFT_APPLY: undefined,
        CEREMONY_DRIFT_WRITE: undefined,
        BASE_REF: 'HEAD',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
    });
    const posGhCalls = existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim() : '';
    assert.equal(
      cdDryPosRes.status,
      0,
      `positive control: ceremony-drift.mjs with DRY_RUN=1 must exit 0 (status=${cdDryPosRes.status}, stderr=${cdDryPosRes.stderr})`,
    );
    assert.equal(posGhCalls, '', `positive control: ceremony-drift.mjs with DRY_RUN=1 must not invoke gh (called=${JSON.stringify(posGhCalls)})`);
    assert.match(
      cdDryPosRes.stdout,
      /1 ticket\(s\) awaiting the completion ceremony/,
      `positive control: ceremony-drift.mjs with DRY_RUN=1 must report T-DRIFT-1 awaiting ceremony (stdout=${cdDryPosRes.stdout})`,
    );

    // Bug assertion: default invocation (no DRY_RUN/APPLY/WRITE) must default to safe dry-run
    const cdRes = runTargetBin('scripts/ceremony-drift.mjs', [], {
      cwd: cdRepo.dir,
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
    const ghCalls = existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim() : '';
    if (cdRes.status !== 0 || ghCalls !== '' || !/1 ticket\(s\) awaiting the completion ceremony/.test(cdRes.stdout)) {
      failures.push(
        `F21 scripts/ceremony-drift.mjs did not default to safe dry-run (status=${cdRes.status}, ghCalls=${JSON.stringify(ghCalls)}, stdout=${cdRes.stdout.trim().slice(0, 160)})`,
      );
    }

    assert.deepEqual(failures, [], `Scenario 7a repo hygiene & CI audit failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 7b: ADR uniqueness (0001..0019), harness-capability-matrix & core docs alignment, gen-routers sync + zero stale adlc-runner, and check-doc-cli-truth', async () => {
    // Positive controls (run FIRST — pass GREEN on origin/main):
    const routerCheck = runTargetBin('scripts/router/gen-routers.mjs', ['--check'], { cwd: targetPath() });
    assert.equal(routerCheck.status, 0, `positive control: gen-routers --check exits 0 (stderr=${routerCheck.stderr})`);

    const adrDir = targetPath('docs/adr');
    const adrFiles = readdirSync(adrDir).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
    assert.ok(adrFiles.length >= 18, `positive control: docs/adr has >=18 ADR files (found ${adrFiles.length})`);

    const failures = [];

    // 1. Unique ADR numbering (0001..0019)
    const prefixCounts = new Map();
    for (const f of adrFiles) {
      const pfx = f.slice(0, 4);
      prefixCounts.set(pfx, (prefixCounts.get(pfx) ?? 0) + 1);
    }
    const dupes = [...prefixCounts.entries()].filter(([, n]) => n > 1);
    if (dupes.length > 0) {
      failures.push(`F23 duplicate ADR prefixes in docs/adr/: ${JSON.stringify(dupes)}`);
    }
    if (!adrFiles.some((f) => f.startsWith('0017-'))) {
      failures.push('F23 docs/adr/ missing 0017-*.md');
    }
    if (!adrFiles.some((f) => f.startsWith('0018-'))) {
      failures.push('F23 docs/adr/ missing 0018-*.md');
    }
    if (!targetExists('docs/adr/0019-manifest-segment-compaction.md')) {
      failures.push('F23 docs/adr/0019-manifest-segment-compaction.md does not exist');
    }

    // 2. docs/integrations/harness-capability-matrix.md accuracy
    const matrix = readTargetFile('docs/integrations/harness-capability-matrix.md');
    for (const [label, re] of [
      ['Claude Code Bash not gated', /\|\s*Shell \(Bash\) gating in-session\s*\|\s*❌ intentional \(CI catches\)\s*\|/],
      ['Claude Code no shell gating', /no shell gating \(intentional\)/],
      ['Claude Code stale /adlc:* (5)', /\/adlc:\*`?\s*\(5\)/],
      ['Cursor failClosed: false', /fail-open by config\s*\(`?failClosed:\s*false`?\)/i],
      ['Cursor weakest independence', /sequential, one context \(weakest independence\)/],
      ['Cursor P5 one context', /P5 runs in one context/],
      ['Gemini PreToolUse only', /❌ \(PreToolUse only\)/],
      ['Gemini skill/CLI only', /❌ skill\/CLI only/],
      ['Gemini deterministic gates only', /single\s+`?prosecutor`?\s+agent,\s*deterministic gates only/i],
    ]) {
      if (re.test(matrix)) {
        failures.push(`F23 harness-capability-matrix.md still has stale claim: ${label}`);
      }
    }
    const parseMdRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
    const matrixLines = matrix.split(/\r?\n/);
    const compactIdx = matrixLines.findIndex((l) => /^\|\s*Compaction survival defense\s*\|/i.test(l));
    assert.ok(compactIdx !== -1, 'positive control: harness-capability-matrix.md has Compaction survival defense row');
    let compactHeaderIdx = -1;
    for (let i = compactIdx - 1; i >= 0; i -= 1) {
      if (/^\|\s*Capability\s*\|/i.test(matrixLines[i])) {
        compactHeaderIdx = i;
        break;
      }
    }
    assert.ok(compactHeaderIdx !== -1, 'positive control: Compaction survival defense table has header row');
    const compactHeaders = parseMdRow(matrixLines[compactHeaderIdx]);
    const cursorColIdx = compactHeaders.findIndex((h) => /^cursor$/i.test(h));
    assert.ok(
      cursorColIdx > 0,
      `positive control: Compaction survival defense table has Cursor column (headers=${JSON.stringify(compactHeaders)})`,
    );
    const compactCells = parseMdRow(matrixLines[compactIdx]);
    const cursorCompactCell = compactCells[cursorColIdx] ?? '';
    if (!cursorCompactCell || cursorCompactCell.includes('❌')) {
      failures.push(
        `F23 harness-capability-matrix.md Compaction survival defense Cursor cell still shows ❌ (got ${JSON.stringify(cursorCompactCell)})`,
      );
    }
    if (/\(conflict fails closed\),\s*scopes enforcement to\s*`?ADLC_P4_ENFORCEMENT=1`?,\s*freezes the trust-root files/i.test(matrix)) {
      failures.push('F23 harness-capability-matrix.md must qualify ADLC_P4_ENFORCEMENT=1 shared-invariant sentence (OpenCode/others enforce by default)');
    }

    // 3. Core repo & plugin docs
    const docsReadme = readTargetFile('docs/README.md');
    if (/Raspberry Pi/i.test(docsReadme)) {
      failures.push('F23 docs/README.md still calls Pi "Raspberry Pi"');
    }
    const linkedAdrs = new Set([...docsReadme.matchAll(/\.\/adr\/(\d{4}-[^)\s]+\.md)/g)].map((m) => m[1]));
    if (linkedAdrs.size < 18) {
      failures.push(`F23 docs/README.md links only ${linkedAdrs.size} distinct ADRs (expected >= 18)`);
    }

    const rootReadme = readTargetFile('README.md');
    if (!/adlc-herdr|docs\/integrations\/herdr/.test(rootReadme)) {
      failures.push('F23 README.md omits adlc-herdr / docs/integrations/herdr');
    }
    if (!/(?<![./\w-])skills\//.test(rootReadme)) {
      failures.push('F23 README.md omits top-level skills/');
    }
    if (!/\.cursor-plugin\//.test(rootReadme)) {
      failures.push('F23 README.md omits .cursor-plugin/');
    }

    const conventions = readTargetFile('CONVENTIONS.md');
    if (/\.\.\/\.\.\/core\/index\.mjs/.test(conventions) || /packages\/ticket-(?:prune|sync)/.test(conventions)) {
      failures.push('F23 CONVENTIONS.md still contains stale ../../core/index.mjs or packages/ticket-(prune|sync) references');
    }

    const agentsMd = readTargetFile('AGENTS.md');
    if (/plugins\/adlc-gemini\/rails-checker\.mjs|plugins\/adlc-\{[^}]*\bgemini\b[^}]*\}\/rails-checker\.mjs/.test(agentsMd)) {
      failures.push('F23 AGENTS.md still cites nonexistent plugins/adlc-gemini/rails-checker.mjs');
    }

    if (!targetExists('plugins/adlc-claude-code/README.md')) {
      failures.push('F23 plugins/adlc-claude-code/README.md does not exist');
    }

    // 4. Router sync + zero stale adlc-runner / packages/ticket-(prune|sync) across routers, plugins/, skills/
    const genRouters = await importTarget('scripts/router/gen-routers.mjs');
    const filesToScan = new Set([
      targetPath('scripts/router/router-model.mjs'),
      ...genRouters.TARGETS.map((rel) => targetPath(rel)),
      ...walkDocs(targetPath('plugins')),
      ...walkDocs(targetPath('skills')),
    ]);
    for (const abs of filesToScan) {
      if (!existsSync(abs)) continue;
      const text = readFileSync(abs, 'utf8');
      if (/\badlc-runner\s+(?:run|accept|triage|simplify)\b/.test(text)) {
        failures.push(`F24 stale unlinked "adlc-runner <verb>" found in ${abs}`);
      }
      if (/packages\/ticket-(?:prune|sync)\b|packages\/ticket-prune\|ticket-sync/.test(text)) {
        failures.push(`F24 stale deleted "packages/ticket-(prune|sync)" found in ${abs}`);
      }
    }

    // 5. scripts/check-doc-cli-truth.mjs
    if (!targetExists('scripts/check-doc-cli-truth.mjs')) {
      failures.push('F21 scripts/check-doc-cli-truth.mjs does not exist');
    } else {
      const truthRes = runTargetBin('scripts/check-doc-cli-truth.mjs', [], { cwd: targetPath() });
      if (truthRes.status !== 0) {
        failures.push(`F21 scripts/check-doc-cli-truth.mjs exited ${truthRes.status} (stderr=${truthRes.stderr.trim().slice(0, 160)})`);
      }
    }

    assert.deepEqual(failures, [], `Scenario 7b docs/ADRs/routers/truth failures:\n- ${failures.join('\n- ')}`);
  });
});
