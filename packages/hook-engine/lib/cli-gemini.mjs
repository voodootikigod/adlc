#!/usr/bin/env node
// cli-gemini.mjs — standalone CLI & bundle entrypoint for plugins/adlc-gemini
// (Antigravity agy / JetSki). Re-exports the full Gemini hook runtime surface.

import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDirectEntry } from './entry.mjs';
import { dispatchGeminiHook, runGeminiHookCli as main } from './gemini-dispatch.mjs';

export * from './gemini-guard.mjs';
export * from './flail-transcript.mjs';
export * from './session-tracker.mjs';
export * from './command-verify.mjs';
export {
  enclosingAdlcRoot,
  isAncestorDirOfRail,
  railHit,
  isDirectoryDeletionCommand,
  resolveActiveTicketId,
  readActiveTicketRails,
  evaluatePreTool,
} from './pretool.mjs';
export {
  HARNESS_PROTOCOLS,
  DECISION_LATTICE,
  resolveHarnessProtocol,
  normalizeHookInput,
  formatHookOutput,
} from './protocol-adapters.mjs';
export { dispatchGeminiHook, main };

const GEMINI_ENTRY_BASENAMES = new Set([
  'cli-gemini.mjs',
  'adlc-rails-guard.bundle.mjs',
  'adlc-rails-guard.bundle.cjs',
]);

function isGeminiEntryFile(importMetaUrl) {
  try {
    const p = fileURLToPath(importMetaUrl);
    let real = p;
    try { real = realpathSync(p); } catch {}
    return GEMINI_ENTRY_BASENAMES.has(basename(real));
  } catch {
    return false;
  }
}

if (isDirectEntry(import.meta.url, process.argv[1]) && isGeminiEntryFile(import.meta.url)) {
  main();
}
