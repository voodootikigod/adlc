// roundtrip-coverage.test.mjs — the drift gate for the producer→consumer
// round-trip pattern (T40 / #104).
//
// #104 was a producer/consumer contract mismatch: `ticket-prune` (producer)
// wrote a `.adlc/tickets.json` diff that `scripts/rails-guard-ci.mjs` (consumer
// gate) then DENIED, and no test exercised the seam. The fix is the round-trip
// tests; THIS test keeps the pattern from silently rotting: any package that
// WRITES `.adlc/tickets.json` must own a test that runs its real output through
// the real `rails-guard-ci.mjs`.
//
// It is a static, deterministic, offline scan (no subprocesses, no network):
//   - findTicketsWriterPackages(packagesDir) → packages whose lib/bin genuinely
//     write the tickets.json envelope (robust to false positives — a package that
//     only NAMES the path, e.g. in a .gitignore stanza, is NOT a writer).
//   - packageHasRailsGuardRoundTrip(pkgDir) → the package has a test that invokes
//     scripts/rails-guard-ci.mjs.
//   - findUncoveredWriters(packagesDir) → writers missing that test (the drift).
//
// Proven BOTH ways: it FLAGS a planted writer-with-no-round-trip fixture, does
// NOT flag a planted false-positive (path-naming-only) package, and PASSES for
// the real packages/ tree (ticket-prune + ticket-sync now have round-trips).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REAL_PACKAGES = join(REPO_ROOT, 'packages');

// ── the detector (pure; exercised on both the real tree and temp fixtures) ────

const SOURCE_EXTS = ['.mjs', '.js', '.cjs'];

const SKIP_SOURCE_DIRS = new Set(['test', 'cli-test', 'adapter-test', 'scripts', 'node_modules']);

/** List every source file under `dir`, skipping test/scripts/node_modules subtrees. */
function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_SOURCE_DIRS.has(entry.name)) continue;
      out.push(...sourceFiles(p));
    } else if (SOURCE_EXTS.some((ext) => entry.name.endsWith(ext))) {
      out.push(p);
    }
  }
  return out;
}

/**
 * True iff `src` GENUINELY writes the `.adlc/tickets.json` envelope — not merely
 * references the path string. Two independent positive signals:
 *   1. It calls a tickets-dedicated atomic writer (`writeTicketsAtomic(...)`), or
 *   2. it references the tickets.json path as a real file location AND serializes
 *      a `{ tickets: ... }` envelope through a write/rename primitive.
 *
 * The path reference is matched two ways, so an idiomatic writer cannot evade:
 *   - BARE quoted form: `'.adlc/tickets.json'` (a gitignore negation
 *     `'!.adlc/tickets.json'` is NOT matched — the quote is followed by `!`), and
 *   - SEGMENTED construction: quoted `'tickets.json'` together with a quoted
 *     `'.adlc'` segment nearby, i.e. `join(x, '.adlc', 'tickets.json')` — the EXACT
 *     spelling the round-trip helpers themselves use.
 *
 * The write primitive set covers sync, promise, callback, and STAGED forms:
 * writeJsonAtomic / stageJsonAtomic / writeTicketsAtomic / writeFileSync /
 * renameSync / writeFile (the bare `writeFile(` alt also catches
 * `fs.promises.writeFile(`). `stageJsonAtomic` is in the set because a writer that
 * stages its content and commits it later is still a writer — splitting the write
 * in two must not take a package out of this gate's sight.
 *
 * Robustness to false positives: still gated on a `{ tickets }`-shaped envelope,
 * so a READER (`data.tickets.map(...)` — a `.` follows `tickets`) and a package
 * that only names the path in an ignore stanza (core/scaffold-hygiene.mjs) are
 * NOT writers.
 *
 * NOTE (see CONVENTIONS.md): this is a heuristic lexical tripwire for the common
 * in-repo spellings, NOT a proof of absence. A fully-indirected writer (path
 * assembled in a helper in another file, exotic serialization) can still slip
 * past a text scan; the round-trip PATTERN itself is the requirement, enforced by
 * review, with this gate catching the idiomatic cases.
 */
const WRITE_PRIMITIVE_RE = /(?:writeJsonAtomic|stageJsonAtomic|writeTicketsAtomic|writeFileSync|renameSync|writeFile|durableWrite|durableRename)\s*\(/;

export function isTicketsWriterSource(src) {
  const callsDedicatedWriter = /\b(?:writeTicketsAtomic|archiveTicket|archiveCompletedTickets|migrateLegacyToDirectory|writeTicketShard)\s*\(/.test(src);
  if (callsDedicatedWriter) return true;

  const callsTicketServiceWrite =
    /\bnew\s+TicketService\s*\(/.test(src) &&
    /\.(?:planCreate|planUpdate|planComplete|planArchive|planMigrate|apply)\s*\(/.test(src);
  if (callsTicketServiceWrite) return true;

  // Sharded directory writes (`.adlc/tickets/<id>.json`), excluding `.gitignore`
  // negations (`!.adlc/tickets/`), trust-root globs (`.adlc/tickets/**`), and
  // read-only `.store.json` checks (e.g. hook-engine session-tracker).
  const bareShard = /['"`]\.adlc\/tickets\/(?!\*\*)/.test(src);
  const segShard = /['"`]\.adlc['"`]\s*,\s*['"`]tickets['"`]\s*,\s*(?=(?!['"`]\.store\.json['"`])\S)/.test(src);
  if ((bareShard || segShard) && WRITE_PRIMITIVE_RE.test(src)) return true;

  const bareTicketsPath = /['"`]\.adlc\/tickets\.json/.test(src);
  const segmentedTicketsPath = /['"`]\.adlc['"`]\s*,\s*['"`]tickets\.json['"`]/.test(src);
  const referencesTicketsPath = bareTicketsPath || segmentedTicketsPath;
  const writesEnvelope = /\btickets\s*[:,}]/.test(src) && WRITE_PRIMITIVE_RE.test(src);
  return referencesTicketsPath && writesEnvelope;
}

/** Names of packages under `packagesDir` that write `.adlc/tickets.json` or `.adlc/tickets/` shards. */
export function findTicketsWriterPackages(packagesDir) {
  const writers = [];
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // Layer 0 `@adlc/tickets` IS the canonical store engine itself (mirroring
    // ticket-store-boundary.test.mjs) and is round-trip tested from packages/rails-guard/test/.
    if (entry.name === 'tickets') continue;
    const pkgDir = join(packagesDir, entry.name);
    const isWriter = sourceFiles(pkgDir).some((f) => isTicketsWriterSource(readFileSync(f, 'utf8')));
    if (isWriter) writers.push(entry.name);
  }
  return writers.sort();
}

// Strip `//` line comments and `/* */` block comments so a COMMENTED mention of
// rails-guard-ci (e.g. `// rails-guard-ci`) can't be counted as real coverage.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const SUITE_DIRS = ['test', 'cli-test', 'adapter-test'];

/** List every `*.mjs` test file under `pkgDir/{test,cli-test,adapter-test}` recursively. */
export function listPackageRoundTripTests(pkgDir) {
  const matches = [];
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(abs, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.mjs')) {
        const src = stripComments(readFileSync(full, 'utf8'));
        if (/rails-guard-ci/.test(src) && /(?:execFileSync|spawnSync)\s*\(/.test(src)) {
          matches.push(full);
        }
      }
    }
  };
  for (const suite of SUITE_DIRS) {
    const dir = join(pkgDir, suite);
    if (existsSync(dir) && statSync(dir).isDirectory()) walk(dir);
  }
  return matches.sort();
}

export function packageHasRailsGuardRoundTrip(pkgDir) {
  return listPackageRoundTripTests(pkgDir).length > 0;
}

/** Writer packages that lack a rails-guard-ci round-trip test (the drift). */
export function findUncoveredWriters(packagesDir) {
  return findTicketsWriterPackages(packagesDir).filter(
    (name) => !packageHasRailsGuardRoundTrip(join(packagesDir, name)),
  );
}

// ── fixtures: a scratch packages/ tree we can plant writers into ──────────────

function mkPackage(packagesDir, name, { libSrc, testSrc } = {}) {
  const pkgDir = join(packagesDir, name);
  mkdirSync(join(pkgDir, 'lib'), { recursive: true });
  if (libSrc !== undefined) writeFileSync(join(pkgDir, 'lib', 'run.mjs'), libSrc);
  if (testSrc !== undefined) {
    mkdirSync(join(pkgDir, 'test'), { recursive: true });
    writeFileSync(join(pkgDir, 'test', 'roundtrip.test.mjs'), testSrc);
  }
  return pkgDir;
}

// A genuine tickets.json writer body (mirrors ticket-prune/ticket-sync shape).
const WRITER_LIB = `
import { writeFileSync, renameSync } from 'node:fs';
const TICKETS = '.adlc/tickets.json';
export function writeIt(dir, tickets) {
  const tmp = TICKETS + '.tmp';
  writeFileSync(tmp, JSON.stringify({ tickets }, null, 2) + '\\n');
  renameSync(tmp, TICKETS);
}
`;

// A false-positive body: names the tickets.json path ONLY as a gitignore
// negation stanza (exactly core/scaffold-hygiene.mjs's shape) and writes .gitignore.
const NON_WRITER_LIB = `
import { writeFileSync } from 'node:fs';
const GITIGNORE_STANZA = ['.adlc/*', '!.adlc/tickets.json', '!.adlc/specs/'];
export function ensureGitignore(path) {
  writeFileSync(path, GITIGNORE_STANZA.join('\\n') + '\\n');
}
`;

// A SNEAKY writer that evades a bare-path scan: it assembles the tickets.json
// path from SEGMENTS via join(dir, '.adlc', 'tickets.json') — the exact idiom the
// round-trip helpers use — and writes the envelope with writeFileSync. If the
// detector only matched the bare '.adlc/tickets.json' string this would read GREEN.
const SNEAKY_SEGMENTED_WRITER_LIB = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function writeIt(dir, tickets) {
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets }, null, 2) + '\\n');
}
`;

// A writer that STAGES its content and commits the rename later, so the file
// contains no writeFileSync/renameSync call of its own. Splitting an atomic write
// in two is a legitimate thing to do — ticket-prune does it to fit the audit append
// between the halves — and it must not take the package out of this gate's sight.
const STAGED_WRITER_LIB = `
import { join } from 'node:path';
import { stageJsonAtomic } from './store.mjs';
export function writeIt(dir, tickets) {
  const staged = stageJsonAtomic(join(dir, '.adlc', 'tickets.json'), { tickets });
  staged.commit();
}
`;

// A writer using the promise form (fs.promises.writeFile) + segmented path.
const PROMISE_WRITER_LIB = `
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function writeIt(dir, tickets) {
  await writeFile(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets }) + '\\n');
}
`;

const ROUND_TRIP_TEST = `import { execFileSync } from 'node:child_process';
// drives scripts/rails-guard-ci.mjs on real writer output
execFileSync('node', ['scripts/rails-guard-ci.mjs', 'main']);
`;

// A HOLLOW "test": it mentions rails-guard-ci in a comment but never spawns it.
// A string-only "covered" check would be fooled; a real-invocation check is not.
const COMMENT_ONLY_TEST = `// this file name-drops rails-guard-ci but does NOT run it
export const notReallyATest = 1;
`;

// A FALSE-POSITIVE probe for the segmented broadening: writes an UNRELATED
// build/tickets.json envelope AND has a QUOTED '.adlc' elsewhere (non-adjacent).
// A file-wide co-occurrence check (quoted 'tickets.json' + quoted '.adlc' anywhere)
// would WRONGLY flag it; the adjacency requirement must not.
const UNRELATED_BUILD_WRITER_LIB = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const IGNORED_DIRS = ['.adlc', 'node_modules'];
export function writeBuildManifest(tickets) {
  writeFileSync(join('build', 'tickets.json'), JSON.stringify({ tickets }));
}
`;

// A HOLLOW "covered" probe that's sneakier than COMMENT_ONLY: rails-guard-ci is
// mentioned ONLY in a comment, but the file ALSO has an UNRELATED subprocess spawn.
// A naive "rails-guard-ci AND spawn co-occur" check counts it as covered; stripping
// comments first must not (the rails-guard-ci mention vanishes with the comment).
const COMMENT_PLUS_UNRELATED_SPAWN_TEST = `import { execFileSync } from 'node:child_process';
// this comment name-drops rails-guard-ci but the spawn below is unrelated
execFileSync('git', ['status']);
export const notReallyATest = 1;
`;

function withScratchPackages(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'rt-coverage-'));
  try {
    mkdirSync(join(dir, 'packages'));
    return fn(join(dir, 'packages'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── the pure-detector unit contract (documents the both-ways behavior) ────────

test('isTicketsWriterSource: flags a genuine { tickets } envelope writer', () => {
  assert.equal(isTicketsWriterSource(WRITER_LIB), true);
});

test('isTicketsWriterSource: does NOT flag a package that only names the path in a gitignore stanza (no false positive)', () => {
  assert.equal(isTicketsWriterSource(NON_WRITER_LIB), false);
});

test('isTicketsWriterSource: does NOT flag a tickets.json READER (reads, never writes an envelope)', () => {
  const reader = `import { readFileSync } from 'node:fs';
    const d = JSON.parse(readFileSync('.adlc/tickets.json', 'utf8'));
    export const ids = d.tickets.map((t) => t.id);`;
  assert.equal(isTicketsWriterSource(reader), false);
});

test('FIX 1 (evasion closed): flags a SEGMENTED-path writer — join(dir, ".adlc", "tickets.json") + writeFileSync', () => {
  // The #104-class hole the prosecutor found: a real writer using the exact
  // join-idiom the round-trip helpers use read GREEN under the old bare-string scan.
  assert.equal(isTicketsWriterSource(SNEAKY_SEGMENTED_WRITER_LIB), true);
});

test('FIX 1 (evasion closed): flags a PROMISE-form writer — fs.promises.writeFile + segmented path', () => {
  assert.equal(isTicketsWriterSource(PROMISE_WRITER_LIB), true);
});

test('flags a STAGED writer — stageJsonAtomic + segmented path, with no direct fs call', () => {
  assert.equal(isTicketsWriterSource(STAGED_WRITER_LIB), true);
});

test('FIX 1: a segmented "tickets.json" with NO .adlc segment is NOT a writer (avoids matching unrelated tickets.json files)', () => {
  const unrelated = `import { writeFileSync } from 'node:fs';
    // writes a DIFFERENT tickets.json (not under .adlc)
    writeFileSync('build/tickets.json', JSON.stringify({ tickets: [] }));`;
  assert.equal(isTicketsWriterSource(unrelated), false);
});

test('FIX 1 (no over-flag): a build/tickets.json writer that also has a QUOTED ".adlc" elsewhere (non-adjacent) is NOT a writer — proximity, not co-occurrence', () => {
  // Under the old file-wide co-occurrence check this read as a writer (quoted
  // 'tickets.json' + quoted '.adlc' both present); adjacency must reject it so the
  // drift-gate doesn't cry wolf on an unrelated build artifact.
  assert.equal(isTicketsWriterSource(UNRELATED_BUILD_WRITER_LIB), false);
});

// ── direction 1: the check CATCHES a planted uncovered writer ─────────────────

test('findUncoveredWriters FLAGS a planted writer package that has no rails-guard round-trip test', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'rogue-writer', { libSrc: WRITER_LIB }); // writer, NO test
    const uncovered = findUncoveredWriters(packagesDir);
    assert.deepEqual(uncovered, ['rogue-writer'], 'a new tickets.json writer without a round-trip test must be flagged');
  });
});

test('FIX 1 end-to-end: findUncoveredWriters FLAGS a planted SEGMENTED-path writer with no round-trip test', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'sneaky-writer', { libSrc: SNEAKY_SEGMENTED_WRITER_LIB }); // writer, NO test
    assert.deepEqual(findTicketsWriterPackages(packagesDir), ['sneaky-writer'], 'segmented-path writer must be detected');
    assert.deepEqual(findUncoveredWriters(packagesDir), ['sneaky-writer']);
  });
});

test('FIX 2 (hollow coverage closed): a writer whose only test MENTIONS rails-guard-ci in a comment (never spawns it) is still UNCOVERED', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'fake-covered', { libSrc: WRITER_LIB, testSrc: COMMENT_ONLY_TEST });
    assert.deepEqual(
      findUncoveredWriters(packagesDir),
      ['fake-covered'],
      'a comment-only mention of rails-guard-ci must NOT count as coverage',
    );
  });
});

test('FIX 2 (residual closed): rails-guard-ci in a COMMENT plus an UNRELATED spawn is still UNCOVERED — comments are stripped before the check', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'sneaky-covered', { libSrc: WRITER_LIB, testSrc: COMMENT_PLUS_UNRELATED_SPAWN_TEST });
    assert.deepEqual(
      findUncoveredWriters(packagesDir),
      ['sneaky-covered'],
      'a commented rails-guard-ci mention next to an unrelated spawn must NOT count as coverage',
    );
  });
});

// ── direction 2: the check PASSES once the writer gains a round-trip test ──────

test('findUncoveredWriters does NOT flag a writer once it owns a rails-guard-ci round-trip test', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'good-writer', { libSrc: WRITER_LIB, testSrc: ROUND_TRIP_TEST });
    assert.deepEqual(findUncoveredWriters(packagesDir), []);
  });
});

// ── robustness: a false-positive package is neither a writer nor flagged ───────

test('findUncoveredWriters ignores a false-positive (path-naming-only) package even with no round-trip test', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'not-a-writer', { libSrc: NON_WRITER_LIB }); // names path, never writes envelope
    assert.deepEqual(findTicketsWriterPackages(packagesDir), [], 'must not be treated as a writer');
    assert.deepEqual(findUncoveredWriters(packagesDir), [], 'and therefore must not be flagged');
  });
});

test('a writer AND a false-positive together: only the real writer is flagged when uncovered', () => {
  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'rogue-writer', { libSrc: WRITER_LIB });
    mkPackage(packagesDir, 'not-a-writer', { libSrc: NON_WRITER_LIB });
    assert.deepEqual(findUncoveredWriters(packagesDir), ['rogue-writer']);
  });
});

// ── the real tree: the known tickets.json writer exists AND is covered ────────

test('the REAL packages/ tree has the expected tickets.json writer (fleet: ticket-prune + ticket-sync)', () => {
  const writers = findTicketsWriterPackages(REAL_PACKAGES);
  assert.ok(writers.includes('fleet'), `fleet (ticket-prune + ticket-sync) must be detected as a writer; got ${writers.join(', ')}`);
});

test('the REAL packages/ tree has NO uncovered tickets.json writer (every writer owns a rails-guard round-trip test)', () => {
  const uncovered = findUncoveredWriters(REAL_PACKAGES);
  assert.deepEqual(
    uncovered,
    [],
    `these packages write .adlc/tickets.json but have no test invoking scripts/rails-guard-ci.mjs: ${uncovered.join(', ')}`,
  );
});

// ── Wave 2 sharded writers & nested round-trip test discovery ────────────────

test('sharded writer detection catches direct shard writes and TicketService/archiveTicket APIs without false positives', () => {
  const directShard = `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    export function save(dir, id, data) {
      writeFileSync(join(dir, '.adlc', 'tickets', id + '.json'), JSON.stringify(data));
    }
  `;
  const serviceShard = `
    import { TicketService } from '@adlc/tickets';
    export function finish(root, id) {
      const svc = new TicketService({ root });
      return svc.apply(svc.planComplete(id));
    }
  `;
  const archiveShard = `
    import { archiveTicket } from '@adlc/tickets';
    export const run = (root, id) => archiveTicket(root, id);
  `;
  const benignGitignore = `
    import { writeFileSync } from 'node:fs';
    writeFileSync('.gitignore', ['!.adlc/tickets/', '.adlc/tickets/**'].join('\\n'));
  `;
  const benignStoreProbe = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    export function track(root) {
      if (existsSync(join(root, '.adlc', 'tickets', '.store.json'))) {
        writeFileSync(join(root, '.adlc', 'sessions.json'), '{}');
      }
    }
  `;

  assert.equal(isTicketsWriterSource(directShard), true);
  assert.equal(isTicketsWriterSource(serviceShard), true);
  assert.equal(isTicketsWriterSource(archiveShard), true);
  assert.equal(isTicketsWriterSource(benignGitignore), false);
  assert.equal(isTicketsWriterSource(benignStoreProbe), false);

  withScratchPackages((packagesDir) => {
    mkPackage(packagesDir, 'shard-direct', { libSrc: directShard });
    mkPackage(packagesDir, 'shard-service', { libSrc: serviceShard });
    mkPackage(packagesDir, 'store-probe', { libSrc: benignStoreProbe });
    assert.deepEqual(findUncoveredWriters(packagesDir), ['shard-direct', 'shard-service']);
  });
});

test('recursive discovery finds nested Wave 2 round-trip tests in test/<subtool>/ and cli-test/, while rejecting comment-only nested tests', () => {
  withScratchPackages((packagesDir) => {
    const nestedPkg = mkPackage(packagesDir, 'nested-covered', { libSrc: WRITER_LIB });
    mkdirSync(join(nestedPkg, 'test', 'ticket-prune'), { recursive: true });
    writeFileSync(join(nestedPkg, 'test', 'ticket-prune', 'roundtrip.test.mjs'), ROUND_TRIP_TEST);

    const cliNestedPkg = mkPackage(packagesDir, 'cli-nested-covered', { libSrc: WRITER_LIB });
    mkdirSync(join(cliNestedPkg, 'cli-test', 'sub'), { recursive: true });
    writeFileSync(join(cliNestedPkg, 'cli-test', 'sub', 'roundtrip.test.mjs'), ROUND_TRIP_TEST);

    const hollowNested = mkPackage(packagesDir, 'nested-hollow', { libSrc: WRITER_LIB });
    mkdirSync(join(hollowNested, 'test', 'sub'), { recursive: true });
    writeFileSync(join(hollowNested, 'test', 'sub', 'roundtrip.test.mjs'), COMMENT_PLUS_UNRELATED_SPAWN_TEST);

    assert.deepEqual(findUncoveredWriters(packagesDir), ['nested-hollow']);
  });

  const fleetTests = listPackageRoundTripTests(join(REAL_PACKAGES, 'fleet'))
    .map((p) => p.replaceAll('\\', '/'));
  assert.ok(
    fleetTests.some((p) => p.endsWith('/packages/fleet/test/ticket-prune/roundtrip.test.mjs')),
    `expected nested ticket-prune roundtrip test, got ${JSON.stringify(fleetTests)}`
  );
  assert.ok(
    fleetTests.some((p) => p.endsWith('/packages/fleet/test/ticket-sync/roundtrip.test.mjs')),
    `expected nested ticket-sync roundtrip test, got ${JSON.stringify(fleetTests)}`
  );
});

