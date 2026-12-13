// Sandbox builders for live-deps: repo-command plane (signal-safe) and model plane.

import { join } from 'node:path';
import { HOOK_SECRET_ENV_VARS, scrubHookSecrets } from '@adlc/core';
import { NETWORK, READ_POLICY } from '../sandbox.mjs';
import { SafeSandbox } from '../safe-sandbox.mjs';
import { modelPlaneFilesystem, allocateModelPlaneTmpDir } from '../model-plane.mjs';
import { repoCommandEnv } from '../env-scrub.mjs';
import { defaultBoundedReadOnlyPaths } from './io.mjs';

const REPO_COMMAND_AMBIENT_ADLC_VARS = new Set(['ADLC_TICKET', 'ADLC_P4_ENFORCEMENT']);
const BLOCKED_TRUST_ROOT_VARS = new Set(HOOK_SECRET_ENV_VARS);

export function createSandboxBuilders({ config, io, sandboxSpec }) {
  const sandboxFor = (worktree) => new SafeSandbox({
    mode: sandboxSpec.mode,
    backend: sandboxSpec.backend,
    worktree,
    syntheticHome: join(worktree, '.fleet-home'),
    readOnlyPaths: defaultBoundedReadOnlyPaths(),
    exec: async (argv, opts) => {
      io.mkdirp(join(worktree, '.fleet-home'));
      const res = await io.spawnWorker(argv[0], argv.slice(1), { cwd: worktree, killGroup: true, ...opts });
      if (res?.error) throw res.error;
      if (res?.timedOut) {
        const e = new Error(`command timed out${opts?.timeout ? ` after ${opts.timeout} ms` : ''}`);
        e.stdout = res.stdout;
        e.stderr = res.stderr;
        e.timedOut = true;
        throw e;
      }
      if (res?.signal != null) {
        const e = new Error(`command killed by signal ${res.signal}`);
        e.stdout = res.stdout;
        e.stderr = res.stderr;
        e.signal = res.signal;
        throw e;
      }
      if (res?.status !== 0) {
        const e = new Error(
          typeof res?.status === 'number'
            ? `command failed (exit ${res.status})`
            : 'command failed (no exit status)'
        );
        e.stdout = res?.stdout;
        e.stderr = res?.stderr;
        throw e;
      }
      return `${res.stdout ?? ''}`;
    },
  });

  const repoCmdEnv = (worktree) => {
    const passthrough = (config.envPassthrough ?? []).filter((name) => !BLOCKED_TRUST_ROOT_VARS.has(name));
    const passthroughSet = new Set(passthrough);
    const filteredSource = {};
    for (const [k, v] of Object.entries(io.env ?? {})) {
      if (BLOCKED_TRUST_ROOT_VARS.has(k)) continue;
      if (k.startsWith('ADLC_') && !REPO_COMMAND_AMBIENT_ADLC_VARS.has(k) && !passthroughSet.has(k)) continue;
      filteredSource[k] = v;
    }
    return scrubHookSecrets(repoCommandEnv(filteredSource, {
      passthrough,
      syntheticHome: join(worktree, '.fleet-home'),
    }));
  };

  const warnedMissingState = new Set();
  const modelSandboxFor = (worktree, adapters) => {
    const allocatedTmp = allocateModelPlaneTmpDir(io.env?.TMPDIR);
    let writablePaths;
    let missingStateFiles;
    try {
      ({ writablePaths, missingStateFiles } = modelPlaneFilesystem({
        adapters,
        home: io.env.HOME,
        tmpDir: allocatedTmp.tmpDir,
        extraWritable: config.modelPlaneWritable ?? [],
      }));
    } catch (err) {
      allocatedTmp.cleanup();
      throw err;
    }
    const unwarned = missingStateFiles.filter((f) => !warnedMissingState.has(f));
    for (const f of unwarned) warnedMissingState.add(f);
    if (unwarned.length) {
      console.error(
        `fleet: model-plane sandbox is not granting ${unwarned.join(', ')} ` +
        '(declared harness state that does not exist on this host). If the worker fails to ' +
        'write it, re-run with --model-plane-writable <path>.'
      );
    }
    const sandbox = new SafeSandbox({
      mode: sandboxSpec.mode,
      backend: sandboxSpec.backend,
      worktree,
      syntheticHome: null,
      writablePaths,
      network: NETWORK.ALLOW,
      readPolicy: READ_POLICY.HOST,
      exec: async (argv, opts) => io.spawnWorker(argv[0], argv.slice(1), opts),
    });
    return { sandbox, tmpEnv: allocatedTmp.env, cleanup: allocatedTmp.cleanup };
  };

  return { sandboxFor, repoCmdEnv, modelSandboxFor };
}
