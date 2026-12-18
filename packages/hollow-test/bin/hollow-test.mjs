#!/usr/bin/env node
// hollow-test — diff-scoped mutation gate (ADLC C4)
// Refuses to run on a dirty working tree. Mutates files in place and restores
// them via finally blocks, a SIGINT handler, an exclusive worktree lock, and an
// on-disk in-flight record that the NEXT run recovers from after an uncatchable kill.

import { pass, opError, printJson, isDirty } from '@adlc/core';
import { parseHollowTestArgs } from '../lib/cli-args.mjs';
import { beginInflightSession } from '../lib/inflight-session.mjs';
import {
  resolveRepoDirs, resolveBaseAndRealRoot, selectDiffTargets,
  resolveExplicitTargets, buildValidatedFileTargets, validateTargetSyntax,
} from '../lib/target-selection.mjs';
import { assertGreenBaseline, runMutationTrials } from '../lib/mutation-loop.mjs';
import { evaluateMutationVerdict } from '../lib/verdict-checks.mjs';
import { buildJsonReport } from '../lib/report.mjs';

const args = parseHollowTestArgs();
const { root, gitDir } = resolveRepoDirs(args.cwd);
const session = beginInflightSession({ gitDir, root, useJson: args.useJson });

try {
  if (isDirty(args.cwd)) {
    opError('commit or stash first — hollow-test mutates files in place and restores them');
  }

  const { rootReal, base } = resolveBaseAndRealRoot(root, args.cwd, args.baseArg);

  const {
    changedLines, versionOnlyFiles, notCovered, diffEligibleFiles, shardEmpty, skippedReport,
  } = selectDiffTargets({
    base,
    cwd: args.cwd,
    root,
    rootReal,
    testGlobs: args.testGlobs,
    sourceGlobs: args.sourceGlobs,
    excludeGlobs: args.excludeGlobs,
    polyglot: args.polyglot,
    generatedFiles: args.generatedFiles,
    shard: args.shard,
    useJson: args.useJson,
  });

  const {
    explicitTargets, railsFiles, explicitFiles, mutableExplicitFiles, isSupportedTarget,
  } = resolveExplicitTargets({
    targets: args.targets,
    rails: args.rails,
    cwd: args.cwd,
    root,
    rootReal,
    polyglot: args.polyglot,
  });

  // Fast-exit on comment-only or version-only diffs without paying for baseline.
  if (diffEligibleFiles.length === 0 && explicitFiles.length === 0 && notCovered.size > 0) {
    if (args.useJson) {
      printJson({ ...buildJsonReport([]), ...skippedReport() });
      process.exit(0);
    }
    pass(versionOnlyFiles.length > 0
      ? 'comment- or version-only diff — no changed behaviour to mutate'
      : 'comment-only diff — no changed behaviour to mutate');
  }

  if (shardEmpty && explicitFiles.length === 0) {
    if (args.useJson) {
      printJson({ ...buildJsonReport([]), shard: args.shard });
      process.exit(0);
    }
    pass(`shard ${args.shard.index}/${args.shard.total} has no eligible files to mutate`);
  }

  await assertGreenBaseline({
    skipBaseline: args.skipBaseline,
    testCmd: args.testCmd,
    timeoutMs: args.timeoutMs,
    cwd: args.cwd,
  });

  if (diffEligibleFiles.length === 0 && explicitFiles.length === 0) {
    opError(
      'nothing to mutate — the diff contains no eligible source files ' +
      '(only test/spec/non-code files changed). Pass --target <file> or ' +
      '--rails <ticket-file> to declare mutation target(s) explicitly ' +
      '(e.g. for a rails-authoring or characterization-test ticket).'
    );
  }

  const fileTargets = buildValidatedFileTargets({
    diffEligibleFiles,
    explicitTargets,
    railsFiles,
    explicitFiles,
    mutableExplicitFiles,
    isSupportedTarget,
    changedLines,
    maxMutants: args.maxMutants,
    root,
    rootReal,
  });

  validateTargetSyntax(fileTargets, {
    cwd: args.cwd,
    polyglot: args.polyglot,
    useJson: args.useJson,
  });

  session.installSigintHandler();

  const { results, unreadableTargets } = await runMutationTrials({
    fileTargets,
    polyglot: args.polyglot,
    includeStructural: args.includeStructural,
    fileTestMap: args.fileTestMap,
    testCmd: args.testCmd,
    timeoutMs: args.timeoutMs,
    cwd: args.cwd,
    useJson: args.useJson,
    session,
  });

  evaluateMutationVerdict({
    results,
    fileTargets,
    diffEligibleFiles,
    mutableExplicitFiles,
    unreadableTargets,
    skippedReport,
    recoveredInflight: session.recoveredInflight,
    useJson: args.useJson,
  });
} finally {
  session.release();
}
