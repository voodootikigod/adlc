import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runForecast } from '../lib/forecast.mjs';

const BIN = resolve(fileURLToPath(new URL('../bin/merge-forecast.mjs', import.meta.url)));

test('runForecast warns and does not fall through when explicit graphCouplingFile is missing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mf-missing-gc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  mkdirSync(join(dir, 'src', 'a'), { recursive: true });
  mkdirSync(join(dir, 'src', 'b'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a', 'a.mjs'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'src', 'b', 'b.mjs'), 'export const b = 2;\n');
  writeFileSync(join(dir, '.adlc', 'graph-coupling.json'), JSON.stringify({
    fileCoupling: { 'src/a/a.mjs|src/b/b.mjs': 0.99 },
  }));

  const missingPath = join(dir, 'does-not-exist.json');
  const tickets = [
    { id: 'T1', title: 'A', scope: ['src/a/**'] },
    { id: 'T2', title: 'B', scope: ['src/b/**'] },
  ];

  const result = await runForecast({
    tickets,
    root: dir,
    graphCouplingFile: missingPath,
  });

  assert.equal(result.signalsEvaluated.graphCoupling, false);
  assert.ok(
    result.warnings.includes(`graph-coupling skipped: explicit file not found: ${missingPath}`),
    `expected explicit missing warning, got ${JSON.stringify(result.warnings)}`,
  );
  assert.equal(result.pairs[0].signal, 'none');
});

test('merge-forecast CLI fails with operational error when --graph-coupling file does not exist', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mf-missing-gc-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ticketsPath = join(dir, 'tickets.json');
  writeFileSync(ticketsPath, JSON.stringify({
    tickets: [
      { id: 'T1', title: 'A', scope: ['src/a/**'] },
      { id: 'T2', title: 'B', scope: ['src/b/**'] },
    ],
  }));

  const missing = spawnSync(
    process.execPath,
    [BIN, '--tickets', ticketsPath, '--graph-coupling', join(dir, 'missing.json')],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(missing.status, 1, `stdout=${missing.stdout} stderr=${missing.stderr}`);
  assert.match(missing.stderr, /--graph-coupling file not found/);

  const empty = spawnSync(
    process.execPath,
    [BIN, '--tickets', ticketsPath, '--graph-coupling', ''],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(empty.status, 1, `stdout=${empty.stdout} stderr=${empty.stderr}`);
  assert.match(empty.stderr, /--graph-coupling file not found/);

  const omitted = spawnSync(
    process.execPath,
    [BIN, '--tickets', ticketsPath, '--json'],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(omitted.status, 0, `stdout=${omitted.stdout} stderr=${omitted.stderr}`);
  assert.equal(JSON.parse(omitted.stdout).signalsEvaluated.graphCoupling, false);

  const validPath = join(dir, 'graph-coupling.json');
  writeFileSync(validPath, JSON.stringify({ fileCoupling: {} }));
  const valid = spawnSync(
    process.execPath,
    [BIN, '--tickets', ticketsPath, '--graph-coupling', validPath, '--json'],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(valid.status, 0, `stdout=${valid.stdout} stderr=${valid.stderr}`);
  assert.equal(JSON.parse(valid.stdout).signalsEvaluated.graphCoupling, true);
});
