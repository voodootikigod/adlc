import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(PKG_DIR, 'bin', 'model-router.mjs');

function makeFixture(t, railContent) {
  const root = mkdtempSync(join(tmpdir(), 'adlc-mr-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 1;\n', 'utf8');
  writeFileSync(join(root, 'test', 'rail.test.mjs'), railContent, 'utf8');
  const ticketsPath = join(root, 'tickets.json');
  writeFileSync(
    ticketsPath,
    JSON.stringify({
      tickets: [
        {
          id: 'T-ROOT-1',
          title: 'Root density check',
          status: 'todo',
          scope: ['src/app.mjs'],
          rails: ['test/rail.test.mjs'],
        },
      ],
    }),
    'utf8'
  );
  return { root, ticketsPath };
}

describe('model-router CLI --root flag', () => {
  it('discounts a zero-assertion rail file below floor and exits 2 when --root is passed', (t) => {
    const { root, ticketsPath } = makeFixture(t, '// zero assertions\nexport const noop = () => {};\n');
    const res = spawnSync(
      process.execPath,
      [BIN, '--tickets', ticketsPath, '--floor', '0.5', '--root', root, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(res.status, 2, res.stderr);
    const body = JSON.parse(res.stdout);
    assert.equal(body.p3Findings.length, 1);
    assert.equal(body.assignments[0].railDensity, 0);
  });

  it('passes (exit 0) with --root when the rail file contains real assertions', (t) => {
    const { root, ticketsPath } = makeFixture(
      t,
      "import assert from 'node:assert/strict';\nassert.equal(1, 1);\nassert.ok(true);\n"
    );
    const res = spawnSync(
      process.execPath,
      [BIN, '--tickets', ticketsPath, '--floor', '0.5', '--root', root, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(res.status, 0, res.stderr);
    const body = JSON.parse(res.stdout);
    assert.equal(body.p3Findings.length, 0);
    assert.ok(body.assignments[0].railDensity >= 0.5);
  });

  it('omitting --root preserves glob-ratio railDensity (exit 0 on zero-assertion rail fixture)', (t) => {
    const { ticketsPath } = makeFixture(t, '// zero assertions\nexport const noop = () => {};\n');
    const res = spawnSync(
      process.execPath,
      [BIN, '--tickets', ticketsPath, '--floor', '0.5', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(res.status, 0, res.stderr);
    const body = JSON.parse(res.stdout);
    assert.equal(body.p3Findings.length, 0);
    assert.equal(body.assignments[0].railDensity, 1);
  });

  it('rejects empty --root "" with exit 1 via opError', (t) => {
    const { ticketsPath } = makeFixture(t, 'assert.ok(true);\n');
    const res = spawnSync(
      process.execPath,
      [BIN, '--tickets', ticketsPath, '--root', '   '],
      { encoding: 'utf8' }
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /--root requires a non-empty directory path/);
  });
});
