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

test('R2-B2: allowFileStart + preserveSpelling keeps symlink spelling across missingDepth 0, 1, 2', (t) => {
  const { base, repo, laneA } = initRepoWithNestedWorktree(t);
  const aliasRepo = join(base, 'alias-repo');
  const aliasLaneA = join(base, 'alias-lane-a');
  const symInner = join(repo, 'sym_inner');
  symlinkSync(repo, aliasRepo);
  symlinkSync(laneA, aliasLaneA);
  symlinkSync(join(laneA, 'packages'), symInner);

  const opts = { allowFileStart: true, preserveSpelling: true };
  // aliasRepo: dir (m=0), existing file (m=0), missing child (m=1), missing nested (m=2)
  assert.equal(findInnermostCheckoutRoot(aliasRepo, opts), aliasRepo);
  assert.equal(findInnermostCheckoutRoot(join(aliasRepo, 'README.md'), opts), aliasRepo);
  assert.equal(findInnermostCheckoutRoot(join(aliasRepo, 'new.mjs'), opts), aliasRepo);
  assert.equal(findInnermostCheckoutRoot(join(aliasRepo, 'sub', 'new.mjs'), opts), aliasRepo);

  // aliasLaneA (verified linked worktree with store): m=0, m=1, m=2
  assert.equal(findInnermostCheckoutRoot(aliasLaneA, opts), aliasLaneA);
  assert.equal(findInnermostCheckoutRoot(join(aliasLaneA, 'new.mjs'), opts), aliasLaneA);
  assert.equal(findInnermostCheckoutRoot(join(aliasLaneA, 'sub', 'new.mjs'), opts), aliasLaneA);

  // sym_inner inside repo: m=0, existing child (m=0), missing child (m=1), missing nested (m=2)
  assert.equal(findInnermostCheckoutRoot(symInner, opts), repo);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'sub', 'item.mjs'), opts), repo);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'new.mjs'), opts), repo);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'a', 'new.mjs'), opts), repo);
});

test('W2-C1-01/R2-B1: preserveSpelling=true defeats external forged .git (dir, file, no-store) & symIntoRepo while keeping legitimate aliases', (t) => {
  const { base, repo, repoReal, outside } = initRepoWithNestedWorktree(t);

  // 1. Forged .git dir WITH empty .adlc/tickets.json inside repo
  const forgedDir = join(repo, 'packages', 'forged-dir');
  mkdirSync(join(forgedDir, '.git'), { recursive: true });
  writeFileSync(join(forgedDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forgedDir, '.adlc'), { recursive: true });
  writeFileSync(join(forgedDir, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(forgedDir, 'src'), { recursive: true });
  writeFileSync(join(forgedDir, 'src', 'f.mjs'), 'export const forged = true;\n');
  const extForgedDir = join(outside, 'ext_forged_dir');
  symlinkSync(forgedDir, extForgedDir);

  // 2. Forged .git gitdir: file WITH empty .adlc/tickets.json inside repo
  const forgedGitTarget = join(outside, 'fake-gitdir');
  mkdirSync(forgedGitTarget, { recursive: true });
  writeFileSync(join(forgedGitTarget, 'HEAD'), 'ref: refs/heads/main\n');
  const forgedFile = join(repo, 'packages', 'forged-file');
  mkdirSync(join(forgedFile, '.adlc'), { recursive: true });
  writeFileSync(join(forgedFile, '.git'), `gitdir: ${forgedGitTarget}\n`);
  writeFileSync(join(forgedFile, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const extForgedFile = join(outside, 'ext_forged_file');
  symlinkSync(forgedFile, extForgedFile);

  // 3. Forged .git dir WITHOUT .adlc/tickets store inside repo
  const forgedNoStore = join(repo, 'packages', 'forged-no-store');
  mkdirSync(join(forgedNoStore, '.git'), { recursive: true });
  writeFileSync(join(forgedNoStore, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const extForgedNoStore = join(outside, 'ext_forged_nostore');
  symlinkSync(forgedNoStore, extForgedNoStore);

  // 4. External symlink straight into repo/src (no forged .git)
  const symIntoRepo = join(outside, 'sym_into_repo');
  symlinkSync(join(repo, 'src'), symIntoRepo);

  // 5. External symlink inside a plain (non-ADLC) git repo pointing into repo/src
  const plainGit = join(outside, 'plain_git');
  mkdirSync(join(plainGit, '.git'), { recursive: true });
  writeFileSync(join(plainGit, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const plainGitSymIntoRepo = join(plainGit, 'sym_into_repo');
  symlinkSync(join(repo, 'src'), plainGitSymIntoRepo);

  // 6. Legitimate standalone plain git repo alias (no enclosing ADLC repo)
  const standalonePlain = join(outside, 'standalone_plain');
  mkdirSync(join(standalonePlain, '.git'), { recursive: true });
  writeFileSync(join(standalonePlain, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const aliasPlainGit = join(base, 'alias-plain-git');
  symlinkSync(standalonePlain, aliasPlainGit);

  // 7. External absolute store override with aliasRepo and aliasPlainDir
  const extStorePath = join(outside, 'ext-tickets.json');
  writeFileSync(extStorePath, '{"tickets":[]}\n');
  const aliasRepo = join(base, 'alias-repo-ext');
  symlinkSync(repo, aliasRepo);

  for (const preserveSpelling of [false, true]) {
    for (const requireStore of [true, false]) {
      const dirOpts = { allowFileStart: false, preserveSpelling, requireStore };
      const fileOpts = { allowFileStart: true, preserveSpelling, requireStore };
      for (const link of [extForgedDir, extForgedFile, extForgedNoStore, symIntoRepo]) {
        assert.equal(findInnermostCheckoutRoot(link, dirOpts), repoReal, `m=0 ${link} ps=${preserveSpelling} rs=${requireStore}`);
        assert.equal(findInnermostCheckoutRoot(join(link, 'new.mjs'), fileOpts), repoReal, `m=1 ${link} ps=${preserveSpelling} rs=${requireStore}`);
        assert.equal(findInnermostCheckoutRoot(join(link, 'sub', 'deep.mjs'), fileOpts), repoReal, `m=2 ${link} ps=${preserveSpelling} rs=${requireStore}`);
      }
      assert.equal(findInnermostCheckoutRoot(join(extForgedDir, 'src', 'f.mjs'), fileOpts), repoReal);
    }
    assert.equal(
      findInnermostCheckoutRoot(join(plainGitSymIntoRepo, 'frozen.mjs'), { allowFileStart: true, preserveSpelling, requireStore: true }),
      repoReal,
    );
  }

  // Standalone plain git alias preserves spelling under requireStore: false and returns null under requireStore: true
  assert.equal(findInnermostCheckoutRoot(aliasPlainGit, { preserveSpelling: true, requireStore: true }), null);
  assert.equal(findInnermostCheckoutRoot(aliasPlainGit, { preserveSpelling: true, requireStore: false }), aliasPlainGit);
  // External absolute store preserves aliasRepo spelling and still catches symIntoRepo
  assert.equal(findInnermostCheckoutRoot(aliasRepo, { preserveSpelling: true, storeOverride: extStorePath }), aliasRepo);
  assert.equal(findInnermostCheckoutRoot(symIntoRepo, { preserveSpelling: true, storeOverride: extStorePath }), repoReal);

  // preferInnermostCheckout climbs forged/external-symlink outerRoot to repoReal without climbing plain uninit subdir
  const uninitSub = join(repo, 'uninit-sub');
  mkdirSync(uninitSub, { recursive: true });
  assert.equal(preferInnermostCheckout(uninitSub, [uninitSub], { preserveSpelling: true }), uninitSub);
  assert.equal(preferInnermostCheckout(forgedDir, [join(forgedDir, 'src', 'f.mjs')], { allowFileStart: true, preserveSpelling: true }), repoReal);
  assert.equal(preferInnermostCheckout(extForgedDir, [join(extForgedDir, 'src', 'f.mjs')], { allowFileStart: true, preserveSpelling: true }), repoReal);
  assert.equal(preferInnermostCheckout(extForgedNoStore, [join(extForgedNoStore, 'f.mjs')], { allowFileStart: true, preserveSpelling: true }), repoReal);
  assert.equal(preferInnermostCheckout(symIntoRepo, [join(symIntoRepo, 'app.mjs')], { allowFileStart: true, preserveSpelling: true }), repoReal);
  assert.equal(preferInnermostCheckout(aliasRepo, [join(aliasRepo, 'src', 'app.mjs')], { allowFileStart: true, preserveSpelling: true }), aliasRepo);
});

test('W2-C1-02: 132KB multi-segment (/a/b/../.., distinct /aI/bI/../.., existing /src/sub/../..) and file+/aI/.. stay cached & fast', (t) => {
  const { repo, repoReal } = initRepoWithNestedWorktree(t);
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });

  // 1. 132KB repeated nonexistent 2-seg /a/b/../..
  const rep2 = repo + '/a/b/../..'.repeat(13200) + '/src/frozen.mjs';
  const r1 = measureMs(() => ({
    root: findInnermostCheckoutRoot(rep2, { allowFileStart: true }),
    canon: canonicalizePath(rep2),
  }));
  assert.equal(r1.value.root, repoReal);
  assert.equal(r1.value.canon, join(repoReal, 'src', 'frozen.mjs'));
  assert.ok(r1.ms < PERF_BUDGET_MS, `132KB /a/b/../.. took ${r1.ms.toFixed(1)}ms`);

  // 2. 132KB distinct nonexistent 2-seg /aI/bI/../..
  const distParts = [];
  for (let i = 0; i < 8000; i += 1) distParts.push(`a${i}/b${i}/../..`);
  const dist2 = `${repo}/${distParts.join('/')}/src/frozen.mjs`;
  const r2 = measureMs(() => ({
    root: findInnermostCheckoutRoot(dist2, { allowFileStart: true }),
    canon: canonicalizePath(dist2),
  }));
  assert.equal(r2.value.root, repoReal);
  assert.equal(r2.value.canon, join(repoReal, 'src', 'frozen.mjs'));
  assert.ok(r2.ms < PERF_BUDGET_MS, `132KB distinct /aI/bI/../.. took ${r2.ms.toFixed(1)}ms`);

  // 3. 132KB existing 2-seg /src/sub/../..
  const exist2 = repo + '/src/sub/../..'.repeat(9500) + '/src/app.mjs';
  const r3 = measureMs(() => ({
    root: findInnermostCheckoutRoot(exist2, { allowFileStart: true }),
    canon: canonicalizePath(exist2),
  }));
  assert.equal(r3.value.root, repoReal);
  assert.equal(r3.value.canon, join(repoReal, 'src', 'app.mjs'));
  assert.ok(r3.ms < PERF_BUDGET_MS, `132KB existing /src/sub/../.. took ${r3.ms.toFixed(1)}ms`);

  // 4. 132KB regular file + distinct /aI/..
  const fileParts = [];
  for (let i = 0; i < 15000; i += 1) fileParts.push(`a${i}/..`);
  const fileOsc = `${join(repo, 'README.md')}/${fileParts.join('/')}/leaf.mjs`;
  const r4 = measureMs(() => ({
    root: findInnermostCheckoutRoot(fileOsc, { allowFileStart: true }),
    canon: canonicalizePath(fileOsc),
  }));
  assert.equal(r4.value.root, repoReal);
  assert.equal(r4.value.canon, join(repoReal, 'README.md', 'leaf.mjs'));
  assert.ok(r4.ms < PERF_BUDGET_MS, `132KB file+/aI/.. took ${r4.ms.toFixed(1)}ms`);

  // 5. NB-I2-C1-01 / NB-R2-I2-01: 132KB runLen=9 existing run[0] + 8 misses (cached binarySearchRun)
  const run9ExistMiss = repo + '/src/b/c/d/e/f/g/h/i/../../../../../../../../..'.repeat(2800) + '/src/app.mjs';
  const r5 = measureMs(() => ({
    root: findInnermostCheckoutRoot(run9ExistMiss, { allowFileStart: true }),
    canon: canonicalizePath(run9ExistMiss),
  }));
  assert.equal(r5.value.root, repoReal);
  assert.equal(r5.value.canon, join(repoReal, 'src', 'app.mjs'));
  assert.ok(r5.ms < PERF_BUDGET_MS, `132KB runLen=9 exist+miss took ${r5.ms.toFixed(1)}ms`);
});

test('W2-I2-C1-01/R2-I2-B1/W2-I2-C2-01: decoy-store symlink escapes & forged-adlc-only defeat climb to real repo while preserving aliases/worktrees/uninit-sub/v8', (t) => {
  const { base, repo, repoReal, laneA, laneAReal, outside } = initRepoWithNestedWorktree(t);
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  writeFileSync(join(repo, 'src', 'sub', 'deep.mjs'), 'export const d = 1;\n');

  // Forged .git + .adlc dir inside repo
  const forgedDir = join(repo, 'packages', 'forged-dir');
  mkdirSync(join(forgedDir, '.git'), { recursive: true });
  writeFileSync(join(forgedDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forgedDir, '.adlc'), { recursive: true });
  writeFileSync(join(forgedDir, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(forgedDir, 'src'), { recursive: true });
  writeFileSync(join(forgedDir, 'src', 'f.mjs'), 'export const f = 1;\n');

  // Forged .adlc-only dir inside repo (0 .git, 0 symlinks)
  const forgedAdlcOnly = join(repo, 'packages', 'forged-adlc-only');
  mkdirSync(join(forgedAdlcOnly, '.adlc'), { recursive: true });
  writeFileSync(join(forgedAdlcOnly, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  writeFileSync(join(forgedAdlcOnly, 'f.mjs'), 'export const only = 1;\n');

  // Decoy 1: decoy_repo (.git + empty .adlc) with escape -> repo/src and sym_to_forged -> repo/packages/forged-dir
  const decoyRepo = join(outside, 'decoy_repo');
  mkdirSync(join(decoyRepo, '.git'), { recursive: true });
  writeFileSync(join(decoyRepo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(decoyRepo, '.adlc'), { recursive: true });
  writeFileSync(join(decoyRepo, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const decoyRepoEscape = join(decoyRepo, 'escape');
  symlinkSync(join(repo, 'src'), decoyRepoEscape);
  const decoySymForged = join(decoyRepo, 'sym_to_forged');
  symlinkSync(forgedDir, decoySymForged);

  // Decoy 2: decoy_perm (.git + active permissive ticket) with escape -> repo/src
  const decoyPerm = join(outside, 'decoy_perm');
  mkdirSync(join(decoyPerm, '.git'), { recursive: true });
  writeFileSync(join(decoyPerm, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(decoyPerm, '.adlc'), { recursive: true });
  writeFileSync(join(decoyPerm, '.adlc', 'tickets.json'), '{"tickets":[{"id":"D1","status":"in-progress","rails":[],"scope":["**"]}]}\n');
  const decoyPermEscape = join(decoyPerm, 'escape');
  symlinkSync(join(repo, 'src'), decoyPermEscape);

  // Decoy 3: bare_adlc (ONLY 14-byte .adlc/tickets.json, 0 .git) with escape -> repo/src
  const bareAdlc = join(outside, 'bare_adlc');
  mkdirSync(join(bareAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(bareAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}');
  const bareAdlcEscape = join(bareAdlc, 'escape');
  symlinkSync(join(repo, 'src'), bareAdlcEscape);

  // Decoy 4: decoy_plain (.git only, NO .adlc) with escape -> repo/src (tests requireStore: false)
  const decoyPlain = join(outside, 'decoy_plain');
  mkdirSync(join(decoyPlain, '.git'), { recursive: true });
  writeFileSync(join(decoyPlain, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const decoyPlainEscape = join(decoyPlain, 'escape');
  symlinkSync(join(repo, 'src'), decoyPlainEscape);

  // Decoy 5: parent/.adlc (0 .git) physically above parent/nested_repo + parent/escape -> parent/nested_repo/src
  const parentAdlc = join(outside, 'parent_adlc');
  mkdirSync(join(parentAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(parentAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}');
  const nestedRepo = join(parentAdlc, 'nested_repo');
  mkdirSync(join(nestedRepo, '.git'), { recursive: true });
  writeFileSync(join(nestedRepo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(nestedRepo, '.adlc'), { recursive: true });
  writeFileSync(join(nestedRepo, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(nestedRepo, 'src'), { recursive: true });
  const nestedRepoReal = realpathSync(nestedRepo);
  const parentAdlcEscape = join(parentAdlc, 'escape');
  symlinkSync(join(nestedRepo, 'src'), parentAdlcEscape);

  // Legitimate controls: standaloneAdlc, uninitSub, aliasRepo, aliasLaneA, symInner, non-git v8/v8b
  const standaloneAdlc = join(outside, 'standalone_adlc');
  mkdirSync(join(standaloneAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(standaloneAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const uninitSub = join(repo, 'uninit-sub');
  mkdirSync(uninitSub, { recursive: true });
  const aliasRepo = join(base, 'alias-repo-i3');
  const aliasLaneA = join(base, 'alias-lane-a-i3');
  const symInner = join(repo, 'sym_inner_i3');
  symlinkSync(repo, aliasRepo);
  symlinkSync(laneA, aliasLaneA);
  symlinkSync(join(laneA, 'packages'), symInner);

  const v8Repo = join(outside, 'v8_repo');
  const v8Other = join(outside, 'v8_other');
  mkdirSync(join(v8Repo, '.adlc'), { recursive: true });
  writeFileSync(join(v8Repo, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(v8Other, '.adlc'), { recursive: true });
  writeFileSync(join(v8Other, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(v8Other, 'sub'), { recursive: true });
  const v8SymInner = join(v8Repo, 'sym_other_inner');
  const v8SymRepo = join(v8Repo, 'sym_other_repo');
  symlinkSync(join(v8Other, 'sub'), v8SymInner);
  symlinkSync(v8Other, v8SymRepo);

  // 1. All decoy-store symlink escapes resolve to repoReal (findInnermostCheckoutRoot & preferInnermostCheckout)
  const psDir = { allowFileStart: false, preserveSpelling: true };
  const psFile = { allowFileStart: true, preserveSpelling: true };
  for (const link of [decoyRepoEscape, decoyPermEscape, bareAdlcEscape, decoySymForged]) {
    assert.equal(findInnermostCheckoutRoot(link, psDir), repoReal, `find dir ${link}`);
    assert.equal(findInnermostCheckoutRoot(join(link, 'new.mjs'), psFile), repoReal, `find new ${link}`);
    assert.equal(preferInnermostCheckout(link, [join(link, 'app.mjs')], psFile), repoReal, `prefer ${link}`);
  }
  assert.equal(findInnermostCheckoutRoot(join(decoyPermEscape, 'sub', 'deep.mjs'), psFile), repoReal);
  assert.equal(preferInnermostCheckout(join(decoyPermEscape, 'sub'), [join(decoyPermEscape, 'sub', 'deep.mjs')], psFile), repoReal);
  assert.equal(findInnermostCheckoutRoot(join(decoySymForged, 'src', 'f.mjs'), psFile), repoReal);
  assert.equal(preferInnermostCheckout(join(decoySymForged, 'src'), [join(decoySymForged, 'src', 'f.mjs')], psFile), repoReal);
  assert.equal(findInnermostCheckoutRoot(parentAdlcEscape, psDir), nestedRepoReal);
  assert.equal(preferInnermostCheckout(parentAdlcEscape, [], psDir), nestedRepoReal);

  // 2. decoy_plain/escape under requireStore: false resolves to repoReal
  assert.equal(findInnermostCheckoutRoot(decoyPlainEscape, { allowFileStart: false, preserveSpelling: true, requireStore: false }), repoReal);
  assert.equal(findInnermostCheckoutRoot(join(decoyPlainEscape, 'app.mjs'), { allowFileStart: true, preserveSpelling: true, requireStore: false }), repoReal);
  assert.equal(preferInnermostCheckout(decoyPlainEscape, [join(decoyPlainEscape, 'app.mjs')], { allowFileStart: true, preserveSpelling: true, requireStore: false }), repoReal);

  // 3. Forged .adlc-only inside repo (0 .git, 0 symlinks) climbs to repoReal
  assert.equal(findInnermostCheckoutRoot(forgedAdlcOnly, psDir), repoReal);
  assert.equal(preferInnermostCheckout(forgedAdlcOnly, [join(forgedAdlcOnly, 'f.mjs')], psFile), repoReal);

  // 4. Legitimate controls preserved (incl. nearest non-git nested .adlc store)
  const nonGitInner = join(standaloneAdlc, 'inner');
  mkdirSync(join(nonGitInner, '.adlc'), { recursive: true });
  writeFileSync(join(nonGitInner, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  assert.equal(preferInnermostCheckout(standaloneAdlc, [], psDir), standaloneAdlc);
  assert.equal(preferInnermostCheckout(nonGitInner, [join(nonGitInner, 'x.mjs')], psFile), nonGitInner);
  assert.equal(preferInnermostCheckout(uninitSub, [uninitSub], psDir), uninitSub);
  assert.equal(preferInnermostCheckout(join(aliasRepo, 'uninit-sub'), [join(aliasRepo, 'uninit-sub')], psDir), join(aliasRepo, 'uninit-sub'));
  assert.equal(preferInnermostCheckout(aliasRepo, [join(aliasRepo, 'src', 'app.mjs')], psFile), aliasRepo);
  assert.equal(preferInnermostCheckout(aliasLaneA, [join(aliasLaneA, 'packages', 'sub', 'item.mjs')], psFile), aliasLaneA);
  assert.equal(preferInnermostCheckout(repo, [join(laneA, 'packages', 'sub', 'item.mjs')], psFile), laneA);
  assert.equal(findInnermostCheckoutRoot(symInner, psFile), repo);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'new.mjs'), psFile), repo);
  assert.equal(findInnermostCheckoutRoot(join(symInner, 'a', 'new.mjs'), psFile), repo);
  assert.equal(preferInnermostCheckout(symInner, [], psDir), laneAReal);
  assert.equal(findInnermostCheckoutRoot(v8SymInner, psFile), v8Repo);
  assert.equal(findInnermostCheckoutRoot(v8SymRepo, psFile), v8Repo);
});

test('W2-I3-A1 & W2-I3-C1-02: forged gitfile parent, $HOME dotfiles escape, and raw symlink+.. outerRoot', (t) => {
  const { base, repo, repoReal, laneA, laneAReal, outside } = initRepoWithNestedWorktree(t);
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  writeFileSync(join(repo, 'src', 'sub', 'deep.mjs'), 'export const deep = true;\n');
  const psDir = { allowFileStart: false, preserveSpelling: true };
  const psFile = { allowFileStart: true, preserveSpelling: true };

  // 1. W2-I3-A1 Vector 1: forged .git gitfile on parent decoy (fake HEAD dir & real worktree admin back-pointer mismatch)
  const fakeHeadDir = join(outside, 'fake-git-head-dir');
  mkdirSync(fakeHeadDir, { recursive: true });
  writeFileSync(join(fakeHeadDir, 'HEAD'), 'ref: refs/heads/main\n');

  const realWtAdmin = join(repoReal, '.git', 'worktrees', 'lane-a');
  for (const [label, gitdirTarget] of [
    ['fake-head', fakeHeadDir],
    ['wt-mismatch', realWtAdmin],
  ]) {
    const parentGf = join(outside, `parent_gitfile_${label}`);
    mkdirSync(join(parentGf, '.adlc'), { recursive: true });
    writeFileSync(join(parentGf, '.git'), `gitdir: ${gitdirTarget}\n`);
    writeFileSync(
      join(parentGf, '.adlc', 'tickets.json'),
      '{"tickets":[{"id":"T-DEC","status":"in-progress","rails":[],"scope":["**"]}]}\n',
    );
    const nested = join(parentGf, 'nested_repo');
    mkdirSync(join(nested, '.git'), { recursive: true });
    writeFileSync(join(nested, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(join(nested, '.adlc'), { recursive: true });
    writeFileSync(join(nested, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    mkdirSync(join(nested, 'src'), { recursive: true });
    writeFileSync(join(nested, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    const nestedReal = realpathSync(nested);

    const gfEscape = join(parentGf, 'escape');
    symlinkSync(join(nested, 'src'), gfEscape);
    assert.equal(findInnermostCheckoutRoot(gfEscape, psDir), nestedReal, `${label} escape dir`);
    assert.equal(findInnermostCheckoutRoot(join(gfEscape, 'frozen.mjs'), psFile), nestedReal, `${label} escape file`);
    assert.equal(findInnermostCheckoutRoot(join(gfEscape, 'new.mjs'), psFile), nestedReal, `${label} escape new`);
    assert.equal(preferInnermostCheckout(gfEscape, [join(gfEscape, 'frozen.mjs')], psFile), nestedReal, `${label} prefer escape`);

    // L372 preservation: forged gitfile parent must NOT hijack a non-git nested .adlc store
    const innerNonGit = join(parentGf, 'inner_nongit');
    mkdirSync(join(innerNonGit, '.adlc'), { recursive: true });
    writeFileSync(join(innerNonGit, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    assert.equal(preferInnermostCheckout(innerNonGit, [join(innerNonGit, 'x.mjs')], psFile), innerNonGit, `${label} inner_nongit`);
  }

  // 2. W2-I3-A1 Vector 2: $HOME dotfiles git repo (both empty and permissive .adlc)
  for (const [label, homeTickets] of [
    ['empty', '{"tickets":[]}\n'],
    ['perm', '{"tickets":[{"id":"HP1","status":"in-progress","rails":[],"scope":["**"]}]}\n'],
  ]) {
    const fakeHome = join(outside, `home_dot_${label}`);
    mkdirSync(fakeHome, { recursive: true });
    git(fakeHome, 'init', '-b', 'main');
    mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
    writeFileSync(join(fakeHome, '.adlc', 'tickets.json'), homeTickets);
    mkdirSync(join(fakeHome, 'dotfiles_sub'), { recursive: true });
    writeFileSync(join(fakeHome, 'dotfiles_sub', 'rc.sh'), 'export FOO=1\n');
    const myDot = join(fakeHome, 'my_dot');
    symlinkSync(join(fakeHome, 'dotfiles_sub'), myDot);

    const realProj = join(fakeHome, 'projects', 'real_repo');
    mkdirSync(realProj, { recursive: true });
    git(realProj, 'init', '-b', 'main');
    mkdirSync(join(realProj, '.adlc'), { recursive: true });
    writeFileSync(join(realProj, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    mkdirSync(join(realProj, 'src'), { recursive: true });
    writeFileSync(join(realProj, 'src', 'frozen.mjs'), 'export const f = 1;\n');
    git(realProj, 'add', '-A');
    git(realProj, 'commit', '-m', 'init proj');
    const projLane = join(realProj, '.worktrees', 'lane-a');
    git(realProj, 'worktree', 'add', '-b', 'lane-a', projLane);
    const realProjReal = realpathSync(realProj);
    const projLaneReal = realpathSync(projLane);

    const homeEsc = join(fakeHome, 'escape');
    const homeEscLane = join(fakeHome, 'escape_lane');
    symlinkSync(join(realProj, 'src'), homeEsc);
    symlinkSync(join(projLane, 'src'), homeEscLane);

    const hDir = { allowFileStart: false, preserveSpelling: true, homeDir: fakeHome };
    const hFile = { allowFileStart: true, preserveSpelling: true, homeDir: fakeHome };
    assert.equal(findInnermostCheckoutRoot(homeEsc, hDir), realProjReal, `home ${label} escape dir`);
    assert.equal(findInnermostCheckoutRoot(join(homeEsc, 'frozen.mjs'), hFile), realProjReal, `home ${label} escape file`);
    assert.equal(findInnermostCheckoutRoot(join(homeEsc, 'new.mjs'), hFile), realProjReal, `home ${label} escape new`);
    assert.equal(preferInnermostCheckout(homeEsc, [join(homeEsc, 'frozen.mjs')], hFile), realProjReal, `home ${label} prefer escape`);
    assert.equal(findInnermostCheckoutRoot(homeEscLane, hDir), projLaneReal, `home ${label} escape_lane dir`);
    assert.equal(findInnermostCheckoutRoot(join(homeEscLane, 'frozen.mjs'), hFile), projLaneReal, `home ${label} escape_lane file`);
    assert.equal(preferInnermostCheckout(homeEscLane, [join(homeEscLane, 'frozen.mjs')], hFile), projLaneReal, `home ${label} prefer escape_lane`);
    assert.equal(findInnermostCheckoutRoot(myDot, hDir), fakeHome, `home ${label} my_dot preserved`);
    assert.equal(findInnermostCheckoutRoot(join(myDot, 'rc.sh'), hFile), fakeHome, `home ${label} my_dot file preserved`);
    assert.equal(findInnermostCheckoutRoot(join(realProj, 'src'), hDir), realProj, `home ${label} direct real_repo/src`);
    assert.equal(
      findInnermostCheckoutRoot(join(realProj, 'src'), { allowFileStart: false, preserveSpelling: false, homeDir: fakeHome }),
      realProjReal,
      `home ${label} direct real_repo/src canon`,
    );
  }

  // 3. W2-I3-C1-02 & V4: raw symlink+.. outerRoot in preferInnermostCheckout + legitimate alias preservation
  const symIntoRepo = join(outside, 'sym_into_repo_dotdot');
  symlinkSync(join(repo, 'src'), symIntoRepo);

  const decoyPerm = join(outside, 'decoy_perm_dotdot');
  mkdirSync(join(decoyPerm, '.git'), { recursive: true });
  writeFileSync(join(decoyPerm, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(decoyPerm, '.adlc'), { recursive: true });
  writeFileSync(
    join(decoyPerm, '.adlc', 'tickets.json'),
    '{"tickets":[{"id":"DP1","status":"in-progress","rails":[],"scope":["**"]}]}\n',
  );
  const decoyEscape = join(decoyPerm, 'escape');
  symlinkSync(join(repo, 'src'), decoyEscape);

  // External git submodule (kind: 'gitfile' + .adlc) protected by realInfo !== null
  const extSubmod = join(outside, 'ext_submod');
  mkdirSync(join(extSubmod, '.adlc'), { recursive: true });
  writeFileSync(join(extSubmod, '.git'), `gitdir: ${fakeHeadDir}\n`);
  writeFileSync(join(extSubmod, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(extSubmod, 'lib'), { recursive: true });
  const extSubmodReal = realpathSync(extSubmod);
  const decoyEscSubmod = join(decoyPerm, 'esc_submod');
  symlinkSync(join(extSubmod, 'lib'), decoyEscSubmod);
  assert.equal(findInnermostCheckoutRoot(decoyEscSubmod, psDir), extSubmodReal);

  const symInnerSub = join(repo, 'sym_inner_sub_dotdot');
  symlinkSync(join(laneA, 'packages'), symInnerSub);

  const danglingToRepoNonexist = join(outside, 'dangling_to_repo_nonexist');
  symlinkSync(join(repo, 'nonexist-slot'), danglingToRepoNonexist);

  const symRepoSub = join(repo, 'sym_repo_sub');
  symlinkSync(join(repo, 'src', 'sub'), symRepoSub);

  assert.equal(preferInnermostCheckout(`${symIntoRepo}/..`, [repo], psDir), repoReal);
  assert.equal(preferInnermostCheckout(`${symIntoRepo}/../`, [repo], psDir), repoReal);
  assert.equal(preferInnermostCheckout(`${decoyEscape}/..`, [repo], psDir), repoReal);
  assert.equal(preferInnermostCheckout(`${symInnerSub}/..`, [], psDir), laneAReal);
  assert.equal(
    preferInnermostCheckout(`${decoyEscape}/..`, [join(laneA, 'packages', 'sub', 'item.mjs')], psFile),
    laneA,
  );
  assert.equal(preferInnermostCheckout(`${danglingToRepoNonexist}/..`, [], psDir), repoReal);
  assert.equal(preferInnermostCheckout(`${symRepoSub}/..`, [], psDir), repoReal);
  assert.equal(preferInnermostCheckout(`${symRepoSub}/..`, [join(repo, 'src', 'app.mjs')], psFile), repoReal);

  // Legitimate symlink alias & subdir preservations
  const aliasRepo = join(base, 'alias-repo-i4');
  const aliasLaneA = join(base, 'alias-lane-a-i4');
  const symlinkParent = join(base, 'symlink-parent-i4');
  symlinkSync(repo, aliasRepo);
  symlinkSync(laneA, aliasLaneA);
  symlinkSync(base, symlinkParent);
  const uninitSub = join(repo, 'uninit-sub-i4');
  mkdirSync(uninitSub, { recursive: true });
  const standaloneAdlc = join(outside, 'standalone_adlc_i4');
  const standaloneInner = join(standaloneAdlc, 'inner');
  mkdirSync(join(standaloneAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(standaloneAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(standaloneInner, '.adlc'), { recursive: true });
  writeFileSync(join(standaloneInner, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  assert.equal(preferInnermostCheckout(aliasRepo, [join(aliasRepo, 'src', 'app.mjs')], psFile), aliasRepo);
  assert.equal(preferInnermostCheckout(aliasLaneA, [join(aliasLaneA, 'packages', 'sub', 'item.mjs')], psFile), aliasLaneA);
  assert.equal(preferInnermostCheckout(`${aliasRepo}/src/..`, [], psDir), `${aliasRepo}/src/..`);
  assert.equal(preferInnermostCheckout(join(symlinkParent, 'repo'), [], psDir), join(symlinkParent, 'repo'));
  assert.equal(preferInnermostCheckout(`${join(symlinkParent, 'repo')}/src/..`, [], psDir), `${join(symlinkParent, 'repo')}/src/..`);
  assert.equal(preferInnermostCheckout(join(aliasRepo, 'uninit-sub-i4'), [join(aliasRepo, 'uninit-sub-i4')], psDir), join(aliasRepo, 'uninit-sub-i4'));
  assert.equal(preferInnermostCheckout(uninitSub, [uninitSub], psDir), uninitSub);
  assert.equal(preferInnermostCheckout(standaloneInner, [join(standaloneInner, 'x.mjs')], psFile), standaloneInner);
});

test('W2-I4-C1-01 & W2-I4-C2-01: symlink-redirected outerRoot (dual preserveSpelling) & parent-workspace descent closures', (t) => {
  const { base, repo, repoReal, laneA, laneAReal, outside } = initRepoWithNestedWorktree(t);
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true });
  writeFileSync(join(repo, 'src', 'sub', 'deep.mjs'), 'export const d = 1;\n');

  const initNestedRepoWithLane = (parentDir, name) => {
    const dir = join(parentDir, name);
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-b', 'main');
    mkdirSync(join(dir, '.adlc'), { recursive: true });
    writeFileSync(join(dir, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-m', `init ${name}`);
    const lane = join(dir, '.worktrees', 'lane-b');
    git(dir, 'worktree', 'add', '-b', 'lane-b', lane);
    return { dir, real: realpathSync(dir), lane, laneReal: realpathSync(lane) };
  };

  // --- 1. W2-I4-C1-01: nested-worktree & in-repo symlink escapes + uninit-sub preservation under BOTH preserveSpelling modes ---
  const laneSymToRepo = join(laneA, 'sym_to_repo');
  symlinkSync(join(repo, 'src'), laneSymToRepo);
  const laneSubdir = join(laneA, 'subdir');
  mkdirSync(laneSubdir, { recursive: true });
  const laneSubdirSrc = join(laneSubdir, 'src');
  symlinkSync(join(repo, 'src'), laneSubdirSrc);
  const laneSymToRepoRoot = join(laneA, 'sym_to_repo_root');
  symlinkSync(repo, laneSymToRepoRoot);

  const repoSymToSrc = join(repo, 'sym_to_src');
  symlinkSync(join(repo, 'src'), repoSymToSrc);

  const aliasRepo = join(base, 'alias-repo-i5');
  const symlinkParent = join(base, 'symlink-parent-i5');
  symlinkSync(repo, aliasRepo);
  symlinkSync(base, symlinkParent);
  const symParentRepo = join(symlinkParent, 'repo');

  const uninitSub = join(repo, 'uninit-sub-i5');
  mkdirSync(uninitSub, { recursive: true });
  const uninitSubReal = realpathSync(uninitSub);

  for (const preserveSpelling of [true, false]) {
    const dirOpts = { allowFileStart: false, preserveSpelling };
    const fileOpts = { allowFileStart: true, preserveSpelling };

    // Cross-worktree escapes from laneA back into repo/src (incl. same-basename laneA/subdir/src & root-symlink child)
    assert.equal(preferInnermostCheckout(laneSymToRepo, [join(laneSymToRepo, 'app.mjs')], fileOpts), repoReal, `laneA/sym_to_repo ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(join(laneSymToRepo, 'sub'), [join(laneSymToRepo, 'sub', 'deep.mjs')], fileOpts), repoReal, `laneA/sym_to_repo/sub ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(laneSubdirSrc, [join(laneSubdirSrc, 'app.mjs')], fileOpts), repoReal, `laneA/subdir/src ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(join(laneSymToRepoRoot, 'src'), [join(laneSymToRepoRoot, 'src', 'app.mjs')], fileOpts), repoReal, `laneA/sym_to_repo_root/src ps=${preserveSpelling}`);

    // In-repo symlink redirects (direct, nested sub, aliasRepo, macOS-style symlinkParent)
    const expRepo = preserveSpelling ? repo : repoReal;
    const expAlias = preserveSpelling ? aliasRepo : repoReal;
    const expSymParent = preserveSpelling ? symParentRepo : repoReal;
    assert.equal(preferInnermostCheckout(repoSymToSrc, [join(repoSymToSrc, 'app.mjs')], fileOpts), expRepo, `repo/sym_to_src ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(join(repoSymToSrc, 'sub'), [join(repoSymToSrc, 'sub', 'deep.mjs')], fileOpts), expRepo, `repo/sym_to_src/sub ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(join(aliasRepo, 'sym_to_src'), [join(aliasRepo, 'sym_to_src', 'app.mjs')], fileOpts), expAlias, `aliasRepo/sym_to_src ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(join(symParentRepo, 'sym_to_src'), [join(symParentRepo, 'sym_to_src', 'app.mjs')], fileOpts), expSymParent, `symlinkParent/repo/sym_to_src ps=${preserveSpelling}`);

    // Critical preserveSpelling: false trap guard — legitimate uninit-sub under alias/symlinkParent MUST NOT climb to repoReal!
    const aliasUninit = join(aliasRepo, 'uninit-sub-i5');
    const symParentUninit = join(symParentRepo, 'uninit-sub-i5');
    assert.equal(preferInnermostCheckout(aliasUninit, [], dirOpts), preserveSpelling ? aliasUninit : uninitSubReal, `aliasRepo/uninit-sub ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(symParentUninit, [], dirOpts), preserveSpelling ? symParentUninit : uninitSubReal, `symlinkParent/repo/uninit-sub ps=${preserveSpelling}`);
  }

  // --- 2. W2-I4-C2-01: parent-workspace descent (forged gitfile, $HOME dotfiles, parent_adlc, plain_ws) + preservations ---
  const fakeHeadDir = join(outside, 'i5-fake-head');
  mkdirSync(fakeHeadDir, { recursive: true });
  writeFileSync(join(fakeHeadDir, 'HEAD'), 'ref: refs/heads/main\n');
  const realWtAdmin = join(repoReal, '.git', 'worktrees', 'lane-a');

  // 2a. parent_gitfile_{fake,wt}
  for (const [label, gitdirTarget] of [
    ['fake', fakeHeadDir],
    ['wt', realWtAdmin],
  ]) {
    const parentGf = join(outside, `i5_parent_gitfile_${label}`);
    mkdirSync(join(parentGf, '.adlc'), { recursive: true });
    writeFileSync(join(parentGf, '.git'), `gitdir: ${gitdirTarget}\n`);
    writeFileSync(join(parentGf, '.adlc', 'tickets.json'), '{"tickets":[{"id":"GF","status":"in-progress","rails":[],"scope":["**"]}]}\n');
    const parentGfReal = realpathSync(parentGf);
    const nested = initNestedRepoWithLane(parentGf, 'nested_repo');
    const gfEsc = join(parentGf, 'escape');
    symlinkSync(join(nested.dir, 'src'), gfEsc);
    const innerNonGit = join(parentGf, 'inner_nongit');
    mkdirSync(join(innerNonGit, '.adlc'), { recursive: true });
    writeFileSync(join(innerNonGit, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    const innerNonGitReal = realpathSync(innerNonGit);

    for (const preserveSpelling of [true, false]) {
      const fOpts = { allowFileStart: true, preserveSpelling };
      const dOpts = { allowFileStart: false, preserveSpelling };
      const expNested = preserveSpelling ? nested.dir : nested.real;
      const expLane = preserveSpelling ? nested.lane : nested.laneReal;
      assert.equal(preferInnermostCheckout(parentGf, [join(gfEsc, 'frozen.mjs')], fOpts), nested.real, `pg_${label} escape ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(parentGf, [`${gfEsc}/..`], dOpts), nested.real, `pg_${label} escape/.. ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(parentGf, [join(nested.dir, 'src', 'frozen.mjs')], fOpts), expNested, `pg_${label} direct repo ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(parentGf, [join(nested.lane, 'src', 'frozen.mjs')], fOpts), expLane, `pg_${label} direct lane ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(parentGf, [join(innerNonGit, 'x.mjs')], fOpts), preserveSpelling ? parentGf : parentGfReal, `pg_${label} inner_nongit not adopted ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(innerNonGit, [join(innerNonGit, 'x.mjs')], fOpts), preserveSpelling ? innerNonGit : innerNonGitReal, `pg_${label} inner_nongit outer preserved ps=${preserveSpelling}`);
    }
  }

  // 2b. $HOME dotfiles (empty, perm, nostore) + aliasHome + my_dot / forged_gitfile_sub / .worktrees/dot-lane
  for (const [label, ticketsJson] of [
    ['empty', '{"tickets":[]}\n'],
    ['perm', '{"tickets":[{"id":"HP","status":"in-progress","rails":[],"scope":["**"]}]}\n'],
    ['nostore', null],
  ]) {
    const fakeHome = join(outside, `i5_home_${label}`);
    mkdirSync(fakeHome, { recursive: true });
    git(fakeHome, 'init', '-b', 'main');
    if (ticketsJson !== null) {
      mkdirSync(join(fakeHome, '.adlc'), { recursive: true });
      writeFileSync(join(fakeHome, '.adlc', 'tickets.json'), ticketsJson);
    }
    mkdirSync(join(fakeHome, 'dotfiles_sub'), { recursive: true });
    writeFileSync(join(fakeHome, 'dotfiles_sub', 'rc.sh'), 'export FOO=1\n');
    git(fakeHome, 'add', '-A');
    git(fakeHome, 'commit', '-m', `init home ${label}`);
    const fakeHomeReal = realpathSync(fakeHome);

    const dotLane = join(fakeHome, '.worktrees', 'dot-lane');
    git(fakeHome, 'worktree', 'add', '-b', 'dot-lane', dotLane);
    mkdirSync(join(dotLane, '.adlc'), { recursive: true });
    writeFileSync(join(dotLane, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    const dotLaneReal = realpathSync(dotLane);

    const myDot = join(fakeHome, 'my_dot');
    symlinkSync(join(fakeHome, 'dotfiles_sub'), myDot);

    const forgedGfSub = join(fakeHome, 'forged_gitfile_sub');
    mkdirSync(join(forgedGfSub, '.adlc'), { recursive: true });
    writeFileSync(join(forgedGfSub, '.git'), `gitdir: ${fakeHeadDir}\n`);
    writeFileSync(join(forgedGfSub, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

    const proj = initNestedRepoWithLane(join(fakeHome, 'projects'), 'real_repo');
    const homeEsc = join(fakeHome, 'escape');
    symlinkSync(join(proj.dir, 'src'), homeEsc);

    const aliasHome = join(outside, `i5_alias_home_${label}`);
    symlinkSync(fakeHome, aliasHome);

    for (const preserveSpelling of [true, false]) {
      for (const [outerH, homeOpt] of [
        [fakeHome, fakeHome],
        [aliasHome, fakeHome],
        [aliasHome, aliasHome],
      ]) {
        const fOpts = { allowFileStart: true, preserveSpelling, homeDir: homeOpt };
        const dOpts = { allowFileStart: false, preserveSpelling, homeDir: homeOpt };
        const expOuter = preserveSpelling ? outerH : fakeHomeReal;
        const expProj = preserveSpelling ? join(outerH, 'projects', 'real_repo') : proj.real;
        const expProjLane = preserveSpelling ? join(outerH, 'projects', 'real_repo', '.worktrees', 'lane-b') : proj.laneReal;
        const expDotLane = preserveSpelling ? join(outerH, '.worktrees', 'dot-lane') : dotLaneReal;
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, 'escape', 'frozen.mjs')], fOpts), proj.real, `home_${label} esc ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [`${join(outerH, 'escape')}/..`], dOpts), proj.real, `home_${label} esc/.. ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, 'projects', 'real_repo', 'src', 'frozen.mjs')], fOpts), expProj, `home_${label} direct repo ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, 'projects', 'real_repo', '.worktrees', 'lane-b', 'src', 'frozen.mjs')], fOpts), expProjLane, `home_${label} direct lane ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, 'my_dot', 'rc.sh')], fOpts), expOuter, `home_${label} my_dot ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, 'forged_gitfile_sub', 'x.mjs')], fOpts), expOuter, `home_${label} forged_gitfile_sub ps=${preserveSpelling}`);
        assert.equal(preferInnermostCheckout(outerH, [join(outerH, '.worktrees', 'dot-lane', 'dotfiles_sub', 'rc.sh')], fOpts), expDotLane, `home_${label} dot-lane ps=${preserveSpelling}`);
      }
    }
  }

  // 2c. parent_adlc (non-git parent .adlc) & plain_ws (plain multi-repo workspace, 0 .git, 0 .adlc)
  const parentAdlc = join(outside, 'i5_parent_adlc');
  mkdirSync(join(parentAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(parentAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const paNested = initNestedRepoWithLane(parentAdlc, 'nested_repo');
  const paEsc = join(parentAdlc, 'escape');
  symlinkSync(join(paNested.dir, 'src'), paEsc);

  const plainWs = join(outside, 'i5_plain_ws');
  mkdirSync(plainWs, { recursive: true });
  const pwNested = initNestedRepoWithLane(plainWs, 'my_app');
  const pwEsc = join(plainWs, 'escape');
  symlinkSync(join(pwNested.dir, 'src'), pwEsc);

  for (const [label, outerWs, nested, esc] of [
    ['parent_adlc', parentAdlc, paNested, paEsc],
    ['plain_ws', plainWs, pwNested, pwEsc],
  ]) {
    for (const preserveSpelling of [true, false]) {
      const fOpts = { allowFileStart: true, preserveSpelling };
      const dOpts = { allowFileStart: false, preserveSpelling };
      assert.equal(preferInnermostCheckout(outerWs, [join(esc, 'frozen.mjs')], fOpts), nested.real, `${label} esc ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(outerWs, [`${esc}/..`], dOpts), nested.real, `${label} esc/.. ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(outerWs, [join(nested.dir, 'src', 'frozen.mjs')], fOpts), preserveSpelling ? nested.dir : nested.real, `${label} direct repo ps=${preserveSpelling}`);
      assert.equal(preferInnermostCheckout(outerWs, [join(nested.lane, 'src', 'frozen.mjs')], fOpts), preserveSpelling ? nested.lane : nested.laneReal, `${label} direct lane ps=${preserveSpelling}`);
    }
  }

  // 2d. Joint preservation & anti-forgery controls
  const standaloneOuter = join(outside, 'i5_standalone_outer');
  const standaloneInner = join(standaloneOuter, 'inner');
  mkdirSync(join(standaloneOuter, '.adlc'), { recursive: true });
  writeFileSync(join(standaloneOuter, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(standaloneInner, '.adlc'), { recursive: true });
  writeFileSync(join(standaloneInner, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const standaloneOuterReal = realpathSync(standaloneOuter);
  const standaloneInnerReal = realpathSync(standaloneInner);

  const forgedInUninit = join(uninitSub, 'forged_nested_repo');
  mkdirSync(join(forgedInUninit, '.git'), { recursive: true });
  writeFileSync(join(forgedInUninit, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forgedInUninit, '.adlc'), { recursive: true });
  writeFileSync(join(forgedInUninit, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  const forgedSubGit = join(repo, 'packages', 'forged_sub_git_i5');
  mkdirSync(join(forgedSubGit, '.git'), { recursive: true });
  writeFileSync(join(forgedSubGit, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forgedSubGit, '.adlc'), { recursive: true });
  writeFileSync(join(forgedSubGit, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  const realRepoNoAdlc = join(outside, 'i5_real_repo_no_adlc');
  mkdirSync(realRepoNoAdlc, { recursive: true });
  git(realRepoNoAdlc, 'init', '-b', 'main');
  const realRepoNoAdlcReal = realpathSync(realRepoNoAdlc);
  const forgedInNoAdlc = join(realRepoNoAdlc, 'forged_sub_git');
  mkdirSync(join(forgedInNoAdlc, '.git'), { recursive: true });
  writeFileSync(join(forgedInNoAdlc, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(forgedInNoAdlc, '.adlc'), { recursive: true });
  writeFileSync(join(forgedInNoAdlc, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  const nestedLane = join(laneA, '.worktrees', 'nested-lane');
  git(repo, 'worktree', 'add', '-b', 'nested-lane', nestedLane);
  const nestedLaneReal = realpathSync(nestedLane);

  for (const preserveSpelling of [true, false]) {
    const fOpts = { allowFileStart: true, preserveSpelling };
    assert.equal(preferInnermostCheckout(standaloneOuter, [join(standaloneInner, 'x.mjs')], fOpts), preserveSpelling ? standaloneOuter : standaloneOuterReal, `standaloneOuter/inner ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(standaloneInner, [join(standaloneInner, 'x.mjs')], fOpts), preserveSpelling ? standaloneInner : standaloneInnerReal, `standaloneInner outer ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(uninitSub, [join(forgedInUninit, 'x.mjs')], fOpts), preserveSpelling ? uninitSub : uninitSubReal, `uninitSub + forged_nested_repo ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(repo, [join(forgedSubGit, 'x.mjs')], fOpts), preserveSpelling ? repo : repoReal, `realRepo + forged_sub_git ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(realRepoNoAdlc, [join(forgedInNoAdlc, 'x.mjs')], fOpts), preserveSpelling ? realRepoNoAdlc : realRepoNoAdlcReal, `realRepoNoAdlc + forged_sub_git ps=${preserveSpelling}`);
    assert.equal(preferInnermostCheckout(laneA, [join(nestedLane, 'src', 'app.mjs')], fOpts), preserveSpelling ? nestedLane : nestedLaneReal, `laneA + nested-lane ps=${preserveSpelling}`);
  }
});
