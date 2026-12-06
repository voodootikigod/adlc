// extension.mjs — pi extension wiring for ADLC enforcement.
//
// All decisions live in rails-checker.mjs (delegating to @adlc/core); the
// post-tool verification layer lives in reactive-gate.mjs (snapshot-based —
// the gate never touches a file the tool did not write); all prompt text
// lives in doctrine.mjs. This module maps pi's extension events (v0.80.3
// contract: write/edit carry input.path, bash carries input.command) onto
// those pieces. index.ts is a typed shim around createExtension().

import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  canonicalizePath as canonicalizeWorkspacePath,
  classifyShellCommand,
  extractAllToolWorkdirs,
  hasConflictingToolWorkdirs,
} from '@adlc/core';
import {
  buildTrustedChildEnv,
  checkLinkedWorktreeTarget,
  discoverLinkedWorktrees,
  envForLinkedWorktree,
  resolveKernelDir,
  resolveTargetPathCandidates,
} from '@adlc/hook-engine';
import {
  resolveActiveTicket,
  resolveOwningCheckoutRoot,
  collectLinkedActiveWorktrees,
  envForSecondaryCheckout,
  extractToolPaths,
  checkStructuredWrite,
  checkShellCommand,
  checkCustomTool,
  railHit,
  getAllowedSuppressions,
} from './rails-checker.mjs';
import {
  snapshotFile,
  restoreSnapshot,
  snapshotForBash,
  touchedSince,
  diffAddedLines,
  scanAddedLines,
  scanOperativeDelta,
  mergeViolations,
  BASH_SCAN_FILE_CAP,
} from './reactive-gate.mjs';
import { recordGateEvent } from './evidence.mjs';
import { parseAddedLines } from '@adlc/rails-guard/lib/suppressions.mjs';
import { appendToSystemPrompt, buildTicketDoctrine, buildErrorDoctrine } from './doctrine.mjs';
import { createFitnessTracker, checkBuildGate } from './build-gate.mjs';
import {
  checkHandoff,
  resolveAdlcRoot,
  resolvePiSessionId,
  sharedAdlcRootState,
  createStickyDenyState,
} from './handoff-gate.mjs';
import { createFlailTracker } from './flail.mjs';
import { registerCommands } from './commands.mjs';
import { renderWidgetLines } from './widget.mjs';
import { buildShutdownEvidence } from './shutdown.mjs';
import { readOwnManifestChain } from '@adlc/gate-manifest/lib/own-chain.mjs';
import { createRenderers } from './renderers.mjs';
import { registerProsecuteTool } from './prosecute-tool.mjs';
import { registerGateTool } from './gate-tool.mjs';
import { makeCompletionListener } from './completion.mjs';
import { makeCompactionListener, readSessionEntries } from './compaction.mjs';
import { makeShutdownListener } from './shutdown.mjs';

// Bound the pending-snapshot map: a blocked call never gets a tool_result, so
// stale entries are evicted oldest-first well past any realistic concurrency.
const SNAPSHOT_MAP_CAP = 100;

// #936 days after which lesson-foundry/skill-rot evidence is considered stale.
// ADLC_P7_STALE_DAYS in the environment overrides this baseline; a non-numeric
// or non-positive value falls back to the default (fail-safe, never NaN).
export const P7_STALE_DEFAULT_DAYS = 14;
const MS_PER_DAY = 86_400_000;

// P7 entry types that count as "P7 ran". Names match the manifest `type`
// field the gate CLIs record. Deliberately narrow: acceptance of stale-state
// is recorded under any of these; gate-fuzzing / review-calibration / +
// model-ratchet / ticket-prune are P7-adjacent but not distillation, so they
// do not reset the clock.
const P7_ENTRY_TYPES = new Set(['lesson-foundry', 'skill-rot']);

// Pure (#936): compute how stale P7 is from manifest entries. Returns null
// when the entries cannot prove a stale condition: no P7 evidence means
// nothing stale (nothing ran yet); the caller decides widget behavior.
// Fail-safe: entries may be absent/malformed; the output is null or a
// finite positive integer (truncated).
export function computeP7StaleDays(entries, { now = Date.now(), thresholdDays = P7_STALE_DEFAULT_DAYS } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let latest = null;
  for (const entry of entries) {
    if (!P7_ENTRY_TYPES.has(entry?.type ?? entry?.gate)) continue;
    const at = entry?.at;
    const ms = typeof at === 'string' ? Date.parse(at) : NaN;
    if (Number.isFinite(ms) && (latest === null || ms > latest)) latest = ms;
  }
  if (latest === null) return null;
  const days = Math.floor((now - latest) / MS_PER_DAY);
  // Inclusive boundary: the ticket contract (AC3) is "renders at threshold",
  // so evidence exactly thresholdDays old IS stale. (Cross-model review, PR
  // #955: an exclusive compare delayed the nudge a day past the contract.)
  return days >= thresholdDays ? days : null;
}

export function createExtension({ env = process.env } = {}) {
  // The extension entry resolves the signing key ONCE from ITS env (which tests inject)
  // and threads it — no process.env reads below this line (spec Layer 2, P1).
  const manifestKey = typeof env.ADLC_MANIFEST_KEY === 'string' && env.ADLC_MANIFEST_KEY.length > 0 ? env.ADLC_MANIFEST_KEY : null;
  // Kill switch: the context-rot handoff deny-set (slice 5) is not yet
  // stable enough for real sessions — it was blocking edits/shell wholesale
  // across workstreams, so it defaults OFF. checkHandoff() and its test
  // suite stay intact and exercise it by setting this in the injected env;
  // no real caller sets it, so production stays disabled either way. Flip
  // the default once the deny-set has baked longer.
  const CONTEXT_ROT_HANDOFF_ENABLED = env.ADLC_CONTEXT_ROT_HANDOFF_ENABLED === '1';
  return async function adlcPiExtension(pi) {
    let activeCwd = process.cwd();
    let active = { ticketId: null, ticket: null, error: null };
    let ticketStamp = null;
    const snapshots = new Map();
    const fitness = createFitnessTracker();
    const flail = createFlailTracker();
    const unvettedSeen = new Set();
    // Context-handoff session identity (slice 5). Minted once per extension
    // instance and re-derived at session_start if the host offers a real id;
    // null means the deny-set fails closed under pressure rather than skipping.
    let handoffSessionId = resolvePiSessionId(null, null);
    // #936 P7 staleness hint for the widget: recomputed at session_start from
    // the own manifest chain (fail-silent: null means no-stale-signal, never
    // an error surface). Fed into renderWidgetLines, so the live hint rides
    // the widget's existing 3-line contract.
    let p7StaleDays = null;
    // #927 pending-acceptance hint: computed at session_start from the last
    // session's entry list (fail-silent). Rides the same widget update.
    let pendingAcceptance = false;
    // Per-session D1 memory: a FAILED deny-marker write must stay sticky after
    // the band cools, and only an in-process caller can carry that fact.
    const handoffSticky = createStickyDenyState();
    // Opting in is remembered per root, process-wide: removing `.adlc` must not
    // turn the handoff gate off for a repo already under it, and a reload of
    // this extension must not forget that it was.
    const handoffAdlcRoots = sharedAdlcRootState();
    // Most recent gate event, summarized for the live widget (line 3).
    let lastGateEvent = null;
    // TUI-only message renderers, isolated so this module stays loadable under
    // `node --test` (no top-level @earendil-works/pi-tui import).
    const renderers = createRenderers();

    // ctx.getContextUsage() is TUI/SDK-provided; degrade to null when absent
    // (a missing signal must not crash the gate — compaction still covers it).
    function safeUsage(ctx) {
      try { return typeof ctx?.getContextUsage === 'function' ? ctx.getContextUsage() : null; }
      catch { return null; }
    }

    // Same reading, but an API that THREW is not the same as an API that is
    // absent. `safeUsage` collapses both to null, which the band join reads as
    // "no signal" and lets through — so a transient failure at 95% context
    // would fail OPEN. The handoff gate needs the two distinguished: absent
    // stays absent (a host without the API must not hard-lock the repo), while
    // a failed read becomes an explicitly invalid signal that fails closed.
    function handoffUsage(ctx) {
      if (typeof ctx?.getContextUsage !== 'function') return null;
      try {
        return ctx.getContextUsage();
      } catch {
        return { percent: Number.NaN };
      }
    }

    // =====================================================================
    // Live widget + gate-notice choke point (spec 3.2 / 3.3)
    // =====================================================================

    // Refresh the above-editor widget from live state. Shown ONLY while a
    // ticket resolves; cleared with undefined otherwise. All ui access is
    // guarded (setWidget is absent on older/fake ctx) — the widget is cosmetic
    // and must never break a gate (AC4).
    function refreshWidget(ctx) {
      const setWidget = ctx?.ui?.setWidget;
      if (typeof setWidget !== 'function') return;
      try {
        if (!active.ticketId) {
          setWidget.call(ctx.ui, 'adlc', undefined);
          return;
        }
        const usage = safeUsage(ctx);
        const lines = renderWidgetLines({
          ticketId: active.ticketId,
          ticketTitle: active.ticket?.title ?? null,
          enforcement: active.ticket ? 'active' : 'error',
          contextPercent: usage?.percent ?? null,
          degraded: fitness.isCompacted(),
          lastGateEvent,
          pendingAcceptance,
          p7StaleDays,
        });
        setWidget.call(ctx.ui, 'adlc', lines.length ? lines : undefined);
      } catch {
        // A widget failure must never affect enforcement.
      }
    }

    // A short path-ish token for the widget's "last gate" line and the notice.
    function gateSummary(detail) {
      return detail?.path || detail?.paths?.[0] || detail?.tool || '';
    }

    // Deny/revert events render as structured 'adlc-gate-notice' messages in
    // addition to the per-site ctx.ui.notify (which stays the fallback).
    function shouldNoticeGate(type) {
      return /-deny$|-revert$/.test(type);
    }

    function emitGateNotice(type, detail) {
      try {
        const summary = gateSummary(detail);
        pi.sendMessage({
          customType: 'adlc-gate-notice',
          content: `ADLC ${type}${summary ? `: ${summary}` : ''}${detail?.reason ? ` — ${detail.reason}` : ''}`,
          display: true,
          details: { type, ticketId: active.ticketId, ...detail },
        });
      } catch {
        // Structured channel is best-effort; ctx.ui.notify already fired.
      }
    }

    // ONE choke point for every gate event: persist evidence, update the live
    // widget, and (for denies/reverts) emit the structured TUI notice. Call
    // sites pass only { ctx, type, detail }; pi/root/ticketId are filled here.
    function noteGate({ ctx, type, detail = {} }) {
      lastGateEvent = { type, summary: gateSummary(detail) };
      recordGateEvent({ key: manifestKey, pi, ctx, root: activeCwd, ticketId: active.ticketId, type, detail });
      refreshWidget(ctx);
      if (shouldNoticeGate(type)) emitGateNotice(type, detail);
    }

    function steerFlailAdvisories(filePath, ctx) {
      for (const churn of flail.recordMutation(filePath)) {
        const text = `ADLC flail advisory: ${churn.path} has been edited ${churn.count} times this session. Stop, re-read the failing evidence, and reconsider the approach before editing it again.`;
        ctx.ui.notify(text, 'warning');
        try {
          pi.sendMessage(
            { customType: 'adlc-flail-advisory', content: text, display: true },
            { deliverAs: 'steer' }
          );
        } catch {
          // Advisory only — a sendMessage failure must never affect the call.
        }
      }
    }

    function stampTicketFiles(cwd) {
      const mtime = (p) => {
        try { return statSync(isAbsolute(p) ? p : join(cwd, p)).mtimeMs; } catch { return 'absent'; }
      };
      const cwdEnv = envForSecondaryCheckout(cwd, cwd, env, cwd);
      const configured = cwdEnv.ADLC_TICKET_STORE ?? cwdEnv.ADLC_TICKETS ?? '.adlc/tickets.json';
      let storeStamp = mtime(configured);
      if (storeStamp === 'absent' && configured === '.adlc/tickets.json') {
        try {
          storeStamp = readdirSync(join(cwd, '.adlc/tickets')).sort().map((name) => `${name}:${mtime(`.adlc/tickets/${name}`)}`).join(',');
        } catch { storeStamp = 'absent'; }
      } else {
        try {
          const storePath = isAbsolute(configured) ? configured : join(cwd, configured);
          if (statSync(storePath).isDirectory()) storeStamp = readdirSync(storePath).sort().map((name) => `${name}:${mtime(join(storePath, name))}`).join(',');
        } catch {}
      }
      return `${cwdEnv.ADLC_TICKET ?? ''}|${mtime('.adlc/current-ticket.json')}|${storeStamp}`;
    }

    const kernelizeCwd = (c, fb) =>
      typeof c === 'string' && c.trim() !== ''
        ? (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(c) ? resolveKernelDir(c, fb) : c)
        : fb;

    function resolveEffectiveRoot(cwd) {
      if (!cwd) return activeCwd;
      const eff = kernelizeCwd(cwd, activeCwd);
      return (
        resolveAdlcRoot(
          eff,
          env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null,
          handoffAdlcRoots
        ) ?? eff
      );
    }

    function reload(cwd) {
      activeCwd = resolveEffectiveRoot(cwd);
      active = resolveActiveTicket(activeCwd, env);
      ticketStamp = stampTicketFiles(activeCwd);
      return active;
    }

    // Live ticket lifecycle: a ticket activated or switched mid-session is
    // picked up on the next turn via a cheap mtime check.
    function maybeReload(cwd) {
      const nextCwd = resolveEffectiveRoot(cwd);
      if (nextCwd !== activeCwd || stampTicketFiles(nextCwd) !== ticketStamp) reload(nextCwd);
    }

    function rememberSnapshot(toolCallId, snap) {
      if (snapshots.size >= SNAPSHOT_MAP_CAP) {
        const oldest = snapshots.keys().next().value;
        snapshots.delete(oldest);
      }
      snapshots.set(toolCallId, snap);
    }

    async function git(args, cwd = activeCwd) {
      const { stdout } = await pi.exec('git', args, { cwd, env: buildTrustedChildEnv(env) });
      return stdout;
    }

    // Structured renderers for our custom message types (spec 3.3). Registered
    // at load; guarded because registerMessageRenderer is absent on fake/older
    // pi (the notify fallback still covers those).
    try {
      pi.registerMessageRenderer?.('adlc-flail-advisory', renderers.flailAdvisory);
      pi.registerMessageRenderer?.('adlc-gate-notice', renderers.gateNotice);
    } catch {
      // Renderer registration is cosmetic — never fail extension load.
    }

    // Completion-protocol listener (spec 4.2): watches message_end for the
    // TICKET-DONE / TICKET-BLOCKED tokens the doctrine already demands.
    const completion = makeCompletionListener({
      pi,
      getActive: () => active,
      note: noteGate,
    });

    // Post-compaction ADLC-state re-assertion (spec 4.4): after any compaction,
    // re-assert unresolved enforcement state (recent denies/reverts, degraded
    // flag, active ticket) as a nextTurn digest so context-rot cannot silently
    // drop enforcement history.
    const compaction = makeCompactionListener({
      pi,
      getActive: () => active,
      getEntries: readSessionEntries,
      isDegraded: () => fitness.isCompacted(),
    });

    // Session-shutdown open-ticket capture (spec 4.5): on teardown, if a ticket
    // is active and the session ended carrying unresolved denies/reverts, append
    // one durable 'session-shutdown-open-ticket' manifest entry. Never blocks
    // shutdown; the session-side write is best-effort as the file may be closing.
    const shutdown = makeShutdownListener({
      key: manifestKey,
      env,
      pi,
      getActive: () => active,
      getCwd: () => activeCwd,
      getEntries: readSessionEntries,
    });

    // =====================================================================
    // Lifecycle
    // =====================================================================

    pi.on('session_start', async (_event, ctx) => {
      // Prefer a host-supplied session id over the minted one; keep the mint
      // when the host offers none, so D2 still has a stable process identity.
      handoffSessionId = resolvePiSessionId(_event, ctx, { mint: () => handoffSessionId ?? '' });
      reload(ctx.cwd);
      // Arm the opt-in memory HERE, before any tool call, so the enclosing
      // repo is remembered from the first gated call onward. The checkout
      // boundary is a filesystem shape an agent can construct; the memory is
      // not, and arming it at session start is what leaves no window where a
      // freshly forged `<cwd>/.git` is the only signal in play.
      const armedRoot = resolveAdlcRoot(
        activeCwd,
        env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null,
      );
      if (armedRoot !== null) handoffAdlcRoots.record(armedRoot);
      fitness.reset();
      flail.reset();
      unvettedSeen.clear();
      lastGateEvent = null;
      // #927/#936 recompute widget hints each session. Fail-silent: any read
      // problem degrades both hints (never an error surface — AC3's manifest
      // failure clause). P7 staleness uses the own manifest chain (read-only);
      // pendingAcceptance reads the session branch — only as a hint, since the
      // manifest remains the base of record for acceptance.
      const thresholdRaw = Number(env.ADLC_P7_STALE_DAYS);
      const threshold = Number.isFinite(thresholdRaw) && thresholdRaw > 0 ? thresholdRaw : P7_STALE_DEFAULT_DAYS;
      try {
        const { entries } = readOwnManifestChain(join(activeCwd, '.adlc'), { cwd: activeCwd });
        p7StaleDays = computeP7StaleDays(entries, { thresholdDays: threshold });
      } catch {
        p7StaleDays = null;
      }
      try {
        const branch = ctx?.sessionManager?.getBranch?.() ?? [];
        pendingAcceptance = buildShutdownEvidence({ entries: branch, ticketId: active.ticketId })?.kind === 'pending-acceptance';
      } catch {
        pendingAcceptance = false;
      }
      refreshWidget(ctx);
      if (!active.ticketId) return;
      if (active.error) {
        ctx.ui.setStatus('adlc-ticket', `🎟️ Ticket: \x1b[31m${active.ticketId} (ERROR)\x1b[0m`);
        ctx.ui.notify(`ADLC Error: ${active.error}`, 'error');
      } else {
        ctx.ui.setStatus('adlc-ticket', `🎟️ Ticket: \x1b[33m${active.ticketId}\x1b[0m`);
        ctx.ui.notify(`ADLC Session Active: Ticket ${active.ticketId} loaded.`, 'info');
      }
    });

    pi.on('turn_start', async (_event, ctx) => {
      maybeReload(ctx?.cwd);
      // A new turn re-arms the once-per-turn completion listener (spec 4.2).
      completion.resetTurn();
      // Picks up a mid-session ticket switch AND clears the widget with
      // undefined once a ticket deactivates (AC2).
      refreshWidget(ctx);
    });

    // Completion-protocol interception: TICKET-DONE nudges prosecution,
    // TICKET-BLOCKED records the reason. Never rewrites the message.
    pi.on('message_end', completion.onMessageEnd);

    // A threshold/overflow compaction marks the session context-degraded for
    // the build gate; a manual /compact does not. Regardless of reason, re-assert
    // unresolved ADLC enforcement state (spec 4.4) — state loss is state loss.
    pi.on('session_compact', async (event, ctx) => {
      fitness.markCompaction(event.reason);
      // Surface the degraded flag in the widget immediately.
      refreshWidget(ctx);
      await compaction(event, ctx);
    });

    // Extension teardown (quit/reload/replacement): capture an open ticket with
    // unresolved enforcement state before the runtime goes away (spec 4.5).
    pi.on('session_shutdown', shutdown);

    // Append (never replace) the ADLC doctrine to the turn's system prompt.
    pi.on('before_agent_start', async (event, _ctx) => {
      if (active.ticketId && active.error) {
        return {
          systemPrompt: appendToSystemPrompt(
            event.systemPrompt,
            buildErrorDoctrine(active.ticketId, active.error)
          ),
        };
      }
      if (!active.ticket) return {};
      return {
        systemPrompt: appendToSystemPrompt(event.systemPrompt, buildTicketDoctrine(active.ticket)),
      };
    });

    // =====================================================================
    // Proactive gate (tool_call) — P3/P4 rails, scope, shell ladder
    // =====================================================================

    pi.on('tool_call', async (event, ctx) => {
      // Context-rot handoff (slice 5) is evaluated FIRST and is deliberately
      // NOT ticket-scoped: an open deny record is a session-trust fact, so it
      // must hold even when no ticket is active — every gate below this line
      // returns early without a ticket.
      if (CONTEXT_ROT_HANDOFF_ENABLED) {
        const handoff = checkHandoff({
          toolName: event.toolName,
          input: event.input,
          sessionId: handoffSessionId,
          usage: handoffUsage(ctx),
          ticketId: active.ticketId ?? null,
          root: ctx?.cwd ?? activeCwd,
          manifestKey,
          sticky: handoffSticky,
          adlcRoots: handoffAdlcRoots,
          storeOverride: env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null,
        });
        if (handoff.decision === 'deny') {
          ctx.ui.notify(`Blocked ${event.toolName}: ${handoff.reason}`, 'error');
          noteGate({
            ctx,
            type: 'handoff-deny',
            detail: { tool: event.toolName, reasons: handoff.reasons },
          });
          return { block: true, reason: `Blocked ${event.toolName}: ${handoff.reason}` };
        }
      }

      if (active.ticketId && (active.error || !active.ticket)) {
        return {
          block: true,
          reason: `ADLC Locked: enforcement context failed to load for "${active.ticketId}". ${active.error ?? ''}`,
        };
      }
      let effectiveRoot = activeCwd;
      let effectiveActive = active;
      let secondaryShellTicketId = null;
      const probedRoots = [];
      if (!effectiveActive.ticket) {
        const baseCallCwd = kernelizeCwd(ctx?.cwd, activeCwd);
        const explicitWorkdirs = extractAllToolWorkdirs(event.input).map(
          (w) => resolveKernelDir(w, baseCallCwd)
        );
        const probeBase = explicitWorkdirs[0] ?? baseCallCwd;
        const rawProbes = [];
        if (typeof event.input?.path === 'string' && event.input.path.trim()) {
          rawProbes.push(...resolveTargetPathCandidates(event.input.path.trim(), probeBase).candidates);
        }
        rawProbes.push(...explicitWorkdirs);
        if (event.toolName === 'bash' && typeof event.input?.command === 'string') {
          for (const p of classifyShellCommand(event.input.command).paths) {
            rawProbes.push(...resolveTargetPathCandidates(p, probeBase).candidates);
          }
        } else if (event.toolName !== 'write' && event.toolName !== 'edit' && event.toolName !== 'bash') {
          for (const p of extractToolPaths(event.input, probeBase)) {
            rawProbes.push(...resolveTargetPathCandidates(p, probeBase).candidates);
          }
        }
        const canonActiveCwd = canonicalizeWorkspacePath(resolve(activeCwd));
        for (const rawProbe of rawProbes) {
          const owning = resolveOwningCheckoutRoot(rawProbe, activeCwd, env);
          if (!owning || canonicalizeWorkspacePath(resolve(owning)) === canonActiveCwd) continue;
          const owningActive = resolveActiveTicket(
            owning,
            envForSecondaryCheckout(owning, activeCwd, env)
          );
          if (owningActive.ticketId && (owningActive.error || !owningActive.ticket)) {
            return {
              block: true,
              reason: `ADLC Locked: enforcement context failed to load for "${owningActive.ticketId}". ${owningActive.error ?? ''}`,
            };
          }
          if (owningActive.ticket) {
            probedRoots.push({ root: owning, ticket: owningActive.ticket, ticketId: owningActive.ticketId });
            if (event.toolName === 'bash' && explicitWorkdirs.length === 0) {
              secondaryShellTicketId = owningActive.ticketId;
            } else {
              effectiveRoot = owning;
              effectiveActive = owningActive;
            }
            break;
          }
        }
        if (!effectiveActive.ticket && !secondaryShellTicketId && event.toolName === 'bash') {
          const wtEnv = envForLinkedWorktree(env);
          for (const wt of discoverLinkedWorktrees(activeCwd)) {
            const wtActive = resolveActiveTicket(wt, wtEnv);
            if (wtActive.ticketId && (wtActive.error || !wtActive.ticket)) {
              return {
                block: true,
                reason: `ADLC Locked: enforcement context failed to load for "${wtActive.ticketId}" in linked worktree. ${wtActive.error ?? ''}`,
              };
            }
            if (wtActive.ticket) {
              secondaryShellTicketId = wtActive.ticketId;
              break;
            }
          }
        }
        if (
          !effectiveActive.ticket &&
          !secondaryShellTicketId &&
          event.toolName !== 'write' &&
          event.toolName !== 'edit' &&
          event.toolName !== 'bash' &&
          rawProbes.length > 0
        ) {
          const linkedActive = collectLinkedActiveWorktrees(activeCwd, env);
          if (linkedActive.length > 0) {
            for (const rawProbe of rawProbes) {
              const wtHit = checkLinkedWorktreeTarget(rawProbe, {
                baseDir: probeBase,
                currentRoot: activeCwd,
                checkAncestorDir: true,
                linkedActiveRoots: linkedActive,
              });
              if (wtHit.hit) {
                secondaryShellTicketId = wtHit.ticketId ?? 'linked-worktree';
                break;
              }
            }
          }
        }
      }
      if (!effectiveActive.ticket && !secondaryShellTicketId) return undefined;

      if (event.toolName === 'write' || event.toolName === 'edit') {
        const filePath = event.input?.path;
        if (typeof filePath !== 'string' || filePath.trim() === '') {
          // A mutating tool whose target cannot be extracted fails CLOSED.
          return { block: true, reason: `Blocked ${event.toolName}: no extractable target path (ticket ${effectiveActive.ticketId})` };
        }
        const baseWriteCwd = kernelizeCwd(ctx.cwd, activeCwd);
        const explicitWriteWds = extractAllToolWorkdirs(event.input).map((w) => resolveKernelDir(w, baseWriteCwd));
        if (hasConflictingToolWorkdirs(event.input, baseWriteCwd) || new Set(explicitWriteWds).size > 1) {
          const reason = `Blocked ${event.toolName}: conflicting working directories (ticket ${effectiveActive.ticketId})`;
          ctx.ui.notify(reason, 'error');
          noteGate({ ctx, type: 'rail-deny', detail: { tool: event.toolName, path: filePath, reason } });
          return { block: true, reason };
        }
        const writeBaseDir = explicitWriteWds[0] ?? baseWriteCwd;
        const verdict = checkStructuredWrite(filePath, effectiveActive.ticket, effectiveRoot, {
          baseDir: writeBaseDir,
          env,
        });
        if (verdict.decision === 'deny') {
          ctx.ui.notify(`Blocked ${event.toolName}: ${verdict.reason}`, 'error');
          noteGate({ ctx, type: 'rail-deny', detail: { tool: event.toolName, path: filePath, reason: verdict.reason } });
          return { block: true, reason: `Blocked ${event.toolName}: ${verdict.reason} (ticket ${effectiveActive.ticketId})` };
        }
        const resolvedFilePath =
          resolveTargetPathCandidates(filePath, writeBaseDir).kernelAbs ||
          (isAbsolute(filePath) ? filePath : resolve(writeBaseDir, filePath));
        const owningForBg = resolveOwningCheckoutRoot(resolvedFilePath, effectiveRoot, env);
        const bgRoot = owningForBg ?? effectiveRoot;
        const bgEnv = envForSecondaryCheckout(bgRoot, activeCwd, env);
        const bgTicket =
          bgRoot === effectiveRoot
            ? effectiveActive.ticket
            : resolveActiveTicket(bgRoot, bgEnv).ticket ?? effectiveActive.ticket;
        // Build-gate backstop (spec 2.1): a high-risk ticket in a degraded
        // context may not take structured mutations without an audited override.
        const gate = checkBuildGate({
          ticket: bgTicket,
          usage: safeUsage(ctx),
          compacted: fitness.isCompacted(),
          env: bgEnv,
          root: bgRoot,
        });
        if (gate.decision === 'deny') {
          ctx.ui.notify(`Build gate: ${gate.reason}`, 'error');
          noteGate({ ctx, type: 'build-gate-deny', detail: { tool: event.toolName, path: filePath, reason: gate.reason } });
          return { block: true, reason: `Blocked ${event.toolName} by the ADLC build gate: ${gate.reason} (ticket ${effectiveActive.ticketId})` };
        }
        // Flail advisory (spec 2.2): never blocks.
        steerFlailAdvisories(filePath, ctx);
        // Snapshot the target so a post-write violation restores exactly this
        // state — never HEAD, never any other file.
        rememberSnapshot(event.toolCallId, {
          kind: 'file',
          root: bgRoot,
          ticket: bgTicket,
          snap: snapshotFile(bgRoot, resolvedFilePath),
        });
        return undefined;
      }

      if (event.toolName === 'bash') {
        const command = event.input?.command;
        if (typeof command !== 'string') {
          return { block: true, reason: `Blocked bash: no extractable command (ticket ${effectiveActive.ticketId})` };
        }
        const baseCallCwd = kernelizeCwd(ctx.cwd, effectiveRoot);
        const explicitWds = extractAllToolWorkdirs(event.input).map(
          (w) => resolveKernelDir(w, baseCallCwd)
        );
        if (hasConflictingToolWorkdirs(event.input, baseCallCwd) || new Set(explicitWds).size > 1) {
          const conflictReason = 'mutating shell command specifies conflicting working directories; target paths cannot be verified against the frozen rails';
          ctx.ui.notify(`Blocked shell command: ${conflictReason}`, 'error');
          noteGate({ ctx, type: 'shell-deny', detail: { reason: conflictReason } });
          return { block: true, reason: `Blocked command: ${conflictReason} (ticket ${effectiveActive.ticketId})` };
        }
        const candidateWorkdirs =
          effectiveRoot !== activeCwd && explicitWds.length > 0
            ? explicitWds
            : [baseCallCwd, ...explicitWds];
        const reportingTicketId = effectiveActive.ticketId ?? secondaryShellTicketId;
        const verdict = checkShellCommand(command, effectiveActive.ticket, effectiveRoot, {
          workdir: candidateWorkdirs[candidateWorkdirs.length - 1],
          workdirs: candidateWorkdirs,
          env,
        });
        if (verdict.decision === 'deny') {
          ctx.ui.notify(`Blocked shell command: ${verdict.reason}`, 'error');
          noteGate({ ctx, type: 'shell-deny', detail: { reason: verdict.reason } });
          return { block: true, reason: `Blocked command: ${verdict.reason} (ticket ${reportingTicketId})` };
        }
        if (!verdict.readOnly) {
          // Snapshot every active root (primary + effectiveRoot + active linked
          // worktrees + probed secondary checkouts) so the result gate verifies
          // & restores rails in whichever checkout the command touched.
          const targetsByCanon = new Map();
          const addTarget = (tRoot, tTicket, tTicketId) => {
            if (!tRoot || !tTicket) return;
            const key = canonicalizeWorkspacePath(resolve(tRoot));
            if (!targetsByCanon.has(key)) {
              targetsByCanon.set(key, { root: tRoot, ticket: tTicket, ticketId: tTicketId ?? tTicket.id ?? null });
            }
          };
          addTarget(effectiveRoot, effectiveActive.ticket, effectiveActive.ticketId);
          addTarget(activeCwd, active.ticket, active.ticketId);
          for (const pr of probedRoots) addTarget(pr.root, pr.ticket, pr.ticketId);
          const wtEnv = envForLinkedWorktree(env);
          for (const wt of discoverLinkedWorktrees(activeCwd)) {
            const wtActive = resolveActiveTicket(wt, wtEnv);
            if (wtActive.ticket) addTarget(wt, wtActive.ticket, wtActive.ticketId);
          }

          const targetSnapshots = [];
          for (const target of targetsByCanon.values()) {
            try {
              const lsFiles = await git(['ls-files'], target.root);
              const status = await git(['status', '--porcelain', '-uall'], target.root);
              targetSnapshots.push({
                ...snapshotForBash(target.root, target.ticket, lsFiles, status),
                root: target.root,
                ticket: target.ticket,
                ticketId: target.ticketId,
              });
            } catch {
              // Snapshot failure must not fail open silently at result time.
              targetSnapshots.push({
                kind: 'bash',
                root: target.root,
                ticket: target.ticket,
                ticketId: target.ticketId,
                railFiles: new Map(),
                preStamps: new Map(),
                degraded: true,
              });
            }
          }
          if (targetSnapshots.length > 0) {
            rememberSnapshot(event.toolCallId, { kind: 'bash', targets: targetSnapshots });
          }
        }
        return undefined;
      }

      // Third-party (custom) tool coverage (spec 2.5): rail-check extractable
      // targets; record no-target unknown tools as unvetted.
      const custom = checkCustomTool(event.toolName, event.input, effectiveActive.ticket, effectiveRoot, {
        cwd: kernelizeCwd(ctx.cwd, effectiveRoot),
        env,
      });
      if (custom.decision === 'deny') {
        ctx.ui.notify(`Blocked ${event.toolName}: ${custom.reason}`, 'error');
        noteGate({ ctx, type: 'custom-tool-deny', detail: { tool: event.toolName, reason: custom.reason } });
        return { block: true, reason: `Blocked ${event.toolName}: ${custom.reason} (ticket ${effectiveActive.ticketId})` };
      }
      if (custom.unvetted && !unvettedSeen.has(event.toolName)) {
        // Once per tool name per session — evidence, not noise.
        unvettedSeen.add(event.toolName);
        noteGate({ ctx, type: 'unvetted-tool', detail: { tool: event.toolName } });
      }
      return undefined;
    });

    // user_bash advisory (spec 2.3): `!` commands are human-typed and bypass
    // tool gates by design. A command that would mutate a frozen rail is
    // warned about and recorded — never blocked.
    pi.on('user_bash', async (event, ctx) => {
      if (!active.ticket) return undefined;
      const verdict = checkShellCommand(event.command, active.ticket, activeCwd);
      // Advise on any MUTATING deny (rail hit, opaque git checkout/apply,
      // expansion, output-option smuggle…) — keying on the mutation class,
      // not the reason string, so `git checkout -- <rail>` is audited too
      // (P5 finding F2). Non-mutating unverifiable commands (npm run build)
      // stay silent: warning a human about every build command is noise.
      if (verdict.decision === 'deny' && verdict.mutating) {
        ctx.ui.notify(`ADLC: the agent would be denied this command under ticket ${active.ticketId} (${verdict.reason}) — running anyway (human override), recorded to evidence`, 'warning');
        noteGate({ ctx, type: 'user-bash-rail-override', detail: { command: event.command, reason: verdict.reason } });
      }
      return undefined;
    });

    // =====================================================================
    // Reactive gate (tool_result) — snapshot-scoped verification
    // =====================================================================

    async function verifyStructuredWrite(entry, ctx) {
      const { snap } = entry;
      const snapRoot = entry.root ?? activeCwd;
      const snapTicket = entry.ticket ?? active.ticket;
      if (!snapTicket) return undefined;
      const path = snap.path;
      const current = snapshotFile(snapRoot, path);
      const newContent = current.existed ? current.content ?? '' : '';
      const oldContent = snap.existed ? snap.content ?? '' : '';
      const added = diffAddedLines(oldContent, newContent, path);
      const allowed = getAllowedSuppressions(snapTicket);
      const violations = mergeViolations(
        scanAddedLines(added, new Map([[path, newContent]]), allowed, snapTicket.body),
        // Position-aware delta: catches a pre-existing marker line relocated
        // from an inert to an operative position (multiset-invisible).
        scanOperativeDelta(oldContent, newContent, path, allowed, snapTicket.body)
      );
      if (violations.length === 0) return undefined;

      const restored = restoreSnapshot(snapRoot, snap);
      ctx.ui.notify(`Blocked unallowed suppression marker: ${violations[0].marker}`, 'error');
      noteGate({ ctx, type: 'suppression-revert', detail: { path, markers: violations.map((v) => v.marker), restored } });
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `GATE FAILED: You introduced unallowed suppression markers:\n${violations
              .map((v) => `- ${v.file}:${v.lineNo} -> "${v.marker}" in "${v.content.trim()}"`)
              .join('\n')}\n${restored
              ? 'The write has been reverted to its pre-tool state (your other changes are untouched).'
              : 'The write could NOT be auto-reverted — remove the marker manually.'}\nTo use a marker, add "allow-suppression: ${violations[0].marker}" to the ticket body or allowedSuppressions in tickets.json.`,
          },
        ],
      };
    }

    async function verifyBash(entry, ctx) {
      // Rail integrity: compare every snapshotted rail file across all active
      // roots against its pre-call state; restore exactly that state on any change.
      const targetSnaps = Array.isArray(entry.targets) ? entry.targets : [entry];
      const railViolations = [];
      const unrestorable = [];
      let anyDegraded = false;
      const perTargetTouched = [];

      for (const snapEntry of targetSnaps) {
        const snapRoot = snapEntry.root ?? activeCwd;
        const snapTicket = snapEntry.ticket ?? active.ticket;
        if (!snapTicket) continue;
        if (snapEntry.degraded === true) anyDegraded = true;

        for (const [path, snap] of snapEntry.railFiles) {
          const now = snapshotFile(snapRoot, path);
          const changed = now.existed !== snap.existed || (now.content ?? '') !== (snap.content ?? '');
          if (!changed) continue;
          railViolations.push(path);
          if (!restoreSnapshot(snapRoot, snap)) unrestorable.push(path);
        }

        const postStatus = await git(['status', '--porcelain', '-uall'], snapRoot);
        const touched = touchedSince(snapRoot, snapEntry.preStamps, postStatus);
        for (const path of touched) {
          if (snapEntry.railFiles.has(path)) continue;
          if (railHit(path, snapTicket, snapRoot)) {
            railViolations.push(path);
            if (snapEntry.degraded) {
              unrestorable.push(path);
            } else if (!restoreSnapshot(snapRoot, { path, existed: false })) {
              unrestorable.push(path);
            }
          }
        }
        perTargetTouched.push({ snapRoot, snapTicket, snapEntry, touched });
      }

      if (railViolations.length > 0) {
        ctx.ui.notify(`Blocked modifications to frozen rails: ${railViolations.join(', ')}`, 'error');
        noteGate({ ctx, type: 'bash-rail-revert', detail: { paths: railViolations, unrestorable, degraded: anyDegraded } });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `GATE FAILED: This command modified frozen rails: ${railViolations.join(', ')}. ${
                unrestorable.length
                  ? `Restored to pre-command state except: ${unrestorable.join(', ')} — restore these manually.`
                  : 'They have been restored to their pre-command state (other changes are untouched).'
              }${anyDegraded ? ' (rail snapshot was degraded — verify the rail set manually)' : ''}`,
            },
          ],
        };
      }

      // Suppression scan over the files THIS call touched (bounded). A cap
      // trip is surfaced loudly — silent truncation would read as "scanned
      // everything" (P5 finding: silent suppression truncation).
      const allNonRail = [];
      for (const { snapRoot, snapTicket, snapEntry, touched } of perTargetTouched) {
        for (const path of touched) {
          if (!railHit(path, snapTicket, snapRoot)) {
            allNonRail.push({ snapRoot, snapTicket, snapEntry, path });
          }
        }
      }
      const scanItems = allNonRail.slice(0, BASH_SCAN_FILE_CAP);
      if (allNonRail.length > scanItems.length) {
        ctx.ui.notify(
          `ADLC: suppression scan truncated to ${scanItems.length} of ${allNonRail.length} touched files — the CI rails-guard gate remains the backstop`,
          'warning'
        );
      }
      const allViolations = [];
      for (const { snapRoot, snapTicket, snapEntry, path } of scanItems) {
        const current = snapshotFile(snapRoot, path);
        const newContent = current.existed ? current.content ?? '' : '';
        const contents = new Map([[path, newContent]]);
        let added;
        if (snapEntry.preStamps.has(path)) {
          const diff = await git(['diff', 'HEAD', '--unified=0', '--', path], snapRoot);
          added = parseAddedLines(diff);
        } else {
          const diff = await git(['diff', 'HEAD', '--unified=0', '--', path], snapRoot);
          added = diff.trim() ? parseAddedLines(diff) : diffAddedLines('', newContent, path);
        }
        allViolations.push(
          ...scanAddedLines(added, contents, getAllowedSuppressions(snapTicket), snapTicket.body)
        );
      }

      if (allViolations.length > 0) {
        ctx.ui.notify(`Blocked unallowed suppression marker: ${allViolations[0].marker}`, 'error');
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `GATE FAILED: This command introduced unallowed suppression markers:\n${allViolations
                .map((v) => `- ${v.file}:${v.lineNo} -> "${v.marker}"`)
                .join('\n')}\nNo files were auto-reverted (shell writes are not snapshotted per-file) — remove the markers, or add "allow-suppression: ${allViolations[0].marker}" to the ticket body.`,
            },
          ],
        };
      }

      return undefined;
    }

    pi.on('tool_result', async (event, ctx) => {
      if (active.ticketId && (active.error || !active.ticket)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'ADLC Locked: enforcement context failed to load. Tool changes rejected.' }],
        };
      }
      const entry = snapshots.get(event.toolCallId);
      if (!entry) return undefined;
      snapshots.delete(event.toolCallId);
      if (!active.ticket && !entry.ticket && !(Array.isArray(entry.targets) && entry.targets.length > 0)) {
        return undefined;
      }

      try {
        if (entry.kind === 'file') return await verifyStructuredWrite(entry, ctx);
        if (entry.kind === 'bash') return await verifyBash(entry, ctx);
      } catch (err) {
        ctx.ui.notify(`ADLC Error during verification: ${err.message}`, 'error');
        return {
          isError: true,
          content: [
            { type: 'text', text: `GATE FAILED: ADLC verification failed: ${err.message}. Fail-closed active.` },
          ],
        };
      }
      return undefined;
    });

    // =====================================================================
    // Commands
    // =====================================================================

    pi.registerCommand('ticket', {
      description: 'Display the active ADLC ticket and scope constraints',
      // pi command handlers receive (args, ctx) — the ctx-first shape was a
      // latent crash on live /ticket invocations (caught in T24 review).
      async handler(_args, ctx) {
        reload(ctx.cwd);

        if (!active.ticketId) {
          ctx.ui.notify('No active ADLC ticket resolved. Set ADLC_TICKET or .adlc/current-ticket.json', 'warning');
          return;
        }
        if (active.error) {
          ctx.ui.notify(`Ticket configuration failed to load: ${active.error}`, 'error');
          return;
        }

        const ticket = active.ticket;
        ctx.ui.notify(`Active Ticket: ${ticket.id}`, 'info');
        ctx.ui.notify(
          `${ticket.id}: ${ticket.title}\nScope: ${ticket.scope?.join(', ') || 'No restrictions'}\nRails: ${ticket.rails?.join(', ') || 'None declared'}\nAllowed Suppressions: ${getAllowedSuppressions(ticket).join(', ') || 'None allowed'}`,
          'info'
        );
      },
    });

    // Interactive `/adlc-*` command surface (spec Phase 3.1). Handlers act on
    // behalf of the human, so /adlc-ticket writes the trust-root pointer
    // directly and calls reload() so the next tool_call gates the new ticket.
    registerCommands(pi, {
      env,
      reload,
      getActive: () => active,
      getCwd: () => activeCwd,
    });

    // Native deterministic P5 prosecutor tool (spec 4.1). Registered LAST and
    // AWAITED so the tool exists before pi starts the agent loop (pi awaits the
    // extension factory — a fire-and-forget registration races an instant first
    // turn and loses). Loading TypeBox (a pi-runtime-only peer) throws under a
    // plain `node --test`, so the failure is swallowed: there the tool simply
    // never registers and the /adlc-prosecute command + CI remain the backstop.
    // All pi.on/registerCommand wiring above ran synchronously already, so unit
    // tests that read pi.handlers without awaiting this factory still see them.
    const noteFromTool = (evt) => noteGate({ ctx: null, type: evt.type, detail: evt.detail });
    await registerProsecuteTool(pi, {
      pi,
      getActive: () => active,
      getCwd: () => activeCwd,
      env,
      note: noteFromTool,
    }).catch(() => {
      // Best-effort at load — see above.
    });

    // Native adlc_gate tool (spec 4.3): the model runs deterministic gates
    // through the rails-aware argv policy instead of shelling `adlc <gate>`.
    // Awaited (TypeBox load) and swallowed under a plain `node --test`, exactly
    // like adlc_prosecute above.
    await registerGateTool(pi, {
      pi,
      getActive: () => active,
      getCwd: () => activeCwd,
      env,
      note: noteFromTool,
    }).catch(() => {
      // Best-effort at load — see above.
    });

    // Exposed for tests only (not part of the pi extension contract).
    return { reload, getActive: () => active };
  };
}
