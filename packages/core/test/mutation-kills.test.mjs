import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  inferModelProviderFamily,
  normalizeProviderFamily,
  TRUST_ROOTS,
  TRUST_ROOT_CATEGORIES,
  parseTrustRootsJson,
  findingIdentity,
  canDeferFinding,
} from '../index.mjs';
import { withDirLock } from '../lib/dir-lock.mjs';
import { extractJson } from '../lib/llm-json.mjs';
import {
  isReadOnlyAdlcHollowTest,
} from '../lib/shell-commands.mjs';
import { analyzeCurlArgs } from '../lib/shell-filters.mjs';
import { collectPatchPaths } from '../lib/shell-paths.mjs';
import { unwrapCommandPrefix } from '../lib/shell-sed.mjs';
import { analyzeCopyMoveArgs } from '../lib/shell-targets.mjs';
import { scanDoubleQuotedSubst } from '../lib/shell-quotes.mjs';
import { shellTokens } from '../lib/shell.mjs';
import { extractToolWorkdir, resolveKernelPath } from '../lib/workspace-path.mjs';

describe('@adlc/core mutation kills', () => {
  it('re-exports model-family and trust-roots helpers from package root', () => {
    assert.equal(inferModelProviderFamily('claude-sonnet-4-6'), 'anthropic');
    assert.equal(normalizeProviderFamily('gateway: agy', { model: 'claude-sonnet-4-6' }), 'anthropic');
    assert.equal(normalizeProviderFamily('gateway: ', { allowUnknown: true }), '');
    assert.ok(TRUST_ROOT_CATEGORIES.includes('inSessionTrustRoots'));
    const roundtrip = parseTrustRootsJson(JSON.stringify(TRUST_ROOTS));
    assert.deepEqual(roundtrip, TRUST_ROOTS);
    assert.equal(typeof findingIdentity({ id: 'f1', file: 'a.mjs', severity: 'high' }), 'string');
    assert.equal(canDeferFinding('low', 'low'), true);
    assert.equal(canDeferFinding('high', 'low'), false);
  });

  it('extractJson handles escapes and short objects', () => {
    assert.deepEqual(extractJson('{"a":"\\t"}'), { a: '\t' });
    assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  });

  it('withDirLock sleeps when delayMs is 1ms', () => {
    const dir = mkdtempSync(join(tmpdir(), 'core-dirlock-'));
    const origWait = Atomics.wait;
    let waitCalls = 0;
    try {
      const lockDir = join(dir, 'held.lock');
      mkdirSync(lockDir);
      Atomics.wait = () => { waitCalls += 1; return 'timed-out'; };
      assert.throws(() => withDirLock(lockDir, () => {}, { retries: 1, delayMs: 1, staleMs: 60_000 }));
      assert.equal(waitCalls, 1);
    } finally {
      Atomics.wait = origWait;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recognizes --version on adlc hollow-test, curl -6/-m, Move-to patch paths, cp --update, and empty quotes', () => {
    assert.equal(isReadOnlyAdlcHollowTest('adlc hollow-test --version'), true);

    assert.deepEqual(analyzeCurlArgs(['-6', 'https://example.com']), {
      mutating: false,
      opaque: false,
      targets: [],
    });
    assert.deepEqual(analyzeCurlArgs(['-m', '5', 'https://example.com']), {
      mutating: false,
      opaque: false,
      targets: [],
    });

    const patchOut = new Set();
    collectPatchPaths('*** Move to: packages/core/new.mjs', patchOut);
    assert.ok(patchOut.has('packages/core/new.mjs'));

    assert.deepEqual(shellTokens("echo 'a\\' b"), ['echo', 'a\\', 'b']);
    assert.deepEqual(shellTokens('echo "" foo'), ['echo', 'foo']);

    const unwrapped = unwrapCommandPrefix(['env', 'FOO=1', 'sed', '-n', '1p']);
    assert.equal(unwrapped.verb, 'sed');
    assert.deepEqual(unwrapped.args, ['-n', '1p']);
    assert.equal(unwrapped.opaque, false);

    const cpResult = analyzeCopyMoveArgs('cp', ['--update', 'src.txt', 'dst.txt']);
    assert.equal(cpResult.opaque, false);
    assert.ok(cpResult.targets.includes('dst.txt'));
    assert.equal(scanDoubleQuotedSubst("$(echo $'a\\'b')", 0).closed, true);
  });

  it('enforces 40-hop symlink limit, dirEntries cache, and workDir schema extraction', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'core-sym40-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    symlinkSync(join(dir, 'nonexistent'), join(dir, 'l1'));
    for (let i = 2; i <= 41; i += 1) {
      symlinkSync(join(dir, `l${i - 1}`), join(dir, `l${i}`));
    }

    const at40 = resolveKernelPath(join(dir, 'l40'));
    assert.equal(at40.looped, false);
    assert.equal(at40.canonical, join(dir, 'nonexistent'));

    const at41 = resolveKernelPath(join(dir, 'l41'));
    assert.equal(at41.looped, true);
    assert.equal(at41.canonical, join(dir, 'l41'));

    if (process.platform !== 'win32') {
      const bsFirst = resolveKernelPath(join(dir, 'a\\b', 'miss1'));
      const bsSecond = resolveKernelPath(join(dir, 'a\\b', 'miss2'));
      assert.equal(bsFirst.canonical.endsWith('a\\b/miss1'), true);
      assert.equal(bsSecond.canonical.endsWith('a\\b/miss2'), true);
    }

    assert.equal(extractToolWorkdir({ arguments: { workDir: '/tmp/proj' } }), '/tmp/proj');
  });
});
