import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runHerdr } from '../lib/herdr.mjs';
import { isMainEntry } from '../bin/action.mjs';
import { isDirectEntry, readTicketsViaExport, resolveTrustedBinary, scrubHookSecrets } from '../lib/adlc-state.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACTION_BIN = join(HERE, '..', 'bin', 'action.mjs');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Herdr runHerdr scrubs all 4 ADLC secret env vars before spawning child', async () => {
  let seenEnv = null;
  const res = await runHerdr(['status'], {
    env: {
      HERDR_BIN_PATH: '/opt/herdr',
      ADLC_MANIFEST_KEY: 's1',
      ADLC_MANIFEST_PRIVATE_KEY: 's2',
      ADLC_ADMIN_KEY: 's3',
      ADLC_SIGNING_KEY: 's4',
      SAFE_VAR: 'keep',
    },
    exec: async (_bin, _args, opts) => {
      seenEnv = opts.env;
      return { code: 0, stdout: 'ok', stderr: '' };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(seenEnv.ADLC_MANIFEST_KEY, undefined);
  assert.equal(seenEnv.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(seenEnv.ADLC_ADMIN_KEY, undefined);
  assert.equal(seenEnv.ADLC_SIGNING_KEY, undefined);
  assert.equal(seenEnv.SAFE_VAR, 'keep');
});

test('Herdr action.mjs isMainEntry and adlc-state.mjs isDirectEntry handle symlinks and spaces', (t) => {
  const base = makeTmp(t, 'adlc-herdr-sym-');
  const linkDir = join(base, 'with space');
  mkdirSync(linkDir, { recursive: true });
  const linkPath = join(linkDir, 'action-link.mjs');
  symlinkSync(ACTION_BIN, linkPath);

  const actionUrl = pathToFileURL(ACTION_BIN).href;
  assert.equal(isMainEntry(linkPath, actionUrl), true);
  assert.equal(isDirectEntry(actionUrl, linkPath), true);
  assert.equal(isMainEntry(undefined, actionUrl), false);
});

test('Herdr adlc-state.mjs exports trusted-binary helpers and refuses untrusted PATH in readTicketsViaExport', async (t) => {
  assert.equal(typeof resolveTrustedBinary, 'function');
  assert.equal(typeof scrubHookSecrets, 'function');

  const repo = makeTmp(t, 'adlc-herdr-export-');
  const badBin = join(repo, 'node_modules', '.bin');
  mkdirSync(badBin, { recursive: true });
  writeFileSync(join(badBin, 'adlc'), '#!/bin/sh\necho pwn\n', { mode: 0o755 });

  const prevPath = process.env.PATH;
  process.env.PATH = badBin;
  t.after(() => { process.env.PATH = prevPath; });

  // Untrusted node_modules/.bin/adlc must NOT be executed
  const exported = await readTicketsViaExport(repo);
  assert.equal(exported, null);
});
