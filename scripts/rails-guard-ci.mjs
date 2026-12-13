#!/usr/bin/env node
// This repository's entry point into the CI rail-freeze backstop.
//
// The gate itself is `adlc rails-guard-ci` (@adlc/rails-guard, lib/ci/**) — one
// implementation, shared with the docs/ci/rails-guard.yml template that downstream
// repositories deploy (#140). This wrapper exists for two reasons and holds no gate
// logic of its own:
//
//   1. It is the stable path this repo's CI, hooks, and 1300 lines of regression tests
//      already invoke, with a POSITIONAL base ref (`node scripts/rails-guard-ci.mjs main`)
//      or explicit CLI flags (`--base`, `--json`, `bootstrap`).
//   2. It forwards the canonical repo-specific trust roots declared in
//      `packages/core/trust-roots.json` (`TRUST_ROOTS.repoTrustRoots`). Passing them on
//      the command line is safe because both this wrapper and `packages/core/trust-roots.json`
//      are built-in default trust roots: a PR cannot shrink the list without editing a
//      frozen file and tripping the #141 ceremony.
//
// Exit: 0 = no rail touched · 2 = a rail was modified · 1 = operational error.
//
// WARNING: this path runs the rail-freeze gate ONLY. It does NOT run the bootstrap
// step (`adlc rails-guard-ci bootstrap`), which owns CODEOWNERS self-protection, the
// signed runner-pool probe, and the first-bootstrap acknowledgement ceremony — those
// need a GitHub Actions pull_request context. Non-GitHub CI integrations must run the
// bootstrap subcommand too before treating this as a complete enforcement boundary.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TRUST_ROOTS } from '../packages/core/lib/trust-roots.mjs';

export const REPO_TRUST_ROOTS = TRUST_ROOTS.repoTrustRoots;

export function buildGateArgs(argv = [], env = process.env) {
  const trustRootFlags = REPO_TRUST_ROOTS.flatMap((path) => ['--trust-root', path]);
  if (argv.length === 0) {
    return ['--base', env.RAILS_BASE || 'origin/main', ...trustRootFlags];
  }
  const [first, ...rest] = argv;
  if (first === 'bootstrap') {
    return ['bootstrap', ...rest];
  }
  if (first === '') {
    return ['--base', env.RAILS_BASE || 'origin/main', ...rest, ...trustRootFlags];
  }
  if (first.startsWith('-')) {
    return [...argv, ...trustRootFlags];
  }
  return ['--base', first, ...rest, ...trustRootFlags];
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return metaUrl === pathToFileURL(argv1).href;
  }
}

function main() {
  const bin = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'packages',
    'rails-guard',
    'bin',
    'rails-guard-ci.mjs'
  );
  const result = spawnSync(process.execPath, [bin, ...buildGateArgs(process.argv.slice(2))], {
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`rails-guard-ci: could not run the gate: ${result.error.message}`);
    process.exit(1);
  }
  if (result.signal) {
    console.error(`rails-guard-ci: gate timed out or was killed by ${result.signal}`);
    process.exit(1);
  }
  process.exit(typeof result.status === 'number' ? result.status : 1);
}

if (isDirectEntry()) {
  main();
}
