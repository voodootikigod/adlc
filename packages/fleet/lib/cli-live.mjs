// Live orchestration, quartermaster planning, extension file loading, and canary
// execution extracted from bin/fleet.mjs to keep both modules under 400 lines.

import { printJson, scrubHookSecrets } from '@adlc/core';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  existsSync, mkdtempSync, rmSync, mkdirSync, openSync, fstatSync,
  readSync, closeSync, constants as fsConstants,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { REASON_CODES } from './scheduler.mjs';
import { loadStatus } from './status.mjs';
import { readLockOwner, releaseLock } from './lock.mjs';
import { runPreflight } from './preflight.mjs';
import { reconcileRun } from './resume.mjs';
import { buildLiveDeps, defaultIo } from './live-deps.mjs';
import { runFleet, runExitCode, failedBlockedCount, pausedCount } from './run.mjs';
import { resultDocument, RUN_REASONS } from './result.mjs';
import { selfIdentity, lockProbes } from './proc.mjs';
import {
  assertAdapterCanForceModel,
  assertNoArgvOverride,
  planSeats,
  previewArgv,
  quartermasterEngaged,
} from './quartermaster.mjs';
import { builderPrompt, fenceDeadEnd } from './charters.mjs';
import { getAdapter } from './adapters/index.mjs';
import { SafeSandbox } from './safe-sandbox.mjs';
import { SYSTEM_ROOTS } from './bounded-model-plane.mjs';
import { repoCommandEnv } from './env-scrub.mjs';

/**
 * Print what the operator-local registry WOULD dispatch, without dispatching.
 */
export async function buildQuartermasterPlan({ repo, dir, tickets, onlyIds, config, refuse }) {
  if (!quartermasterEngaged({ env: process.env, repoDir: repo })) {
    try {
      getAdapter(config.adapter ?? 'claude-code');
      assertAdapterCanForceModel({ adapter: config.adapter, model: config.model, adapterArgs: config.adapterArgs });
      for (const ticket of tickets) {
        if (ticket?.completed === true) continue;
        if (onlyIds && !onlyIds.includes(ticket.id)) continue;
        builderPrompt(ticket, config.gate);
      }
    } catch (e) {
      refuse(`fleet: ${e.message}`);
    }
    return { engaged: false, seats: [] };
  }

  let planned;
  try {
    assertNoArgvOverride(config);
    planned = planSeats({ tickets, onlyIds, repoDir: repo, env: process.env, adlcDir: dir });
  } catch (e) {
    for (const n of e.notices ?? []) console.error(`notice: ${n}`);
    refuse(`quartermaster: ${e.message}`);
  }
  for (const n of planned.notices) console.error(`notice: ${n}`);

  const seats = [];
  for (const ticket of tickets) {
    const entry = planned.seats.get(ticket.id);
    if (!entry) continue;
    const { job, route, seat } = entry;
    let prompt;
    try {
      prompt = builderPrompt(ticket, config.gate);
    } catch (e) {
      refuse(`fleet: ${e.message}`);
    }
    const argv = await previewArgv({ seat, prompt });
    seats.push({
      id: ticket.id,
      job,
      channel: route.channel,
      adapter: seat.adapter,
      model: seat.model,
      transport: seat.transport,
      provider: seat.provider,
      escalation: (entry.escalation ?? []).map((rung) => ({
        channel: rung.channel,
        adapter: rung.seat.adapter,
        model: rung.seat.model,
        transport: rung.seat.transport,
      })),
      argv: { command: argv.cmd, args: argv.args.map((a) => (a === prompt ? '<prompt>' : a)) },
    });
  }
  return { engaged: true, registryPath: planned.registryPath, notices: planned.notices, seats };
}

/** Render a built quartermaster plan for the human-readable dry run. */
export function printQuartermasterPlan(quartermaster) {
  if (!quartermaster.engaged) {
    console.log('  quartermaster: not engaged (no operator-local registry) — dispatch uses --adapter / --model.');
    return;
  }
  console.log(`  quartermaster registry: ${quartermaster.registryPath}`);
  for (const seat of quartermaster.seats) {
    console.log(
      `  ${seat.id.padEnd(8)} job=${seat.job} channel=${seat.channel} adapter=${seat.adapter} ` +
        `model=${seat.model} transport=${seat.transport}`
    );
    console.log(`           argv: ${seat.argv.command} ${JSON.stringify(seat.argv.args)}`);
    if (seat.escalation?.length > 0) {
      const rungs = seat.escalation.map((r) => `${r.channel} (${r.adapter} ${r.model})`).join(' → ');
      console.log(`           escalates on retry: ${rungs}`);
    }
  }
}

export const MAX_EXTENSION_FILE_BYTES = 4 * 1024 * 1024;

export function readBoundedFile(
  path,
  max = MAX_EXTENSION_FILE_BYTES,
  { openSync: open = openSync, fstatSync: fstat = fstatSync, readSync: read = readSync, closeSync: close = closeSync } = {},
) {
  const fd = open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const st = fstat(fd);
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > max) throw new Error(`${st.size} bytes exceeds ${max}`);
    const buf = Buffer.alloc(max + 1);
    let total = 0;
    for (;;) {
      const n = read(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > max) throw new Error(`more than ${max} bytes (the file grew while it was read)`);
      if (total === buf.length) break;
    }
    return buf.subarray(0, total).toString('utf8');
  } finally { try { close(fd); } catch { /* already closed */ } }
}

export function loadExtensionFiles(config, readFile = (p) => readBoundedFile(p)) {
  const out = { initialDeadEnds: [], charterAddendum: null };
  const checked = (flag, path) => {
    try { return readFile(path); } catch (e) { throw new Error(`${flag} ${path}: ${e.message}`); }
  };
  if (config.deadEndFile) out.initialDeadEnds = [fenceDeadEnd('PRIOR_ROUND', checked('--dead-end-file', config.deadEndFile))];
  if (config.charterFile) out.charterAddendum = checked('--charter-file', config.charterFile);
  return out;
}

export const CANARY_SYSTEM_ROOTS = Object.freeze([...SYSTEM_ROOTS]);

export function canaryReadOnlyPaths(pathExists = existsSync) {
  return CANARY_SYSTEM_ROOTS.filter((p) => pathExists(p));
}

export function canaryTimeout(deadline, nowMs) {
  return deadline == null ? undefined : Math.max(1, deadline - nowMs);
}

export async function runLive({ repo, dir, all, config, onlyIds, json = false }, {
  io = defaultIo(),
  preflight = runPreflight,
  build = buildLiveDeps,
  run = runFleet,
  loadPrior = loadStatus,
  reconcile = reconcileRun,
  release = releaseLock,
  now = Date.now,
  readFile,
  emit = printJson,
} = {}) {
  const repoGit = io.git(repo);
  const say = json ? (m) => console.error(m) : (m) => console.log(m);
  const finish = (code, { runId = null, summary = null, reason = null, sandbox = {}, warnings = [] } = {}) => {
    if (json) emit(resultDocument({ runId, exitCode: code, summary, reason, sandbox, warnings }));
    return code;
  };

  const deadline = config.wallClockMinutes ? now() + config.wallClockMinutes * 60_000 : null;
  let files;
  try { files = loadExtensionFiles(config, readFile ?? undefined); }
  catch (e) { console.error(`fleet: ${e.message}`); return finish(1, { reason: RUN_REASONS.PREFLIGHT }); }

  const railHookInstalled = () => {
    try { execFileSync('bash', ['-lc', 'test -f "$HOME/.claude/plugins/cache/adlc/adlc"/*/hooks/adlc-hook.mjs 2>/dev/null || command -v adlc >/dev/null'], { stdio: 'ignore' }); return true; }
    catch { return false; }
  };

  const canaryTimeoutMs = () => canaryTimeout(deadline, now());
  const dispatchCanary = async ({ sandboxSpec }) => {
    let tmp;
    try {
      tmp = mkdtempSync(join(tmpdir(), 'fleet-canary-'));
      mkdirSync(join(tmp, '.home'), { recursive: true });
      const sb = new SafeSandbox({
        mode: sandboxSpec.mode, backend: sandboxSpec.backend, worktree: tmp, syntheticHome: join(tmp, '.home'),
        readOnlyPaths: canaryReadOnlyPaths(io.pathExists ?? existsSync),
        exec: async (argv, opts) => {
          const r = await io.spawnWorker(argv[0], argv.slice(1), { cwd: tmp, killGroup: true, ...opts });
          if (r?.error) throw r.error;
          if (r?.timedOut) throw new Error('canary command timed out');
          if (r?.signal != null) throw new Error(`canary command killed by signal ${r.signal}`);
          if (r?.status !== 0) throw new Error(r?.stderr || `canary command failed (exit ${r?.status ?? 'none'})`);
          return `${r.stdout ?? ''}`;
        },
      });
      const canaryEnv = scrubHookSecrets(repoCommandEnv(io.env, { syntheticHome: join(tmp, '.home') }));
      const out = await sb.run(
        ['/bin/sh', '-c', 'echo __fleet_canary_ok__'],
        { env: canaryEnv, ...(canaryTimeoutMs() != null ? { timeout: canaryTimeoutMs() } : {}) },
      );
      return { ok: String(out).includes('__fleet_canary_ok__'), output: String(out) };
    } catch (e) { return { ok: false, output: e.message }; }
    finally { if (tmp) try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  };

  let pre;
  try {
    pre = await preflight({
      repo, config, statusDir: dir, io,
      self: selfIdentity(), probes: lockProbes(),
      railHookInstalled,
      dispatchCanary: config.canary === false ? undefined : dispatchCanary,
      remainingMs: deadline == null ? null : () => canaryTimeout(deadline, now()),
    });
  } catch (e) {
    console.error(`preflight threw: ${e?.stack ?? e?.message ?? e}`);
    if (readLockOwner(dir)?.pid === process.pid) release(dir);
    return finish(1, { reason: RUN_REASONS.PREFLIGHT });
  }
  for (const w of pre.warnings) console.error(`warning: ${w}`);
  if (!pre.ok) {
    console.error(`preflight failed: ${pre.reason}`);
    return finish(pre.exitCode ?? 1, { reason: pre.reasonCode ?? RUN_REASONS.PREFLIGHT, warnings: pre.warnings });
  }
  if (deadline != null && now() >= deadline) {
    console.error('wall clock expired during preflight; nothing dispatched');
    release(dir);
    return finish(2, { reason: REASON_CODES.WALL_CLOCK, warnings: pre.warnings });
  }

  try {
    const prior = loadPrior(dir);
    let resume;
    if (prior) {
      const rec = reconcile({ all, status: prior, repo, io });
      if (rec.refused) { console.error(`cannot resume: ${rec.reason}`); return finish(1, { runId: prior.runId ?? null, reason: RUN_REASONS.RESUME_REFUSED }); }
      if (rec.resume) { resume = { status: rec.status, integrationBranch: rec.status.integrationBranch }; console.error(`resuming run ${rec.status.runId} on ${rec.status.integrationBranch}`); }
    }

    const runId = resume ? resume.status.runId : `${new Date(now()).toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
    const baseSha = resume ? resume.status.baseSha : repoGit('rev-parse', config.base);
    let seats;
    if (quartermasterEngaged({ env: io.env, repoDir: repo })) {
      try {
        assertNoArgvOverride(config);
        const planned = planSeats({ tickets: all, repoDir: repo, env: io.env, adlcDir: dir });
        for (const n of planned.notices) console.error(`notice: ${n}`);
        console.error(`quartermaster: dispatching from ${planned.registryPath}`);
        seats = planned.seats;
      } catch (e) {
        for (const n of e.notices ?? []) console.error(`notice: ${n}`);
        console.error(`quartermaster: ${e.message}`);
        return finish(1, { runId, reason: RUN_REASONS.DISPATCH_REFUSED });
      }
    } else {
      try {
        assertAdapterCanForceModel({ adapter: config.adapter, model: config.model, adapterArgs: config.adapterArgs });
      } catch (e) {
        console.error(`fleet: ${e.message}`);
        return finish(1, { runId, reason: RUN_REASONS.DISPATCH_REFUSED });
      }
    }

    const runConfig = {
      ...config, baseSha, sandboxMode: pre.sandboxSpec.mode, onlyIds, startedAt: new Date(now()).toISOString(),
      deadline, initialDeadEnds: files.initialDeadEnds, charterAddendum: files.charterAddendum,
    };
    let deps;
    try {
      deps = build({ repo, config: runConfig, statusDir: dir, sandboxSpec: pre.sandboxSpec, io, seats });
    } catch (e) {
      console.error(`fleet: ${e.message}`);
      return finish(1, { runId, reason: RUN_REASONS.DISPATCH_REFUSED });
    }
    let summary;
    try {
      summary = await run({ all, runId, resume, config: runConfig, deps: { ...deps, now } });
    } catch (e) {
      console.error(`fleet run ${runId} failed: ${e?.stack ?? e?.message ?? e}`);
      return finish(1, { runId, reason: RUN_REASONS.DISPATCH_REFUSED, warnings: pre.warnings });
    }

    if (summary.contaminated) {
      say(`\nfleet run ${runId}: QUARANTINED — ${summary.contaminationReason}.` +
        ` Branch ${summary.integrationBranch} carries an ungated change and needs manual cleanup; no PR was opened.`);
    } else {
      const failed = failedBlockedCount(summary.results);
      const paused = pausedCount(summary.results);
      say(`\nfleet run ${runId}: ${summary.merged} merged, ${failed} failed/blocked${paused ? `, ${paused} paused` : ''} → ${summary.integrationBranch}` +
        `${summary.prCount ? ' (PR opened)' : ''}${summary.wallClockExpired ? ' (wall clock expired — resumable)' : ''}`);
    }
    return finish(runExitCode(summary), { runId, summary, sandbox: deps.describeSandbox?.() ?? {}, warnings: pre.warnings });
  } catch (e) {
    console.error(`fleet: ${e?.stack ?? e?.message ?? e}`);
    return finish(1, { reason: RUN_REASONS.DISPATCH_REFUSED, warnings: pre.warnings });
  } finally {
    release(dir);
  }
}
