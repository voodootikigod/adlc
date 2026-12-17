// F17 regression tests for autopilot: canonical trust-roots.json denylist loading
// (with fail-closed corrupt JSON & legacy fallback), shaping-prompt trust-root paths,
// and provider normalization delegation to @adlc/core (fail-closed on bare agy/antigravity).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitRepo } from '@adlc/core/test-kit';
import { buildDenylist, DenylistError, CORE_TRUST_ROOTS_JSON_PATH } from '../lib/denylist.mjs';
import { loadDenylist } from '../lib/selection.mjs';
import { SHAPING_PROMPT } from '../lib/shaping-prompt.mjs';
import { normalizeProvider, attest, ReviewError } from '../lib/review.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');

test('buildDenylist and loadDenylist prefer canonical packages/core/trust-roots.json at BASE_OID, cover .gitattributes, and fail closed on corrupt JSON', async (t) => {
  const realJson = readFileSync(join(REPO_ROOT, CORE_TRUST_ROOTS_JSON_PATH), 'utf8');
  const dl = buildDenylist({ trustRootsJsonText: realJson });
  assert.equal(dl.matches('.gitattributes'), true);
  assert.equal(dl.matches('packages/tickets/lib/store.mjs'), true);
  assert.equal(dl.matches('packages/hook-engine/lib/core.mjs'), true);
  assert.equal(dl.matches('packages/core/trust-roots.json'), true);

  // Corrupt canonical JSON MUST fail closed (never fall back to legacy lists)
  assert.throws(
    () => buildDenylist({ trustRootsJsonText: '{broken', trustRootsModuleText: 'x', railsGuardCiText: 'y' }),
    (err) => err instanceof DenylistError && err.code === 'denylist-source-unparseable',
  );

  // Real git repo at BASE_OID with canonical trust-roots.json only (no legacy JS files needed)
  const { dir: repoRoot, git } = gitRepo(t, { prefix: 'ap-denylist-json-' });
  mkdirSync(join(repoRoot, 'packages', 'core'), { recursive: true });
  writeFileSync(join(repoRoot, CORE_TRUST_ROOTS_JSON_PATH), realJson);
  git('add', '-A');
  git('commit', '-q', '-m', 'seed canonical trust-roots');
  const baseOid = git('rev-parse', 'HEAD').trim();

  const ctx = {
    repoRoot,
    baseOid,
    config: { autopilot: { protectedPathsExtra: ['custom/secret/**'] } },
    git: {
      local: async (cwd, args) => {
        try {
          return { status: 0, stdout: execFileSync('git', args, { cwd, encoding: 'utf8' }), stderr: '' };
        } catch (e) {
          return { status: e.status ?? 1, stdout: e.stdout?.toString?.() ?? '', stderr: e.stderr?.toString?.() ?? '' };
        }
      },
    },
  };
  const loaded = await loadDenylist({ ctx });
  assert.equal(loaded.matches('.gitattributes'), true);
  assert.equal(loaded.matches('custom/secret/key.txt'), true);
  assert.equal(loaded.matches('packages/core/trust-roots.json'), true);
});

test('SHAPING_PROMPT lists current canonical protected paths instead of deleted Wave-1A packages', () => {
  const prompt = SHAPING_PROMPT({ issueUrl: 'https://github.com/org/repo/issues/1', fencedBody: '<data>' });
  assert.doesNotMatch(prompt, /packages\/ticket-prune\/\*\*/);
  assert.doesNotMatch(prompt, /packages\/ticket-sync\/\*\*/);
  assert.match(prompt, /packages\/tickets\/\*\*/);
  assert.match(prompt, /packages\/hook-engine\/\*\*/);
  assert.match(prompt, /packages\/fleet\/lib\/ticket-prune\/\*\*/);
  assert.match(prompt, /packages\/fleet\/bin\/ticket-prune\.mjs/);
  assert.match(prompt, /packages\/fleet\/bin\/ticket-sync\.mjs/);
  assert.match(prompt, /\.gitattributes/);
});

test('review.mjs normalizeProvider fails closed on ambiguous routers and attest() rejects ambiguous provider before spawning', async () => {
  assert.equal(normalizeProvider('agy'), '');
  assert.equal(normalizeProvider('antigravity'), '');
  assert.equal(normalizeProvider('jetski'), '');
  assert.equal(normalizeProvider('agy', { model: 'Claude Sonnet 4.6 (Thinking)' }), 'anthropic');
  assert.equal(normalizeProvider('agy', { model: 'Gemini 3.5 Flash (Medium)' }), 'google');

  const reviewSrc = readFileSync(join(HERE, '..', 'lib', 'review.mjs'), 'utf8');
  assert.doesNotMatch(reviewSrc, /createHash/, 'dead createHash/sha256 reference must be removed');

  let spawned = false;
  const oid = 'a'.repeat(40);
  const ctx = {
    pinned: { adlc: '/usr/bin/adlc' },
    env: { base: {} },
    key: 'k'.repeat(64),
    local: { model: null },
    config: { autopilot: { reviewProvider: 'agy', authorProvider: 'anthropic' } },
    git: {
      localOut: async () => oid,
      local: async () => ({ status: 0, stdout: '', stderr: '' }),
    },
    spawn: async () => { spawned = true; return { status: 0, stdout: '{}', stderr: '' }; },
  };
  await assert.rejects(
    () => attest({ ctx, cwd: '/tmp', ticketId: 'T-01J00000000000000000000001', baseOid: oid, reviewedHead: oid }),
    (err) => err instanceof ReviewError && err.code === 'ambiguous-provider',
  );
  assert.equal(spawned, false, 'attest() must fail closed before spawning record-cross-model');
});
