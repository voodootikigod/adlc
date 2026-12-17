import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPackagingProblems } from '../lib/release-packaging.mjs';

describe('release-packaging mutation kills', () => {
  it('parses bin scripts starting with a #! hashbang line', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rel-pkg-hb-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const pkgsDir = join(dir, 'packages');
    const pluginsDir = join(dir, 'plugins');
    const demoDir = join(pkgsDir, 'demo');
    mkdirSync(join(demoDir, 'bin'), { recursive: true });
    mkdirSync(pluginsDir, { recursive: true });
    writeFileSync(
      join(demoDir, 'package.json'),
      JSON.stringify({ name: '@adlc/demo', type: 'module', bin: { demo: './bin/cli.mjs' } }),
    );
    writeFileSync(join(demoDir, 'bin', 'cli.mjs'), "#!/usr/bin/env node\nimport './helper.mjs';\n");
    writeFileSync(join(demoDir, 'bin', 'helper.mjs'), 'export const ok = 1;\n');

    const res = findPackagingProblems({
      packagesDir: pkgsDir,
      pluginsDir,
      packImpl: () => JSON.stringify([{
        files: [
          { path: 'package.json' },
          { path: 'bin/cli.mjs' },
          { path: 'bin/helper.mjs' },
        ],
      }]),
    });
    assert.equal(res.unconsultable.length, 0);
    assert.equal(res.problems.length, 0);
    assert.deepEqual(res.consulted, ['@adlc/demo']);
  });
});
