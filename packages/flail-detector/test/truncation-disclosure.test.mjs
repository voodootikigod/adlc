import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@adlc/core';

const BIN = resolve(fileURLToPath(new URL('../bin/flail-detector.mjs', import.meta.url)));
const MAX_LOG_READ_BYTES = 16 * 1024 * 1024;

function makeOversizedLog(path, tailText) {
  const fd = openSync(path, 'w');
  try {
    const tail = Buffer.from(tailText, 'utf8');
    // Sparse file exceeding MAX_LOG_READ_BYTES so the tail slice starts at offset > 0.
    writeSync(fd, Buffer.from('head-marker\n'), 0, 12, 0);
    writeSync(fd, tail, 0, tail.length, MAX_LOG_READ_BYTES + 128);
  } finally {
    closeSync(fd);
  }
  const full = readFileSync(path);
  return {
    totalBytes: full.length,
    tailHash: sha256(full.subarray(full.length - MAX_LOG_READ_BYTES).toString('utf8')),
  };
}

test('flail-detector discloses truncation in stderr, JSON, human output, and recorded manifest entry', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flail-trunc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const bigLog = join(dir, 'big.log');
  const { totalBytes, tailHash } = makeOversizedLog(bigLog, '\nstep 1 ok\nstep 2 ok\n');

  const jsonRun = spawnSync(
    process.execPath,
    [BIN, bigLog, '--json', '--record', '--ticket', 'T-TRUNC'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, ADLC_MANIFEST_KEY: 'test-key' } },
  );
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  assert.equal(
    jsonRun.stderr.trim(),
    `flail-detector: warning: log file (${totalBytes} bytes) exceeded ${MAX_LOG_READ_BYTES}-byte limit; analyzed and hashed trailing ${MAX_LOG_READ_BYTES} bytes only`,
  );
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.verdict, 'clean');
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.analyzedBytes, MAX_LOG_READ_BYTES);

  const manifestLines = readFileSync(join(dir, '.adlc', 'manifest.jsonl'), 'utf8').trim().split('\n');
  const entry = JSON.parse(manifestLines.at(-1));
  assert.equal(entry.truncated, true);
  assert.equal(entry.analyzedBytes, MAX_LOG_READ_BYTES);
  assert.equal(entry.logHashScope, 'tail');
  assert.equal(entry.logHash, tailHash);

  const humanRun = spawnSync(process.execPath, [BIN, bigLog], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: '' },
  });
  assert.equal(humanRun.status, 0, humanRun.stderr);
  assert.match(humanRun.stderr, /exceeded 16777216-byte limit; analyzed and hashed trailing 16777216 bytes only/);
  assert.match(humanRun.stdout, /truncated: analyzed trailing 16777216 bytes only/);

  const smallLog = join(dir, 'small.log');
  writeFileSync(smallLog, 'step 1 ok\n');
  const smallRun = spawnSync(process.execPath, [BIN, smallLog, '--json', '--record', '--ticket', 'T-SMALL'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: 'test-key' },
  });
  assert.equal(smallRun.status, 0, smallRun.stderr);
  assert.equal(smallRun.stderr, '');
  const smallParsed = JSON.parse(smallRun.stdout);
  assert.equal(Object.hasOwn(smallParsed, 'truncated'), false);
  assert.equal(Object.hasOwn(smallParsed, 'analyzedBytes'), false);
  const smallEntry = JSON.parse(readFileSync(join(dir, '.adlc', 'manifest.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(Object.hasOwn(smallEntry, 'truncated'), false);
  assert.equal(Object.hasOwn(smallEntry, 'logHashScope'), false);
  const smallHumanRun = spawnSync(process.execPath, [BIN, smallLog], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: '' },
  });
  assert.equal(smallHumanRun.status, 0, smallHumanRun.stderr);
  assert.doesNotMatch(smallHumanRun.stdout, /truncated:/);
});
