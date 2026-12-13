import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '../lib/test-kit.mjs';
import {
  canonicalizePath,
  findInnermostCheckoutRoot,
  hasConflictingToolWorkdirs,
  isPathInside,
  preferInnermostCheckout,
} from '../index.mjs';
import { deepestExistingAncestor, resolveKernelPath } from '../lib/workspace-path.mjs';

const PERF_BUDGET_MS = 5000;

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

function initRepoWithNestedWorktree(t) {
  const base = tmp(t, 'ws-fast-');
  const repo = join(base, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  mkdirSync(join(repo, '.adlc', 'tickets'), { recursive: true });
  writeFileSync(join(repo, '.adlc', 'tickets', '.store.json'), '{"version":1}\n');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const ok = true;\n');
  writeFileSync(join(repo, 'README.md'), '# test\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'init');

  const laneA = join(repo, '.worktrees', 'lane-a');
  git(repo, 'worktree', 'add', '-b', 'lane-a', laneA);
  mkdirSync(join(laneA, 'packages', 'sub'), { recursive: true });
  writeFileSync(join(laneA, 'packages', 'sub', 'item.mjs'), 'export const x = 1;\n');

  const outside = join(base, 'outside');
  mkdirSync(outside, { recursive: true });

  return {
    base,
    baseReal: realpathSync(base),
    repo,
    repoReal: realpathSync(repo),
    laneA,
    laneAReal: realpathSync(laneA),
    outside,
    outsideReal: realpathSync(outside),
  };
}

function measureMs(fn) {
  const t0 = performance.now();
  const value = fn();
  return { value, ms: performance.now() - t0 };
}

test('deepestExistingAncestor and findInnermostCheckoutRoot handle 16KB-132KB nonexistent paths & >256-deep alias repos', (t) => {
  const { base, repo, repoReal, laneA, laneAReal } = initRepoWithNestedWorktree(t);
  const aliasRepo = join(base, 'alias-repo');
  symlinkSync(repo, aliasRepo);

  // Guard checks on empty/non-string input
  assert.equal(deepestExistingAncestor(''), '');
  assert.equal(deepestExistingAncestor('   '), '   ');

  // >64 and >256 levels deep inside symlinked alias repo (formerly failed open at 64/256)
  const deep300 = aliasRepo + '/d'.repeat(300);
  assert.equal(deepestExistingAncestor(deep300), aliasRepo);
  assert.equal(canonicalizePath(deep300), repoReal + '/d'.repeat(300));
  assert.equal(findInnermostCheckoutRoot(deep300), repoReal);
  assert.equal(findInnermostCheckoutRoot(deep300, { preserveSpelling: true }), aliasRepo);
  assert.equal(findInnermostCheckoutRoot(deep300, { allowFileStart: true, preserveSpelling: true }), aliasRepo);

  // 16KB, 64KB, and 132KB nonexistent tails (no stack overflow, fast O(log K))
  for (const reps of [8000, 32000, 65000]) {
    const pRepo = repo + '/a'.repeat(reps);
    const rRepo = measureMs(() => findInnermostCheckoutRoot(pRepo, { allowFileStart: true }));
    assert.equal(rRepo.value, repoReal, `repo ${reps} reps`);
    assert.ok(rRepo.ms < PERF_BUDGET_MS, `repo ${reps} reps took ${rRepo.ms}ms`);

    const pAlias = aliasRepo + '/a'.repeat(reps);
    const rAlias = measureMs(() => findInnermostCheckoutRoot(pAlias, { preserveSpelling: true }));
    assert.equal(rAlias.value, aliasRepo, `alias ${reps} reps`);
    assert.ok(rAlias.ms < PERF_BUDGET_MS, `alias ${reps} reps took ${rAlias.ms}ms`);

    const rCanon = measureMs(() => canonicalizePath(pAlias));
    assert.equal(rCanon.value, repoReal + '/a'.repeat(reps));
    assert.ok(rCanon.ms < PERF_BUDGET_MS, `canon ${reps} reps took ${rCanon.ms}ms`);
  }

  // 132KB inside nested worktree + totally nonexistent root path
  const deepLane = laneA + '/n'.repeat(65000);
  const rLane = measureMs(() => findInnermostCheckoutRoot(deepLane, { allowFileStart: true }));
  assert.equal(rLane.value, laneAReal);
  assert.ok(rLane.ms < PERF_BUDGET_MS);

  const deepMissing = '/definitely-nonexistent-adlc-root-xyz' + '/a'.repeat(65000);
  const rMiss = measureMs(() => findInnermostCheckoutRoot(deepMissing, { allowFileStart: true }));
  assert.equal(rMiss.value, null);
  assert.ok(rMiss.ms < PERF_BUDGET_MS);
});

test('I9-C2-01 deep /a*/../src/frozen.mjs and 132KB alternating dir/.. chains stay fast and accurate', (t) => {
  const { repo, repoReal } = initRepoWithNestedWorktree(t);

  // Exact I9-C2-01 payload (16KB) and 132KB scaled payload
  for (const reps of [8000, 65000]) {
    const p = repo + '/a'.repeat(reps) + '/../src/frozen.mjs';
    const rRoot = measureMs(() => findInnermostCheckoutRoot(p, { allowFileStart: true }));
    assert.equal(rRoot.value, repoReal);
    assert.ok(rRoot.ms < PERF_BUDGET_MS, `I9-C2-01 ${reps} took ${rRoot.ms}ms`);

    const rCanon = measureMs(() => canonicalizePath(p));
    assert.equal(rCanon.value, repoReal + '/a'.repeat(reps - 1) + '/src/frozen.mjs');
    assert.ok(rCanon.ms < PERF_BUDGET_MS);
  }

  // Balanced /a*8000 + /..*8000 + /src/app.mjs resolves to real existing src/app.mjs
  const balanced = repo + '/a'.repeat(8000) + '/..'.repeat(8000) + '/src/app.mjs';
  const rBal = measureMs(() => resolveKernelPath(balanced));
  assert.equal(rBal.value.canonical, join(repoReal, 'src', 'app.mjs'));
  assert.equal(rBal.value.missingDepth, 0);
  assert.ok(rBal.ms < PERF_BUDGET_MS);

  // 132KB alternating nonexistent /a/..
  const altMiss = repo + '/a/..'.repeat(33000) + '/src/frozen.mjs';
  const rAltMiss = measureMs(() => findInnermostCheckoutRoot(altMiss, { allowFileStart: true }));
  assert.equal(rAltMiss.value, repoReal);
  assert.equal(canonicalizePath(altMiss), join(repoReal, 'src', 'frozen.mjs'));
  assert.ok(rAltMiss.ms < PERF_BUDGET_MS, `altMiss took ${rAltMiss.ms}ms`);

  // 132KB alternating existing /src/..
  const altHit = repo + '/src/..'.repeat(22000) + '/src/app.mjs';
  const rAltHit = measureMs(() => findInnermostCheckoutRoot(altHit, { allowFileStart: true }));
  assert.equal(rAltHit.value, repoReal);
  assert.equal(canonicalizePath(altHit), join(repoReal, 'src', 'app.mjs'));
  assert.ok(rAltHit.ms < PERF_BUDGET_MS, `altHit took ${rAltHit.ms}ms`);

  // 132KB alternating DISTINCT nonexistent /a0/../a1/.. (triggers Linux dir-entry cache)
  const parts = [];
  for (let i = 0; i < 14000; i += 1) parts.push(`a${i}/..`);
  const altDistinct = `${repo}/${parts.join('/')}/src/frozen.mjs`;
  const rDistinct = measureMs(() => findInnermostCheckoutRoot(altDistinct, { allowFileStart: true }));
  assert.equal(rDistinct.value, repoReal);
  assert.equal(canonicalizePath(altDistinct), join(repoReal, 'src', 'frozen.mjs'));
  assert.ok(rDistinct.ms < PERF_BUDGET_MS, `altDistinct took ${rDistinct.ms}ms`);
});

test('kernel-order symlink + .. semantics defeat symlink escapes, nested worktree jumps, and forged .git', (t) => {
  const { base, repo, repoReal, laneA, laneAReal, outside, outsideReal } = initRepoWithNestedWorktree(t);

  // 1. sym_inner -> laneA/packages: repo/sym_inner/../target resolves inside laneA!
  const symInner = join(repo, 'sym_inner');
  symlinkSync(join(laneA, 'packages'), symInner);
  assert.equal(canonicalizePath(`${symInner}/../target.mjs`), join(laneAReal, 'target.mjs'));
  assert.equal(findInnermostCheckoutRoot(`${symInner}/../target.mjs`, { allowFileStart: true }), laneAReal);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'sub', 'item.mjs'), { allowFileStart: true }), laneAReal);
  assert.equal(findInnermostCheckoutRoot(symInner, { allowFileStart: true, preserveSpelling: true }), repo);
  assert.equal(findInnermostCheckoutRoot(symInner, { allowFileStart: true, preserveSpelling: false }), laneAReal);

  // 132KB tail past sym_inner/..
  const deepSymInner = `${symInner}/..` + '/z'.repeat(65000);
  const rDeepSym = measureMs(() => findInnermostCheckoutRoot(deepSymInner, { allowFileStart: true }));
  assert.equal(rDeepSym.value, laneAReal);
  assert.ok(rDeepSym.ms < PERF_BUDGET_MS);

  // 2. sym_escape -> outside/sub: repo/sym_escape/../target escapes to outside (null checkout root)
  const outsideSub = join(outside, 'sub');
  mkdirSync(outsideSub, { recursive: true });
  const symEscape = join(repo, 'sym_escape');
  symlinkSync(outsideSub, symEscape);
  assert.equal(canonicalizePath(`${symEscape}/../target.mjs`), join(outsideReal, 'target.mjs'));
  assert.equal(findInnermostCheckoutRoot(`${symEscape}/../target.mjs`, { allowFileStart: true }), null);

  // 3. outside/sym_into_repo -> repo/src: outside/sym_into_repo/../frozen.mjs lands INSIDE repo!
  const symIntoRepo = join(outside, 'sym_into_repo');
  symlinkSync(join(repo, 'src'), symIntoRepo);
  assert.equal(canonicalizePath(`${symIntoRepo}/../frozen.mjs`), join(repoReal, 'frozen.mjs'));
  assert.equal(findInnermostCheckoutRoot(`${symIntoRepo}/../frozen.mjs`, { allowFileStart: true }), repoReal);

  // 4. External symlink pointing to forged .git subdir inside ADLC repo must NOT escape enclosing repo
  const forged = join(repo, 'packages', 'forged');
  mkdirSync(join(forged, '.git'), { recursive: true });
  writeFileSync(join(forged, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forged, '.adlc'), { recursive: true });
  writeFileSync(join(forged, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const extSymForged = join(outside, 'sym_to_forged');
  symlinkSync(forged, extSymForged);
  assert.equal(findInnermostCheckoutRoot(extSymForged), repoReal);
  assert.equal(findInnermostCheckoutRoot(join(extSymForged, 'nested', 'new.mjs'), { allowFileStart: true }), repoReal);

  // 5. Chained & relative symlinks inside symlinked parent
  const symParent = join(base, 'sym_parent');
  symlinkSync(join(repo, 'src'), symParent);
  const relToReadme = join(repo, 'src', 'rel-to-readme');
  symlinkSync('../README.md', relToReadme);
  const relChain2 = join(repo, 'src', 'rel-chain-2');
  symlinkSync('../.worktrees/lane-a/packages', relChain2);
  const relChain1 = join(repo, 'src', 'rel-chain-1');
  symlinkSync('./rel-chain-2', relChain1);
  assert.equal(canonicalizePath(join(symParent, 'rel-to-readme')), join(repoReal, 'README.md'));
  assert.equal(findInnermostCheckoutRoot(join(symParent, 'rel-to-readme'), { allowFileStart: true }), repoReal);
  assert.equal(canonicalizePath(`${symParent}/rel-chain-1/../target.mjs`), join(laneAReal, 'target.mjs'));
  assert.equal(
    findInnermostCheckoutRoot(`${symParent}/rel-chain-1/../target.mjs`, { allowFileStart: true }),
    laneAReal,
  );

  // 6. sym_to_root -> /: repo/sym_to_root/../etc and repo/sym_to_root/etc must NOT resolve to repo
  const symToRoot = join(repo, 'sym_to_root');
  symlinkSync('/', symToRoot);
  assert.equal(canonicalizePath(`${symToRoot}/../etc`), '/etc');
  assert.equal(findInnermostCheckoutRoot(`${symToRoot}/../etc`), null);
  assert.equal(findInnermostCheckoutRoot(join(symToRoot, 'etc')), null);
});

test('dangling symlinks (file, dir, .., deep tail, revisit) follow kernel targets cleanly', (t) => {
  const { base, repo, repoReal, laneA, laneAReal } = initRepoWithNestedWorktree(t);

  // Dangling file symlink in repo pointing into laneA
  const dangFile = join(repo, 'dang-file.mjs');
  symlinkSync(join(laneA, 'packages', 'not-yet.mjs'), dangFile);
  assert.equal(canonicalizePath(dangFile), join(laneAReal, 'packages', 'not-yet.mjs'));
  assert.equal(findInnermostCheckoutRoot(dangFile, { allowFileStart: true }), laneAReal);
  assert.equal(findInnermostCheckoutRoot(dangFile, { allowFileStart: false }), laneAReal);
  assert.equal(preferInnermostCheckout(repo, [dangFile], { allowFileStart: true }), laneAReal);

  // Dangling dir symlink + .. + deep tail
  const dangDir = join(repo, 'dang-dir');
  symlinkSync(join(laneA, 'packages', 'missing-dir'), dangDir);
  assert.equal(canonicalizePath(join(dangDir, 'a', 'b', 'c.mjs')), join(laneAReal, 'packages', 'missing-dir', 'a', 'b', 'c.mjs'));
  assert.equal(findInnermostCheckoutRoot(join(dangDir, 'a', 'b', 'c.mjs'), { allowFileStart: true }), laneAReal);
  assert.equal(canonicalizePath(`${dangDir}/../sibling.mjs`), join(laneAReal, 'packages', 'sibling.mjs'));
  assert.equal(findInnermostCheckoutRoot(`${dangDir}/../sibling.mjs`, { allowFileStart: true }), laneAReal);

  // Relative dangling symlink inside symlinked parent
  const symParent = join(base, 'sym-src');
  symlinkSync(join(repo, 'src'), symParent);
  const relDang = join(repo, 'src', 'rel-dangling');
  symlinkSync('../.worktrees/lane-a/packages/nonexistent/file.mjs', relDang);
  assert.equal(
    canonicalizePath(join(symParent, 'rel-dangling')),
    join(laneAReal, 'packages', 'nonexistent', 'file.mjs'),
  );
  assert.equal(findInnermostCheckoutRoot(join(symParent, 'rel-dangling'), { allowFileStart: true }), laneAReal);

  // Legitimate revisit (dang/../dang/x) consumes input so rem.length strictly decreases — must NOT loop!
  const dangSelfParent = join(repo, 'dang-revisit');
  symlinkSync(join(repo, 'missing-slot'), dangSelfParent);
  const revisit = resolveKernelPath(`${dangSelfParent}/../dang-revisit/x`);
  assert.equal(revisit.looped, false);
  assert.equal(revisit.canonical, join(repoReal, 'missing-slot', 'x'));
  assert.equal(findInnermostCheckoutRoot(`${dangSelfParent}/../dang-revisit/x`, { allowFileStart: true }), repoReal);
});

test('ELOOP cycles (self, 2-cycle, expanding, relative ../ + 130KB tail, 12k live-sym/..) terminate bounded & safely', (t) => {
  const { repo, repoReal } = initRepoWithNestedWorktree(t);

  // 1. Self-loop
  const selfLoop = join(repo, 'loop-self');
  symlinkSync('loop-self', selfLoop);
  const rSelf = resolveKernelPath(selfLoop);
  assert.equal(rSelf.looped, true);
  assert.equal(findInnermostCheckoutRoot(selfLoop, { allowFileStart: true }), repoReal);
  assert.equal(findInnermostCheckoutRoot(selfLoop, { allowFileStart: false }), repoReal);

  // 2. 2-cycle
  const cycA = join(repo, 'cyc-a');
  const cycB = join(repo, 'cyc-b');
  symlinkSync('cyc-b', cycA);
  symlinkSync('cyc-a', cycB);
  const rCyc = resolveKernelPath(join(cycA, 'sub', 'file.mjs'));
  assert.equal(rCyc.looped, true);
  assert.equal(findInnermostCheckoutRoot(join(cycA, 'sub', 'file.mjs'), { allowFileStart: true }), repoReal);

  // 3. Expanding loop
  const grow = join(repo, 'loop-grow');
  symlinkSync('loop-grow/sub', grow);
  const rGrow = resolveKernelPath(join(grow, 'leaf'));
  assert.equal(rGrow.looped, true);
  assert.equal(findInnermostCheckoutRoot(join(grow, 'leaf'), { allowFileStart: true }), repoReal);

  // 4. Relative ../ loop + 130KB tail and expanding relative ../ loop + 130KB tail
  const relLoop = join(repo, 'loop-rel');
  symlinkSync('../repo/loop-rel', relLoop);
  const relLoopDeep = relLoop + '/x'.repeat(65000);
  const rRelLoop = measureMs(() => {
    const k = resolveKernelPath(relLoopDeep);
    const root = findInnermostCheckoutRoot(relLoopDeep, { allowFileStart: true });
    return { k, root };
  });
  assert.equal(rRelLoop.value.k.looped, true);
  assert.equal(rRelLoop.value.root, repoReal);
  assert.ok(rRelLoop.ms < PERF_BUDGET_MS, `relLoopDeep took ${rRelLoop.ms}ms`);

  const relGrow = join(repo, 'loop-rel-grow');
  symlinkSync('../repo/loop-rel-grow/sub', relGrow);
  const relGrowDeep = relGrow + '/y'.repeat(65000);
  const rRelGrow = measureMs(() => {
    const k = resolveKernelPath(relGrowDeep);
    const root = findInnermostCheckoutRoot(relGrowDeep, { allowFileStart: true });
    return { k, root };
  });
  assert.equal(rRelGrow.value.k.looped, true);
  assert.equal(rRelGrow.value.root, repoReal);
  assert.ok(rRelGrow.ms < PERF_BUDGET_MS, `relGrowDeep took ${rRelGrow.ms}ms`);

  // 5. 12k live-symlink/.. oscillations hit MAX_SYMLINK_HOPS immediately
  const liveSym = join(repo, 'sym-src');
  symlinkSync('src', liveSym);
  const osc = repo + '/sym-src/..'.repeat(12000) + '/README.md';
  const rOsc = measureMs(() => resolveKernelPath(osc));
  assert.equal(rOsc.value.looped, true);
  assert.ok(rOsc.ms < PERF_BUDGET_MS, `liveSym osc took ${rOsc.ms}ms`);
});

test('edge cases: root /, /..*30000, ENAMETOOLONG 5KB segment, NUL byte, file+deep tail, relative paths & workdir conflicts', (t) => {
  const { repo, repoReal, laneA, laneAReal } = initRepoWithNestedWorktree(t);

  // Root / and /.. * 30000
  assert.equal(canonicalizePath('/'), '/');
  assert.equal(deepestExistingAncestor('/'), '/');
  assert.equal(findInnermostCheckoutRoot('/'), null);

  const manyDotDot = '/..'.repeat(30000);
  const rDotDot = measureMs(() => ({
    canon: canonicalizePath(manyDotDot),
    root: findInnermostCheckoutRoot(manyDotDot),
  }));
  assert.equal(rDotDot.value.canon, '/');
  assert.equal(rDotDot.value.root, null);
  assert.ok(rDotDot.ms < PERF_BUDGET_MS);

  // ENAMETOOLONG 5KB single segment
  const longSeg = join(repo, 'x'.repeat(5000));
  assert.equal(deepestExistingAncestor(longSeg), repo);
  assert.equal(findInnermostCheckoutRoot(longSeg, { allowFileStart: true }), repoReal);
  assert.equal(findInnermostCheckoutRoot(longSeg, { allowFileStart: false }), repoReal);

  // NUL byte in segment does not throw
  const withNul = join(repo, 'bad\0seg', 'leaf');
  assert.equal(findInnermostCheckoutRoot(withNul, { allowFileStart: true }), repoReal);

  // Existing file + deep nonexistent tail (allowFileStart true & false)
  const fileDeep = join(repo, 'README.md') + '/a'.repeat(8000);
  const rFileTrue = measureMs(() => findInnermostCheckoutRoot(fileDeep, { allowFileStart: true }));
  const rFileFalse = measureMs(() => findInnermostCheckoutRoot(fileDeep, { allowFileStart: false }));
  assert.equal(rFileTrue.value, repoReal);
  assert.equal(rFileFalse.value, repoReal);
  assert.ok(rFileTrue.ms < PERF_BUDGET_MS && rFileFalse.ms < PERF_BUDGET_MS);

  // Relative paths & hasConflictingToolWorkdirs with kernel-order symlink/..
  const symInner = join(repo, 'sym_lane');
  symlinkSync(join(laneA, 'packages'), symInner);
  assert.equal(
    hasConflictingToolWorkdirs({ Cwd: 'sym_lane/..', cwd: laneA }, repo),
    false,
    'sym_lane/.. resolves to laneA in kernel order, matching laneA',
  );
  assert.equal(
    hasConflictingToolWorkdirs({ Cwd: 'sym_lane/..', workdir: '.' }, repo),
    true,
    'sym_lane/.. resolves to laneA, conflicting with repo "."',
  );
  assert.equal(isPathInside(`${symInner}/../file.mjs`, laneAReal), true);
  assert.equal(canonicalizePath(''), realpathSync(process.cwd()));
});

test('rememberedRoots stays fail-closed when the remembered root vanishes and stays O(1)/bounded on 132KB tails', (t) => {
  const parent = tmp(t, 'ws-fast-rem-');
  const parentReal = realpathSync(parent);
  const root = join(parent, 'repo');
  const rootReal = join(parentReal, 'repo');
  const aliasParent = join(parent, 'alias-parent');
  symlinkSync(parent, aliasParent);
  const remembered = new Set([rootReal]);

  // Direct nonexistent remembered root, nested child, and 132KB deep tail under vanished root
  assert.equal(findInnermostCheckoutRoot(root, { rememberedRoots: remembered }), rootReal);
  assert.equal(findInnermostCheckoutRoot(join(root, 'src', 'a.mjs'), { rememberedRoots: remembered, allowFileStart: true }), rootReal);
  const deepUnderVanished = root + '/a'.repeat(65000);
  const rHit = measureMs(() => findInnermostCheckoutRoot(deepUnderVanished, { rememberedRoots: remembered }));
  assert.equal(rHit.value, rootReal);
  assert.ok(rHit.ms < PERF_BUDGET_MS, `132KB tail under vanished remembered root took ${rHit.ms.toFixed(1)}ms`);

  // preserveSpelling: true preserves symlinked parent spelling on vanished remembered root
  assert.equal(
    findInnermostCheckoutRoot(join(aliasParent, 'repo', 'sub'), { rememberedRoots: remembered, preserveSpelling: true }),
    join(aliasParent, 'repo'),
  );

  // Outer existing ADLC repo still takes precedence over vanished deeper remembered path
  const outer = join(parent, 'outer');
  mkdirSync(join(outer, '.adlc'), { recursive: true });
  writeFileSync(join(outer, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const outerReal = realpathSync(outer);
  const innerVanished = join(outerReal, 'vanished-inner');
  assert.equal(
    findInnermostCheckoutRoot(join(outer, 'vanished-inner', 'a.mjs'), {
      rememberedRoots: new Set([innerVanished]),
      allowFileStart: true,
    }),
    outerReal,
  );

  // 132KB nonexistent miss with rememberedRoots stays well under PERF_BUDGET_MS
  const deepMiss = join(parent, 'plain') + '/a'.repeat(65000);
  const rMiss = measureMs(() => findInnermostCheckoutRoot(deepMiss, { rememberedRoots: remembered }));
  assert.equal(rMiss.value, null);
  assert.ok(rMiss.ms < PERF_BUDGET_MS, `132KB miss with rememberedRoots took ${rMiss.ms.toFixed(1)}ms`);
});

