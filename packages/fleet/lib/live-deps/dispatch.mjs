// Pre-strike, provisioning, worker dispatch, and mirror fetch-back + gateWorktree parity.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HOOK_SECRET_ENV_VARS, redactSecrets, scrubHookSecrets } from '@adlc/core';
import * as worktrees from '../worktrees.mjs';
import { getAdapter } from '../adapters/index.mjs';
import { serializeStrikeTranscriptJsonl } from '../adapters/_shared.mjs';
import { transportCredential } from '../adapters/transport-credential.mjs';
import { ladderAdapters } from '../quartermaster.mjs';
import { builderPrompt, fixPrompt } from '../charters.mjs';
import { modelPlaneEnv } from '../env-scrub.mjs';
import { assertWorktreeLink, assertMirrorConfigPristine, HOST_SAFE_GIT_FLAGS, gitCommonDir } from '../git-mirror.mjs';
import { buildBoundedModelSandbox, bridgeArgv, mirrorFetchBack, policyFromConfig } from '../extensions.mjs';
import { fleetLogPath, fleetTranscriptPath, PRE_STRIKE_MAX_MS, PRE_STRIKE_MAX_OUTPUT_BYTES } from './io.mjs';

export function createDispatchOps({
  repo,
  config,
  statusDir,
  sandboxSpec,
  io,
  entryFor,
  attemptFor,
  adapterForSeat,
  ladderAdaptersFor,
  dispatchedBuilders,
  cutTips,
  boundedMode,
  mirrorMode,
  charterAddendum,
  dispatchTimeoutMs,
  sandboxFor,
  repoCmdEnv,
  modelSandboxFor,
  now,
}) {
  let lastPolicy = null;

  const preStrike = config.preStrikeArgv ? async ({ ticket, strike }) => {
    const [cmd, ...args] = config.preStrikeArgv;
    let res;
    try {
      const timeout = Math.max(
        1,
        Math.min(PRE_STRIKE_MAX_MS, config.deadline == null ? PRE_STRIKE_MAX_MS : config.deadline - now()),
      );
      res = await io.spawnWorker(cmd, args, {
        cwd: repo,
        env: scrubHookSecrets(config.preStrikeEnv ?? {}),
        shell: false,
        killGroup: true,
        maxOutputBytes: PRE_STRIKE_MAX_OUTPUT_BYTES,
        timeout,
      });
    } catch (e) {
      return { ok: false, reason: `pre-strike command could not be spawned for ${ticket.id} strike ${strike}: ${e.message}` };
    }
    if (res?.error) return { ok: false, reason: `pre-strike command could not run: ${res.error.message ?? res.error}` };
    if (res?.timedOut) return { ok: false, reason: `pre-strike command timed out before strike ${strike}` };
    if (res?.signal != null) return { ok: false, reason: `pre-strike command killed by signal ${res.signal} before strike ${strike}` };
    if (res?.status === 0) return { ok: true };
    return {
      ok: false,
      reason: `pre-strike command exited ${res?.status ?? '?'} before strike ${strike}: ${String(res?.stderr ?? '').trim().slice(0, 300)}`,
    };
  } : undefined;

  const describeSandbox = () => ({ ...policyFromConfig(config), ...(lastPolicy ?? {}) });

  const provision = ({ ticket, worktree }) => {
    const entry = entryFor(ticket);
    if (!entry) return adapterForSeat(ticket, null).provision?.({ worktree, config, writeJson: io.writeJson });
    for (const name of ladderAdapters(entry)) {
      getAdapter(name).provision?.({ worktree, config, writeJson: io.writeJson });
    }
    return undefined;
  };

  const dispatch = async ({ ticket, worktree, strike, deadEnds = [], gateWorktree, branch }) => {
    const prompt = (strike > 1 || deadEnds.length > 0)
      ? fixPrompt(ticket, config.gate, deadEnds, { addendum: charterAddendum })
      : builderPrompt(ticket, config.gate, { addendum: charterAddendum });
    if (strike >= 2 && io.exists(worktree)) {
      assertWorktreeLink({ path: worktree, gitDirRoot: mirrorMode ? config.modelPlaneGitMirror : gitCommonDir(repo, io.git) });
      if (mirrorMode) assertMirrorConfigPristine({ mirror: config.modelPlaneGitMirror, gitAt: io.git });
      worktrees.resetWorktree(worktree, (...args) => io.git(worktree)(...HOST_SAFE_GIT_FLAGS, ...args), cutTips.get(ticket.id) ?? null);
    }
    if (config.workerDeps) {
      try { io.copyTree(config.workerDeps, join(worktree, 'node_modules')); }
      catch (e) { return { exitCode: 1, output: `worker-deps copy failed: ${e.message}`, timedOut: false, usageStatus: 'unreported' }; }
    }
    const attempt = attemptFor(ticket, strike);
    const seat = attempt?.seat ?? null;
    const adapter = adapterForSeat(ticket, seat);
    const priorBuilders = dispatchedBuilders.get(ticket.id) ?? [];
    for (let s = priorBuilders.length + 1; s < strike; s++) {
      const prev = attemptFor(ticket, s)?.seat ?? null;
      priorBuilders.push(prev ? { adapter: prev.adapter, model: prev.model, provider: prev.provider ?? null } : { adapter: null, model: null, provider: null });
    }
    priorBuilders.push({
      adapter: seat?.adapter ?? adapter.name ?? config.adapter ?? 'claude-code',
      model: seat ? seat.model : (config.model ?? null),
      provider: seat?.provider ?? null,
    });
    dispatchedBuilders.set(ticket.id, priorBuilders);

    const rawAuthKey = seat ? transportCredential(adapter, seat.transport) : config.modelAuthKey;
    const modelAuthKey = HOOK_SECRET_ENV_VARS.includes(rawAuthKey) ? null : rawAuthKey;
    const env = scrubHookSecrets(modelPlaneEnv(io.env, {
      modelAuthKey,
      extra: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: ticket.id },
    }));

    let modelSandbox;
    let egress = null;
    let dispatchCleanup = null;
    let dispatchTmpEnv = null;
    if (boundedMode) {
      let built;
      try {
        built = await buildBoundedModelSandbox({
          config, io, sandboxSpec, worktree, adapter, ticketId: ticket.id, repo,
          extraWritable: mirrorMode ? [config.modelPlaneGitMirror] : [],
        });
      } catch (e) {
        return { exitCode: 1, output: e.message, timedOut: false, usageStatus: 'unreported', policyMismatch: e.code === 'sandbox-policy-mismatch' };
      }
      modelSandbox = built.sandbox;
      egress = built.egress;
      dispatchCleanup = built.cleanup;
      lastPolicy = { ...built.description, gitSource: mirrorMode ? 'mirror' : 'shared', mirror: mirrorMode ? config.modelPlaneGitMirror : null };
    } else {
      const hostBuilt = modelSandboxFor(worktree, ladderAdaptersFor(ticket, adapter));
      modelSandbox = hostBuilt.sandbox;
      dispatchTmpEnv = hostBuilt.tmpEnv;
      dispatchCleanup = hostBuilt.cleanup;
    }

    let res;
    const timeoutMs = dispatchTimeoutMs();
    const deadlineTruncated = config.deadline != null && timeoutMs < (config.timeoutMinutes ?? 30) * 60000;
    try {
      res = await adapter.dispatch({
        worktree,
        prompt,
        timeoutMs,
        env: { ...env, ...(dispatchTmpEnv ?? {}), ...(egress?.env ?? {}) },
        exec: (cmd, args, opts) => modelSandbox.run(
          bridgeArgv({ egress, argv: modelSandbox.mapCommand ? modelSandbox.mapCommand([cmd, ...args]) : [cmd, ...args] }),
          { ...opts, killGroup: true },
        ),
        command: config.adapterCommand ?? undefined,
        args: config.adapterArgs ?? undefined,
        model: seat ? seat.model : (config.model ?? undefined),
        useStdin: config.adapterStdin === true,
      });
    } finally {
      if (dispatchCleanup) await dispatchCleanup();
    }

    const logPath = fleetLogPath(statusDir, repo, ticket.id);
    let reset = strike === 1;
    const write = (text) => { io.appendLog(logPath, text, { reset }); reset = false; };
    const where = attempt?.channel
      ? ` channel=${attempt.channel}${attempt.escalatedFrom ? ` (escalated from ${attempt.escalatedFrom})` : ''}`
      : '';
    res = { ...res, deadlineTruncated };
    write(`=== ${ticket.id} strike ${strike}${where} ===\n${res.output ?? ''}\n`);

    const transcriptPath = fleetTranscriptPath(statusDir, repo, ticket.id, strike);
    const transcriptJsonl = serializeStrikeTranscriptJsonl({
      ticketId: ticket.id,
      strike,
      adapter: attempt?.adapter ?? adapter?.name ?? 'unknown',
      output: res.output ?? '',
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      toolEvents: res.toolEvents ?? [],
    });
    io.appendLog(transcriptPath, transcriptJsonl, { reset: true });

    if (res.exitCode === 0 && !res.timedOut && !/TICKET-BLOCKED/.test(res.output)) {
      try {
        if (existsSync(worktree)) assertWorktreeLink({ path: worktree, gitDirRoot: mirrorMode ? config.modelPlaneGitMirror : gitCommonDir(repo, io.git) });
        if (mirrorMode) assertMirrorConfigPristine({ mirror: config.modelPlaneGitMirror, gitAt: io.git });
        const hostGit = io.git(worktree);
        worktrees.commitWorker(worktree, ticket.id, (...args) => hostGit(...HOST_SAFE_GIT_FLAGS, ...args), { cutTip: cutTips.get(ticket.id) ?? null });
        if (mirrorMode) {
          const fb = mirrorFetchBack({ repo, mirror: config.modelPlaneGitMirror, workerBranch: branch, cutTip: cutTips.get(ticket.id), gatePath: gateWorktree, gitAt: io.git });
          if (!fb.ok) {
            write(`mirror fetch-back failed: ${redactSecrets(fb.detail ?? fb.reason)}\n`);
            return { ...res, exitCode: 1, output: `${res.output}\nmirror fetch-back failed (${fb.step ?? '?'}): ${redactSecrets(fb.detail ?? fb.reason)}`, timedOut: false, mirrorFetchFailed: true };
          }
          cutTips.set(ticket.id, fb.sha);
          // Mirror gateWorktree parity: populate workerDeps or run sandboxed config.init
          // on the fetched-back gate worktree so gate commands see the same deps as shared mode.
          if (gateWorktree && gateWorktree !== worktree) {
            if (config.workerDeps) {
              try {
                io.copyTree(config.workerDeps, join(gateWorktree, 'node_modules'));
              } catch (e) {
                const detail = redactSecrets(e.message);
                write(`gate worktree worker-deps copy failed: ${detail}\n`);
                return { ...res, exitCode: 1, output: `${res.output}\ngate worktree worker-deps copy failed: ${detail}`, timedOut: false };
              }
            } else if (config.init) {
              try {
                await sandboxFor(gateWorktree).run(['/bin/sh', '-c', config.init], { env: repoCmdEnv(gateWorktree), timeout: dispatchTimeoutMs() });
              } catch (e) {
                const detail = redactSecrets(e.message);
                write(`gate worktree init failed: ${detail}\n`);
                return { ...res, exitCode: 1, output: `${res.output}\ngate worktree init failed: ${detail}`, timedOut: false };
              }
            }
          }
        }
      } catch (e) {
        const output = `${res.output}\ncommit failed: ${redactSecrets(e.message)}`;
        write(`commit failed: ${redactSecrets(e.message)}\n`);
        return { ...res, exitCode: 1, output, timedOut: false };
      }
    }
    return { ...res, blocked: /TICKET-BLOCKED/.test(res.output) };
  };

  return { preStrike, provision, dispatch, describeSandbox };
}
