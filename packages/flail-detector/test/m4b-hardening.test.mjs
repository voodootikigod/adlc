import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLog } from '../lib/parse-log.mjs';
import { analyze } from '../lib/analyze.mjs';

const BIN = resolve(fileURLToPath(import.meta.url), '../../bin/flail-detector.mjs');

test('parseLog splits multi-line JSONL stdout/stderr so repeated-error triggers across differing surrounding lines', () => {
  const jsonl = [
    JSON.stringify({ role: 'tool', stderr: 'Running suite A\nError: ECONNREFUSED 127.0.0.1:5432\nFailed in 12ms\n' }),
    JSON.stringify({ role: 'tool', stdout: 'Running suite B\nError: ECONNREFUSED 127.0.0.1:5432\nFailed in 19ms\n' }),
  ].join('\n');

  const { lines } = parseLog(jsonl);
  assert.ok(lines.includes('Error: ECONNREFUSED 127.0.0.1:5432'));
  assert.equal(lines.filter((l) => l.includes('ECONNREFUSED')).length, 2);

  const res = analyze({ lines, bytes: Buffer.byteLength(jsonl, 'utf8'), scopes: [], maxRepeat: 2, maxBytes: null });
  assert.equal(res.verdict, 'flail');
  assert.ok(res.signals.some((s) => s.type === 'repeated-error'));
});

test('parseLog splits CRLF multi-line JSONL events cleanly so scope-violation detects embedded write paths', () => {
  const jsonl = [
    JSON.stringify({ type: 'assistant', text: 'Starting...\r\nWriting /etc/passwd\r\nDone\r\n' }),
    JSON.stringify({ type: 'assistant', text: 'Finished step 2\r\n' }),
  ].join('\r\n');

  const { lines } = parseLog(jsonl);
  assert.ok(lines.includes('Writing /etc/passwd'));
  assert.ok(lines.every((l) => !l.includes('\r')));

  const res = analyze({ lines, bytes: Buffer.byteLength(jsonl, 'utf8'), scopes: ['src/**'], maxRepeat: 2, maxBytes: null });
  assert.equal(res.verdict, 'flail');
  assert.ok(res.signals.some((s) => s.type === 'scope-violation'));
});

test('parseLog splits multi-line JSON-array string elements and triggers repeated-error', () => {
  const jsonArr = JSON.stringify([
    'Alpha\nError: EACCES permission denied\n',
    'Beta\r\nError: EACCES permission denied\r\n',
  ]);

  const { lines } = parseLog(jsonArr);
  assert.deepEqual(lines, [
    'Alpha',
    'Error: EACCES permission denied',
    'Beta',
    'Error: EACCES permission denied',
  ]);

  const res = analyze({ lines, bytes: Buffer.byteLength(jsonArr, 'utf8'), scopes: [], maxRepeat: 2, maxBytes: null });
  assert.equal(res.verdict, 'flail');
  assert.ok(res.signals.some((s) => s.type === 'repeated-error'));
});

test('parseLog strips CR on plain-text CRLF logs', () => {
  const { lines } = parseLog('line1\r\nline2\r\n');
  assert.deepEqual(lines, ['line1', 'line2', '']);
});

test('CLI exits 2 (flail) on multi-line JSONL log with repeated error inside differing stdout', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flail-multiline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, 'session.jsonl');
  writeFileSync(
    logFile,
    [
      JSON.stringify({ role: 'tool', output: 'Attempt 1\nTypeError: Cannot read properties of undefined\n' }),
      JSON.stringify({ role: 'tool', output: 'Attempt 2\nTypeError: Cannot read properties of undefined\n' }),
    ].join('\n') + '\n',
  );

  const res = spawnSync(process.execPath, [BIN, logFile, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
  });
  assert.equal(res.status, 2, `expected exit 2, got ${res.status}: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.verdict, 'flail');
  assert.ok(parsed.signals.some((s) => s.type === 'repeated-error'));
});

test('parseLog handles 200,000-element nested content array without spread RangeError', () => {
  const items = Array.from({ length: 200_000 }, () => ({ type: 'text', text: 'ok' }));
  const payload = `${JSON.stringify({ content: items })}\n`;
  const { lines } = parseLog(payload);
  assert.equal(lines.length, 200_000);
  assert.equal(lines[0], 'ok');
  assert.equal(lines[199_999], 'ok');
});

