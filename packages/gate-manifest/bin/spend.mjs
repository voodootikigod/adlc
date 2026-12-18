#!/usr/bin/env node
// adlc-spend — aggregate recorded gate-manifest token usage into the §6
// unit of account: per-phase spend, the barbell shape, and the §6
// diagnostics. Read-only; never fails the build (there is no "wrong"
// spend shape a gate should block on — this is a report, not a gate).

import { parseArgs, printJson, ADLC_DIR } from '@adlc/core';
import { loadSpend, renderSpendReport } from '../lib/spend.mjs';

const USAGE = 'usage: adlc-spend [--ticket id] [--dir path] [--json]';

const { values: flags } = parseArgs({
  usage: USAGE,
  options: {
    ticket: { type: 'string' },
    dir: { type: 'string', default: ADLC_DIR },
    json: { type: 'boolean', default: false },
  },
});

const { aggregate, skipped } = loadSpend({ ticket: flags.ticket, dir: flags.dir });

// Malformed lines are excluded from every total, so both modes say how many.
if (skipped.length > 0) {
  console.warn(`warning: ${skipped.length} malformed manifest line(s) skipped`);
}

if (flags.json) {
  printJson({ ...aggregate, skipped });
} else {
  for (const line of renderSpendReport(aggregate)) console.log(line);
}

process.exitCode = 0;
