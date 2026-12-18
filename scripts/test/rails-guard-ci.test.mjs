// rails-guard-ci.test.mjs — the CI rail-freeze backstop is the unbypassable
// commit-time gate, so it gets a committed regression test. Builds throwaway git
// repos and drives the real script. Offline, leaves no trace.
//
// The load-bearing property: the rail set is read from the TRUSTED BASE ref, so a
// PR that removes rails (or edits the ticket trust root) while touching a frozen
// path is still rejected.

import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, unlinkSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { TRUST_ROOTS } from '@adlc/core';
import { tmp } from '@adlc/core/test-kit';
import { ACTIVE_MANIFEST, ARCHIVE_MANIFEST, prettyCanonicalJson, sha256, storeHash, ticketFilename } from '@adlc/tickets';
import { REPO_TRUST_ROOTS, buildGateArgs, isDirectEntry } from '../rails-guard-ci.mjs';

// Per-test compatibility layer ensuring t.after lifecycle cleanup executes
// across all supported Node >=18 runtimes (Node 18.0–18.12 lacked native TestContext.after).
// Guarantees both direct hooks and tmp(t) lifecycle cleanup run per-test without leaks.
function test(...args) {
  const fn = args.pop();
  if (typeof fn !== 'function') {
    return nodeTest(...args, fn);
  }
  const wrapped = async (t) => {
    const cleanups = [];
    if (t && typeof t.after !== 'function') {
      t.after = (cb) => cleanups.push(cb);
    }
    let err;
    let res;
    try {
      res = await fn(t);
    } catch (e) {
      err = e;
    }
    for (const cb of cleanups) {
      try { cb(); } catch {}
    }
    if (err) throw err;
    return res;
  };
  return nodeTest(...args, wrapped);
}
Object.assign(test, nodeTest);

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'rails-guard-ci.mjs');

function git(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

/**
 * Build a repo whose base (main) has `baseTickets` and a file at each
 * `seedFiles` path, then apply `mutate(dir)` on a feature branch. Returns the
 * script's exit code when run with base=main.
 */
function runScenario({ t, baseTickets, seedFiles, mutate, seedFileContents = {}, env = {} }) {
  assert.ok(t, 'runScenario requires test context t');
  const dir = tmp(t, 'rgci-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  try {
    const parsedBaseTickets = JSON.parse(baseTickets);
    for (const ticket of parsedBaseTickets.tickets ?? []) ticket.title ??= `${ticket.id} fixture`;
    writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify(parsedBaseTickets));
  } catch {
    writeFileSync(join(dir, '.adlc', 'tickets.json'), baseTickets);
  }
  for (const f of seedFiles) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), seedFileContents[f] ?? 'orig\n');
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  mutate(dir);
  try {
    const headPath = join(dir, '.adlc', 'tickets.json');
    const parsedHeadTickets = JSON.parse(readFileSync(headPath, 'utf8'));
    for (const ticket of parsedHeadTickets.tickets ?? []) ticket.title ??= `${ticket.id} fixture`;
    writeFileSync(headPath, JSON.stringify(parsedHeadTickets));
  } catch {
    // Malformed/missing ticket-store attack fixtures must remain malformed.
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'change']);
  try {
    execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe', env: { ...process.env, RAILS_BASE: '', BASE_REF: '', ...env } });
    return 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

const RAILED = JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] });
const VALID_CONFIG = JSON.stringify({
  acknowledgedNewRailBypass: true,
  trustedCodeownersAttested: true,
  securityMode: 'unsigned-fallback',
  signers: { alice: { role: 'builder' } },
  revokedKeys: ['old-key'],
  securitySensitivePatterns: ['src/security/**'],
  maxBundleAgeDays: 14,
});
const SIGNED_CONFIG = JSON.stringify({
  acknowledgedNewRailBypass: true,
  trustedCodeownersAttested: true,
  securityMode: 'signed',
  signedEvidenceRequired: true,
  runnerBinarySha256: '0'.repeat(64),
  signers: { alice: { roles: ['builder'] } },
});

function runMigrationScenario({ t, mutateTicket = (ticket) => ticket, extraChange = false, evidence = 'valid', legacyArchive = false, injectArchive = false, manifestSymlink = false } = {}) {
  assert.ok(t, 'runMigrationScenario requires test context t');
  const dir = tmp(t, 'rgci-migrate-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  const ticket = { id: 'T1', title: 'Migration fixture', rails: ['src/critical/**'] };
  writeFileSync(join(dir, '.adlc/tickets.json'), JSON.stringify({ tickets: [ticket] }));
  const archived = { id: 'OLD', title: 'Archived migration fixture', completed: true };
  if (legacyArchive) writeFileSync(join(dir, '.adlc/tickets.archive.json'), JSON.stringify({ tickets: [archived] }));
  writeFileSync(join(dir, '.gitignore'), '.adlc/*\n!.adlc/tickets.json\n');
  git(dir, ['add', '-A']);
  if (legacyArchive) git(dir, ['add', '-f', '.adlc/tickets.archive.json']);
  git(dir, ['commit', '-qm', 'base']); git(dir, ['checkout', '-q', '-b', 'feat']);
  rmSync(join(dir, '.adlc/tickets.json'));
  mkdirSync(join(dir, '.adlc/tickets'), { recursive: true });
  mkdirSync(join(dir, '.adlc/ticket-archive'), { recursive: true });
  const next = mutateTicket(structuredClone(ticket));
  writeFileSync(join(dir, '.adlc/tickets/.store.json'), prettyCanonicalJson(ACTIVE_MANIFEST));
  writeFileSync(join(dir, '.adlc/tickets', ticketFilename(next.id)), prettyCanonicalJson(next));
  writeFileSync(join(dir, '.adlc/ticket-archive/.store.json'), prettyCanonicalJson(ARCHIVE_MANIFEST));
  if (legacyArchive) {
    rmSync(join(dir, '.adlc/tickets.archive.json'));
    writeFileSync(join(dir, '.adlc/ticket-archive', ticketFilename(archived.id)), prettyCanonicalJson(archived));
  }
  const injected = { id: 'INJECTED', title: 'Not present in the trusted base', completed: true };
  if (injectArchive) writeFileSync(join(dir, '.adlc/ticket-archive', ticketFilename(injected.id)), prettyCanonicalJson(injected));
  if (evidence !== 'missing') {
    const hash = ['valid', 'recovered'].includes(evidence) ? storeHash([next]) : '0'.repeat(64);
    const apply = {
      seq: 1,
      gate: 'ticket-migrate',
      ts: '2026-07-13T00:00:00.000Z',
      data: { operation: 'migrate', action: 'apply', transactionId: 'fixture-transaction', revision: null, ticketHash: null, storeHash: hash, archiveHash: storeHash(legacyArchive ? [archived] : injectArchive ? [injected] : []), bindingScope: 'store' },
      files: {},
      prev: null,
    };
    const entries = [apply];
    if (evidence === 'recovered') entries.push({
      seq: 2,
      gate: 'ticket-migrate',
      ts: '2026-07-13T00:01:00.000Z',
      data: { ...apply.data, action: 'recover-complete' },
      files: {},
      prev: sha256(JSON.stringify(apply)),
    });
    writeFileSync(join(dir, '.adlc/manifest.jsonl'), `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  }
  writeFileSync(join(dir, '.gitignore'), '.adlc/*\n!.adlc/tickets.json\n!.adlc/tickets/\n!.adlc/tickets/**\n!.adlc/ticket-archive/\n!.adlc/ticket-archive/**\n');
  if (manifestSymlink) {
    // #314 round 3: point the working-tree manifest at an allow-listed path (.gitignore)
    // — the migration branch reads it via readFileSync and would follow the link to forged
    // evidence. The lstat regular-file check must deny it.
    rmSync(join(dir, '.adlc/manifest.jsonl'), { force: true });
    symlinkSync('../.gitignore', join(dir, '.adlc/manifest.jsonl'));
  }
  if (extraChange) { mkdirSync(join(dir, 'src'), { recursive: true }); writeFileSync(join(dir, 'src/extra.mjs'), 'export {};\n'); }
  git(dir, ['add', '-A']);
  // The migration commits its evidence manifest (the diff-shape allow-list expects
  // `.adlc/manifest.jsonl` in the diff); force past the fixture's `.adlc/*` gitignore so it
  // is tracked, matching the real ceremony and the committed-content reader.
  try { git(dir, ['add', '-f', '.adlc/manifest.jsonl']); } catch { /* evidence:'missing' — nothing to add */ }
  git(dir, ['commit', '-qm', 'migrate']);
  try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
  catch (error) { return error.status ?? 1; }
}

test('legacy-to-directory migration with identical logical content is accepted', (t) => {
  assert.equal(runMigrationScenario({ t }), 0);
  assert.equal(runMigrationScenario({ t, evidence: 'recovered' }), 0);
});

test('legacy-to-directory migration that changes ticket content is denied', (t) => {
  assert.equal(runMigrationScenario({ t, mutateTicket: (ticket) => ({ ...ticket, title: 'Changed' }) }), 2);
});

test('legacy-to-directory migration mixed with unrelated changes is denied', (t) => {
  assert.equal(runMigrationScenario({ t, extraChange: true }), 2);
});

test('legacy-to-directory migration requires hash-bound evidence', (t) => {
  assert.equal(runMigrationScenario({ t, evidence: 'missing' }), 2);
  assert.equal(runMigrationScenario({ t, evidence: 'invalid' }), 2);
});

test('#314: a migration whose manifest is a SYMLINK is denied (working-tree type-confusion)', (t) => {
  // The migration branch is the one path that reads the working-tree manifest. A symlink to
  // an allow-listed target (../.gitignore) passes the diff-shape allow-list, so the lstat
  // regular-file guard is what stops readFileSync from following the link to forged evidence.
  assert.equal(runMigrationScenario({ t, manifestSymlink: true }), 2);
});

test('legacy archive migration is accepted only with identical archived content', (t) => {
  assert.equal(runMigrationScenario({ t, legacyArchive: true }), 0);
  assert.equal(runMigrationScenario({ t, injectArchive: true }), 2);
});

test('ATTACK: PR empties rails AND edits a formerly-frozen file → exit 2 (base rails enforced)', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => {
      writeFileSync(join(d, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }));
      writeFileSync(join(d, 'src/critical/auth.mjs'), 'WEAKENED\n');
    },
  });
  assert.equal(code, 2);
});

test('mutable state: PR adds a new ticket while preserving existing tickets → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) =>
      writeFileSync(join(d, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }, { id: 'T2' }] })),
  });
  assert.equal(code, 0);
});

test('mutable state: PR removes a base rail from tickets → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] })),
  });
  assert.equal(code, 2);
});

test('mutable state: PR changes an existing ticket contract while preserving rails → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', triageClass: 'Substantial', triageCommit: 'abc123', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'tickets.json'),
        JSON.stringify({ tickets: [{ id: 'T1', triageClass: 'Trivial', triageCommit: 'abc123', rails: ['src/critical/**'] }] })
      ),
  });
  assert.equal(code, 2);
});

test('trust root: PR edits .adlc/config.json while base rails exist → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'config.json'), '{"securityMode":"unsigned-fallback"}\n'),
  });
  assert.equal(code, 2);
});

test('trust root: PR edits .adlc/admin.pub (admin recovery key) while base rails exist → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/admin.pub'],
    seedFileContents: { '.adlc/admin.pub': 'ssh-ed25519 AAAAbase-fingerprint\n' },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'admin.pub'), 'ssh-ed25519 AAAAforged-fingerprint\n'),
  });
  assert.equal(code, 2);
});

test('trust root: PR edits .adlc/admin.pub even when no ticket rails exist → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', '.adlc/admin.pub', 'src/app.mjs'],
    seedFileContents: {
      '.adlc/config.json': `${VALID_CONFIG}\n`,
      '.adlc/admin.pub': 'ssh-ed25519 AAAAbase-fingerprint\n',
    },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'admin.pub'), 'ssh-ed25519 AAAAforged-fingerprint\n'),
  });
  assert.equal(code, 2);
});

test('mutable state: PR creates manifest evidence when base has no manifest → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), '{"evidence":"changed"}\n'),
  });
  assert.equal(code, 2);
});

test('mutable state: PR appends manifest evidence → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/manifest.jsonl'],
    seedFileContents: { '.adlc/manifest.jsonl': '{"seq":1}\n' },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), '{"seq":1}\n{"seq":2}\n'),
  });
  assert.equal(code, 0);
});

test('mutable state: PR rewrites existing manifest evidence → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/manifest.jsonl'],
    seedFileContents: { '.adlc/manifest.jsonl': '{"seq":1}\n' },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), '{"seq":0}\n{"seq":2}\n'),
  });
  assert.equal(code, 2);
});

test('#314: an untracked, gitignored .adlc/manifest.jsonl does NOT trigger a false deny (local == CI)', (t) => {
  // The manifest-evidence check must read the DIFF, not the filesystem. A gitignored,
  // untracked manifest — which every dev who has run the toolkit has locally — is not
  // introduced by the commit, so the local verdict must equal CI's clean-checkout
  // verdict for the same tree. Regression: this used to deny locally (existsSync) while
  // passing in CI, training people toward the session-lifetime ADLC_RAILS_BYPASS.
  const dir = tmp(t, 'rgci-314-');
  const run = () => {
    try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
    catch (e) { return e.status ?? 1; }
  };
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 'T1 fixture', rails: ['src/critical/**'] }] }));
  // The manifest is gitignored exactly as in the real repo, so `git add -A` can never
  // stage it — it stays untracked no matter what the toolkit writes.
  writeFileSync(join(dir, '.gitignore'), '.adlc/*\n!.adlc/tickets.json\n');
  mkdirSync(join(dir, 'src', 'critical'), { recursive: true });
  writeFileSync(join(dir, 'src', 'critical', 'auth.mjs'), 'orig\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  // A benign, non-rail change is the entire committed diff.
  writeFileSync(join(dir, 'README.md'), 'work\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'work']);

  // CI's view: clean checkout, no untracked manifest present.
  assert.equal(run(), 0, 'CI (no untracked manifest) must pass');

  // A developer's view of the SAME commit: the toolkit left a gitignored, untracked,
  // non-empty manifest. It is in zero commits and not in the diff, so the verdict must
  // be identical to CI's.
  writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"x"}\n');
  // sanity: the manifest really is gitignored and untracked
  assert.throws(() => execFileSync('git', ['ls-files', '--error-unmatch', '.adlc/manifest.jsonl'], { cwd: dir, stdio: 'pipe' }));
  assert.equal(run(), 0, 'local (untracked gitignored manifest present) must agree with CI');
});

test('#314: a manifest committed as a SYMLINK is denied (type-confusion fail-closed)', (t) => {
  // git show returns a symlink's TARGET STRING, not the target's content — so a manifest
  // symlinked to a whitespace target would slip past a content-only `.trim()` check while
  // downstream readers that follow the link consume forged evidence. The committed-object
  // MODE check denies any non-regular manifest, restoring the deny the old readFileSync
  // (which followed the link) produced.
  const dir = tmp(t, 'rgci-314sym-');
  const run = () => {
    try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
    catch (e) { return e.status ?? 1; }
  };
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']); git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 'T1 fixture', rails: ['src/critical/**'] }] }));
  mkdirSync(join(dir, 'src', 'critical'), { recursive: true });
  writeFileSync(join(dir, 'src', 'critical', 'auth.mjs'), 'orig\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  // The manifest is a symlink whose target is whitespace, so `git show` → "  " → .trim()
  // is empty (a content-only check would NOT deny). The mode is 120000, so we deny.
  symlinkSync('  ', join(dir, '.adlc', 'manifest.jsonl'));
  git(dir, ['add', '-f', '.adlc/manifest.jsonl']);
  git(dir, ['commit', '-qm', 'symlink manifest']);
  assert.equal(run(), 2, 'a symlink manifest must be denied, not read as empty');
});

test('#314: deleting a base-tracked manifest at HEAD denies as "absent at HEAD" (present flag)', (t) => {
  // Base has a tracked manifest; the PR removes it. The gate must report it is ABSENT at
  // HEAD (the committed-presence flag), distinct from the append-only-violation reason —
  // pins that committedManifestAtHead() reports present:false when the manifest is untracked
  // at HEAD.
  const dir = tmp(t, 'rgci-314del-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']); git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'T1', title: 'T1 fixture', rails: ['src/critical/**'] }] }));
  writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1}\n');
  mkdirSync(join(dir, 'src', 'critical'), { recursive: true });
  writeFileSync(join(dir, 'src', 'critical', 'auth.mjs'), 'orig\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  rmSync(join(dir, '.adlc', 'manifest.jsonl'));
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'delete manifest']);
  let stderr = '';
  let status = 0;
  try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { status = e.status ?? 1; stderr = (e.stderr ?? '').toString(); }
  assert.equal(status, 2);
  assert.match(stderr, /absent at HEAD/);
});

test('#314: replacing a base manifest with a SYMLINK at HEAD is denied (append-only type-confusion)', (t) => {
  // Base has a real tracked manifest. A PR turns it into a symlink pointing at a decoy that
  // starts with the base content — so a working-tree readFileSync + startsWith would PASS,
  // then downstream readers follow the link to forged evidence. The committed-object mode
  // check denies the non-regular manifest before any content is trusted.
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/manifest.jsonl'],
    seedFileContents: { '.adlc/manifest.jsonl': '{"seq":1}\n' },
    mutate: (d) => {
      writeFileSync(join(d, '.adlc', 'decoy'), '{"seq":1}\n{"forged":true}\n');
      rmSync(join(d, '.adlc', 'manifest.jsonl'));
      symlinkSync('decoy', join(d, '.adlc', 'manifest.jsonl'));
    },
  });
  assert.equal(code, 2);
});

test('#314: the FIRST-BOOTSTRAP path also agrees local == CI for an untracked gitignored manifest', (t) => {
  // When the base has no ticket store AND no config, the gate takes an early-exit path that
  // ALSO used existsSync/readFileSync — so the same local↔CI divergence lived there. A
  // tracked non-empty manifest add is still rejected; an untracked gitignored one is not.
  const dir = tmp(t, 'rgci-314boot-');
  const run = () => {
    try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
    catch (e) { return e.status ?? 1; }
  };
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']); git(dir, ['config', 'user.name', 'x']);
  // TRUE first bootstrap: no .adlc tree at base at all.
  writeFileSync(join(dir, '.gitignore'), '.adlc/*\n');
  writeFileSync(join(dir, 'README.md'), 'base\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(dir, 'README.md'), 'work\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'work']);

  assert.equal(run(), 0, 'first-bootstrap clean checkout must pass');
  // The toolkit left a gitignored, untracked, non-empty manifest locally.
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1}\n');
  assert.equal(run(), 0, 'first-bootstrap with an untracked manifest must agree with CI (was: fail exit 1)');
});

test('#314: a TRACKED non-empty manifest on the first-bootstrap path is still rejected → exit 1', (t) => {
  const dir = tmp(t, 'rgci-314boot2-');
  const run = () => {
    try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
    catch (e) { return e.status ?? 1; }
  };
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']); git(dir, ['config', 'user.name', 'x']);
  writeFileSync(join(dir, 'README.md'), 'base\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1}\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'prepopulated manifest']);
  assert.equal(run(), 1, 'a first-bootstrap PR that commits pre-populated evidence is rejected');
});

test('#314: an ancestor .adlc committed as a SYMLINK is denied (ancestor type-confusion)', (t) => {
  // git ls-tree does NOT descend a symlinked `.adlc`, so the leaf lookup would report the
  // manifest absent while filesystem consumers follow `.adlc` → `state/manifest.jsonl` and
  // read forged evidence. The `.adlc`-is-a-tree ancestor guard denies it.
  const dir = tmp(t, 'rgci-314anc-');
  const run = () => {
    try { execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' }); return 0; }
    catch (e) { return e.status ?? 1; }
  };
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']); git(dir, ['config', 'user.name', 'x']);
  writeFileSync(join(dir, 'README.md'), 'base\n'); // no .adlc at base → first bootstrap
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  mkdirSync(join(dir, 'state'), { recursive: true });
  writeFileSync(join(dir, 'state', 'manifest.jsonl'), '{"forged":"evidence"}\n');
  symlinkSync('state', join(dir, '.adlc')); // .adlc itself is a symlink
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', 'symlink .adlc']);
  assert.equal(run(), 2, 'a symlinked .adlc must be denied, not read as absent');
});

test('#314: append-only is byte-exact — a base-region rewrite that COLLIDES under utf8 is denied', (t) => {
  // Base manifest carries an invalid UTF-8 byte (0x80); HEAD flips it to 0x81. Both decode to
  // U+FFFD, so a decoded-string prefix check would see identical strings and pass. The
  // byte-for-byte comparison denies the base-region rewrite.
  const baseBytes = Buffer.concat([Buffer.from('{"seq":1,"pad":"'), Buffer.from([0x80]), Buffer.from('"}\n')]);
  const headBytes = Buffer.concat([Buffer.from('{"seq":1,"pad":"'), Buffer.from([0x81]), Buffer.from('"}\n')]);
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/manifest.jsonl'],
    seedFileContents: { '.adlc/manifest.jsonl': baseBytes },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), headBytes),
  });
  assert.equal(code, 2);
});

test('#314: a legitimate append-only manifest update larger than 1 MiB is accepted (maxBuffer)', (t) => {
  // Switching the HEAD read to `git cat-file` via spawnSync inherited Node's 1 MiB default
  // maxBuffer; the append-only ledger grows past that, so a valid large manifest must not
  // ENOBUFS-fail the gate. readFileSync had no such limit.
  const big = 'x'.repeat(1_100_000); // > 1 MiB
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.adlc/manifest.jsonl'],
    seedFileContents: { '.adlc/manifest.jsonl': `${big}\n` },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), `${big}\nappended\n`),
  });
  assert.equal(code, 0);
});

test('#314: a PR that adds a TRACKED but EMPTY manifest is allowed (empty bootstrap) → exit 0', (t) => {
  // The deny is for CREATING evidence, i.e. a NON-EMPTY manifest. An empty manifest is
  // the sanctioned bootstrap shape ("create it empty during bootstrap"), so a tracked,
  // empty add must pass. This also pins that the evidence is read from the specific
  // committed path (git show HEAD:.adlc/manifest.jsonl), not from `git show` writ large.
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'manifest.jsonl'), ''),
  });
  assert.equal(code, 0);
});

test('trust root: PR edits deployed rails guard workflow while base rails exist → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', '.github/workflows/adlc-rails-guard.yml'],
    mutate: (d) => writeFileSync(join(d, '.github/workflows/adlc-rails-guard.yml'), 'jobs: {}\n'),
  });
  assert.equal(code, 2);
});

// These three paths are not built into the shared package's own defaults — they are
// THIS repo's REPO_TRUST_ROOTS, declared in rails-guard-ci.mjs and passed to the
// shared gate via repeated `--trust-root` flags. Every test above exercises only the
// shared package's DEFAULT_IMMUTABLE_TRUST_ROOTS; none of them would catch a
// regression in this repo's own --trust-root wiring or in the entries themselves.
for (const path of [
  '.github/workflows/ci.yml',
  '.github/workflows/cross-model-gate.yml',
  'scripts/check-reviewer-directed-comments.mjs',
  'scripts/test/check-reviewer-directed-comments.test.mjs',
  // #489: the toolkit-floor enforcement inputs and the preflight caller that
  // invokes the check — behaviorally frozen, not merely listed.
  'scripts/toolkit-floor.json',
  'scripts/toolkit-floor-check.mjs',
  'scripts/test/toolkit-floor.test.mjs',
  'scripts/preflight.mjs',
  'scripts/test/preflight.test.mjs',
]) {
  test(`REPO_TRUST_ROOTS: PR edits ${path} while base rails exist → exit 2`, (t) => {
    const code = runScenario({
      t,
      baseTickets: RAILED,
      seedFiles: ['src/critical/auth.mjs', path],
      seedFileContents: { [path]: 'orig\n' },
      mutate: (d) => writeFileSync(join(d, path), 'changed\n'),
    });
    assert.equal(code, 2);
  });
}

test('REPO_TRUST_ROOTS: an unrelated file edit is NOT blocked as a trust-root change', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: [
      'src/other.mjs',
      '.github/workflows/ci.yml',
      'scripts/check-reviewer-directed-comments.mjs',
    ],
    mutate: (d) => writeFileSync(join(d, 'src/other.mjs'), 'changed\n'),
  });
  assert.equal(code, 0);
});

// #501: root package.json is an immutable trust root with a version-only exemption
test('trust root #501: PR modifies scripts.preflight in root package.json → exit 2', (t) => {
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'node scripts/run-tests.mjs',
    },
  }, null, 2) + '\n';
  const headPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'echo bypassed',
      test: 'node scripts/run-tests.mjs',
    },
  }, null, 2) + '\n';
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'package.json'],
    seedFileContents: { 'package.json': basePkg },
    mutate: (d) => writeFileSync(join(d, 'package.json'), headPkg),
  });
  assert.equal(code, 2);
});

test('trust root #501: PR modifies scripts.test in root package.json → exit 2', (t) => {
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'node scripts/run-tests.mjs',
    },
  }, null, 2) + '\n';
  const headPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'echo bypassed',
    },
  }, null, 2) + '\n';
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'package.json'],
    seedFileContents: { 'package.json': basePkg },
    mutate: (d) => writeFileSync(join(d, 'package.json'), headPkg),
  });
  assert.equal(code, 2);
});

test('trust root #501: PR removes scripts block in root package.json → exit 2', (t) => {
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
    },
  }, null, 2) + '\n';
  const headPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
  }, null, 2) + '\n';
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'package.json'],
    seedFileContents: { 'package.json': basePkg },
    mutate: (d) => writeFileSync(join(d, 'package.json'), headPkg),
  });
  assert.equal(code, 2);
});

test('trust root #501: PR performs canonical version-only release bump on root package.json → exit 0', (t) => {
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'node scripts/run-tests.mjs',
    },
    dependencies: {
      '@adlc/core': '^1.5.0',
    },
  }, null, 2) + '\n';
  const headPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.1',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'node scripts/run-tests.mjs',
    },
    dependencies: {
      '@adlc/core': '^1.5.1',
    },
  }, null, 2) + '\n';
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'package.json'],
    seedFileContents: { 'package.json': basePkg },
    mutate: (d) => writeFileSync(join(d, 'package.json'), headPkg),
  });
  assert.equal(code, 0);
});

test('trust root #501: PR changes non-@adlc dependency in root package.json without ceremony → exit 2', (t) => {
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    dependencies: {
      chalk: '^5.0.0',
    },
  }, null, 2) + '\n';
  const headPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.1',
    dependencies: {
      chalk: '^5.1.0',
    },
  }, null, 2) + '\n';
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'package.json'],
    seedFileContents: { 'package.json': basePkg },
    mutate: (d) => writeFileSync(join(d, 'package.json'), headPkg),
  });
  assert.equal(code, 2);
});

test('trust root #501: PR commits script tampering to HEAD but working tree is clean/restored → exit 2', (t) => {
  const dir = tmp(t, 'rgci-head-tamper-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  const parsedTickets = JSON.parse(RAILED);
  for (const t of parsedTickets.tickets ?? []) t.title ??= `${t.id} fixture`;
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify(parsedTickets));
  const basePkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'node scripts/preflight.mjs',
      test: 'node scripts/run-tests.mjs',
    },
  }, null, 2) + '\n';
  writeFileSync(join(dir, 'package.json'), basePkg);
  mkdirSync(join(dir, 'src', 'critical'), { recursive: true });
  writeFileSync(join(dir, 'src', 'critical', 'auth.mjs'), 'orig\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);

  git(dir, ['checkout', '-q', '-b', 'feat']);
  const tamperedPkg = JSON.stringify({
    name: '@adlc/root',
    version: '1.5.0',
    scripts: {
      preflight: 'echo bypassed',
      test: 'node scripts/run-tests.mjs',
    },
  }, null, 2) + '\n';
  writeFileSync(join(dir, 'package.json'), tamperedPkg);
  git(dir, ['add', 'package.json']);
  git(dir, ['commit', '-qm', 'tamper scripts']);

  // Restore working-tree package.json to basePkg without committing
  writeFileSync(join(dir, 'package.json'), basePkg);

  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe', env: { ...process.env, RAILS_BASE: '', BASE_REF: '' } });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 2);
});

test('trust root #501: PR adds .npmrc with script-shell bypass → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.npmrc'), 'script-shell=/usr/bin/true\n'),
  });
  assert.equal(code, 2);
});

for (const [path, renamedPath] of [
  ['.adlc/tickets.json', 'tickets-renamed.json'],
  ['.adlc/manifest.jsonl', 'manifest-renamed.jsonl'],
  ['.adlc/admin.pub', '.adlc/admin-renamed.pub'],
  ['CODEOWNERS', 'CODEOWNERS.renamed'],
  ['.github/workflows/adlc-rails-guard.yml', '.github/workflows/renamed.yml'],
  ['package.json', 'package-renamed.json'],
  ['.npmrc', '.npmrc.renamed'],
]) {
  test(`trust root: PR renames ${path} → exit 2`, (t) => {
    const seedFiles = ['src/critical/auth.mjs'];
    if (path !== '.adlc/tickets.json') seedFiles.push(path);
    const code = runScenario({
      t,
      baseTickets: RAILED,
      seedFiles,
      mutate: (d) => renameSync(join(d, path), join(d, renamedPath)),
    });
    assert.equal(code, 2);
  });

  test(`trust root: PR deletes ${path} → exit 2`, (t) => {
    const seedFiles = ['src/critical/auth.mjs'];
    if (path !== '.adlc/tickets.json') seedFiles.push(path);
    const code = runScenario({
      t,
      baseTickets: RAILED,
      seedFiles,
      mutate: (d) => unlinkSync(join(d, path)),
    });
    assert.equal(code, 2);
  });
}

test('trust root: PR edits .adlc/config.json even when no ticket rails exist → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), skipRailEnforcement: true })}\n`
      ),
  });
  assert.equal(code, 2);
});

test('standalone semantic gate blocks signed securityMode downgrade → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${SIGNED_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(SIGNED_CONFIG), securityMode: 'unsigned-fallback', signedEvidenceRequired: false })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks signed securityMode upgrade without ceremony → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), securityMode: 'signed', signedEvidenceRequired: true, runnerBinarySha256: '0'.repeat(64) })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks trusted CODEOWNERS attestation removal → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), trustedCodeownersAttested: false })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks unknown head securityMode → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), securityMode: 'permissive-override' })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks unknown base securityMode → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), securityMode: 'permissive-override' })}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), securityMode: 'unsigned-fallback' })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks existing signer deletion → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), signers: {} })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks revokedKeys removal → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), revokedKeys: [] })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks securitySensitivePatterns removal → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), securitySensitivePatterns: [] })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks maxBundleAgeDays increase → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), maxBundleAgeDays: 30 })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks post-bootstrap signer additions → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), signers: { ...JSON.parse(VALID_CONFIG).signers, bob: { role: 'critic' } } })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks undeclared fields on new signers → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), signers: { ...JSON.parse(VALID_CONFIG).signers, bob: { role: 'builder', canBypassRails: true } } })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks undeclared fields on existing signers → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${VALID_CONFIG}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), signers: { alice: { role: 'builder', adminOverride: true } } })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate blocks trusted signer field removal → exit 1', (t) => {
  const baseConfig = JSON.stringify({
    acknowledgedNewRailBypass: true,
    securityMode: 'unsigned-fallback',
    signers: { alice: { role: 'builder', publicKey: 'abc123' } },
  });
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${baseConfig}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ acknowledgedNewRailBypass: true, securityMode: 'unsigned-fallback', signers: { alice: { role: 'builder' } } })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('standalone semantic gate rejects null signers field → exit 1', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['.adlc/config.json', 'src/app.mjs'],
    seedFileContents: { '.adlc/config.json': `${JSON.stringify({ acknowledgedNewRailBypass: true, securityMode: 'unsigned-fallback' })}\n` },
    mutate: (d) =>
      writeFileSync(
        join(d, '.adlc', 'config.json'),
        `${JSON.stringify({ acknowledgedNewRailBypass: true, securityMode: 'unsigned-fallback', signers: null })}\n`
      ),
  });
  assert.equal(code, 1);
});

test('legit: a non-rail change with base rails → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: RAILED,
    seedFiles: ['src/critical/auth.mjs', 'src/app.mjs'],
    mutate: (d) => writeFileSync(join(d, 'src/app.mjs'), 'feature\n'),
  });
  assert.equal(code, 0);
});

test('no rails at base → exit 0 (nothing frozen)', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [] }),
    seedFiles: ['src/app.mjs'],
    mutate: (d) => writeFileSync(join(d, 'src/app.mjs'), 'feature\n'),
  });
  assert.equal(code, 0);
});

test('malformed base tickets → exit 1 (fail closed)', (t) => {
  const code = runScenario({
    t,
    baseTickets: '{ not json',
    seedFiles: ['src/app.mjs'],
    mutate: (d) => writeFileSync(join(d, 'src/app.mjs'), 'feature\n'),
  });
  assert.equal(code, 1);
});

test('no .adlc/tickets.json at base → exit 0 (genuinely nothing frozen)', (t) => {
  const dir = tmp(t, 'rgci-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  writeFileSync(join(dir, 'app.mjs'), 'x\n'); // base has NO .adlc/ at all
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(dir, 'app.mjs'), 'y\n');
  git(dir, ['commit', '-qam', 'change']);
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 0);
});

test('base config without tickets still protects config.json trust root → exit 2', (t) => {
  const dir = tmp(t, 'rgci-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'config.json'), `${VALID_CONFIG}\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(dir, '.adlc', 'config.json'), `${JSON.stringify({ ...JSON.parse(VALID_CONFIG), extraField: true })}\n`);
  git(dir, ['commit', '-qam', 'change']);
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 2);
});

test('standalone bootstrap rejects pre-populated manifest evidence → exit 1', (t) => {
  const dir = tmp(t, 'rgci-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  writeFileSync(join(dir, 'app.mjs'), 'x\n'); // base has NO .adlc/ at all
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'feat']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"prepopulated":true}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'change']);
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, 'main'], { cwd: dir, stdio: 'pipe' });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 1);
});

test('unresolvable base ref → exit 1 (fail closed, not fail open)', (t) => {
  const dir = tmp(t, 'rgci-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'x']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), RAILED);
  writeFileSync(join(dir, 'app.mjs'), 'x\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, 'origin/nonexistent-branch'], { cwd: dir, stdio: 'pipe' });
  } catch (e) {
    code = e.status ?? 1;
  }
  assert.equal(code, 1); // bad base must NOT be read as "no rails"
});

// ---- T36: rails completion lifecycle — a completed ticket's rails auto-expire ----
// TRUST ANCHOR: `completed: true` on the ticket in the BASE tickets.json. It is
// admin-ceremony-only because assertBaseTicketContractsPreserved DENIES a PR
// that adds/changes a field on an existing base ticket, and it is read from
// base (never HEAD). The manifest is NOT trusted (the gate can't verify it).

const editT1Rail = (d) => writeFileSync(join(d, 'src', 'critical', 'auth.mjs'), 'changed\n');

test('T36 AC1: completed:true on a base ticket → its rails auto-expire → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: editT1Rail,
  });
  assert.equal(code, 0, 'a done ticket no longer freezes its rails');
});

test('T36 AC1: completed must be a STRICT boolean true — "true"/1/truthy do NOT lift → exit 2', (t) => {
  for (const val of ['true', 1, 'yes', {}]) {
    const code = runScenario({
      t,
      baseTickets: JSON.stringify({ tickets: [{ id: 'T1', completed: val, rails: ['src/critical/**'] }] }),
      seedFiles: ['src/critical/auth.mjs'],
      mutate: editT1Rail,
    });
    assert.equal(code, 2, `completed:${JSON.stringify(val)} must not lift (fail closed)`);
  }
});

test('T36 AC2: an IN-FLIGHT ticket (no completed field) still freezes its rails → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: editT1Rail,
  });
  assert.equal(code, 2);
});

test('T36 AC3 forge resistance: a PR that ADDS completed:true to an existing base ticket is DENIED → exit 2', (t) => {
  // base has T1 WITHOUT completed; the PR tries to mark it complete to unfreeze it.
  // assertBaseTicketContractsPreserved denies any change to an existing base ticket.
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => {
      writeFileSync(join(d, 'src', 'critical', 'auth.mjs'), 'changed\n');
      writeFileSync(join(d, '.adlc', 'tickets.json'),
        JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'] }] }));
    },
  });
  assert.equal(code, 2, 'a non-admin cannot forge completion on an existing ticket');
});

test('T36 AC4 no self-unfreeze: even marking it complete AND removing its rail in the PR is DENIED → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => {
      writeFileSync(join(d, 'src', 'critical', 'auth.mjs'), 'changed\n');
      writeFileSync(join(d, '.adlc', 'tickets.json'),
        JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: [] }] }));
    },
  });
  assert.equal(code, 2, 'contract preservation blocks the self-serve completion+unfreeze');
});

test('T36 AC4: a NEW ticket a PR authors with completed:true cannot unfreeze ANOTHER ticket’s rails → exit 2', (t) => {
  // A PR may add new tickets. An attacker adds T99 completed:true — but that only
  // skips T99's own (empty) rails; T1 (in-flight) still freezes src/critical.
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => {
      writeFileSync(join(d, 'src', 'critical', 'auth.mjs'), 'changed\n');
      writeFileSync(join(d, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [
        { id: 'T1', rails: ['src/critical/**'] },
        { id: 'T99', completed: true, rails: ['src/critical/**'] }, // attacker's new "completed" ticket
      ] }));
    },
  });
  assert.equal(code, 2, 'a completed NEW ticket cannot lift a still-in-flight ticket’s rails');
});

test('T36 safety: a path frozen by BOTH a completed and an in-flight ticket STAYS frozen → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [
      { id: 'T1', completed: true, rails: ['src/critical/**'] },
      { id: 'T2', rails: ['src/critical/**', 'src/other/**'] }, // in-flight — still freezes the shared path
    ] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: editT1Rail,
  });
  assert.equal(code, 2, 'completing T1 must not unfreeze a path T2 still freezes');
});

test('T36 safety: completing T1 lifts ONLY T1-exclusive rails; T2 in-flight rails still enforce → exit 2 on T2 path', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [
      { id: 'T1', completed: true, rails: ['src/a/**'] },
      { id: 'T2', rails: ['src/b/**'] },
    ] }),
    seedFiles: ['src/a/x.mjs', 'src/b/y.mjs'],
    mutate: (d) => writeFileSync(join(d, 'src', 'b', 'y.mjs'), 'changed\n'),
  });
  assert.equal(code, 2);
});

test('T36 safety: after completing T1, editing its now-expired rail AND a non-rail file → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [
      { id: 'T1', completed: true, rails: ['src/a/**'] },
      { id: 'T2', rails: ['src/b/**'] },
    ] }),
    seedFiles: ['src/a/x.mjs', 'src/b/y.mjs'],
    mutate: (d) => { writeFileSync(join(d, 'src', 'a', 'x.mjs'), 'changed\n'); writeFileSync(join(d, 'unrelated.mjs'), 'z\n'); },
  });
  assert.equal(code, 0, 'T1 expired rail is editable; nothing else frozen was touched');
});

// ---- T36 guardrails (codex round-1 review) ----

test('T36 guardrail #1: a completed ticket is STILL contract-preserved — a PR editing it is DENIED → exit 2', (t) => {
  // Completing a ticket expires its RAILS only; its contract stays immutable, so
  // a PR cannot mutate/delete a completed base ticket.
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'], injected: 'x' }] })),
  });
  assert.equal(code, 2, 'a completed ticket contract is still frozen');
});

test('T36 guardrail #1: a PR that REMOVES a completed base ticket is DENIED → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [
      { id: 'T1', completed: true, rails: ['src/critical/**'] },
      { id: 'T2', rails: ['src/other/**'] },
    ] }),
    seedFiles: ['src/critical/auth.mjs', 'src/other/x.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T2', rails: ['src/other/**'] }] })), // T1 dropped
  });
  assert.equal(code, 2, 'a completed base ticket cannot be removed');
});

test('T36 guardrail #5: an ALL-COMPLETED repo (rails empty) still protects trust roots via baseHasConfig → exit 2', (t) => {
  // Every ticket completed → rails union is empty. Trust-root protection must
  // still run (it keys on baseHasConfig, independent of the rail union).
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs', '.adlc/config.json'],
    seedFileContents: { '.adlc/config.json': JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true, trustedCodeownersAttested: true }) },
    mutate: (d) => writeFileSync(join(d, '.adlc', 'config.json'),
      JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true, trustedCodeownersAttested: true, tampered: true })),
  });
  assert.equal(code, 2, 'trust roots stay protected even when all rails have expired');
});

test('T36 guardrail #5: all-completed repo, editing a now-expired rail path → exit 0 (rails genuinely lifted)', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', completed: true, rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, 'src', 'critical', 'auth.mjs'), 'changed\n'),
  });
  assert.equal(code, 0);
});

// ---- #104: ticket-prune tombstone — the gate accepts a `completed:true` annotation
// on a RAILS-LESS base ticket (zero unfreeze privilege), but nothing more. ----

test('#104: a PR adding ONLY completed:true to a rails-LESS base ticket is ALLOWED → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [], title: 'done work' }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', rails: [], title: 'done work', completed: true }] })),
  });
  assert.equal(code, 0, 'tombstoning a shipped rails-less ticket merges via a normal PR');
});

test('#104 forge resistance: adding completed:true to a RAILED base ticket is STILL DENIED → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'] }] }),
    seedFiles: ['src/critical/auth.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/critical/**'], completed: true }] })),
  });
  assert.equal(code, 2, 'completing a still-railed ticket needs the admin ceremony (would unfreeze)');
});

test('#104: completed:true + ANY other field change on a rails-less ticket → DENIED → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [], title: 'orig' }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', rails: [], title: 'TAMPERED', completed: true }] })),
  });
  assert.equal(code, 2, 'only the completed annotation may be added, nothing else');
});

test('#104: adding completed:true AND rails in the same PR → DENIED → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', rails: ['src/x/**'], completed: true }] })),
  });
  assert.equal(code, 2, 'cannot smuggle a rails change under the completion annotation');
});

test('#104: completed must be STRICT true — "true"/1/false do NOT get the annotation exemption → exit 2', (t) => {
  for (const val of ['true', 1, false]) {
    const code = runScenario({
      t,
      baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }] }),
      seedFiles: ['app.mjs'],
      mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
        JSON.stringify({ tickets: [{ id: 'T1', rails: [], completed: val }] })),
    });
    assert.equal(code, 2, `completed:${JSON.stringify(val)} is not the exempt annotation`);
  }
});

test('#104: base ticket that ALREADY has a completed field cannot be re-annotated (only pristine → completed) → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [], completed: false }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', rails: [], completed: true }] })),
  });
  assert.equal(code, 2, 'the exemption is add-only on a ticket with no completed field');
});

test('#104: REMOVING a rails-less base ticket is still DENIED (tombstone, never delete) → exit 2', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [] }, { id: 'T2', rails: [] }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T2', rails: [] }] })),
  });
  assert.equal(code, 2, 'removal still needs the ceremony');
});

test('#104: idempotent — a PR that leaves an already-completed base ticket unchanged → exit 0', (t) => {
  const code = runScenario({
    t,
    baseTickets: JSON.stringify({ tickets: [{ id: 'T1', rails: [], completed: true }] }),
    seedFiles: ['app.mjs'],
    mutate: (d) => writeFileSync(join(d, 'app.mjs'), 'changed\n'),
  });
  assert.equal(code, 0);
});

// ---- #141: trust-root change ceremony (authorized-path recognition) ----

function writeEvent(authorOrT, labelsOrAuthor, numberOrLabels = 7, maybeNumber = 7) {
  let ctx = null;
  let author = authorOrT;
  let labels = labelsOrAuthor;
  let number = numberOrLabels;
  if (authorOrT && typeof authorOrT === 'object' && typeof authorOrT.after === 'function') {
    ctx = authorOrT;
    author = labelsOrAuthor;
    labels = numberOrLabels;
    number = maybeNumber;
  }
  const p = join(tmp(ctx, 'rgci-event-'), 'event.json');
  writeFileSync(p, JSON.stringify({
    pull_request: { number, user: { login: author }, labels: (labels ?? []).map((name) => ({ name })) },
  }));
  return p;
}

// A PR that changes a trust root (docs/ci/rails-guard.yml), with config present
// so immutableTrustRoots is active. CODEOWNERS at base owns the changed path.
const trustRootChange = (t, env) => runScenario({
  t,
  baseTickets: '{"tickets":[]}',
  seedFiles: ['.adlc/config.json', '.adlc/manifest.jsonl', 'CODEOWNERS', 'docs/ci/rails-guard.yml'],
  seedFileContents: {
    '.adlc/config.json': VALID_CONFIG,
    '.adlc/manifest.jsonl': '',
    CODEOWNERS: '/docs/ci/rails-guard.yml   @trusty\n',
    'docs/ci/rails-guard.yml': 'orig\n',
  },
  mutate: (dir) => writeFileSync(join(dir, 'docs/ci/rails-guard.yml'), 'changed\n'),
  env,
});

test('#141: a trust-root change with no PR context is denied (exit 2)', (t) => {
  assert.equal(trustRootChange(t, {}), 2);
});

test('#141: label + non-author CODEOWNER approval AUTHORIZES the change (exit 0)', (t) => {
  assert.equal(trustRootChange(t, {
    GITHUB_EVENT_PATH: writeEvent(t, 'contributor', ['trust-root-change']),
    ADLC_PR_REVIEWS: JSON.stringify([{ user: { login: 'trusty' }, state: 'APPROVED' }]),
  }), 0);
});

test('#141: author self-approval does NOT authorize (exit 2)', (t) => {
  assert.equal(trustRootChange(t, {
    GITHUB_EVENT_PATH: writeEvent(t, 'trusty', ['trust-root-change']), // author is the owner
    ADLC_PR_REVIEWS: JSON.stringify([{ user: { login: 'trusty' }, state: 'APPROVED' }]),
  }), 2);
});

test('#141: approval from a non-CODEOWNER is not enough (exit 2)', (t) => {
  assert.equal(trustRootChange(t, {
    GITHUB_EVENT_PATH: writeEvent(t, 'contributor', ['trust-root-change']),
    ADLC_PR_REVIEWS: JSON.stringify([{ user: { login: 'random' }, state: 'APPROVED' }]),
  }), 2);
});

test('#141: missing the label denies even with a CODEOWNER approval (exit 2)', (t) => {
  assert.equal(trustRootChange(t, {
    GITHUB_EVENT_PATH: writeEvent(t, 'contributor', []),
    ADLC_PR_REVIEWS: JSON.stringify([{ user: { login: 'trusty' }, state: 'APPROVED' }]),
  }), 2);
});

// #141 P5: the authorized-path lift must NOT over-lift a frozen ticket rail, and
// a trust-root RENAME must be authorizable (both old+new paths handled).
const RAILED_TRUST_ROOT_FILES = ['.adlc/config.json', '.adlc/manifest.jsonl', 'CODEOWNERS', 'docs/ci/rails-guard.yml', 'src/critical/auth.mjs'];
const RAILED_TRUST_ROOT_CONTENTS = {
  '.adlc/config.json': VALID_CONFIG,
  '.adlc/manifest.jsonl': '',
  CODEOWNERS: '/docs/ci/rails-guard.yml   @trusty\n',
  'docs/ci/rails-guard.yml': 'orig\n',
  'src/critical/auth.mjs': 'orig\n',
};
const authorizedEnv = (t) => ({
  GITHUB_EVENT_PATH: writeEvent(t, 'contributor', ['trust-root-change']),
  ADLC_PR_REVIEWS: JSON.stringify([{ user: { login: 'trusty' }, state: 'APPROVED' }]),
});

test('#141: an authorized trust-root change does NOT lift an unrelated frozen ticket rail', (t) => {
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[{"id":"T1","rails":["src/critical/**"]}]}',
    seedFiles: RAILED_TRUST_ROOT_FILES,
    seedFileContents: RAILED_TRUST_ROOT_CONTENTS,
    mutate: (dir) => {
      writeFileSync(join(dir, 'docs/ci/rails-guard.yml'), 'changed\n'); // authorized trust root
      writeFileSync(join(dir, 'src/critical/auth.mjs'), 'sneak\n');     // out-of-scope ticket rail
    },
    env: authorizedEnv(t),
  });
  assert.equal(status, 2); // the frozen ticket rail edit is STILL denied
});

test('#141: the same authorized trust-root change alone (no ticket-rail edit) is allowed', (t) => {
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[{"id":"T1","rails":["src/critical/**"]}]}',
    seedFiles: RAILED_TRUST_ROOT_FILES,
    seedFileContents: RAILED_TRUST_ROOT_CONTENTS,
    mutate: (dir) => writeFileSync(join(dir, 'docs/ci/rails-guard.yml'), 'changed\n'),
    env: authorizedEnv(t),
  });
  assert.equal(status, 0);
});

// #363 cross-model review round 2. Since #140 a trust root may be a GLOB
// (`packages/rails-guard/lib/ci/**`), while the ceremony authorizes CONCRETE paths from
// the diff. The lift used exact equality, so the glob never came out of the rail set and
// the rails-guard bin denied the very change the ceremony had just authorized — the #141
// escape hatch could not open for the gate's own source.
const GLOB_TRUST_ROOT_FILES = [
  '.adlc/config.json', '.adlc/manifest.jsonl', 'CODEOWNERS',
  'packages/rails-guard/lib/ci/args.mjs', 'src/critical/auth.mjs',
];
const GLOB_TRUST_ROOT_CONTENTS = {
  '.adlc/config.json': VALID_CONFIG,
  '.adlc/manifest.jsonl': '',
  CODEOWNERS: '/packages/rails-guard/   @trusty\n',
  'packages/rails-guard/lib/ci/args.mjs': 'orig\n',
  'src/critical/auth.mjs': 'orig\n',
};

test('#141: an authorized change to a GLOB-covered trust root is lifted, not denied', (t) => {
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[{"id":"T1","rails":["src/critical/**"]}]}',
    seedFiles: GLOB_TRUST_ROOT_FILES,
    seedFileContents: GLOB_TRUST_ROOT_CONTENTS,
    mutate: (dir) => writeFileSync(join(dir, 'packages/rails-guard/lib/ci/args.mjs'), 'changed\n'),
    env: authorizedEnv(t),
  });
  assert.equal(status, 0);
});

test('#141: lifting a GLOB trust root does NOT lift a ticket rail that covers the same path', (t) => {
  // The lift is drawn from the trust-root set only. Matching against `unique` directly
  // would let an authorized trust-root change also unfreeze a ticket rail whose glob
  // happens to cover an authorized path — the ceremony authorizes trust roots, never rails.
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[{"id":"T1","rails":["packages/rails-guard/**"]}]}',
    seedFiles: GLOB_TRUST_ROOT_FILES,
    seedFileContents: GLOB_TRUST_ROOT_CONTENTS,
    mutate: (dir) => writeFileSync(join(dir, 'packages/rails-guard/lib/ci/args.mjs'), 'changed\n'),
    env: authorizedEnv(t),
  });
  assert.equal(status, 2);
});

test('#141: a ticket rail IDENTICAL to a trust root is never lifted', (t) => {
  // #363 round 3, blocking. `unique` is a Set, so a ticket rail and a trust root spelled
  // the SAME string collapse to one entry. Lifting that entry unfroze the ticket's rail
  // along with the trust root. The ceremony authorizes trust roots, never rails.
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[{"id":"T1","rails":["packages/rails-guard/lib/ci/**"]}]}',
    seedFiles: GLOB_TRUST_ROOT_FILES,
    seedFileContents: GLOB_TRUST_ROOT_CONTENTS,
    mutate: (dir) => writeFileSync(join(dir, 'packages/rails-guard/lib/ci/args.mjs'), 'changed\n'),
    env: authorizedEnv(t),
  });
  assert.equal(status, 2);
});

test('#141: label present but the reviews payload is absent → clean deny, not a crash (exit 2)', (t) => {
  // GITHUB_EVENT_PATH is set (real PR context, label applied) but ADLC_PR_REVIEWS
  // is UNSET — the reviews fetch yielded nothing. readPrContext must treat that as
  // "no approving review" and fall through to deny, NOT dereference undefined. This
  // pins the `rawReviews && rawReviews.trim()` guard: swapping it to `||` makes
  // `undefined || undefined.trim()` throw, and the trust-root block is not wrapped
  // in a try/catch, so the throw would surface as exit 1 (crash) instead of 2.
  assert.equal(trustRootChange(t, {
    GITHUB_EVENT_PATH: writeEvent(t, 'contributor', ['trust-root-change']),
    // ADLC_PR_REVIEWS intentionally omitted
  }), 2);
});

test('#141: CODEOWNERS discovered only at docs/CODEOWNERS still resolves owners (authorized, exit 0)', (t) => {
  // The owner of the changed trust root is declared ONLY in the third search
  // location, docs/CODEOWNERS. codeownersOwnersFor must probe all three locations;
  // dropping docs/CODEOWNERS from the search list would leave owners empty and
  // deny an otherwise-authorized change. This pins that third location.
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[]}',
    seedFiles: ['.adlc/config.json', '.adlc/manifest.jsonl', 'docs/CODEOWNERS', 'docs/ci/rails-guard.yml'],
    seedFileContents: {
      '.adlc/config.json': VALID_CONFIG,
      '.adlc/manifest.jsonl': '',
      'docs/CODEOWNERS': '/docs/ci/rails-guard.yml   @trusty\n',
      'docs/ci/rails-guard.yml': 'orig\n',
    },
    mutate: (dir) => writeFileSync(join(dir, 'docs/ci/rails-guard.yml'), 'changed\n'),
    env: authorizedEnv(t),
  });
  assert.equal(status, 0);
});

test('#141: an authorized trust-root RENAME between two trust roots is allowed (both path columns handled)', (t) => {
  // CODEOWNERS -> .github/CODEOWNERS: BOTH are in immutableTrustRoots, so git
  // emits a real `R100\told\tnew` row (a rename to a NON-trust-root dest would be
  // pruned to a lone deletion by the pathspec and never exercise the capture).
  // Base CODEOWNERS owns ONLY the OLD path, so the pre-fix (new-path-only) code
  // finds no owner and denies; the fixed two-column capture resolves the OLD
  // path's owner and authorizes — this test is RED without the fix.
  const content = '/CODEOWNERS   @trusty\n';
  const status = runScenario({
    t,
    baseTickets: '{"tickets":[]}',
    seedFiles: ['.adlc/config.json', '.adlc/manifest.jsonl', 'CODEOWNERS'],
    seedFileContents: {
      '.adlc/config.json': VALID_CONFIG,
      '.adlc/manifest.jsonl': '',
      CODEOWNERS: content,
    },
    mutate: (dir) => {
      rmSync(join(dir, 'CODEOWNERS'));
      mkdirSync(join(dir, '.github'), { recursive: true });
      writeFileSync(join(dir, '.github/CODEOWNERS'), content);
    },
    env: authorizedEnv(t),
  });
  assert.equal(status, 0);
});

test('wrapper: REPO_TRUST_ROOTS stays in exact lockstep with canonical TRUST_ROOTS.repoTrustRoots', () => {
  assert.deepEqual(REPO_TRUST_ROOTS, TRUST_ROOTS.repoTrustRoots);
  assert.ok(REPO_TRUST_ROOTS.includes('.github/workflows/cross-model-gate.yml'));
});

test('wrapper: buildGateArgs handles positional base, RAILS_BASE, flags, empty arg, and bootstrap', () => {
  const trustFlags = REPO_TRUST_ROOTS.flatMap((p) => ['--trust-root', p]);
  assert.deepEqual(buildGateArgs([], {}), ['--base', 'origin/main', ...trustFlags]);
  assert.deepEqual(buildGateArgs([], { RAILS_BASE: 'origin/release' }), ['--base', 'origin/release', ...trustFlags]);
  assert.deepEqual(buildGateArgs(['', '--json'], { RAILS_BASE: 'main' }), ['--base', 'main', '--json', ...trustFlags]);
  assert.deepEqual(buildGateArgs([''], {}), ['--base', 'origin/main', ...trustFlags]);
  assert.deepEqual(buildGateArgs(['main'], {}), ['--base', 'main', ...trustFlags]);
  assert.deepEqual(buildGateArgs(['main', '--json'], {}), ['--base', 'main', '--json', ...trustFlags]);
  assert.deepEqual(buildGateArgs(['--base', 'main', '--json'], {}), ['--base', 'main', '--json', ...trustFlags]);
  assert.deepEqual(buildGateArgs(['bootstrap', '--base', 'main'], {}), ['bootstrap', '--base', 'main']);
});

test('wrapper: isDirectEntry handles undefined, symlinked entry, and unrelated script', (t) => {
  const dir = tmp(t, 'adlc-rails-guard-ci-entry-');
  const link = join(dir, 'rails-guard-ci-link.mjs');
  symlinkSync(SCRIPT, link);
  const scriptUrl = new URL('../rails-guard-ci.mjs', import.meta.url).href;
  assert.equal(isDirectEntry(scriptUrl, undefined), false);
  assert.equal(isDirectEntry(scriptUrl, SCRIPT), true);
  assert.equal(isDirectEntry(scriptUrl, link), true);
  assert.equal(isDirectEntry(scriptUrl, fileURLToPath(import.meta.url)), false);
  assert.equal(isDirectEntry(scriptUrl, join(dir, 'nonexistent.mjs')), false);
});

test('wrapper: supports --base <ref> --json CLI invocation cleanly', (t) => {
  const dir = tmp(t, 'adlc-rails-guard-ci-json-');
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc/tickets.json'), '{"tickets":[]}\n');
  writeFileSync(join(dir, 'app.mjs'), 'export const x = 1;\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'base']);

  git(dir, ['checkout', '-q', '-b', 'feat']);
  writeFileSync(join(dir, 'app.mjs'), 'export const x = 2;\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'feat']);

  const res = spawnSync(process.execPath, [SCRIPT, '--base', 'main', '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, RAILS_BASE: '', BASE_REF: '', GITHUB_EVENT_PATH: '', ADLC_PR_REVIEWS: '' },
  });
  assert.equal(res.status, 0, `expected exit 0, stderr=${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.passed, true);
});

