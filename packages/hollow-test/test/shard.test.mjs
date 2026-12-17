// hollow-test/test/shard.test.mjs
// Tests for deterministic diff sharding (unit helpers + real hollow-test CLI).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmp } from '@adlc/core/test-kit';
import {
  DEFAULT_MAX_FILES_PER_SHARD,
  DEFAULT_MAX_SHARDS,
  parseShardSpec,
  shardIndexForPath,
  selectShardFiles,
  planShards,
} from '../lib/shard.mjs';

const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(PKG_DIR, 'bin', 'hollow-test.mjs');

function initRepo(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  return git;
}

function runHollow(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe('parseShardSpec', () => {
  it('parses valid 1-based <index>/<total> specs with optional whitespace', () => {
    assert.deepEqual(parseShardSpec('1/1'), { index: 1, total: 1 });
    assert.deepEqual(parseShardSpec(' 2/5 '), { index: 2, total: 5 });
    assert.deepEqual(parseShardSpec('20/20'), { index: 20, total: 20 });
  });

  it('rejects non-strings, zero/negative numbers, non-integers, and index > total', () => {
    for (const bad of [undefined, null, 12]) {
      assert.throws(() => parseShardSpec(bad), /must be "<index>\/<total>"/, `expected type error message for ${JSON.stringify(bad)}`);
    }
    for (const bad of ['', '0/2', '1/0', '3/2', '-1/2', '1/-2', 'abc', '1.5/3', '1/2/3', '9007199254740999/9007199254741000']) {
      assert.throws(() => parseShardSpec(bad), Error, `expected throw for ${JSON.stringify(bad)}`);
    }
  });
});

describe('shardIndexForPath and selectShardFiles', () => {
  it('is deterministic, 1-based, normalizes Windows backslashes, and rejects invalid totals', () => {
    assert.equal(shardIndexForPath('packages/core/lib/a.mjs', 1), 1);
    const a = shardIndexForPath('packages/core/lib/a.mjs', 7);
    const b = shardIndexForPath('packages\\core\\lib\\a.mjs', 7);
    assert.equal(a, b);
    assert.ok(a >= 1 && a <= 7);
    assert.throws(() => shardIndexForPath('a.mjs', 0), Error);
    assert.throws(() => shardIndexForPath('a.mjs', 1.5), Error);
  });

  it('partitions files into mutually disjoint subsets whose union is the full set', () => {
    const files = Array.from({ length: 60 }, (_, i) => `packages/pkg-${i % 5}/lib/mod-${i}.mjs`);
    const seen = new Map();
    for (let index = 1; index <= 6; index += 1) {
      const subset = selectShardFiles(files, { index, total: 6 });
      for (const file of subset) {
        assert.equal(seen.has(file), false, `${file} appeared in multiple shards`);
        seen.set(file, index);
      }
    }
    assert.equal(seen.size, files.length);
    assert.deepEqual(selectShardFiles(files, null), files);
    assert.deepEqual(selectShardFiles(files, { index: 1, total: 1 }), files);
    assert.deepEqual(selectShardFiles(null, { index: 1, total: 2 }), []);
  });
});

describe('planShards', () => {
  it('validates knobs and keeps small, slow, or nothing diffs single-sharded', () => {
    assert.equal(DEFAULT_MAX_FILES_PER_SHARD, 14);
    assert.equal(DEFAULT_MAX_SHARDS, 48);
    assert.throws(() => planShards({ kind: 'nothing' }, { maxFilesPerShard: 0 }), Error);
    assert.throws(() => planShards({ kind: 'nothing' }, { maxShards: 0 }), Error);

    assert.deepEqual(planShards({ kind: 'nothing', skipped: [] }), { total: 1, shards: [1] });
    assert.deepEqual(planShards({ kind: 'slow', testCmd: 'x', max: 3, uncovered: ['a.mjs'], skipped: [] }), { total: 1, shards: [1] });

    const smallFast = { kind: 'fast', files: Array.from({ length: 14 }, (_, i) => `packages/x/lib/f${i}.mjs`) };
    assert.deepEqual(planShards(smallFast), { total: 1, shards: [1] });
    assert.deepEqual(planShards({ kind: 'fast', files: ['a.mjs', 'b.mjs'] }, { maxShards: 1, maxFilesPerShard: 1 }), { total: 1, shards: [1] });
  });

  it('scales large fast diffs across bounded parallel shards covering every file', () => {
    const files = Array.from({ length: 45 }, (_, i) => `packages/pkg${i % 3}/lib/file-${i}.mjs`);
    const plan = planShards({ kind: 'fast', files }, { maxFilesPerShard: 8, maxShards: 10 });
    assert.ok(plan.total >= 2 && plan.total <= 10, `expected bounded total, got ${plan.total}`);
    assert.ok(plan.shards.length > 0 && plan.shards.length <= plan.total);

    const covered = new Set();
    for (const index of plan.shards) {
      const subset = selectShardFiles(files, { index, total: plan.total });
      assert.ok(subset.length > 0, `planned shard ${index} must be non-empty`);
      for (const f of subset) covered.add(f);
    }
    assert.equal(covered.size, files.length);
  });
});

describe('CLI: hollow-test --shard end-to-end', () => {
  it('fails closed on invalid --shard specs', (t) => {
    const dir = tmp(t, 'ht-shard-bad-');
    const git = initRepo(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.mjs'), 'export const a = (x) => x + 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');

    const bad = runHollow(['--test-cmd', 'node -e "process.exit(0)"', '--shard', '3/2'], dir);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /1 <= index <= total/);

    const zero = runHollow(['--test-cmd', 'node -e "process.exit(0)"', '--shard', '0/2'], dir);
    assert.equal(zero.status, 1);
    assert.match(zero.stderr, /positive integers/);
  });

  it('prosecutes only the requested shard, fast-exits 0 on empty shards, and enforces #657 per shard', (t) => {
    const dir = tmp(t, 'ht-shard-cli-');
    const git = initRepo(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'test'), { recursive: true });

    // Pick filenames that deterministically land in shard 1/2 vs shard 2/2.
    let f1 = null;
    let f2 = null;
    for (let i = 0; i < 100 && (!f1 || !f2); i += 1) {
      const candidate = `src/mod_${i}.mjs`;
      const s = shardIndexForPath(candidate, 2);
      if (s === 1 && !f1) f1 = candidate;
      if (s === 2 && !f2) f2 = candidate;
    }
    assert.ok(f1 && f2);

    // Put TWO files in shard 1 to verify per-shard #657 enforcement, and ONE file in shard 2.
    let f1b = null;
    for (let i = 200; i < 300 && !f1b; i += 1) {
      const candidate = `src/mod_${i}.mjs`;
      if (shardIndexForPath(candidate, 2) === 1) f1b = candidate;
    }
    assert.ok(f1b);

    writeFileSync(join(dir, f1), 'export const fn1 = (x) => x > 0;\n');
    writeFileSync(join(dir, f1b), 'export const fn1b = (x) => x > 1;\n');
    writeFileSync(join(dir, f2), 'export const fn2 = (x) => x > 2;\n');
    writeFileSync(join(dir, 'test', 'all.test.mjs'), [
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      `import { fn1 } from '../${f1}';`,
      `import { fn1b } from '../${f1b}';`,
      "test('shard 1 covered', () => { assert.equal(fn1(1), true); assert.equal(fn1(0), false); assert.equal(fn1b(2), true); assert.equal(fn1b(1), false); });",
      '',
    ].join('\n'));
    git('add', '-A');
    git('commit', '-q', '-m', 'init');

    // Touch all three files; only shard 1 has behavioral assertions (shard 2's fn2 is untested!).
    writeFileSync(join(dir, f1), 'export const fn1 = (x) => x >= 1;\n');
    writeFileSync(join(dir, f1b), 'export const fn1b = (x) => x >= 2;\n');
    writeFileSync(join(dir, f2), 'export const fn2 = (x) => x >= 3;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'change all 3');

    // Shard 1/2 prosecutes f1 and f1b -> KILLED (exit 0), ignoring untested f2 in shard 2/2.
    const s1 = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node --test test/all.test.mjs', '--max', '4', '--shard', '1/2', '--json'], dir);
    assert.equal(s1.status, 0, `shard 1/2 failed:\nstdout:${s1.stdout}\nstderr:${s1.stderr}`);
    const s1Json = JSON.parse(s1.stdout);
    assert.ok(s1Json.mutants.some((r) => r.file === f1 && r.status === 'killed'));
    assert.ok(s1Json.mutants.some((r) => r.file === f1b && r.status === 'killed'));
    assert.equal(s1Json.mutants.some((r) => r.file === f2), false);

    // Shard 1/2 still fails closed (#657) if --max 1 starves f1b within shard 1.
    const s1Starved = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node --test test/all.test.mjs', '--max', '1', '--shard', '1/2'], dir);
    assert.equal(s1Starved.status, 1);
    assert.match(s1Starved.stderr, /received no mutation budget/);

    // Shard 2/2 prosecutes f2 -> SURVIVED (exit 2), catching the untested file.
    const s2 = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node --test test/all.test.mjs', '--max', '4', '--shard', '2/2'], dir);
    assert.equal(s2.status, 2, `shard 2/2 expected exit 2, got ${s2.status}\nstdout:${s2.stdout}\nstderr:${s2.stderr}`);

    // An empty shard exits 0 cleanly without running baseline (even with failing test-cmd).
    let emptyShard = null;
    const totalEmptyTest = 10;
    const occupied = new Set([f1, f1b, f2].map((f) => shardIndexForPath(f, totalEmptyTest)));
    for (let k = 1; k <= totalEmptyTest; k += 1) {
      if (!occupied.has(k)) { emptyShard = k; break; }
    }
    assert.ok(emptyShard !== null);
    const emptyJson = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node -e "process.exit(9)"', '--shard', `${emptyShard}/${totalEmptyTest}`, '--json'], dir);
    assert.equal(emptyJson.status, 0, `empty shard expected 0:\nstdout:${emptyJson.stdout}\nstderr:${emptyJson.stderr}`);
    assert.deepEqual(JSON.parse(emptyJson.stdout).shard, { index: emptyShard, total: totalEmptyTest });

    const emptyText = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node -e "process.exit(9)"', '--shard', `${emptyShard}/${totalEmptyTest}`], dir);
    assert.equal(emptyText.status, 0);
    assert.match(emptyText.stdout, /no eligible files to mutate/);
  });

  it('fast-exits 0 on an empty shard when the diff has exactly 1 eligible file', (t) => {
    const dir = tmp(t, 'ht-shard-one-');
    const git = initRepo(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    const file = 'src/only.mjs';
    writeFileSync(join(dir, file), 'export const v = (x) => x + 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');

    writeFileSync(join(dir, file), 'export const v = (x) => x + 2;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'modify single file');

    const active = shardIndexForPath(file, 2);
    const other = active === 1 ? 2 : 1;
    const res = runHollow(['--base', 'HEAD~1', '--test-cmd', 'node -e "process.exit(9)"', '--shard', `${other}/2`, '--json'], dir);
    assert.equal(res.status, 0, `expected exit 0 for single-file empty shard:\nstdout:${res.stdout}\nstderr:${res.stderr}`);
    assert.equal(JSON.parse(res.stdout).mutants.length, 0);
  });
});
