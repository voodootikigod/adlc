#!/usr/bin/env node
// @adlc/fleet — parallel ticket orchestration on the ADLC.
// Exit codes (CONVENTIONS): 0 = ok · 1 = operational error · 2 = a ticket failed/blocked/paused.

import { parseArgs, gateFail, printJson, promptOnly } from '@adlc/core';
import { join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadPlan, activeTickets } from '../lib/plan.mjs';
import { planRound } from '../lib/scheduler.mjs';
import { loadConfig, resolveRunConfig, validateExtensionFlags, validateProsecutorFlags, parsePreStrike } from '../lib/config.mjs';
import { loadStatus } from '../lib/status.mjs';
import { readLockOwner, forceUnlock, isLockLive } from '../lib/lock.mjs';
import { resultDocument, RUN_REASONS } from '../lib/result.mjs';
import { lockProbes } from '../lib/proc.mjs';
import { builderPrompt, fixPrompt } from '../lib/charters.mjs';
import {
  buildQuartermasterPlan,
  printQuartermasterPlan,
  MAX_EXTENSION_FILE_BYTES,
  readBoundedFile,
  loadExtensionFiles,
  CANARY_SYSTEM_ROOTS,
  canaryReadOnlyPaths,
  canaryTimeout,
  runLive,
} from '../lib/cli-live.mjs';

export {
  MAX_EXTENSION_FILE_BYTES,
  readBoundedFile,
  loadExtensionFiles,
  CANARY_SYSTEM_ROOTS,
  canaryReadOnlyPaths,
  canaryTimeout,
  runLive,
};

const USAGE = `adlc-fleet — parallel ADLC ticket orchestration (or: adlc fleet ...)

Usage:
  adlc-fleet run [--concurrency N] [--dry-run] [--prompt-only] [--tickets T1,T2] [--base B] [--json]
                 [--adapter NAME] [--model MODEL] [--model-auth-key ENV_VAR]
                 [--adlc-bin PATH] [--review-bin PATH] [--review-provider NAME]
                 [--prosecute-fail-on low|medium|high|critical]
                 [--i-am-in-a-disposable-container] [--model-plane-writable PATH]
                 [--no-pr] [--no-complete] [--dead-end-file PATH] [--max-strikes N]
                 [--wall-clock-minutes M] [--charter-file PATH]
                 [--pre-strike-argv JSON_ARRAY --pre-strike-env JSON_OBJECT]
                 [--model-plane-read host|bounded] [--model-plane-read-only ABS,ABS,...]
                 [--model-plane-git shared|mirror] [--model-plane-git-mirror ABS_BARE_REPO]
                 [--model-plane-egress open|allowlist] [--worker-deps ABS_NODE_MODULES]
  adlc-fleet --prompt-only [--tickets T1,T2] [--charter-file PATH] [--dead-end-file PATH] [--json]
  adlc-fleet status [--json]
  adlc-fleet unlock [--force]

  --prompt-only  print worker charter prompts for ready tickets (or template) and exit 0 without locks, worktrees, or API keys

Exit codes: 0 ok · 1 operational error · 2 >= 1 ticket failed/blocked/paused, quarantined, or pr-open-failed (see --json "reason").`;

export function parseFlags(args) {
  const { values } = parseArgs({
    args,
    options: {
      concurrency: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'prompt-only': { type: 'boolean' },
      tickets: { type: 'string' },
      base: { type: 'string' },
      json: { type: 'boolean' },
      force: { type: 'boolean' },
      'i-am-in-a-disposable-container': { type: 'boolean' },
      adapter: { type: 'string' },
      model: { type: 'string' },
      'model-auth-key': { type: 'string' },
      'adapter-command': { type: 'string' },
      'adapter-args': { type: 'string' },
      'adlc-bin': { type: 'string' },
      'review-bin': { type: 'string' },
      'review-provider': { type: 'string' },
      'prosecute-fail-on': { type: 'string' },
      'model-plane-writable': { type: 'string', multiple: true },
      'no-pr': { type: 'boolean' },
      'no-complete': { type: 'boolean' },
      'dead-end-file': { type: 'string' },
      'max-strikes': { type: 'string' },
      'wall-clock-minutes': { type: 'string' },
      'charter-file': { type: 'string' },
      'pre-strike-argv': { type: 'string' },
      'pre-strike-env': { type: 'string' },
      'model-plane-read': { type: 'string' },
      'model-plane-read-only': { type: 'string' },
      'model-plane-git': { type: 'string' },
      'model-plane-git-mirror': { type: 'string' },
      'model-plane-egress': { type: 'string' },
      'worker-deps': { type: 'string' },
    },
    allowPositionals: true,
  });
  return values;
}

function intFlag(v) {
  if (v == null) return undefined;
  return /^-?\d+$/.test(v) ? Number(v) : Number.NaN;
}

export function extensionFlags(flags) {
  const preStrike = parsePreStrike({ argvJson: flags['pre-strike-argv'], envJson: flags['pre-strike-env'] });
  const ext = {
    noPr: flags['no-pr'] === true,
    noComplete: flags['no-complete'] === true,
    deadEndFile: flags['dead-end-file'] ?? undefined,
    maxStrikes: intFlag(flags['max-strikes']),
    wallClockMinutes: intFlag(flags['wall-clock-minutes']),
    charterFile: flags['charter-file'] ?? undefined,
    preStrikeArgv: preStrike.argv ?? undefined,
    preStrikeEnv: preStrike.env ?? undefined,
    modelPlaneRead: flags['model-plane-read'] ?? undefined,
    modelPlaneReadOnly: flags['model-plane-read-only'] ? flags['model-plane-read-only'].split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    modelPlaneGit: flags['model-plane-git'] ?? undefined,
    modelPlaneGitMirror: flags['model-plane-git-mirror'] ?? undefined,
    modelPlaneEgress: flags['model-plane-egress'] ?? undefined,
    workerDeps: flags['worker-deps'] ?? undefined,
  };
  validateExtensionFlags(ext);
  return ext;
}

export function prosecutorFlags(flags) {
  const pros = {
    adlcBin: flags['adlc-bin'] ?? undefined,
    reviewBin: flags['review-bin'] ?? undefined,
    reviewProvider: flags['review-provider'] ?? undefined,
    prosecuteFailOn: flags['prosecute-fail-on'] ?? undefined,
  };
  validateProsecutorFlags(pros);
  return pros;
}

function refuseFlags(message) {
  console.error(`fleet: ${message}`);
  if (process.argv.includes('--json')) {
    printJson(resultDocument({ runId: null, exitCode: 1, summary: null, reason: RUN_REASONS.DISPATCH_REFUSED, sandbox: {}, warnings: [] }));
  }
  process.exit(1);
}

function runPromptOnlyMode({ dir, config, flags, onlyIds }) {
  let files;
  try { files = loadExtensionFiles(config); } catch (e) { refuseFlags(e.message); }
  let ticketsFile = null;
  let template = false;
  const ticketsJsonPath = join(dir, 'tickets.json');
  if (!existsSync(ticketsJsonPath) && !existsSync(join(dir, 'tickets'))) {
    template = true;
  } else {
    try { ticketsFile = loadPlan(ticketsJsonPath); }
    catch (e) { refuseFlags(`could not load .adlc/tickets.json: ${e.message}`); }
    if (Array.isArray(ticketsFile?.errors) && ticketsFile.errors.length > 0) {
      refuseFlags(`could not load .adlc/tickets.json: ${ticketsFile.errors.join('; ')}`);
    }
  }

  let items = [];
  let readyNow = [];
  let waitingOnDeps = [];
  let subsetBlocked = [];

  if (template) {
    const sampleTicket = {
      id: '<TICKET_ID>',
      title: '<ticket title>',
      body: '<ticket body>',
      scope: ['<scope glob>'],
    };
    const prompt = files.initialDeadEnds.length > 0
      ? fixPrompt(sampleTicket, config.gate, files.initialDeadEnds, { addendum: files.charterAddendum })
      : builderPrompt(sampleTicket, config.gate, { addendum: files.charterAddendum });
    items = [{ ticket: sampleTicket, prompt }];
  } else {
    const all = ticketsFile.tickets ?? ticketsFile;
    const { admit, blocked } = planRound(all, { statusById: {}, inFlightIds: [], cap: Number.MAX_SAFE_INTEGER, onlyIds });
    const active = activeTickets(all).filter((t) => !onlyIds || onlyIds.includes(t.id));
    const readyIds = new Set(admit.map((t) => t.id));
    const waiting = active.filter((t) => !readyIds.has(t.id) && !blocked.includes(t.id));
    readyNow = admit.map((t) => t.id);
    waitingOnDeps = waiting.map((t) => t.id);
    subsetBlocked = blocked;
    items = admit.map((ticket) => ({
      ticket,
      prompt: files.initialDeadEnds.length > 0
        ? fixPrompt(ticket, config.gate, files.initialDeadEnds, { addendum: files.charterAddendum })
        : builderPrompt(ticket, config.gate, { addendum: files.charterAddendum }),
    }));
  }

  if (flags.json) {
    printJson({
      promptOnly: true,
      ...(template ? { template: true } : {}),
      prompts: items.map(({ ticket, prompt }) => ({ id: ticket.id, title: ticket.title ?? '', prompt })),
      readyNow,
      waitingOnDeps,
      subsetBlocked,
    });
    process.exit(0);
  }

  if (items.length === 0) {
    console.log('No ready tickets to prompt.');
    process.exit(0);
  }

  promptOnly(
    items.map(({ ticket, prompt }) => `# Ticket ${ticket.id}${ticket.title ? `: ${ticket.title}` : ''}\n\n${prompt}`),
  );
}

function runCli() {
  const raw = process.argv.slice(2);
  const sub = raw[0];

  if (!sub || sub === '--help' || sub === '-h') {
    console.log(USAGE);
    process.exit(0);
  }

  const dir = join(process.cwd(), '.adlc');

  if (sub === 'status') {
    const flags = parseFlags(raw.slice(1));
    const status = loadStatus(dir);
    if (!status) { console.log('no active fleet run (no .adlc/fleet-status.json)'); process.exit(0); }
    if (flags.json) printJson(status);
    else {
      console.log(`run ${status.runId}  base=${status.base}  integration=${status.integrationBranch}  sandbox=${status.sandboxMode}`);
      for (const [id, r] of Object.entries(status.tickets)) {
        const pros = r.prosecution ? `  prosecution=${r.prosecution}` : '';
        console.log(`  ${id.padEnd(8)} ${String(r.state).padEnd(10)} strikes=${r.strikes ?? 0}${pros}${r.reason ? `  (${r.reason})` : ''}`);
      }
    }
    process.exit(0);
  }

  if (sub === 'unlock') {
    let flags;
    try { flags = parseFlags(raw.slice(1)); } catch (e) { refuseFlags(e.message); }
    const owner = readLockOwner(dir);
    if (!owner) { console.log('no lock held'); process.exit(0); }
    if (!flags.force && isLockLive(owner, lockProbes())) {
      console.error(`fleet: refusing to unlock live run (pid ${owner.pid} on ${owner.host}, run ${owner.runId ?? '?'}); pass --force to override`);
      process.exit(1);
    }
    forceUnlock(dir);
    console.log(`released lock (was pid ${owner.pid} on ${owner.host}, run ${owner.runId ?? '?'})`);
    process.exit(0);
  }

  if (sub === 'run' || sub === '--prompt-only') {
    const flagArgs = sub === 'run' ? raw.slice(1) : raw;
    let flags;
    try { flags = parseFlags(flagArgs); } catch (e) { refuseFlags(e.message); }
    let ext;
    try { ext = extensionFlags(flags); } catch (e) { refuseFlags(e.message); }
    let pros;
    try { pros = prosecutorFlags(flags); } catch (e) { refuseFlags(e.message); }
    const runFlags = {
      concurrency: flags.concurrency ? Number(flags.concurrency) : undefined,
      base: flags.base,
      disposableContainer: flags['i-am-in-a-disposable-container'] === true,
      adapter: flags.adapter,
      model: flags.model,
      modelAuthKey: flags['model-auth-key'],
      adapterCommand: flags['adapter-command'] ?? undefined,
      adapterArgs: flags['adapter-args'] ? flags['adapter-args'].split(',') : undefined,
      modelPlaneWritable: flags['model-plane-writable'] ?? undefined,
      ...pros,
      ...ext,
    };
    let configResolved;
    try { configResolved = resolveRunConfig(loadConfig(dir), runFlags); } catch (e) { refuseFlags(e.message); }
    if (configResolved.modelPlaneGit === 'mirror' && configResolved.concurrency !== 1) {
      refuseFlags('--model-plane-git mirror requires concurrency 1 (one writable mirror per worker)');
    }
    const config = configResolved;
    for (const w of config.warnings) console.error(`warning: ${w}`);

    const onlyIds = flags.tickets ? flags.tickets.split(',').map((s) => s.trim()) : undefined;

    if (flags['prompt-only']) {
      runPromptOnlyMode({ dir, config, flags, onlyIds });
      return;
    }

    let ticketsFile;
    try {
      ticketsFile = loadPlan(join(dir, 'tickets.json'));
    } catch (e) {
      refuseFlags(`could not load .adlc/tickets.json: ${e.message}`);
    }
    const all = ticketsFile.tickets ?? ticketsFile;

    if (flags['dry-run']) {
      const cap = config.concurrency;
      const { admit, blocked } = planRound(all, { statusById: {}, inFlightIds: [], cap: Number.MAX_SAFE_INTEGER, onlyIds });
      const active = activeTickets(all).filter((t) => !onlyIds || onlyIds.includes(t.id));
      const readyIds = new Set(admit.map((t) => t.id));
      const waiting = active.filter((t) => !readyIds.has(t.id) && !blocked.includes(t.id));
      const plan = {
        integrationBranch: 'fleet/run-<runId>',
        concurrency: cap,
        base: config.base,
        baseSha: resolveBaseSha(config.base),
        readyNow: admit.map((t) => t.id),
        firstBatch: admit.slice(0, cap).map((t) => t.id),
        waitingOnDeps: waiting.map((t) => t.id),
        subsetBlocked: blocked,
        completedExcluded: all.length - active.length,
        worktreeRoot: process.cwd(),
        plannedWorktrees: Object.fromEntries(admit.map((t) => [t.id, join(process.cwd(), '.worktrees', `fleet-${t.id.toLowerCase()}`)])),
        integrationWorktree: join(process.cwd(), '.worktrees', 'fleet-integration'),
        readPolicy: config.modelPlaneRead,
        privateTmp: config.modelPlaneRead === 'bounded',
        gitSource: config.modelPlaneGit,
        mirror: config.modelPlaneGitMirror,
        egress: config.modelPlaneEgress,
        workerDeps: config.workerDeps,
        maxStrikes: config.maxStrikes,
        wallClockMinutes: config.wallClockMinutes,
        noPr: config.noPr,
        noComplete: config.noComplete,
      };
      buildQuartermasterPlan({ repo: process.cwd(), dir, tickets: all, onlyIds, config, refuse: refuseFlags }).then((quartermaster) => {
        if (flags.json) { printJson({ ...plan, quartermaster }); process.exit(0); }
        console.log(`fleet dry-run — integration branch ${plan.integrationBranch}, concurrency ${cap}, base ${config.base}`);
        console.log(`  ready now (${plan.readyNow.length}): ${plan.readyNow.join(', ') || '(none)'}`);
        console.log(`  first batch (cap ${cap}): ${plan.firstBatch.join(', ') || '(none)'}`);
        console.log(`  waiting on deps (${plan.waitingOnDeps.length}): ${plan.waitingOnDeps.join(', ') || '(none)'}`);
        if (plan.subsetBlocked.length) console.log(`  subset-blocked: ${plan.subsetBlocked.join(', ')}`);
        console.log(`  completed (excluded): ${plan.completedExcluded}`);
        printQuartermasterPlan(quartermaster);
        console.log('no worktrees created, no workers dispatched (dry-run).');
        process.exit(0);
      });
    } else {
      runLive({ repo: process.cwd(), dir, all, config, onlyIds, json: flags.json === true })
        .then((code) => process.exit(code))
        .catch((e) => {
          console.error(`fleet: ${e?.stack ?? e?.message ?? e}`);
          if (flags.json === true) {
            printJson(resultDocument({ runId: null, exitCode: 1, summary: null, reason: RUN_REASONS.DISPATCH_REFUSED, sandbox: {}, warnings: [] }));
          }
          process.exit(1);
        });
    }
    return;
  }

  if (!['run', 'status', 'unlock'].includes(sub)) {
    gateFail(`unknown subcommand: ${sub}\n\n${USAGE}`);
  }
}

function resolveBaseSha(base) {
  try { return execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

function entryUrl() {
  if (!process.argv[1]) return null;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return null;
  }
}

if (entryUrl() === import.meta.url) runCli();
