// review-calibration/lib/cli-helpers.mjs
// Pure CLI presentation, argument validation, and recovery reporting helpers.
// Keeps bin/review-calibration.mjs concise (<400L) with zero LLM imports.

export const DEFAULT_REVIEW_TIMEOUT_SEC = 300;
export const TIMEOUT_UNIT_MS = 1000;
export const VALID_TIERS = ['cheap', 'mid', 'frontier'];

export const HELP_TEXT = `
review-calibration — reviewer recall measurement via planted bugs (ADLC C8)

Usage:
  review-calibration --review-cmd "cmd with {base} placeholder" [options]

A plant is caught only when a finding locates it AND a cheap-model judge
confirms it identifies the defect. Echoing changed lines scores ~0 — enforced
by a built-in control on every run.

Options:
  --review-cmd <cmd>    (required) Command to run the reviewer. {base} is the
                        commit ref. Emit JSON findings (adversarial-review --json
                        shape) for rigorous scoring; prose is consumed weakly.
                        Spawned directly without a shell; on Windows invoke Node
                        entrypoints (e.g. "node path/to/cli.mjs") rather than .cmd shims.
  --review-timeout <s>  Timeout in seconds for --review-cmd (default: ${DEFAULT_REVIEW_TIMEOUT_SEC})
  --commit <ref>        Commit to target for plant selection (default: HEAD)
  --plants <n>          Number of bugs to plant (default: 8)
  --min-recall <f>      Minimum recall to pass the gate (default: 0.5)
  --min-precision <f>   Optional minimum precision to also require
  --min-plants <n>      Minimum valid-plant count required to report a recall
                        measurement (default: 4). Below this, the sample is
                        too small to mean anything — refuses with exit 1
                        instead of printing a scorecard.
  --scorer <mode>       judge (default; cheap-model semantic match) |
                        string (LEGACY location-only — gameable by echoing,
                        prints a warning; not a trustworthy recall number)
  --files <list>        Fallback comma-separated file list
  --plants-file <path>  JSON array of authored plants:
                        [{file,line,original,mutated,category?,defect?,witness?}]
  --tier cheap|mid|frontier  Model tier for the LLM judge (default: cheap)
  --review-provider <name>  Provider/model family the --review-cmd subprocess
                        actually uses (e.g. anthropic, openai, gemini). The
                        subprocess can't be introspected generically, so the
                        caller must state it. Compared against the judge's
                        own resolved provider — if they match, the "who
                        reviews the reviewer" independence claim is
                        undermined (same-family blind spots go undetected).
                        Warns by default; see --strict.
  --strict              Gate-fail (exit 2) instead of warning when
                        --review-provider matches the judge's resolved
                        provider. Requires --review-provider.
  --unsafe-no-sandbox   Run witness commands without an OS sandbox when bwrap /
                        sandbox-exec is unavailable (ONLY safe inside a
                        disposable VM or container).
  --json                Machine-readable JSON output
  --prompt-only         Print a representative judge prompt and exit 0 (no
                        API key or git repo needed)
  --help                Show this help

Exit codes:
  0  Recall (and precision, if set) meet thresholds
  1  Operational error (dirty tree, no plants, review crashed, no judge available,
     or the scorer's own control self-test failed)
  2  Recall/precision below thresholds (gate fails), or --strict provider match

ADLC phase: P5 meta-gate — "who reviews the reviewer"
`;

export function buildPromptOnlySample() {
  return {
    placeholderPlant: {
      file: 'src/example.mjs',
      line: 42,
      category: 'off-by-one',
      original: 'i <= arr.length',
      mutated: 'i < arr.length',
      defect: 'off-by-one bound change causes an out-of-bounds read',
    },
    placeholderFinding: {
      file: 'src/example.mjs',
      line: 42,
      description: '<reviewer finding text will appear here>',
      evidence: null,
    },
  };
}

export function validateCliValues(values) {
  const reviewTimeoutRaw = values['review-timeout'];
  if (!/^[1-9]\d*$/.test(String(reviewTimeoutRaw))) {
    return { error: `--review-timeout must be a positive integer (seconds), got: ${reviewTimeoutRaw}` };
  }
  const reviewTimeout = Number(reviewTimeoutRaw);
  const maxPlants = parseInt(values.plants, 10);
  const minRecall = parseFloat(values['min-recall']);
  const minPrecision = values['min-precision'] != null ? parseFloat(values['min-precision']) : null;
  const minPlants = parseInt(values['min-plants'], 10);
  const scorerMode = values.scorer;
  const reviewProvider = values['review-provider'];
  const strict = values.strict;

  if (Number.isNaN(maxPlants) || maxPlants < 1) {
    return { error: '--plants must be a positive integer' };
  }
  if (Number.isNaN(minPlants) || minPlants < 1) {
    return { error: `--min-plants must be a positive integer, got: ${values['min-plants']}` };
  }
  if (Number.isNaN(minRecall) || minRecall < 0 || minRecall > 1) {
    return { error: '--min-recall must be between 0 and 1' };
  }
  if (minPrecision != null && (Number.isNaN(minPrecision) || minPrecision < 0 || minPrecision > 1)) {
    return { error: '--min-precision must be between 0 and 1' };
  }
  if (scorerMode !== 'judge' && scorerMode !== 'string') {
    return { error: `--scorer must be "judge" or "string" (got "${scorerMode}")` };
  }
  if (strict && !reviewProvider) {
    return { error: '--strict requires --review-provider — nothing to compare the judge against' };
  }

  return {
    config: {
      reviewCmd: values['review-cmd'],
      reviewTimeout,
      commitRef: values.commit,
      maxPlants,
      minRecall,
      minPrecision,
      minPlants,
      scorerMode,
      filesFlag: values.files ?? '',
      tier: values.tier,
      useJson: values.json,
      reviewProvider,
      strict,
    },
  };
}

export function reportRecovery(recovery, recordPath, opErrorFn) {
  if (recovery.status === 'skip') {
    opErrorFn(
      `another review-calibration run (pid ${recovery.pid}) has plants in this tree, or its ` +
      `state cannot be established — wait for it, or remove ${recordPath} once it is gone`,
    );
  }
  if (recovery.status === 'conflict') {
    opErrorFn(
      `an interrupted run (pid ${recovery.pid}) left plants, but ${recovery.conflicts.join(', ')} ` +
      'no longer hold(s) the planted content, so nothing was restored. The original contents ' +
      `are in ${recordPath}; restore by hand, then delete that file.`,
    );
  }
  if (recovery.status === 'recovered' && recovery.restored.length > 0) {
    console.error(
      `restored ${recovery.restored.length} file(s) left planted by an interrupted run ` +
      `(pid ${recovery.pid}): ${recovery.restored.join(', ')}`,
    );
  }
}

export function formatIndependenceMessage(independence, reviewProvider, judgeProviderName) {
  if (independence.ambiguous) {
    return (
      `cannot verify provider independence between --review-provider "${reviewProvider}" and ` +
      `judge "${judgeProviderName}" — multi-family routers (e.g. bare agy) may share the same ` +
      'model family; specify the concrete provider or model (e.g. agy/gemini-3.5-flash)'
    );
  }
  return (
    `judge and --review-provider are both "${judgeProviderName}" — the reviewer-under-test ` +
    'and the judge scoring it share the same model family, undermining the "who reviews ' +
    'the reviewer" independence this gate exists to check'
  );
}
