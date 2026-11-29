// session-usage.mjs — harvest host-harness session token usage and record
// idempotent per-session token deltas into the C11 gate-manifest ledger.
//
// Key hermeticity: library code NEVER reads process.env.ADLC_MANIFEST_KEY.
// Callers must pass `key` explicitly (`null` for keyless, non-empty string for
// HMAC or Ed25519 private key); `undefined` and `''` are rejected via
// validateKeyParam(key).

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { ADLC_DIR, sha256, readBoundedRegularFile as readBoundedCoreFile } from '@adlc/core';
import { validateKeyParam } from '@adlc/tickets/lib/key-contract.mjs';
import { readAdminPublicKey } from '@adlc/tickets/lib/manifest-primitives.mjs';
import { discoverSegments, segmentPath } from './forest.mjs';
import { record } from './record.mjs';

export const MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_MANIFEST_LINES = 250_000;

function readBoundedStatus(filePath, maxBytes = MAX_MANIFEST_FILE_BYTES) {
  const flags =
    fsConstants.O_RDONLY |
    (fsConstants.O_NOFOLLOW ?? 0) |
    (fsConstants.O_NONBLOCK ?? 0);
  let fd;
  try {
    fd = openSync(filePath, flags);
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'absent', content: null };
    return { status: 'error', reason: `cannot open ${filePath}: ${err?.message ?? String(err)}` };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { status: 'error', reason: `${filePath} is not a regular file` };
    if (st.size > maxBytes) return { status: 'error', reason: `${filePath} exceeds ${maxBytes}-byte manifest scan bound` };
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return { status: 'ok', content: buf.toString('utf8', 0, offset) };
  } finally {
    closeSync(fd);
  }
}

function parseStrictJsonl(filePath, { maxBytes = MAX_MANIFEST_FILE_BYTES, remainingLines = MAX_MANIFEST_LINES } = {}) {
  const read = readBoundedStatus(filePath, maxBytes);
  if (read.status === 'absent') return { ok: true, entries: [], linesRead: 0 };
  if (read.status !== 'ok') return { ok: false, entries: [], linesRead: 0, error: read.reason };

  const entries = [];
  let linesRead = 0;
  for (const line of read.content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    linesRead += 1;
    if (linesRead > remainingLines) {
      return { ok: false, entries: [], linesRead, error: `manifest scan exceeded ${MAX_MANIFEST_LINES}-line bound` };
    }
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return { ok: false, entries: [], linesRead, error: `malformed JSONL line in ${filePath}` };
    }
    if (!obj || typeof obj !== 'object') {
      return { ok: false, entries: [], linesRead, error: `non-object JSONL entry in ${filePath}` };
    }
    entries.push(obj);
  }
  return { ok: true, entries, linesRead };
}

export function harvestTranscriptUsage(transcriptPath, { maxBytes = 10 * 1024 * 1024 } = {}) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return null;

  let rawContent;
  try {
    rawContent = readBoundedCoreFile(transcriptPath.trim(), maxBytes);
  } catch {
    return null;
  }

  if (typeof rawContent !== 'string' || !rawContent.trim()) return null;

  const trimmed = rawContent.trim();
  const transcriptSha256 = sha256(rawContent);

  const rawEntries = [];
  let parsedWhole = false;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        rawEntries.push(obj);
        for (const listKey of ['messages', 'turns', 'events', 'items']) {
          if (Array.isArray(obj[listKey])) rawEntries.push(...obj[listKey]);
        }
        parsedWhole = true;
      }
    } catch {
      // Fall through to JSONL line-by-line parsing when file holds multiple {...} lines
    }
  } else if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        rawEntries.push(...arr);
        parsedWhole = true;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }
  if (!parsedWhole) {
    for (const line of rawContent.split(/\r?\n/)) {
      const l = line.trim();
      if (!l) continue;
      try {
        rawEntries.push(JSON.parse(l));
      } catch {
        // ignore unparseable line or treat as non-usage
      }
    }
  }

  // Deduplicate repeated message.id streaming snapshots, keeping the latest snapshot per unique message.id
  const idToSnapshot = new Map();
  const standaloneSnapshots = [];

  for (const entry of rawEntries) {
    if (!entry || typeof entry !== 'object') continue;

    const msgId = entry.message?.id ?? entry.id ?? (entry.type === 'message' ? entry.message_id : null);
    const usageObj = entry.usage ?? entry.message?.usage ?? entry.response?.usage ?? entry.metadata?.usage ?? null;

    if (!usageObj || typeof usageObj !== 'object') continue;

    const snapshot = {
      model: entry.model ?? entry.message?.model ?? entry.response?.model ?? usageObj.model ?? null,
      provider: entry.provider ?? entry.message?.provider ?? entry.response?.provider ?? usageObj.provider ?? null,
      usage: usageObj,
    };

    if (msgId && typeof msgId === 'string') {
      idToSnapshot.set(msgId, snapshot);
    } else {
      standaloneSnapshots.push(snapshot);
    }
  }

  const allSnapshots = [...idToSnapshot.values(), ...standaloneSnapshots];
  if (allSnapshots.length === 0) return null;

  let calls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let detectedProvider = 'unknown';
  let detectedModel = 'unknown';

  for (const snap of allSnapshots) {
    const u = snap.usage;
    const inTok = Number(u.input_tokens ?? u.promptTokenCount ?? u.prompt_tokens ?? u.inputTokens ?? 0) || 0;
    const geminiCandidates = Number(u.candidatesTokenCount ?? 0) || 0;
    const geminiThoughts = Number(u.thoughtsTokenCount ?? 0) || 0;
    const outTok = geminiCandidates > 0 || geminiThoughts > 0
      ? (geminiCandidates + geminiThoughts)
      : (Number(u.output_tokens ?? u.completion_tokens ?? u.outputTokens ?? 0) || 0);
    const cachedTok =
      (Number(u.cache_read_input_tokens ?? 0) || 0) +
      (Number(u.cache_creation_input_tokens ?? 0) || 0) +
      (Number(u.cached_input_tokens ?? 0) || 0) +
      (Number(u.cachedContentTokenCount ?? 0) || 0) +
      (Number(u.cachedTokens ?? 0) || 0);

    if (inTok > 0 || outTok > 0 || cachedTok > 0) {
      calls += 1;
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalCachedTokens += cachedTok;

      if (snap.provider && typeof snap.provider === 'string' && snap.provider !== 'unknown') {
        detectedProvider = snap.provider;
      } else if (detectedProvider === 'unknown') {
        if (u.promptTokenCount !== undefined || u.candidatesTokenCount !== undefined) {
          detectedProvider = 'gemini';
        } else if (u.cache_read_input_tokens !== undefined || u.cache_creation_input_tokens !== undefined) {
          detectedProvider = 'claude';
        } else if (u.prompt_tokens !== undefined || u.completion_tokens !== undefined) {
          detectedProvider = 'openai';
        }
      }

      if (snap.model && typeof snap.model === 'string' && snap.model !== 'unknown') {
        detectedModel = snap.model;
      }
    }
  }

  if (calls === 0) return null;

  return {
    transcriptSha256,
    calls,
    provider: detectedProvider,
    usage: {
      provider: detectedProvider,
      model: detectedModel,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cachedTokens: totalCachedTokens,
    },
  };
}

/**
 * Harvest session token usage from `transcriptPath` and append an idempotent
 * per-session delta entry into `dir`.
 *
 * @param {object} opts
 * @param {string} opts.transcriptPath
 * @param {string|null} [opts.sessionId]
 * @param {string|undefined} [opts.ticket]
 * @param {string} [opts.gate]
 * @param {string} [opts.dir]
 * @param {string|null} opts.key  explicit signing key (`null` for keyless; never reads process.env)
 * @param {number} [opts.maxBytes]
 * @returns {{ recorded: boolean, reason: string, harvestedUsage: object | null, delta: { inputTokens: number, outputTokens: number, cachedTokens: number } | null }}
 */
export function recordSessionUsage({
  transcriptPath,
  sessionId = null,
  ticket = undefined,
  gate = 'p4',
  dir = ADLC_DIR,
  key,
  maxBytes,
} = {}) {
  const signingKey = validateKeyParam(key);
  const harvestedUsage = harvestTranscriptUsage(transcriptPath, maxBytes !== undefined ? { maxBytes } : undefined);
  if (!harvestedUsage || harvestedUsage.calls <= 0) {
    return { recorded: false, reason: 'no-usage', harvestedUsage, delta: null };
  }

  const rootManifest = join(dir, 'manifest.jsonl');
  const { valid: segments, invalid } = discoverSegments(dir);
  if (invalid.length > 0) {
    return { recorded: false, reason: 'scan-failed', harvestedUsage, delta: null };
  }
  const filesToScan = [rootManifest, ...segments.map((seg) => segmentPath(dir, seg))];
  const currentSessionKey = sessionId ? `session:${sessionId}` : `transcript:${sha256(transcriptPath)}`;

  let alreadyRecorded = false;
  let hasSignedEntry = false;
  let remainingLines = MAX_MANIFEST_LINES;
  let priorInputTokens = 0;
  let priorOutputTokens = 0;
  let priorCachedTokens = 0;

  for (const filePath of filesToScan) {
    const parsed = parseStrictJsonl(filePath, { maxBytes: MAX_MANIFEST_FILE_BYTES, remainingLines });
    if (!parsed.ok) {
      return { recorded: false, reason: 'scan-failed', harvestedUsage, delta: null };
    }
    remainingLines -= parsed.linesRead;
    for (const entry of parsed.entries) {
      if (typeof entry.sig === 'string' && entry.sig.length > 0) {
        hasSignedEntry = true;
      }
      if (entry.data?.transcriptSha256 === harvestedUsage.transcriptSha256) {
        alreadyRecorded = true;
      }
      const sameSession =
        entry.data?.sessionKey === currentSessionKey ||
        (sessionId && entry.data?.sessionId === sessionId);
      if (sameSession && entry.data?.usage && typeof entry.data.usage === 'object') {
        priorInputTokens += Number(entry.data.usage.inputTokens ?? 0) || 0;
        priorOutputTokens += Number(entry.data.usage.outputTokens ?? 0) || 0;
        priorCachedTokens += Number(entry.data.usage.cachedTokens ?? 0) || 0;
      }
    }
  }

  const deltaInput = Math.max(0, (harvestedUsage.usage.inputTokens ?? 0) - priorInputTokens);
  const deltaOutput = Math.max(0, (harvestedUsage.usage.outputTokens ?? 0) - priorOutputTokens);
  const deltaCached = Math.max(0, (harvestedUsage.usage.cachedTokens ?? 0) - priorCachedTokens);
  const delta = { inputTokens: deltaInput, outputTokens: deltaOutput, cachedTokens: deltaCached };

  if (alreadyRecorded || (deltaInput === 0 && deltaOutput === 0 && deltaCached === 0)) {
    return { recorded: false, reason: 'duplicate-or-zero-delta', harvestedUsage, delta };
  }

  let isKeyedForest = false;
  const storeRead = readBoundedStatus(join(dir, 'manifest.d', '.store.json'));
  if (storeRead.status === 'error') {
    return { recorded: false, reason: 'scan-failed', harvestedUsage, delta };
  }
  if (storeRead.status === 'ok') {
    try {
      const marker = JSON.parse(storeRead.content);
      if (marker?.auth === 'keyed') isKeyedForest = true;
    } catch {
      return { recorded: false, reason: 'scan-failed', harvestedUsage, delta };
    }
  }

  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === 'error') {
    return { recorded: false, reason: 'scan-failed', harvestedUsage, delta };
  }
  const hasAdminPub = Boolean(adminPub.publicKey);

  const hasSigningKey = typeof signingKey === 'string' && signingKey.length > 0;
  if (!hasSigningKey && (hasSignedEntry || isKeyedForest || hasAdminPub)) {
    return { recorded: false, reason: 'key-required', harvestedUsage, delta };
  }

  record({
    gate: gate ?? 'p4',
    ticket,
    dir,
    key: hasSigningKey ? signingKey : null,
    rawData: JSON.stringify({
      sessionTelemetry: true,
      sessionKey: currentSessionKey,
      sessionId: sessionId ?? null,
      transcriptSha256: harvestedUsage.transcriptSha256,
      usage: {
        ...harvestedUsage.usage,
        inputTokens: deltaInput,
        outputTokens: deltaOutput,
        cachedTokens: deltaCached,
      },
      usageStatus: 'reported',
    }),
  });

  return { recorded: true, reason: 'recorded', harvestedUsage, delta };
}
