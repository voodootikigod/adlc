import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { runStdioServer } from '../lib/mcp-server.mjs';

async function waitForCondition(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`condition not met within ${timeoutMs}ms`);
}

function collectResponses(output) {
  const responses = [];
  let buf = '';
  output.on('data', (chunk) => {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      responses.push(JSON.parse(buf.slice(0, idx)));
      buf = buf.slice(idx + 1);
    }
  });
  return responses;
}

test('runStdioServer emits JSON-RPC -32700 Parse Error on malformed JSON and keeps stream open in order', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const responses = collectResponses(output);

  const done = runStdioServer({ input, output });
  input.write('{not valid json\n');
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })}\n`);
  input.end();
  await done;

  assert.equal(responses.length, 2);
  assert.equal(responses[0].jsonrpc, '2.0');
  assert.equal(responses[0].id, null);
  assert.equal(responses[0].error.code, -32700);
  assert.match(responses[0].error.message, /Parse error/);

  assert.equal(responses[1].id, 7);
  assert.ok(Array.isArray(responses[1].result.tools));
});

test('runStdioServer emits -32700 Parse Error on malformed JSON even when inflight queue is full', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-busy-parse-'));
  const prevBin = process.env.ADLC_CLI_BIN;
  t.after(() => {
    if (prevBin === undefined) delete process.env.ADLC_CLI_BIN;
    else process.env.ADLC_CLI_BIN = prevBin;
    rmSync(dir, { recursive: true, force: true });
  });

  const fake = join(dir, 'slow-cli.mjs');
  writeFileSync(fake, 'await new Promise((r) => setTimeout(r, 200));\nconsole.log("ok");\n');
  process.env.ADLC_CLI_BIN = fake;

  const input = new PassThrough();
  const output = new PassThrough();
  const responses = collectResponses(output);

  const done = runStdioServer({ input, output, maxConcurrency: 1, maxInflight: 1 });
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'adlc_gate', arguments: { gate: 'spec-lint' } } };
  input.write(`${JSON.stringify(call)}\n`);
  input.write('{{{malformed\n');
  input.end();
  await done;

  assert.equal(responses.length, 2);
  assert.equal(responses[0].id, null);
  assert.equal(responses[0].error.code, -32700);
  assert.match(responses[0].error.message, /Parse error/);
  assert.equal(responses[1].id, 1);
  assert.equal(responses[1].result.isError, false);
});

test('runStdioServer drains waitQueue and never spawns queued children on OS signal without AbortSignal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-sighup-drain-'));
  const prevBin = process.env.ADLC_CLI_BIN;
  t.after(() => {
    if (prevBin === undefined) delete process.env.ADLC_CLI_BIN;
    else process.env.ADLC_CLI_BIN = prevBin;
    rmSync(dir, { recursive: true, force: true });
  });

  const fake = join(dir, 'slow-cli.mjs');
  const logFile = join(dir, 'starts.log');
  writeFileSync(
    fake,
    `import { appendFileSync } from 'node:fs';\n` +
    `appendFileSync(${JSON.stringify(logFile)}, 'start\\n');\n` +
    `await new Promise((r) => setTimeout(r, 5000));\n` +
    `console.log('late');\n`,
  );
  process.env.ADLC_CLI_BIN = fake;

  const countStarts = () => (
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).length
      : 0
  );

  const input = new PassThrough();
  const output = new PassThrough();
  const responses = collectResponses(output);

  const done = runStdioServer({ input, output, maxConcurrency: 1, maxInflight: 4 });
  const call = (id) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'adlc_gate', arguments: { gate: 'spec-lint' } },
  });
  input.write(`${JSON.stringify(call(1))}\n`);
  input.write(`${JSON.stringify(call(2))}\n`);
  input.write(`${JSON.stringify(call(3))}\n`);

  await waitForCondition(() => countStarts() >= 1);
  const started = Date.now();
  process.emit('SIGHUP');
  await done;
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 3000, `expected prompt abort, took ${elapsed}ms`);
  assert.equal(countStarts(), 1, 'queued requests in waitQueue must never spawn post-abort');
  assert.equal(responses.length, 0, 'no responses should be emitted post-abort');
});

test('runStdioServer resolves immediately when given an already-aborted AbortSignal', async () => {
  const ac = new AbortController();
  ac.abort();

  const input = new PassThrough();
  const output = new PassThrough();
  const started = Date.now();
  await runStdioServer({ input, output, signal: ac.signal });
  assert.ok(Date.now() - started < 1000);
});

test('runStdioServer handles input stream error by draining waitQueue and killing active child', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-input-err-'));
  const prevBin = process.env.ADLC_CLI_BIN;
  t.after(() => {
    if (prevBin === undefined) delete process.env.ADLC_CLI_BIN;
    else process.env.ADLC_CLI_BIN = prevBin;
    rmSync(dir, { recursive: true, force: true });
  });

  const fake = join(dir, 'slow-cli.mjs');
  const logFile = join(dir, 'starts.log');
  writeFileSync(
    fake,
    `import { appendFileSync } from 'node:fs';\n` +
    `appendFileSync(${JSON.stringify(logFile)}, 'start\\n');\n` +
    `await new Promise((r) => setTimeout(r, 5000));\n`,
  );
  process.env.ADLC_CLI_BIN = fake;

  const countStarts = () => (
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).length
      : 0
  );

  const input = new PassThrough();
  const output = new PassThrough();
  const done = runStdioServer({ input, output, maxConcurrency: 1, maxInflight: 4 });
  const call = (id) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'adlc_gate', arguments: { gate: 'spec-lint' } },
  });
  input.write(`${JSON.stringify(call(1))}\n`);
  input.write(`${JSON.stringify(call(2))}\n`);

  await waitForCondition(() => countStarts() >= 1);
  const started = Date.now();
  input.emit('error', new Error('broken pipe'));
  await done;

  assert.ok(Date.now() - started < 3000, 'input error must abort active child and drain waitQueue');
  assert.equal(countStarts(), 1);
});
