#!/usr/bin/env node
// behavior-diff — ADLC C14 behavior-space diff for the P6 human gate.
// Verbs: capture | compare

import { readFileSync } from 'node:fs';
import { parseArgs, pass, gateFail, opError, printJson } from '@adlc/core';
import { validateConfig, runCapture, writeSnapshot, reachableCount } from '../lib/behavior-diff/capture.mjs';
import { loadSnapshot, compareSnapshots } from '../lib/behavior-diff/compare.mjs';
import { renderReport } from '../lib/behavior-diff/report.mjs';

const { values: flags, positionals } = parseArgs({
  options: {
    config: { type: 'string' },
    out:    { type: 'string' },
    json:   { type: 'boolean', default: false },
  },
});

const verb = positionals[0];

if (!verb) {
  opError(
    'usage: behavior-diff <verb> [options]\n' +
    'verbs:\n' +
    '  capture --config behavior.json --out before.json\n' +
    '  compare before.json after.json [--json]'
  );
}

// ── capture ──────────────────────────────────────────────────────────────────
if (verb === 'capture') {
  if (!flags.config) {
    opError('capture requires --config <behavior.json>');
  }
  if (!flags.out) {
    opError('capture requires --out <output.json>');
  }

  let config;
  try {
    const raw = readFileSync(flags.config, 'utf8');
    config = JSON.parse(raw);
  } catch (err) {
    opError(`cannot read config file "${flags.config}": ${err.message}`);
  }

  const errors = validateConfig(config);
  if (errors.length > 0) {
    opError(`invalid config:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  }

  let snapshot;
  try {
    snapshot = await runCapture(config);
  } catch (err) {
    opError(`capture failed: ${err.message}`);
  }

  const routeCount = Array.isArray(snapshot.routes) ? snapshot.routes.length : 0;
  const commandCount = Array.isArray(snapshot.commands) ? snapshot.commands.length : 0;
  const total = routeCount + commandCount;
  const ok = reachableCount(snapshot);
  // Reachability gate: if no route/command returned a real observation, the target
  // was unreachable (e.g. server never started or binary missing). Refuse BEFORE writing --out
  // so a re-run against a dead target never overwrites an existing baseline
  // snapshot (#586).
  if (ok === 0) {
    opError(
      `0/${total} routes reachable — target appears down (refusing to write "${flags.out}"). ` +
      `Refusing to emit a usable capture: an all-errored snapshot cannot be meaningfully diffed.`
    );
  }

  try {
    writeSnapshot(snapshot, flags.out);
  } catch (err) {
    opError(`cannot write output file "${flags.out}": ${err.message}`);
  }

  const errored = total - ok;

  if (flags.json) {
    printJson({ out: flags.out, total, ok, errored });
  } else {
    console.log(`captured ${ok}/${total} routes (${errored} error${errored !== 1 ? 's' : ''}) → ${flags.out}`);
  }

  pass();
}

// ── compare ───────────────────────────────────────────────────────────────────
if (verb === 'compare') {
  const beforePath = positionals[1];
  const afterPath = positionals[2];

  if (!beforePath || !afterPath) {
    opError('usage: behavior-diff compare before.json after.json [--json]');
  }

  let before, after;
  try {
    before = loadSnapshot(beforePath);
  } catch (err) {
    opError(err.message);
  }
  try {
    after = loadSnapshot(afterPath);
  } catch (err) {
    opError(err.message);
  }

  const result = compareSnapshots(before, after);
  const { identical, changed, unreachable, onlyInBefore, onlyInAfter } = result;
  const totalChanged = changed.length + onlyInBefore.length + onlyInAfter.length;
  // Routes dead in both snapshots are NOT a clean pass — the human must see
  // them rather than receive a false all-clear.
  const totalUnreachable = unreachable.length;

  if (flags.json) {
    printJson({
      identical: identical.length,
      changed: totalChanged,
      unreachable: totalUnreachable,
      result,
    });
  } else {
    console.log(renderReport(result));
  }

  if (totalChanged === 0 && totalUnreachable === 0) {
    pass();
  } else {
    gateFail('');
  }
}

// Unknown verb
opError(`unknown verb: ${verb}. Expected: capture | compare`);
