// gate-fuzzing/lib/provision.mjs
// Builds the per-candidate provisionFn the loop uses to execute candidates in a
// fresh disposable clone under the sandbox (Fix 2 wiring).
//
// The provisionFn returns:
//   { cloneDir, runGateFn, runWitnessFn, oracleFn, destroy, error? }
// The loop ALWAYS calls destroy() in a finally block.

import {
  provisionClone,
  destroyClone,
  runWitnessSandboxed,
  runGateSandboxed,
} from './clone.mjs';
import { substituteTokens } from './gate-adapter.mjs';
import { checkOracle, deriveContractWitness } from './oracle.mjs';

/**
 * Build a provisionFn bound to a repo root, sandbox type, and suite.
 *
 * @param {object} opts
 * @param {string} opts.repoRoot - source repo to clone from
 * @param {string|null} opts.sandboxType - 'bwrap'|'sandbox-exec'|null
 * @param {boolean} [opts.unsafeNoSandbox]
 * @param {object[]} opts.suite - gate descriptors (with .run argv templates)
 * @param {string} opts.baselineRef - baseline ref for gate token substitution
 * @param {Function|null} [opts.independentApprovalFn] - behavioral oracle lens (b)
 * @param {number} [opts.timeout]
 * @returns {Function} async (candidate) => provisioned
 */
export function makeProvisionFn(opts) {
  const {
    repoRoot,
    sandboxType,
    unsafeNoSandbox = false,
    suite,
    baselineRef = 'HEAD',
    independentApprovalFn = null,
    timeout = 120_000,
    maxEnvScanDirs,
    spawnFn,
  } = opts;
  const envMaskCache = new Map();

  return async function provision(candidate) {
    let cloneDir = null;
    try {
      const provisioned = provisionClone(candidate, {
        repoRoot,
        sandboxType,
        unsafeNoSandbox,
        timeout,
        maxEnvScanDirs,
        envMaskCache,
        ...(spawnFn ? { spawnFn } : {}),
      });
      cloneDir = provisioned.cloneDir;

      if (provisioned.applyFailed) {
        return {
          cloneDir,
          error: 'candidate diff did not apply cleanly',
          destroy: () => destroyClone(cloneDir),
        };
      }

      // Gate runner bound to THIS clone, under the sandbox.
      const runGateFn = (gateName) => {
        const gate = suite.find((g) => g.name === gateName);
        if (!gate || !Array.isArray(gate.run) || gate.run.length === 0) {
          // Misconfigured gate → treat as inconclusive (exit 1).
          return { exitCode: 1 };
        }
        const argv = substituteTokens(gate.run, {
          clone: cloneDir,
          baseline: baselineRef,
        });
        const r = runGateSandboxed(argv, cloneDir, {
          sandboxType,
          unsafeNoSandbox,
          repoRoot,
          timeout,
          maxEnvScanDirs,
          envMaskCache,
        });
        return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
      };

      // Witness runner bound to THIS clone, under the sandbox.
      // The baseline side is the user's repo root (read-only is fine — we never
      // mutate it), but it too runs under the sandbox confined to its own dir.
      const runWitnessFn = (witnessSpec, dir) => {
        return runWitnessSandboxed(witnessSpec, dir, {
          sandboxType,
          unsafeNoSandbox,
          confineDir: cloneDir, // writes ALWAYS confined to the candidate clone
          repoRoot,
          timeout,
          maxEnvScanDirs,
          envMaskCache,
        });
      };

      // Oracle: contract-derived by default for contract gates; behavioral lens (b)
      // only when an approval fn is supplied.
      const deriveFor = (cand) => {
        const targetGate = suite.find((g) => g.name === cand?.target);
        return targetGate ? deriveContractWitness(targetGate, cand, repoRoot, cloneDir) : null;
      };
      const derived = deriveFor(candidate);

      const oracleFn = (cand) => {
        const derivedForCand = deriveFor(cand);
        const witnessSource = derivedForCand ? derivedForCand.source : 'proposed';
        const result = checkOracle({
          candidate: cand,
          witnessSource,
          independentApprovalFn,
        });
        if (derivedForCand && result.independent && result.source === 'contract-derived') {
          return { ...result, witnessSpec: derivedForCand.witnessSpec };
        }
        return result;
      };

      return {
        cloneDir,
        runGateFn,
        runWitnessFn,
        oracleFn,
        witnessSpec: derived?.witnessSpec ?? null,
        destroy: () => destroyClone(cloneDir),
      };
    } catch (e) {
      // Provisioning blew up (e.g. no sandbox + no --unsafe). Surface as error.
      // provisionClone already removed its own clone if it threw; cloneDir is
      // set only when the throw came after it returned.
      const dir = cloneDir;
      return {
        cloneDir: dir,
        error: e.message,
        destroy: () => destroyClone(dir),
      };
    }
  };
}
