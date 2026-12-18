import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS_DIR = join(ROOT, '.github/workflows');

function git(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

test('all .github/workflows/*.yml forbid bare workspace `run: npm install` or `run: npm ci`', () => {
  const files = readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  assert.ok(files.length >= 6, 'expected repository workflow files');

  const violations = [];
  for (const file of files) {
    const lines = readFileSync(join(WORKFLOWS_DIR, file), 'utf8').split(/\r?\n/);
    lines.forEach((raw, idx) => {
      const stripped = raw.replace(/#.*$/, '').trim();
      // Ignore global tool installs (`npm install -g ...`) and safe `--ignore-scripts`.
      if (/\bnpm\s+(?:install|ci)\b/.test(stripped)) {
        if (/\bnpm\s+install\s+-g\b/.test(stripped)) return;
        if (stripped.includes('--ignore-scripts')) return;
        violations.push(`${file}:${idx + 1}: ${stripped}`);
      }
    });
  }
  assert.deepEqual(
    violations,
    [],
    `workspace npm install/ci without --ignore-scripts:\n${violations.join('\n')}`
  );
});

test('ci.yml mutation-gate runs npm ci --ignore-scripts + selective npm rebuild for all lockfile install-script deps', () => {
  const ciText = readFileSync(join(WORKFLOWS_DIR, 'ci.yml'), 'utf8');
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));

  const installScriptPkgs = new Set();
  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath || !meta?.hasInstallScript) continue;
    const match = pkgPath.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/);
    if (match) installScriptPkgs.add(match[1]);
  }
  assert.ok(installScriptPkgs.size > 0, 'lockfile should have native install-script packages');

  const mutIdx = ciText.indexOf('\n  mutation-gate:');
  assert.ok(mutIdx !== -1, 'ci.yml must define mutation-gate job');
  const mutJob = ciText.slice(mutIdx);
  assert.match(mutJob, /npm ci --ignore-scripts/, 'mutation-gate must run npm ci --ignore-scripts');

  const rebuildMatch = mutJob.match(/npm rebuild ([^\n]+)/);
  assert.ok(rebuildMatch, 'mutation-gate must run selective npm rebuild');
  const rebuilt = new Set(rebuildMatch[1].trim().split(/\s+/));
  for (const pkg of installScriptPkgs) {
    assert.ok(rebuilt.has(pkg), `mutation-gate npm rebuild allowlist must include ${pkg}`);
  }
});

test('ci.yml rails-guard job materializes trusted-base worktree and runs every privileged gate from $TRUSTED_BASE_DIR', () => {
  const ciText = readFileSync(join(WORKFLOWS_DIR, 'ci.yml'), 'utf8');
  const start = ciText.indexOf('\n  rails-guard:');
  const end = ciText.indexOf('\n  mutation-gate:');
  assert.ok(start !== -1 && end > start, 'rails-guard job block must exist before mutation-gate');
  const job = ciText.slice(start, end);

  assert.match(job, /id:\s*trusted-base/);
  assert.match(job, /git worktree add --detach "\$trusted_dir" "\$DIFF_BASE"/);
  assert.match(job, /working-directory:\s*\$\{\{\s*steps\.trusted-base\.outputs\.dir\s*\}\}/);
  assert.match(job, /git -C "\$TRUSTED_BASE_DIR" diff --name-only HEAD --/);

  for (const script of [
    'scripts/toolkit-floor-check.mjs',
    'scripts/rails-guard-ci.mjs',
    'scripts/guard-findings-ledger-append-only.mjs',
    'scripts/check-reviewer-directed-comments.mjs',
  ]) {
    assert.ok(
      job.includes(`"$TRUSTED_BASE_DIR"/${script}`),
      `rails-guard must execute trusted-base copy of ${script}`
    );
    assert.ok(
      !job.includes(`node ${script}`),
      `rails-guard must NOT execute PR-branch copy of ${script}`
    );
  }
});

test('live trusted-base execution catches a PR that neuters scripts/rails-guard-ci.mjs to exit(0)', (t) => {
  const workspace = tmp(t, 'adlc-trusted-base-ci-');
  const repo = join(workspace, 'repo');
  const trustedBase = join(workspace, 'trusted-base');
  mkdirSync(repo, { recursive: true });

  // Seed a minimal repo with the real wrapper + packages/core + packages/rails-guard + packages/tickets.
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);

  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'packages'), { recursive: true });
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });

  cpSync(join(ROOT, 'scripts/rails-guard-ci.mjs'), join(repo, 'scripts/rails-guard-ci.mjs'));
  cpSync(join(ROOT, 'packages/core'), join(repo, 'packages/core'), {
    recursive: true,
    filter: (src) => !src.includes(`${join('packages', 'core', 'test')}`),
  });
  cpSync(join(ROOT, 'packages/tickets'), join(repo, 'packages/tickets'), {
    recursive: true,
    filter: (src) => !src.includes(`${join('packages', 'tickets', 'test')}`),
  });
  cpSync(join(ROOT, 'packages/rails-guard'), join(repo, 'packages/rails-guard'), {
    recursive: true,
    filter: (src) => !src.includes(`${join('packages', 'rails-guard', 'test')}`),
  });
  writeFileSync(
    join(repo, '.adlc/tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 'Frozen rail test', status: 'in_progress', rails: ['src/frozen.mjs'] }] }, null, 2) + '\n'
  );
  writeFileSync(join(repo, 'src/frozen.mjs'), 'export const safe = true;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'base']);

  // PR branch neuters scripts/rails-guard-ci.mjs AND modifies the frozen rail.
  git(repo, ['checkout', '-q', '-b', 'pr-attack']);
  writeFileSync(join(repo, 'scripts/rails-guard-ci.mjs'), '#!/usr/bin/env node\nprocess.exit(0);\n');
  writeFileSync(join(repo, 'src/frozen.mjs'), 'export const safe = false;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'attack']);

  // Symlink workspace node_modules into both repo and materialized trusted-base worktree.
  symlinkSync(join(ROOT, 'node_modules'), join(repo, 'node_modules'));
  git(repo, ['worktree', 'add', '--detach', trustedBase, 'main']);
  symlinkSync(join(ROOT, 'node_modules'), join(trustedBase, 'node_modules'));

  const untrusted = spawnSync(process.execPath, [join(repo, 'scripts/rails-guard-ci.mjs'), 'main'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, RAILS_BASE: '', BASE_REF: '', GITHUB_EVENT_PATH: '', ADLC_PR_REVIEWS: '' },
  });
  assert.equal(untrusted.status, 0, 'untrusted PR-branch script bypasses the check (exit 0)');

  const trusted = spawnSync(process.execPath, [join(trustedBase, 'scripts/rails-guard-ci.mjs'), 'main'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, RAILS_BASE: '', BASE_REF: '', GITHUB_EVENT_PATH: '', ADLC_PR_REVIEWS: '' },
  });
  assert.equal(trusted.status, 2, `trusted-base script catches the attack and exits 2 (stdout=${trusted.stdout} stderr=${trusted.stderr})`);
});

test('cross-model-gate.yml hardens trigger, install, PR fetch SHA verification, credential isolation, and retry refspec', () => {
  const wf = readFileSync(join(WORKFLOWS_DIR, 'cross-model-gate.yml'), 'utf8');

  // 1. Trigger includes edited alongside all 3 default pull_request_target types.
  const typesMatch = wf.match(/pull_request_target:\s*\n\s*branches:\s*\[main\]\s*\n\s*types:\s*\[([^\]]+)\]/);
  assert.ok(typesMatch, 'pull_request_target must declare explicit types');
  const types = new Set(typesMatch[1].split(',').map((s) => s.trim()));
  for (const requiredType of ['opened', 'synchronize', 'reopened', 'edited']) {
    assert.ok(types.has(requiredType), `pull_request_target.types must include ${requiredType}`);
  }

  // 2. --ignore-scripts on npm ci.
  assert.match(wf, /^\s*run:\s*npm ci --ignore-scripts\s*$/m);

  // 3. Explicit PR ref fetch + fetched_sha == PR_HEAD verification (no bare SHA fetch).
  assert.match(wf, /\+refs\/pull\/\$\{PR_NUMBER\}\/head:refs\/remotes\/origin\/pr-\$\{PR_NUMBER\}-head/);
  assert.match(wf, /if \[ "\$fetched_sha" != "\$PR_HEAD" \]; then/);
  assert.doesNotMatch(wf, /git fetch --no-tags origin "\$PR_HEAD"/);

  // 4. Zero ~/.gitconfig credential writes; scoped in-memory GIT_CONFIG_COUNT=1 + unset before mirror.
  assert.doesNotMatch(wf, /git config --global/);
  assert.match(wf, /unset ATTESTATION_PUSH_TOKEN/);
  assert.match(wf, /\(unset auth_header && cd \.\/_pr && node/);
  assert.match(wf, /GIT_CONFIG_COUNT=1[\s\S]*GIT_CONFIG_KEY_0="http\.https:\/\/github\.com\/\.extraheader"/);

  // 5. Retry fetch updates remote-tracking ref explicitly before reset --hard.
  assert.match(wf, /git -C \.\/_attestations fetch origin adlc-attestations:refs\/remotes\/origin\/adlc-attestations/);
});
