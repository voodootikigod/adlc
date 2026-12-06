// Live dependency assembly (spec §4, §6, §8, §9) — composes real git, sandbox,
// worker, gate, prosecution, evidence, and merge implementations behind injectable `io`.

import { join } from 'node:path';
import * as worktrees from './worktrees.mjs';
import { getAdapter } from './adapters/index.mjs';
import { ladderAdapters, seatForAttempt } from './quartermaster.mjs';
import { PROTECTED_PREFIXES } from './protected-paths.mjs';
import { completeTicketOnIntegration, revertCompletionCommit } from './complete.mjs';
import { resolveKeyFromEnv } from '@adlc/tickets/lib/key-contract.mjs';
import { HOST_SAFE_GIT_FLAGS } from './git-mirror.mjs';
import { mirrorCreateWorktree, mirrorCleanup } from './extensions.mjs';
import {
  defaultBoundedReadOnlyPaths,
  ensureLocalExclude,
  flailExec,
  fleetLogPath,
  fleetTranscriptPath,
  defaultIo,
  PRE_STRIKE_MAX_MS,
  PRE_STRIKE_MAX_OUTPUT_BYTES,
  STATUS_ARGS,
  parseStatusPaths,
} from './live-deps/io.mjs';
import { createSandboxBuilders } from './live-deps/sandboxes.mjs';
import { createDispatchOps } from './live-deps/dispatch.mjs';
import { createGateAndProsecuteOps } from './live-deps/gates-prosecute.mjs';
import { createEvidenceAndPrOps } from './live-deps/evidence-pr.mjs';

export {
  defaultBoundedReadOnlyPaths,
  ensureLocalExclude,
  flailExec,
  fleetLogPath,
  fleetTranscriptPath,
  defaultIo,
  PRE_STRIKE_MAX_MS,
  PRE_STRIKE_MAX_OUTPUT_BYTES,
  STATUS_ARGS,
  parseStatusPaths,
  PROTECTED_PREFIXES,
};

/**
 * Build the real deps for runFleet.
 *
 * @param sandboxSpec { mode, backend } resolved by preflight (spec §7.3)
 * @param reviewRunner optional override; defaults to the real adversarial-review runner
 */
export function buildLiveDeps({ repo, config, statusDir, sandboxSpec, reviewRunner, seats, io = defaultIo() }) {
  const repoGit = io.git(repo);
  const integrationPath = join(repo, worktrees.INTEGRATION_WORKTREE);
  const integrationGit = io.git(integrationPath);
  const seatsPresent = seats instanceof Map ? seats.size > 0 : false;
  const legacyAdapter = seatsPresent ? null : getAdapter(config.adapter ?? 'claude-code');

  const entryFor = (ticket) => seats?.get(ticket?.id) ?? null;
  const attemptFor = (ticket, attempt) => {
    const entry = entryFor(ticket);
    return entry ? seatForAttempt(entry, attempt) : null;
  };
  const adapterForSeat = (ticket, seat) => {
    if (seat) return getAdapter(seat.adapter);
    if (!legacyAdapter) {
      throw new Error(
        `fleet: no quartermaster seat for ticket ${ticket?.id ?? '(unknown)'}, and an engaged registry supersedes ` +
        '--adapter. Refusing to dispatch on unauthorized supply.'
      );
    }
    return legacyAdapter;
  };
  const ladderAdaptersFor = (ticket, current) => {
    const entry = entryFor(ticket);
    const names = entry ? ladderAdapters(entry) : [];
    const mods = names.map((n) => getAdapter(n));
    return mods.includes(current) ? mods : [current, ...mods];
  };

  const configuredProvider = config.reviewProvider ?? (
    seatsPresent && config.reviewProviderSource !== 'cli' ? config.repoReviewProvider ?? null : null
  );
  const dispatchedBuilders = new Map();
  const adlcBin = config.adlcBin ?? 'adlc';
  const now = io.now ?? (() => Date.now());
  const boundedMode = config.modelPlaneRead === 'bounded';
  const mirrorMode = config.modelPlaneGit === 'mirror';
  const cutTips = new Map();
  const charterAddendum = config.charterAddendum ?? null;

  const dispatchTimeoutMs = () => {
    const perDispatch = (config.timeoutMinutes ?? 30) * 60000;
    if (config.deadline == null) return perDispatch;
    return Math.max(1, Math.min(perDispatch, config.deadline - now()));
  };

  const { sandboxFor, repoCmdEnv, modelSandboxFor } = createSandboxBuilders({ config, io, sandboxSpec });

  const cleanupCreatedWorktree = (wt) => {
    if (!wt) return;
    if (mirrorMode) {
      mirrorCleanup({
        repo,
        mirror: config.modelPlaneGitMirror,
        path: wt.path,
        gatePath: wt.gatePath,
        repoGit,
        gitAt: io.git,
      });
    } else if (wt.path) {
      worktrees.removeWorktree(repo, wt.path, repoGit);
    }
    worktrees.pruneWorktrees(repo, repoGit);
  };

  const dispatchOps = createDispatchOps({
    repo, config, statusDir, sandboxSpec, io,
    entryFor, attemptFor, adapterForSeat, ladderAdaptersFor,
    dispatchedBuilders, cutTips, boundedMode, mirrorMode, charterAddendum,
    dispatchTimeoutMs, sandboxFor, repoCmdEnv, modelSandboxFor, now,
  });

  const gateAndProsecuteOps = createGateAndProsecuteOps({
    repo, config, statusDir, io, adlcBin, now,
    integrationPath, integrationGit, sandboxFor, repoCmdEnv,
    reviewRunner, configuredProvider, seatsPresent, attemptFor, dispatchedBuilders,
  });

  const evidenceAndPrOps = createEvidenceAndPrOps({
    repo, io, adlcBin, seats, integrationGit,
  });

  return {
    statusDir,

    createIntegrationBranch: ({ integrationBranch, baseSha }) => {
      io.ensureGitignore(repo, repoGit);
      worktrees.ensureIntegrationWorktree(repo, integrationBranch, { baseSha, git: repoGit, gitAt: io.git });
    },

    ensureIntegrationWorktree: ({ integrationBranch }) => {
      io.ensureGitignore(repo, repoGit);
      worktrees.ensureIntegrationWorktree(repo, integrationBranch, { git: repoGit, gitAt: io.git });
    },

    createWorktree: async ({ ticket, integrationBranch }) => {
      dispatchedBuilders.delete(ticket.id);
      const wt = mirrorMode
        ? mirrorCreateWorktree({ repo, ticketId: ticket.id, integrationBranch, mirror: config.modelPlaneGitMirror, repoGit, gitAt: io.git })
        : worktrees.createWorktree(repo, ticket.id, { integrationBranch, git: repoGit });
      try {
        cutTips.set(ticket.id, mirrorMode ? wt.cutTip : io.git(wt.path)(...HOST_SAFE_GIT_FLAGS, 'rev-parse', 'HEAD').trim());
        if (config.init && !config.workerDeps) {
          try {
            await sandboxFor(wt.path).run(['/bin/sh', '-c', config.init], { env: repoCmdEnv(wt.path), timeout: dispatchTimeoutMs() });
          } catch (e) {
            throw new Error(`worktree init failed for ${ticket.id}: ${e.message}`);
          }
        }
        return wt;
      } catch (err) {
        cutTips.delete(ticket.id);
        try { cleanupCreatedWorktree(wt); } catch { /* preserve original setup error */ }
        throw err;
      }
    },

    ...dispatchOps,
    ...gateAndProsecuteOps,

    mergeToIntegration: ({ branch, integrationBranch, worktree }) => worktrees.mergeToIntegration({
      branch,
      integrationBranch,
      ticketGit: io.git(worktree),
      integrationGit,
    }),

    revertMerge: ({ integrationBranch, mergeSha, preMergeSha }) =>
      worktrees.revertMerge(integrationPath, integrationBranch, { mergeSha, preMergeSha }, integrationGit),

    completeTicket: ({ ticket, integrationBranch }) =>
      completeTicketOnIntegration({ repo: integrationPath, ticketId: ticket.id, integrationBranch, git: integrationGit, key: resolveKeyFromEnv(io.env) }),

    revertCompletion: ({ toSha, shardPath, completionSha, integrationBranch, ledgerPath, raced }) =>
      revertCompletionCommit({ repo: integrationPath, toSha, shardPath, completionSha, integrationBranch, ledgerPath, raced, git: integrationGit }),

    cleanup: ({ ticket, worktree, gateWorktree, state }) => {
      if (state === 'merged') {
        if (mirrorMode) {
          const id = String(ticket?.id ?? '').toLowerCase();
          mirrorCleanup({
            repo,
            mirror: config.modelPlaneGitMirror,
            path: worktree,
            gatePath: gateWorktree ?? join(repo, '.worktrees', `fleet-${id}-gate`),
            repoGit,
            gitAt: io.git,
          });
        } else {
          worktrees.removeWorktree(repo, worktree, repoGit);
        }
      }
      worktrees.pruneWorktrees(repo, repoGit);
    },

    ...evidenceAndPrOps,
  };
}
