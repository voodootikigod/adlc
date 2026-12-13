#!/usr/bin/env node
// review-calibration — reviewer recall measurement via planted bugs (ADLC C8)
//
// A plant is CAUGHT only when a reviewer finding LOCATES it AND the configured
// judge (a cheap model) confirms it identifies the defect. A finding's `repro`
// is never executed: the reviewer under test does not get to run commands here.
// There is no string-match shortcut: a reviewer that merely echoes changed lines
// scores ~0, proven by the built-in echo control that runs on every invocation.
//
// Safety: refuses to run on a dirty tree. Plants are written atomically and
// restored in finally; before any file is planted an in-flight record goes to
// the git dir, so a run killed mid-review (SIGTERM, SIGKILL) is restored by the
// next run before its dirty-tree check.

import { readFileSync } from 'node:fs';
import {
  parseArgs, pass, gateFail, opError, printJson, promptOnly,
  git, isDirty, isGitRepo, mutate,
  complete as coreComplete, extractJson as coreExtractJson, detectProvider,
} from '@adlc/core';
import { filterCodeFiles, selectPlants, loadPlantsFile } from '../lib/targets.mjs';
import { runWithPlants } from '../lib/runner.mjs';
import { parseFindings } from '../lib/findings.mjs';
import { scorePlants } from '../lib/scorer.mjs';
import {
  makeLlmJudge, referenceJudge, JUDGE_SYSTEM, buildJudgePrompt, checkProviderIndependence,
  resolveEffectiveProvider,
} from '../lib/judge.mjs';
import { defaultRun, filterEquivalentMutants } from '../lib/verify.mjs';
import { echoControl, formatRecall, judgeBoundFailure, oracleReviewer } from '../lib/controls.mjs';
import {
  createJournal, recoverInflight, recordPathFor, writeFileAtomic,
} from '../lib/inflight.mjs';
import { printScorecard, buildJsonReport } from '../lib/report.mjs';
import {
  DEFAULT_REVIEW_TIMEOUT_SEC,
  TIMEOUT_UNIT_MS,
  VALID_TIERS,
  HELP_TEXT,
  buildPromptOnlySample,
  validateCliValues,
  reportRecovery,
  formatIndependenceMessage,
} from '../lib/cli-helpers.mjs';

// ── arg parsing ──────────────────────────────────────────────────────────────

const { values } = parseArgs({
  options: {
    'review-cmd':   { type: 'string' },
    'review-timeout': { type: 'string', default: String(DEFAULT_REVIEW_TIMEOUT_SEC) },
    commit:         { type: 'string', default: 'HEAD' },
    plants:         { type: 'string', default: '8' },
    'min-recall':   { type: 'string', default: '0.5' },
    'min-precision':{ type: 'string' },
    'min-plants':   { type: 'string', default: '4' },
    scorer:         { type: 'string', default: 'judge' }, // judge | string
    files:          { type: 'string' },
    'plants-file':  { type: 'string' },
    tier:           { type: 'string', default: 'cheap' },
    'review-provider': { type: 'string' },
    'unsafe-no-sandbox': { type: 'boolean', default: false },
    strict:         { type: 'boolean', default: false },
    json:           { type: 'boolean', default: false },
    'prompt-only':  { type: 'boolean', default: false },
    help:           { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(HELP_TEXT);
  process.exit(0);
}

if (!VALID_TIERS.includes(values.tier)) {
  opError(`--tier must be cheap|mid|frontier, got: ${values.tier}`);
}

// --prompt-only: print a representative judge prompt and exit 0. Checked
// BEFORE the --review-cmd requirement and any git/dirty-tree checks — the
// tool must be usable with zero setup, not just zero API keys.
if (values['prompt-only']) {
  const { placeholderPlant, placeholderFinding } = buildPromptOnlySample();
  promptOnly(`${JUDGE_SYSTEM}\n\n${buildJudgePrompt(placeholderPlant, placeholderFinding)}`);
  // promptOnly exits; unreachable
}

if (!values['review-cmd']) {
  console.log(HELP_TEXT);
  process.exit(1);
}

const validated = validateCliValues(values);
if (validated.error) opError(validated.error);

const {
  reviewCmd,
  reviewTimeout,
  commitRef,
  maxPlants,
  minRecall,
  minPrecision,
  minPlants,
  scorerMode,
  filesFlag,
  tier,
  useJson,
  reviewProvider,
  strict,
} = validated.config;
const cwd = process.cwd();

// ── safety checks ────────────────────────────────────────────────────────────

if (!isGitRepo(cwd)) opError('not a git repository');

// ── recover plants an interrupted run left behind (before the dirty check) ────

const repoRoot = git(['rev-parse', '--show-toplevel'], { cwd }).trim();
const recordPath = recordPathFor(git(['rev-parse', '--absolute-git-dir'], { cwd }).trim());
const journal = createJournal({ recordPath, repoRoot });
reportRecovery(recoverInflight({ recordPath, repoRoot }), recordPath, opError);

if (isDirty(cwd)) opError('commit or stash first — review-calibration plants bugs in-place and restores them');

// ── resolve the judge BEFORE expensive work (fail closed, never string-match silently) ──

let judge;
let judgeProviderName;
if (scorerMode === 'string') {
  console.error(
    'WARNING: --scorer string is location-only and is defeated by a reviewer that ' +
    'echoes changed lines. This recall number is NOT trustworthy. Use the default ' +
    '(judge) scorer for an honest measurement.',
  );
  judge = () => true; // any locating finding counts — the gameable legacy behavior
} else {
  const judgeProvider = detectProvider();
  if (!judgeProvider) {
    opError(
      'no LLM provider for the judge — set ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY, ' +
      'or pass --scorer string (gameable, warned). Refusing to emit a string-matched recall number.',
    );
  }
  judgeProviderName = resolveEffectiveProvider(judgeProvider, tier);
  judge = makeLlmJudge(coreComplete, coreExtractJson, tier);
}

// ── provider-independence guard (issue #64) ──────────────────────────────────

const independence = checkProviderIndependence(reviewProvider, judgeProviderName);
if (independence.same) {
  const msg = formatIndependenceMessage(independence, reviewProvider, judgeProviderName);
  if (strict) {
    gateFail(msg);
  } else {
    console.error(
      `WARNING: ${msg}. Use --strict to fail the gate on this, or pass --review-provider ` +
      'for a provider different from the judge\'s.',
    );
  }
}

// ── select plants ────────────────────────────────────────────────────────────

let plants;
if (values['plants-file']) {
  const { plants: loaded, errors } = loadPlantsFile(values['plants-file'], cwd);
  if (errors.length > 0) opError(`plants file problems:\n  ${errors.join('\n  ')}`);
  if (loaded.length === 0) opError('plants file contains no valid plants — cannot calibrate');
  plants = loaded.slice(0, maxPlants);
} else {
  let commitFiles = [];
  try {
    const treeOutput = git(['diff-tree', '--no-commit-id', '-r', '--name-only', commitRef], { cwd });
    commitFiles = treeOutput.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch (err) {
    opError(`git diff-tree failed for commit "${commitRef}": ${err.message}`);
  }
  let codeFiles = filterCodeFiles(commitFiles);
  if (codeFiles.length === 0 && filesFlag.trim() !== '') {
    codeFiles = filterCodeFiles(filesFlag.split(',').map((f) => f.trim()).filter(Boolean));
  }
  if (codeFiles.length === 0) {
    opError('no eligible code files found in commit (or --files fallback) — nothing to plant');
  }
  plants = selectPlants(codeFiles, cwd, maxPlants, mutate.generateMutants);
  if (plants.length === 0) opError('no mutants could be generated from the target files — cannot calibrate');
}

// ── equivalent-mutant filter (plants WITH a witness must discriminate) ────────

const witnessRunFn = values['unsafe-no-sandbox']
  ? (cmd, args, dir) => defaultRun(cmd, args, dir, { unsafeNoSandbox: true })
  : undefined;
let validPlants;
let equivalent;
let discarded;
try {
  ({ valid: validPlants, equivalent, discarded } = filterEquivalentMutants(plants, cwd, witnessRunFn, { journal }));
} catch (err) {
  opError(err.message);
}
const exclusionLines = [...discarded, ...equivalent].map((p) => `${p.file}:${p.line} — ${p.reason}`);
if (validPlants.length === 0) {
  opError(
    `all ${plants.length} plant(s) were excluded — each was discarded (unparseable mutant or a witness that ` +
    'could not start) or no witness discriminated mutant from original ' +
    `(an equivalent mutant, or a broken witness) — cannot calibrate:\n  ${exclusionLines.join('\n  ')}`,
  );
}
for (const line of exclusionLines) console.error(`WARNING: excluded ${line}`);
if (validPlants.length < minPlants) {
  opError(
    `only ${validPlants.length} valid plant(s) (--min-plants requires ${minPlants}) — ` +
    'the sample is too small to certify a recall measurement; raise --plants, adjust the ' +
    'target files, or lower --min-plants if this small a sample is deliberate.',
  );
}
const equivalentExcluded = equivalent.length;
const plantsDiscarded = {
  total: discarded.length,
  unparseable: discarded.filter((p) => p.kind === 'unparseable').length,
  spawnFailed: discarded.filter((p) => p.kind === 'spawn-failed').length,
};

// ── control self-test (deterministic, no network) — bounds the scorer ─────────

const echoScore = await echoControl({ plants: validPlants, judge: referenceJudge, scorePlants });
const oracleScore = await scorePlants(validPlants, oracleReviewer(validPlants), { judge: referenceJudge });
if (!echoScore.bounded) {
  opError(`scorer self-test FAILED: echo control scored recall ${formatRecall(echoScore.echoRecall)} (must be ~0) — the scorer has a non-semantic shortcut`);
}
if (oracleScore.recall < 0.999) {
  opError(`scorer self-test FAILED: oracle control scored recall ${oracleScore.recall.toFixed(3)} (must be 1.0) — the scorer has false negatives`);
}

// ── SIGINT / SIGTERM / SIGHUP: restore on a catchable interrupt ─────────────

const preOriginals = new Map();
for (const plant of validPlants) {
  if (!preOriginals.has(plant.absolutePath)) {
    try { preOriginals.set(plant.absolutePath, readFileSync(plant.absolutePath, 'utf8')); } catch { /* runner errors properly */ }
  }
}
let plantedFiles = preOriginals;
const handleSignal = () => {
  if (plantedFiles !== null) {
    for (const [absPath, content] of plantedFiles) {
      try { writeFileAtomic(absPath, content); } catch { /* the in-flight record remains */ }
    }
  }
  process.exit(1);
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, handleSignal);

// ── run review with all plants applied ───────────────────────────────────────

let runResult;
try {
  const reviewTimeoutMs = reviewTimeout * TIMEOUT_UNIT_MS;
  runResult = runWithPlants(validPlants, reviewCmd, commitRef, cwd, reviewTimeoutMs, {
    journal,
    unsafeNoSandbox: values['unsafe-no-sandbox'],
  });
} catch (err) {
  plantedFiles = null;
  opError(`planting or review command failed: ${err.message}`);
}
plantedFiles = null;

const { exitCode, timedOut, stdout } = runResult;
if (timedOut) opError('review command timed out');
if (exitCode !== 0 && exitCode !== 2) {
  opError(`review command exited with code ${exitCode} — expected 0 or 2`);
}

// ── score real findings (strictly from stdout; never mix stderr logs) ────────

const findings = parseFindings(stdout);

let judgeVerdicts = 0;
const countedJudge = async (plant, finding) => {
  judgeVerdicts++;
  return judge(plant, finding);
};
const score = await scorePlants(validPlants, findings, { judge: countedJudge });

// ── control self-test #2 — bounds the JUDGE that actually scored ─────────────

const configuredJudgeControl = judgeVerdicts > 0
  ? await echoControl({ plants: validPlants, judge, scorePlants })
  : { echoRecall: null, bounded: null };

const judgeBoundError = judgeBoundFailure({
  scorerMode,
  bounded: configuredJudgeControl.bounded,
  echoRecall: configuredJudgeControl.echoRecall,
  judgeProviderName,
  tier,
});
if (judgeBoundError) opError(judgeBoundError);

const scorecard = {
  ...score,
  commit: commitRef,
  minRecall,
  minPrecision,
  scorer: scorerMode,
  reviewExitCode: exitCode,
  equivalentExcluded,
  plantsDiscarded,
  configuredJudgeEchoRecall: configuredJudgeControl.echoRecall,
  configuredJudgeBounded: configuredJudgeControl.bounded,
};

// ── output ────────────────────────────────────────────────────────────────────

if (useJson) printJson(buildJsonReport(scorecard));
else printScorecard(scorecard);

// ── exit ──────────────────────────────────────────────────────────────────────

const recallFail = score.recall < minRecall;
const precisionFail = minPrecision != null && (score.precision === null || score.precision < minPrecision);
if (recallFail || precisionFail) {
  if (useJson) process.exit(2);
  const precisionPart = minPrecision != null
    ? `, precision ${score.precision != null ? `${(score.precision * 100).toFixed(1)}%` : 'null (could not be measured)'} (min ${(minPrecision * 100).toFixed(1)}%)`
    : '';
  gateFail(
    `gate fails — recall ${(score.recall * 100).toFixed(1)}% (min ${(minRecall * 100).toFixed(1)}%)` +
    precisionPart,
  );
}
pass();
