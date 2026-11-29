import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHooks } from '../../../scripts/build-hooks.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('compiled plugins/adlc-herdr/lib/adlc-state.mjs matches lib/src/adlc-state.mjs via build-hooks.mjs', () => {
  const rel = 'plugins/adlc-herdr/lib/adlc-state.mjs';
  const built = buildHooks({ root: REPO_ROOT, write: false });
  assert.ok(
    Buffer.from(readFileSync(join(REPO_ROOT, rel))).equals(built.bundles[rel]),
    `${rel} drifted from lib/src/adlc-state.mjs; run node scripts/build-hooks.mjs`,
  );
});
