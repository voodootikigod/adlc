// F15 regression tests: behavior-diff capture keptBytes, diffCommand differing errors,
// bounded diffJson traversal, cli-capture timer TDZ fix, and bare-Node beforeExit check.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBoundedBody } from '../../lib/behavior-diff/capture.mjs';
import { diffCommand, compareSnapshots } from '../../lib/behavior-diff/compare.mjs';
import { diffJson } from '../../lib/behavior-diff/diff.mjs';
import { renderReport } from '../../lib/behavior-diff/report.mjs';
import { captureCommand } from '../../lib/behavior-diff/cli-capture.mjs';

const CLI_CAPTURE_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'behavior-diff', 'cli-capture.mjs');

function makeChunkedResponse(payload, chunkSize) {
  const bytes = Buffer.from(payload, 'utf8');
  let offset = 0;
  return {
    body: {
      getReader() {
        return {
          async read() {
            if (offset >= bytes.length) return { done: true, value: undefined };
            const end = Math.min(offset + chunkSize, bytes.length);
            const slice = bytes.subarray(offset, end);
            offset = end;
            return { done: false, value: slice };
          },
          async cancel() {},
          releaseLock() {},
        };
      },
    },
  };
}

test('readBoundedBody reports identical keptBytes regardless of stream chunking or fallback path', async () => {
  const payload = 'abcdefghij'.repeat(20); // 200 bytes
  const smallChunks = await readBoundedBody(makeChunkedResponse(payload, 3), 25);
  const largeChunks = await readBoundedBody(makeChunkedResponse(payload, 100), 25);
  const fallback = await readBoundedBody({ async text() { return payload; } }, 25);

  assert.deepEqual(smallChunks, { text: payload.slice(0, 25), bytes: 25, truncated: true });
  assert.deepEqual(largeChunks, smallChunks);
  assert.deepEqual(fallback, smallChunks);

  // Exact maxBytes followed by empty chunk is not truncated
  const exactRes = {
    body: {
      getReader() {
        const chunks = [Buffer.from('12345'), Buffer.alloc(0)];
        return {
          async read() {
            if (chunks.length === 0) return { done: true, value: undefined };
            return { done: false, value: chunks.shift() };
          },
          async cancel() {},
          releaseLock() {},
        };
      },
    },
  };
  assert.deepEqual(await readBoundedBody(exactRes, 5), { text: '12345', bytes: 5, truncated: false });
});

test('diffCommand reports differing errors as changed while same errors remain unreachable', () => {
  const same = diffCommand(
    { id: 'c', cmd: 'node', args: [], error: 'ENOENT' },
    { id: 'c', cmd: 'node', args: [], error: 'ENOENT' },
  );
  assert.equal(same.unreachable, true);
  assert.equal(same.error, 'ENOENT');

  const differing = diffCommand(
    { id: 'c', cmd: 'node', args: [], error: 'ENOENT' },
    { id: 'c', cmd: 'node', args: [], error: 'timeout after 100ms' },
  );
  assert.equal(differing.unreachable, undefined);
  assert.deepEqual(differing.diffs, [{ field: 'error', before: 'ENOENT', after: 'timeout after 100ms' }]);

  const cmp = compareSnapshots(
    { commands: [{ id: 'c', cmd: 'node', args: [], error: 'ENOENT' }] },
    { commands: [{ id: 'c', cmd: 'node', args: [], error: 'timeout' }] },
  );
  assert.equal(cmp.unreachable.length, 0);
  assert.equal(cmp.changed.length, 1);
});

test('diffJson short-circuits at MAX_PATHS + 1 without traversing unbounded object trees', () => {
  const beforeRaw = {};
  const afterRaw = {};
  for (let i = 0; i < 5000; i++) {
    beforeRaw[`k${i}`] = i;
    afterRaw[`k${i}`] = i + 1;
  }
  let reads = 0;
  const beforeProxy = new Proxy(beforeRaw, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop.startsWith('k')) reads++;
      return Reflect.get(target, prop, receiver);
    },
  });

  const res = diffJson(beforeProxy, afterRaw);
  assert.equal(res.changes.length, 50);
  assert.equal(res.capped, true);
  assert.equal(res.total, 51);
  assert.ok(reads <= 55, `diffJson must stop shortly after MAX_PATHS+1 reads, saw ${reads}`);

  const rendered = renderReport({
    identical: [],
    onlyInBefore: [],
    onlyInAfter: [],
    unreachable: [],
    changed: [{ route: 'GET /big', diffs: [{ field: 'body', type: 'json', ...res }] }],
  });
  assert.match(rendered, /\+1\+ more/);
});

test('captureCommand handles synchronous spawn throw without timer TDZ ReferenceError', async () => {
  const res = await captureCommand(
    { id: 'bad', cmd: 'node', args: [] },
    1000,
    process.cwd(),
    {
      spawnFn() {
        throw new TypeError('simulated sync spawn failure');
      },
    },
  );
  assert.equal(res.id, 'bad');
  assert.equal(res.error, 'simulated sync spawn failure');
});

test('cli-capture.mjs has zero timer.unref() and survives bare-Node beforeExit with EventEmitter mock', () => {
  const src = readFileSync(CLI_CAPTURE_PATH, 'utf8');
  assert.doesNotMatch(src, /\.unref\s*\??\.\s*\(/, 'cli-capture.mjs must not call timer.unref()');

  const modUrl = pathToFileURL(CLI_CAPTURE_PATH).href;
  const script = `
import { EventEmitter } from 'node:events';
import { captureCommand } from ${JSON.stringify(modUrl)};

let beforeExitFiredWhilePending = false;
let pending = true;
process.on('beforeExit', () => {
  if (pending) beforeExitFiredWhilePending = true;
});

function makeMockChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = () => {};
  child.stdin.destroy = () => {};
  child.stdout.destroy = () => {};
  child.stderr.destroy = () => {};
  child.kill = () => {};
  return child;
}

// 1. Timeout must keep event loop alive until timeout fires (no premature beforeExit)
const timeoutRes = await captureCommand(
  { id: 'hang', cmd: 'node', args: [], timeoutMs: 80 },
  80,
  process.cwd(),
  { spawnFn: () => makeMockChild() },
);
pending = false;
if (beforeExitFiredWhilePending) {
  console.error('PREMATURE_BEFORE_EXIT');
  process.exit(10);
}
if (!timeoutRes.error || !timeoutRes.error.includes('timeout after 80ms')) {
  console.error('BAD_TIMEOUT_RESULT', timeoutRes);
  process.exit(11);
}

// 2. Close before long timeout must clear timer so process exits immediately without hanging
const closeRes = await captureCommand(
  { id: 'fast', cmd: 'node', args: [], timeoutMs: 60000 },
  60000,
  process.cwd(),
  {
    spawnFn: () => {
      const c = makeMockChild();
      queueMicrotask(() => c.emit('close', 0, null));
      return c;
    },
  },
);
if (closeRes.exitCode !== 0) {
  console.error('BAD_CLOSE_RESULT', closeRes);
  process.exit(12);
}

// 3. Error before long timeout must clear timer so process exits immediately
const errRes = await captureCommand(
  { id: 'err', cmd: 'node', args: [], timeoutMs: 60000 },
  60000,
  process.cwd(),
  {
    spawnFn: () => {
      const c = makeMockChild();
      queueMicrotask(() => c.emit('error', new Error('ENOENT')));
      return c;
    },
  },
);
if (errRes.error !== 'ENOENT') {
  console.error('BAD_ERR_RESULT', errRes);
  process.exit(13);
}
console.log('BARE_NODE_OK');
`;

  const started = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 5000,
  });
  const elapsed = Date.now() - started;
  assert.equal(r.status, 0, `bare-Node beforeExit check failed: stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stdout, /BARE_NODE_OK/);
  assert.ok(elapsed < 3000, `cleared timers should let Node exit promptly, took ${elapsed}ms`);
});
