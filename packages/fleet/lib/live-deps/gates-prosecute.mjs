// Gate, prosecute, worktree-scoped flail, and post-merge gate operations for live-deps.

import { join } from 'node:path';
import { runGatePipeline } from '../gate-pipeline.mjs';
import { runGates, checkFlail, analyzeFlailTranscript } from '../gates.mjs';
import { prosecute as prosecuteGate } from '../prosecute.mjs';
import { makeReviewRunner, DEFAULT_REVIEW_TIMEOUT_MS } from '../review-runner.mjs';
import { inferBuilderFamily, inferProviderFamily } from '../prosecutor-config.mjs';
import { BASE_MANIFEST, isUnderProtectedPrefix } from '../protected-paths.mjs';
import { assertOnBranch } from '../complete.mjs';
import { flailExec, fleetLogPath, fleetTranscriptPath, STATUS_ARGS, parseStatusPaths } from './io.mjs';

export function createGateAndProsecuteOps({
  repo,
  config,
  statusDir,
  io,
  adlcBin,
  now,
  integrationPath,
  integrationGit,
  sandboxFor,
  repoCmdEnv,
  reviewRunner,
  configuredProvider,
  seatsPresent,
  attemptFor,
  dispatchedBuilders,
}) {
  const buildReview = (provider) => makeReviewRunner({
    reviewBin: config.reviewBin ?? 'adversarial-review',
    provider,
    failOn: config.prosecuteFailOn,
    spawn: (cmd, args, opts) => io.spawnWorker(cmd, args, opts),
    maxBytes: config.reviewMaxBytes ?? null,
  });
  const review = reviewRunner ?? buildReview(configuredProvider);
  const fallbackReview = reviewRunner ? null : buildReview(null);

  const gate = ({ ticket, worktree, startSha, remainingMs = null }) => {
    const wtGit = io.git(worktree);
    const changedPaths = wtGit('diff', '--name-only', `${startSha}..HEAD`).split('\n').map((s) => s.trim()).filter(Boolean);
    const templates = new Map();
    for (const p of BASE_MANIFEST) {
      try { templates.set(p, wtGit('show', `${startSha}:${p}`)); } catch { /* absent at startSha */ }
    }
    const listProtected = () => {
      const paths = parseStatusPaths(wtGit(...STATUS_ARGS));
      return paths.filter((p) => isUnderProtectedPrefix(p));
    };
    const readBytes = (p) => (io.exists(join(worktree, p)) ? io.readFile(join(worktree, p)) : undefined);
    const railsGuard = async () => {
      const left = config.deadline != null ? Math.max(1, config.deadline - now()) : remainingMs;
      const res = await io.adlcAsync(
        ['rails-guard', '--base', startSha, '--ticket', ticket.id],
        { bin: adlcBin, cwd: worktree, killGroup: true, ...(left != null ? { timeout: left } : {}) },
      );
      const ok = res?.status === 0 && !res?.timedOut && !res?.error && res?.signal == null;
      const detail = res?.timedOut
        ? '\nrails-guard timed out'
        : res?.signal != null
          ? `\nrails-guard killed by signal ${res.signal}`
          : res?.error
            ? `\nrails-guard error: ${res.error.message ?? res.error}`
            : '';
      return {
        ok,
        output: `${res?.stdout ?? ''}${res?.stderr ?? ''}${detail}`,
        timedOut: res?.timedOut === true,
      };
    };
    return runGatePipeline(ticket, {
      sandbox: sandboxFor(worktree),
      gate: config.gate,
      env: repoCmdEnv(worktree),
      timeoutMs: remainingMs ?? undefined,
      remaining: config.deadline != null ? () => Math.max(1, config.deadline - now()) : null,
      changedPaths,
      templates,
      listProtected,
      readBytes,
      railsGuard,
    });
  };

  const prosecute = async ({ ticket, worktree, startSha, remainingMs = null }) => {
    let activeReview = review;
    let effectiveProvider = configuredProvider;
    const repoConfiguredProvider =
      !reviewRunner &&
      effectiveProvider != null &&
      (config.reviewProviderSource === 'config' || (config.reviewProviderSource == null && seatsPresent));
    if (repoConfiguredProvider) {
      const fallbackSeat = attemptFor(ticket, 1)?.seat ?? null;
      const builders = dispatchedBuilders.get(ticket.id) ?? (
        fallbackSeat
          ? [{ adapter: fallbackSeat.adapter, model: fallbackSeat.model, provider: fallbackSeat.provider ?? null }]
          : (seatsPresent ? [] : [{ adapter: config.adapter ?? 'claude-code', model: config.model ?? null }])
      );
      const reviewerFamily = inferProviderFamily(effectiveProvider);
      const offendingBuilder = builders.find((b) => {
        const bf = inferBuilderFamily(b);
        return !bf || bf === reviewerFamily;
      });
      if (!reviewerFamily || builders.length === 0 || offendingBuilder) {
        const bDesc = offendingBuilder
          ? `${offendingBuilder.adapter ?? 'unknown'}/${offendingBuilder.model ?? 'default'} in family "${inferBuilderFamily(offendingBuilder) ?? 'unknown'}"`
          : 'unknown/unresolved builder';
        console.error(
          `SECURITY: ignoring repo fleet.reviewProvider "${effectiveProvider}" for ${ticket.id} (branch includes ${bDesc}).`
        );
        activeReview = fallbackReview;
        effectiveProvider = null;
      }
    }
    const runReview = (args) => activeReview({
      ...args,
      timeoutMs: remainingMs != null ? Math.min(remainingMs, DEFAULT_REVIEW_TIMEOUT_MS) : undefined,
    });
    const r = await prosecuteGate({ worktree, startSha, ticket }, { runReview, failOn: config.prosecuteFailOn });
    let revision = null;
    try { revision = io.git(worktree)('rev-parse', 'HEAD') || null; } catch { revision = null; }
    const verdictWord = r.review?.verdict ?? ({ pass: 'approve', block: 'needs-attention', unavailable: 'unavailable' })[r.verdict] ?? r.verdict;
    return { ...r, review: { provider: r.review?.provider ?? effectiveProvider, verdict: verdictWord, revision } };
  };

  const flail = ({ ticket, worktree, strike } = {}) => {
    const effectiveCwd = typeof worktree === 'string' && worktree.length > 0 ? worktree : repo;
    if (typeof strike === 'number') {
      const transcriptPath = fleetTranscriptPath(statusDir, repo, ticket.id, strike);
      if (io.exists(transcriptPath)) {
        try {
          const structured = analyzeFlailTranscript(io.readFile(transcriptPath), ticket.scope, { cwd: effectiveCwd });
          if (structured.flail) return structured;
        } catch {
          // Fall through to CLI checkFlail on accumulated log.
        }
      }
    }
    return checkFlail(
      fleetLogPath(statusDir, repo, ticket.id),
      ticket.scope,
      {
        adlcBin,
        exec: flailExec(io, config.deadline != null ? () => Math.max(1, config.deadline - now()) : null, effectiveCwd),
      },
    );
  };

  const postMergeGate = async ({ integrationBranch, remainingMs = null }) => {
    let gatedSha;
    try {
      assertOnBranch(integrationGit, integrationBranch, 'before gating', 'trust the gate');
      gatedSha = integrationGit('rev-parse', 'HEAD');
    } catch (error) {
      return { ok: false, output: `${error.message}; refusing to gate` };
    }
    const gated = await runGates(
      sandboxFor(integrationPath),
      config.gate,
      repoCmdEnv(integrationPath),
      {
        timeoutMs: remainingMs ?? undefined,
        remaining: config.deadline != null ? () => Math.max(1, config.deadline - now()) : null,
      },
    );
    const result = { ...gated, timedOut: (gated.results ?? []).some((r) => r.timedOut === true) };
    try {
      assertOnBranch(integrationGit, integrationBranch, 'after gating', 'trust the gate');
      if (integrationGit('rev-parse', 'HEAD') !== gatedSha) {
        throw new Error(`refusing to trust the gate: HEAD moved from ${gatedSha} while the gate ran`);
      }
    } catch (error) {
      return { ok: false, output: `${error.message}; the gate result cannot be attributed to ${integrationBranch}` };
    }
    return result;
  };

  return { gate, prosecute, flail, postMergeGate };
}
