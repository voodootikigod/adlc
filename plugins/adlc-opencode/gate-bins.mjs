// gate-bins.mjs — the ADLC command surface OpenCode maps to.
//
// First use of any gate must not fail with ENOENT, so the integration declares
// the full set up front (integration-plan §7 Phase A). The dispatcher routes
// `adlc <tool>` and runner verbs (`adlc run|accept|triage|simplify`).

/** The umbrella dispatcher (`@adlc/cli`, which also routes runner verbs via `adlc run|accept|triage|simplify`). */
export const DISPATCHERS = ['adlc'];

/** The 19 gate tools dispatched via `adlc <tool>` (integration-plan §7 Phase A). */
export const GATE_BINS = [
  'behavior-diff',
  'coldstart',
  'consensus-fix',
  'flail-detector',
  'gate-fuzzing',
  'gate-manifest',
  'hollow-test',
  'lesson-foundry',
  'merge-forecast',
  'model-ratchet',
  'model-router',
  'parallax',
  'preflight',
  'premortem',
  'rails-guard',
  'rejection-mining',
  'review-calibration',
  'skill-rot',
  'spec-lint',
];

import { resolveTrustedBinary } from '@adlc/core';
import {
  buildTrustedChildEnv,
  resolveTrustedBin,
  resolveTrustedNodeInvocation,
  sanitizeTrustedPath,
} from '@adlc/hook-engine/entry';

export { resolveTrustedBin, resolveTrustedNodeInvocation, sanitizeTrustedPath };

/** Everything the integration expects to be resolvable. */
export const ALL_BINS = [...DISPATCHERS, ...GATE_BINS];

/**
 * Scrub ADLC signing/admin secrets and untrusted PATH directories before
 * spawning any external child process.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function gateSpawnEnv(env = process.env) {
  return buildTrustedChildEnv(env);
}

/**
 * Resolve a trusted gate binary (`adlc`, etc.) from PATH.
 * Preserves unit-test mock seams when a custom `spawnImpl` is injected without
 * overriding `resolveTrustedBinaryImpl`; in production returns `null` (never
 * bare `'adlc'`) when untrusted or absent.
 *
 * @param {string} [name]
 * @param {object} [opts]
 * @returns {string | null}
 */
export function resolveGateBin(
  name = 'adlc',
  {
    env = process.env,
    explicitCommand = undefined,
    spawnImpl = null,
    defaultSpawnImpl = null,
    resolveTrustedBinaryImpl = resolveTrustedBinary,
  } = {},
) {
  if (name === 'adlc') {
    const override = explicitCommand !== undefined ? explicitCommand : env?.ADLC_CLI_COMMAND;
    if (typeof override === 'string' && override.trim().length > 0) {
      return override.trim();
    }
  }
  const isMockSpawnSeam =
    Boolean(spawnImpl) &&
    Boolean(defaultSpawnImpl) &&
    spawnImpl !== defaultSpawnImpl &&
    resolveTrustedBinaryImpl === resolveTrustedBinary;
  if (isMockSpawnSeam) {
    return name;
  }
  return resolveTrustedBin(name, env?.PATH, resolveTrustedBinaryImpl);
}
