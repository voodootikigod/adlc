// io.test.mjs — the CLI's filesystem wiring.
//
// These branches used to live in the binary, where the only way to reach them
// was to spawn the process with a live `gh` behind it. A flipped guard — writing
// the cache only when there is NO cache — passed every suite.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { floorWidening } from '../lib/floor.mjs';

/** Capture a thrown error — assert.throws returns undefined, not the error. */
function thrownIo(fn) {
  try { fn(); } catch (err) { return err; }
  return null;
}
import { IMPLIED_SCHEMA_VERSION, STALE_LOCK_MS, baseFloorFromGit, loadCache, loadLedger, saveLedger, acquireApplyLock, loadProfile, saveCache, serialiseJson } from '../lib/io.mjs';

test('a MISSING profile is not an error — the defaults are a complete profile', () => {
  const p = loadProfile('nope.json', { exists: () => false, readFile: () => { throw new Error('must not read'); } });
  assert.equal(p.schemaVersion, IMPLIED_SCHEMA_VERSION);
  assert.deepEqual(p.autonomyFloor, ['close'], 'and the implied profile is the conservative one');
});

test('the implied schema version is one this build supports', () => {
  // A default the parser would reject makes the tool unusable on exactly the
  // repos it is meant to work on out of the box.
  assert.equal(IMPLIED_SCHEMA_VERSION, 1);
  assert.doesNotThrow(() => loadProfile('x', { exists: () => false }));
});

test('a MALFORMED profile IS an error — that is a statement the operator got wrong', () => {
  assert.throws(() => loadProfile('p.json', { exists: () => true, readFile: () => '{ not json' }));
  const bad = loadProfileError('p.json', { exists: () => true, readFile: () => JSON.stringify({ schemaVersion: 1, nope: 1 }) });
  assert.equal(bad.isOpError, true);
});

function loadProfileError(path, io) {
  try {
    loadProfile(path, io);
  } catch (err) {
    return err;
  }
  return assert.fail('expected a throw');
}

test('a corrupt cache degrades to empty — a slow run, never a wrong answer', () => {
  assert.deepEqual(loadCache('c.json', { exists: () => true, readFile: () => 'not json' }), {});
});

test('an absent cache file is an empty cache, not an error', () => {
  assert.deepEqual(loadCache('c.json', { exists: () => false }), {});
});

test('a present cache is loaded', () => {
  const got = loadCache('c.json', { exists: () => true, readFile: () => JSON.stringify({ 1: { verdict: 'valid' } }) });
  assert.equal(got['1'].verdict, 'valid');
});

test('saveCache writes when there IS a cache, and does nothing when there is not', () => {
  const writes = [];
  assert.equal(saveCache('c.json', { a: 1 }, { write: (p, d) => writes.push([p, d]) }), null);
  assert.equal(writes.length, 1, 'a cache must be persisted');
  assert.equal(writes[0][0], 'c.json');

  const none = [];
  assert.equal(saveCache('c.json', null, { write: (p, d) => none.push([p, d]) }), null);
  assert.equal(none.length, 0, '--no-cache must not write a cache file');
});

test('an unwritable cache warns rather than failing a run that already has its answer', () => {
  const warning = saveCache('c.json', { a: 1 }, { write: () => { throw new Error('EROFS'); } });
  assert.match(warning, /EROFS/);
});

test('JSON artifacts are 2-space indented and newline-terminated, like the rest of the repo', () => {
  const out = serialiseJson({ a: { b: 1 } });
  assert.ok(out.endsWith('\n'));
  assert.match(out, /\n  "a"/, 'two spaces, so a diff of the cache or the emitted set reads like every other JSON here');
  assert.doesNotMatch(out, /\n {3}"a"/);
});

test('a valid JSON PRIMITIVE is not a cache — it degrades to empty rather than crashing later', () => {
  // Raised in cross-model review. `"bad"` and `7` parse cleanly and are truthy,
  // so a truthiness check passes them through and the first assignment throws —
  // killing a run that had a perfectly good answer to give.
  for (const raw of ['"bad"', '7', 'true', '"[]"', 'null', '[1,2]']) {
    assert.deepEqual(loadCache('c.json', { exists: () => true, readFile: () => raw }), {}, `${raw} must not be treated as a cache`);
  }
});

// ---- baseFloorFromGit — AC24's read side ------------------------------------


/**
 * A `run` that answers the remote-anchored baseline lookup (#1036).
 *
 * `body` handles the questions each test actually cares about (merge-base,
 * ls-tree, show); everything the anchoring itself needs — the origin URL, the
 * remote head, the reachability proof — is answered here once, so the tests stay
 * about the floor rather than about plumbing.
 */
function remoteRun(body) {
  const REMOTE_SHA = 'a'.repeat(40);
  return (args) => {
    // `ls-remote --symref origin HEAD` answers with the remote's own default
    // branch and the commit it points at, in one exchange — no forge involved.
    if (args[0] === 'ls-remote') return `ref: refs/heads/main\tHEAD\n${REMOTE_SHA}\tHEAD\n`;
    if (args[0] === 'cat-file') return ''; // the remote head is already local
    if (args[0] === 'fetch') return '';
    if (args[0] === 'merge-base' && args.includes('--is-ancestor')) return '';
    return body(args);
  };
}

test('baseFloorFromGit returns the floor recorded at the merge base', () => {
  // The argv is asserted IN FULL, not by its first element: a dropped argument
  // would silently change which revision is read, and a fake that only inspects
  // args[0] would report success for a git call that asked a different question.
  const seen = [];
  const run = remoteRun((args) => {
    seen.push(args);
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return '.claude/backlog-groom-profile.json\n';
    return JSON.stringify({ schemaVersion: 1, autonomyFloor: ['close', 'relabel'] });
  });
  assert.deepEqual(baseFloorFromGit('.claude/backlog-groom-profile.json', { run }), ['close', 'relabel']);
  assert.deepEqual(seen[0], ['merge-base', 'HEAD', 'a'.repeat(40)]);
  assert.deepEqual(seen[1], ['ls-tree', '--name-only', 'deadbeef', '--', '.claude/backlog-groom-profile.json']);
  assert.deepEqual(seen[2], ['show', 'deadbeef:.claude/backlog-groom-profile.json']);
});

test('baseFloorFromGit takes no caller-supplied ref at all', () => {
  // There is no `baseRef` option any more (#1036): the comparison point is the
  // remote's head, and a caller who could name it could name HEAD.
  const seen = [];
  const run = remoteRun((args) => {
    seen.push(args);
    if (args[0] === 'merge-base') return 'cafe\n';
    if (args[0] === 'ls-tree') return 'p.json\n';
    return JSON.stringify({ schemaVersion: 1 });
  });
  baseFloorFromGit('p.json', { run, baseRef: 'upstream/trunk' });
  assert.deepEqual(seen[0], ['merge-base', 'HEAD', 'a'.repeat(40)], 'a supplied ref must be ignored');
});

test('baseFloorFromGit returns the DEFAULT floor when the base profile omits the key', () => {
  // Omission at the base means the base floor was the conservative default, not
  // nothing — so a head that empties the floor is still a widening.
  const run = remoteRun((args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return 'p.json\n';
    return JSON.stringify({ schemaVersion: 1 });
  });
  assert.deepEqual(baseFloorFromGit('p.json', { run }), ['close']);
});

test('baseFloorFromGit treats an ABSENT base profile as the default floor', () => {
  // Not null, and emphatically not []. Nothing was declared at the base, so the
  // default was in force — and because the default is the most conservative
  // floor, deleting the profile at the base still cannot widen anything. The
  // alternative, refusing, would make the tool unusable on any repo that has not
  // adopted a profile yet.
  const run = remoteRun((args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return '';
    throw new Error('should not read a file that is not there');
  });
  assert.deepEqual(baseFloorFromGit('p.json', { run }), ['close']);
});

test('a git FAILURE is not read as an absent profile', () => {
  // `git show` fails the same way for "no such path" and for a corrupt object
  // store, and treating every failure as absence hands back the permissive
  // default floor exactly when the repository cannot be read.
  const run = (args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    throw new Error('fatal: not a git repository');
  };
  assert.equal(baseFloorFromGit('p.json', { run }), null);
});

test('an absent base profile still catches a head floor that widens on the default', () => {
  // The safety property that makes the choice above sound, asserted rather than
  // argued: emptying the floor is a widening even when the base declared nothing.
  const run = remoteRun((args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return '';
    throw new Error('unreachable');
  });
  const base = baseFloorFromGit('p.json', { run });
  assert.deepEqual(floorWidening(base, []), ['close']);
});

test('baseFloorFromGit returns null when the base profile is PRESENT but unreadable', () => {
  // Distinct from absent: a file that exists may have declared a FULLER floor
  // than the default, so assuming the default would under-detect a widening.
  const run = remoteRun((args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return 'p.json\n';
    return '{ not json';
  });
  assert.equal(baseFloorFromGit('p.json', { run }), null);
});

test('baseFloorFromGit returns null when the merge base cannot be resolved', () => {
  const run = () => { throw new Error('fatal: no merge base'); };
  assert.equal(baseFloorFromGit('p.json', { run }), null);
});

test('baseFloorFromGit returns null when the base profile has an unknown key', () => {
  // A base profile this build cannot parse is a base floor this build does not
  // know — the same unknown, reached a different way.
  const run = (args) => {
    if (args[0] === 'merge-base') return 'deadbeef\n';
    if (args[0] === 'ls-tree') return 'p.json\n';
    return JSON.stringify({ schemaVersion: 1, autonmyFloor: [] });
  };
  assert.equal(baseFloorFromGit('p.json', { run }), null);
});

// ---- the ledger fails closed where the cache fails soft ---------------------

test('an absent ledger is a legitimate first run', () => {
  assert.deepEqual(loadLedger('nope.json', { exists: () => false }), {});
});

test('a PRESENT but unreadable ledger is an operational error, not an empty one', () => {
  // The cache degrades to {} because a lost cache costs a slow run. A ledger
  // that degrades to {} degrades replay protection to nothing: delete the file
  // and the same revision can be reviewed until it approves.
  const err = thrownIo(() => loadLedger('l.json', { exists: () => true, readFile: () => '{ not json' }));
  assert.equal(err.isOpError, true);
  assert.match(err.message, /refusing to act/);
});

test('a ledger that is not an object is refused rather than treated as empty', () => {
  for (const raw of ['"x"', '7', '[]', 'null']) {
    const err = thrownIo(() => loadLedger('l.json', { exists: () => true, readFile: () => raw }));
    assert.equal(err.isOpError, true, `${raw} must be refused`);
  }
});

test('a good ledger loads', () => {
  assert.deepEqual(loadLedger('l.json', { exists: () => true, readFile: () => '{"7:h":{"verdict":"approve"}}' }), {
    '7:h': { verdict: 'approve' },
  });
});

test('a ledger that cannot be persisted is an operational error', () => {
  // Unlike the cache's warn-and-continue: a decision the next run will not see
  // is authorization nothing can later prove was spent.
  const err = thrownIo(() => saveLedger('l.json', {}, { write: () => { throw new Error('EACCES'); } }));
  assert.equal(err.isOpError, true);
  assert.match(err.message, /refusing to act/);
});

test('the apply lock is exclusive, and releasing is idempotent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  assert.equal(existsSync(join(lockPath, 'owner.json')), true);
  release();
  assert.equal(existsSync(lockPath), false);
  release();
});

test('a held apply lock refuses the second run', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-held-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  try {
    const err = thrownIo(() => acquireApplyLock(lockPath));
    assert.equal(err.isOpError, true);
    assert.equal(err.code, 'EEXIST');
    assert.match(err.message, /another apply run/);
  } finally {
    release();
  }
});

// ---- the trusted comparison ref, which the caller must NOT choose ----------

test('baseFloorFromGit compares against the REMOTE head, never a local ref', () => {
  const seen = [];
  const run = (args) => {
    seen.push(args);
    if (args[0] === 'ls-remote') return `ref: refs/heads/trunk\tHEAD\n${'a'.repeat(40)}\tHEAD\n`;
    if (args[0] === 'cat-file') return '';
    if (args[0] === 'merge-base') return args.includes('--is-ancestor') ? '' : 'deadbeef\n';
    if (args[0] === 'ls-tree') return 'p.json\n';
    return JSON.stringify({ schemaVersion: 1, autonomyFloor: ['close'] });
  };

  baseFloorFromGit('p.json', { run });

  assert.ok(
    seen.some((args) => args[0] === 'merge-base' && args[1] === 'HEAD' && args[2] === 'a'.repeat(40)),
    `the merge base must be taken against the remote head, got ${JSON.stringify(seen)}`
  );
  assert.ok(
    !seen.some((args) => args[0] === 'symbolic-ref'),
    'a local symbolic-ref must not decide the baseline'
  );
});

test('a lock held by a LIVE process is refused', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-live-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({ pid: 4242, hostname: hostname(), token: 'live-tok', createdAt: Date.now() - STALE_LOCK_MS - 5000 }),
  );
  const err = thrownIo(() => acquireApplyLock(lockPath, { alive: () => true }));
  assert.equal(err.isOpError, true);
  assert.match(err.message, /4242/);
});

test('a lock left by a DEAD process past staleMs is recovered rather than blocking forever', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-dead-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(
    join(lockPath, 'owner.json'),
    JSON.stringify({ pid: 4242, hostname: hostname(), token: 'dead-tok', createdAt: Date.now() - STALE_LOCK_MS - 5000 }),
  );
  const release = acquireApplyLock(lockPath, { alive: () => false });
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'));
  assert.equal(owner.pid, process.pid);
  assert.notEqual(owner.token, 'dead-tok');
  release();
  assert.equal(existsSync(lockPath), false);
});

test('a corrupt or unreadable owner.json fails closed as live', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-corrupt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);
  writeFileSync(join(lockPath, 'owner.json'), '{not-valid-json');
  const err = thrownIo(() => acquireApplyLock(lockPath, { alive: () => false }));
  assert.equal(err.isOpError, true);
  assert.equal(err.code, 'EEXIST');
});

test('the lock records atomic owner metadata with pid and unique UUID token', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-meta-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  const release = acquireApplyLock(lockPath);
  const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'));
  assert.equal(owner.pid, process.pid);
  assert.equal(typeof owner.token, 'string');
  assert.ok(owner.token.length >= 16);
  assert.equal(typeof owner.createdAt, 'number');
  release();
});

test('an owner-less lock is live until the TTL, then presumed abandoned', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'ledger.json.lock');
  mkdirSync(lockPath);

  const fresh = thrownIo(() => acquireApplyLock(lockPath, { alive: () => false }));
  assert.equal(fresh.isOpError, true, 'a recent owner-less lock is still respected');

  const expiredAt = (Date.now() - STALE_LOCK_MS - 60_000) / 1000;
  utimesSync(lockPath, expiredAt, expiredAt);
  const release = acquireApplyLock(lockPath, { alive: () => false });
  assert.equal(JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8')).pid, process.pid);
  release();
  assert.equal(existsSync(lockPath), false);
});

test('non-EEXIST errors surface their real error code instead of lock contention', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'groom-io-enoent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const missingParentLock = join(dir, 'no-such-parent', 'ledger.json.lock');
  const err = thrownIo(() => acquireApplyLock(missingParentLock));
  assert.equal(err.isOpError, true);
  assert.equal(err.code, 'ENOENT');
  assert.doesNotMatch(err.message, /another apply run holds the lock/);
});
