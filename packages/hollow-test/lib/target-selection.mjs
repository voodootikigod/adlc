// hollow-test/lib/target-selection.mjs
// Repository context resolution, diff/explicit target selection, and baseline syntax validation.

import { realpathSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import {
  opError, checkSyntaxDetail, resolveTypeScript, syntaxCheckProblem, syntaxLanguage,
  gitDiff, isGitRepo, resolveBase, mutate, git, repoRoot,
} from '@adlc/core';
import {
  filterTargetFiles, buildFileTargets, readFileSafe, fileChangeIsCommentOnly,
  fileChangeIsVersionOnly, readRailsFromTicketFile, expandRailsToFiles,
  isSupportedSourceExtension, normalizeRepoRelativePath,
} from './targets.mjs';
import { deletedLinesFromDiff, readOldSource } from './diff-deletions.mjs';
import { polyglotLanguage, checkPolyglotSyntax } from './polyglot.mjs';
import { selectShardFiles } from './shard.mjs';

export function resolveRepoDirs(cwd) {
  if (!isGitRepo(cwd)) {
    opError('not a git repository');
  }
  let root;
  try {
    root = repoRoot(cwd);
  } catch (err) {
    opError(`could not resolve repository root: ${err.message}`);
  }
  let gitDir;
  try {
    gitDir = resolve(cwd, git(['rev-parse', '--git-dir'], { cwd }).trim());
  } catch (err) {
    opError(`could not resolve the git directory (${err.message}) — refusing to mutate without a recovery record`);
  }
  if (!existsSync(gitDir)) {
    opError(`the resolved git directory does not exist (${gitDir}) — refusing to mutate without a recovery record`);
  }
  return { root, gitDir };
}

export function resolveBaseAndRealRoot(root, cwd, baseArg) {
  let rootReal;
  try {
    rootReal = realpathSync(root);
  } catch (err) {
    opError(`could not resolve real path of repository root: ${err.message}`);
  }
  let base = baseArg;
  if (base === undefined) {
    base = resolveBase(cwd);
    if (base === null) {
      opError(
        'could not resolve a base ref (no main/master/origin trunk found) — ' +
        'pass --base <ref> explicitly so the diff is non-empty'
      );
    }
  }
  return { rootReal, base };
}

export function selectDiffTargets({
  base, cwd, root, rootReal, testGlobs, sourceGlobs, excludeGlobs, polyglot, generatedFiles, shard = null, useJson,
}) {
  let diff;
  try {
    diff = gitDiff(base, cwd);
  } catch (err) {
    opError(`git diff failed: ${err.message}`);
  }

  const changedLines = mutate.changedLinesFromDiff(diff);
  const diffEligibleFilesAll = filterTargetFiles(changedLines, { testGlobs, sourceGlobs, excludeGlobs, polyglot });
  const effectiveRootReal = rootReal ?? realpathSync(root);

  for (const f of diffEligibleFilesAll) {
    assertWithinRoot(resolve(root, f), `diff target ${f}`, root, effectiveRootReal);
  }

  const shardEligibleAll = selectShardFiles(diffEligibleFilesAll, shard);
  const shardEmpty = shard !== null && diffEligibleFilesAll.length > 0 && shardEligibleAll.length === 0;

  const deletedLines = deletedLinesFromDiff(diff);
  const readGit = (args) => git(args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  const commentOnlyFiles = shardEligibleAll.filter((f) => {
    if (polyglotLanguage(f) !== null) return false;
    const oldSide = deletedLines[f];
    if (oldSide === undefined) return false;
    const newSource = readFileSafe(resolve(root, f));
    if (newSource === null) return false;
    return fileChangeIsCommentOnly({
      oldSource: readOldSource(readGit, base, oldSide.oldPath),
      newSource,
      added: changedLines[f] ?? [],
      deleted: oldSide.lines,
    });
  });
  const commentOnly = new Set(commentOnlyFiles);

  const projectVersion = (source) => {
    try { return JSON.parse(source).version; } catch { return undefined; }
  };
  const fromVersion = projectVersion(readOldSource(readGit, base, 'package.json'));
  const pkgPath = resolve(root, 'package.json');
  const toVersion = symlinkEscapesRoot(pkgPath, effectiveRootReal) === null
    ? projectVersion(readFileSafe(pkgPath))
    : undefined;
  const versionOnlyFiles = shardEligibleAll.filter((f) => {
    if (commentOnly.has(f) || !generatedFiles.has(f)) return false;
    const oldSide = deletedLines[f];
    if (oldSide === undefined || oldSide.oldPath !== f) return false;
    const newSource = readFileSafe(resolve(root, f));
    if (newSource === null) return false;
    return fileChangeIsVersionOnly({
      oldSource: readOldSource(readGit, base, oldSide.oldPath),
      newSource,
      fromVersion,
      toVersion,
    });
  });
  const notCovered = new Set([...commentOnlyFiles, ...versionOnlyFiles]);
  const diffEligibleFiles = shardEligibleAll.filter((f) => !notCovered.has(f));

  const skippedReport = () => {
    const skipped = {
      ...(commentOnlyFiles.length > 0 ? { commentOnly: [...commentOnlyFiles] } : {}),
      ...(versionOnlyFiles.length > 0 ? { versionOnly: [...versionOnlyFiles] } : {}),
    };
    return Object.keys(skipped).length > 0 ? { skipped } : {};
  };

  if (commentOnlyFiles.length > 0 && !useJson) {
    console.log(
      `hollow-test: ${commentOnlyFiles.length} changed file(s) touched only comment or blank ` +
      'lines, so there is no changed behaviour to mutate and this gate does not cover them:'
    );
    for (const f of commentOnlyFiles) console.log(`  ${f}`);
  }
  if (versionOnlyFiles.length > 0 && !useJson) {
    console.log(
      `hollow-test: ${versionOnlyFiles.length} changed file(s) changed only version literals, ` +
      'so there is no changed behaviour to mutate and this gate does not cover them:'
    );
    for (const f of versionOnlyFiles) console.log(`  ${f}`);
  }

  return { changedLines, commentOnlyFiles, versionOnlyFiles, notCovered, diffEligibleFiles, shardEmpty, skippedReport };
}

function escapesRoot(relPath) {
  return relPath === '' || relPath.split(sep)[0] === '..' || isAbsolute(relPath);
}

function symlinkEscapesRoot(absolutePath, rootReal) {
  let real;
  try {
    real = realpathSync(absolutePath);
  } catch {
    return null;
  }
  const rel = relative(rootReal, real);
  return escapesRoot(rel) ? real : null;
}

function assertWithinRoot(absolutePath, label, root, rootReal) {
  const rel = relative(root, absolutePath);
  if (escapesRoot(rel)) {
    opError(`${label} resolves outside the repository root (${root}) — refusing to read or mutate it`);
  }
  const realEscape = symlinkEscapesRoot(absolutePath, rootReal);
  if (realEscape !== null) {
    opError(
      `${label} resolves inside the repository root textually but escapes it via a ` +
      `symlink (real path: ${realEscape}) — refusing to read or mutate it`
    );
  }
  return rel;
}

export function resolveExplicitTargets({ targets, rails, cwd, root, rootReal, polyglot }) {
  const explicitTargets = targets.map((t) => {
    const rel = assertWithinRoot(resolve(cwd, t), `--target ${t}`, root, rootReal);
    return normalizeRepoRelativePath(rel);
  });

  const railsGlobs = [];
  for (const ticketFile of rails) {
    let globs;
    try {
      globs = readRailsFromTicketFile(resolve(cwd, ticketFile));
    } catch (err) {
      opError(`--rails ${ticketFile}: ${err.message}`);
    }
    if (globs.length === 0) {
      opError(`--rails ${ticketFile}: no "rails" declared (expected a non-empty array of paths/globs)`);
    }
    railsGlobs.push(...globs);
  }

  let railsFiles = [];
  if (railsGlobs.length > 0) {
    let allFiles;
    try {
      allFiles = git(['ls-files', '--full-name'], { cwd }).split('\n').filter(Boolean);
    } catch (err) {
      opError(`git ls-files failed: ${err.message}`);
    }
    railsFiles = expandRailsToFiles(railsGlobs, allFiles);
    if (railsFiles.length === 0) {
      opError(`--rails declared globs matched no tracked files: ${railsGlobs.join(', ')}`);
    }
    for (const f of railsFiles) {
      assertWithinRoot(resolve(root, f), `--rails matched ${f}`, root, rootReal);
    }
  }

  const explicitFiles = [...new Set([...explicitTargets, ...railsFiles])];
  const isSupportedTarget = (f) => isSupportedSourceExtension(f, { polyglot });
  const mutableExplicitFiles = [...new Set([...explicitTargets, ...railsFiles.filter(isSupportedTarget)])];

  for (const f of explicitFiles) {
    if (readFileSafe(resolve(root, f)) === null) {
      opError(
        `--target/--rails file not found or unreadable: ${f} — ` +
        'a mistyped path, deleted/renamed file, or stale rails entry would ' +
        'otherwise silently produce a vacuous 0-mutant pass'
      );
    }
  }

  return { explicitTargets, railsFiles, explicitFiles, mutableExplicitFiles, isSupportedTarget };
}

export function buildValidatedFileTargets({
  diffEligibleFiles, explicitTargets, railsFiles, explicitFiles, mutableExplicitFiles,
  isSupportedTarget, changedLines, maxMutants, root, rootReal,
}) {
  const effectiveChangedLines = { ...changedLines };
  for (const f of explicitFiles) delete effectiveChangedLines[f];

  const unsupportedTargets = explicitTargets.filter((f) => !isSupportedTarget(f));
  if (unsupportedTargets.length > 0) {
    opError(
      `--target ${unsupportedTargets.join(', ')} is not a supported source language — ` +
      'mutation operators are JS/TS-shaped, and mutating another language yields ' +
      'syntactically invalid code that is scored as "killed" rather than testing anything.'
    );
  }

  const droppedRails = railsFiles.filter((f) => !isSupportedTarget(f));
  if (droppedRails.length > 0) {
    console.warn(
      `hollow-test: ${droppedRails.length} --rails match(es) are not a supported source ` +
      `language and will not be mutated: ${droppedRails.join(', ')}`
    );
  }
  const mutableRails = railsFiles.filter(isSupportedTarget);
  if (railsFiles.length > 0 && mutableRails.length === 0) {
    opError(
      `--rails matched ${railsFiles.length} file(s), none of which are a supported ` +
      `source language (${[...new Set(railsFiles.map((f) => f.replace(/^.*(\.[^.]*)$/, '$1')))].join(', ')}) — ` +
      'nothing could be mutated, which would otherwise report a vacuous pass.'
    );
  }

  const allTargetFiles = [...new Set([...diffEligibleFiles, ...mutableExplicitFiles])];
  const effectiveRootReal = rootReal ?? realpathSync(root);
  for (const f of allTargetFiles) {
    assertWithinRoot(resolve(root, f), `mutation target ${f}`, root, effectiveRootReal);
  }

  const fileTargets = buildFileTargets(allTargetFiles, effectiveChangedLines, maxMutants, root, mutableExplicitFiles);

  const starvedByBudget = fileTargets.filter(
    (t) => mutableExplicitFiles.includes(t.file) && t.quota === 0
  );
  if (starvedByBudget.length > 0) {
    opError(
      `--max ${maxMutants} is too small to allocate mutation budget to explicit ` +
      `target(s): ${starvedByBudget.map((t) => t.file).join(', ')} — increase ` +
      `--max to at least ${mutableExplicitFiles.length}, or reduce the number of ` +
      'explicit --target/--rails files'
    );
  }

  return fileTargets;
}

export function validateTargetSyntax(fileTargets, { cwd, polyglot, useJson }) {
  let typeScriptNotice = null;
  for (const target of fileTargets) {
    const originalContent = readFileSafe(target.absolutePath);
    if (originalContent === null) continue;
    const polyLang = polyglot ? polyglotLanguage(target.file) : null;
    if (polyLang !== null) {
      const polySyntax = checkPolyglotSyntax(target.absolutePath, originalContent, polyLang);
      if (polySyntax.verdict === 'unknown') {
        opError(polySyntax.detail || `${target.file}: polyglot syntax check unavailable`);
      }
      if (polySyntax.verdict !== 'valid') {
        opError(`${target.file} does not parse unmutated (${polyLang}): ${polySyntax.detail}, so its mutants cannot be judged`);
      }
      continue;
    }
    const problem = syntaxCheckProblem(target.absolutePath);
    if (problem !== null) opError(problem.replace(target.absolutePath, target.file));
    const language = syntaxLanguage(target.absolutePath);
    const typeScript = language === 'typescript' ? resolveTypeScript(target.absolutePath) : null;
    if (typeScript !== null && typeScriptNotice === null) {
      typeScriptNotice = `hollow-test: TypeScript-family files are syntax-checked with typescript ${typeScript.version} (${typeScript.path})`;
    }
    const syntax = checkSyntaxDetail(target.absolutePath, cwd);
    if (syntax.verdict !== 'valid') {
      const checker = language === 'javascript'
        ? 'node --check'
        : typeScript !== null
          ? `typescript ${typeScript.version} (${typeScript.path})`
          : 'the syntax checker';
      if (syntax.verdict === 'unknown') {
        opError(
          `${target.file} could not be syntax-checked with ${checker}: ${syntax.detail}, so its mutants cannot be judged`
        );
      }
      opError(
        `${target.file} does not parse unmutated with ${checker}, so its mutants cannot be judged`
      );
    }
  }
  if (typeScriptNotice !== null) {
    (useJson ? console.error : console.log)(typeScriptNotice);
  }
}
