// T5-B1 regression tests: MCP server must scrub all 4 canonical trust-root secret env vars
// at module load and inside scrubbedChildEnv (sync callTool + async callToolAsync).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HOOK_SECRET_ENV_VARS } from '@adlc/core';
import { tmp } from '@adlc/core/test-kit';
import { SCRUBBED_SECRET_ENV_VARS, scrubbedChildEnv } from '../lib/mcp-server.mjs';

const MCP_SERVER_URL = pathToFileURL(new URL('../lib/mcp-server.mjs', import.meta.url).pathname).href;

test('SCRUBBED_SECRET_ENV_VARS stays in exact parity with @adlc/core HOOK_SECRET_ENV_VARS', () => {
  assert.deepEqual([...SCRUBBED_SECRET_ENV_VARS].sort(), [...HOOK_SECRET_ENV_VARS].sort());
});

test('scrubbedChildEnv strips all 4 trust-root secret keys without mutating input env', () => {
  const input = {
    PATH: '/usr/bin',
    SAFE_VAR: 'keep-me',
    ADLC_MANIFEST_KEY: 'synth-manifest-key',
    ADLC_MANIFEST_PRIVATE_KEY: 'synth-priv-key',
    ADLC_ADMIN_KEY: 'synth-admin-key',
    ADLC_SIGNING_KEY: 'synth-signing-key',
  };
  const out = scrubbedChildEnv(input);
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(Object.hasOwn(out, name), false, `${name} must be removed from child env`);
    assert.equal(Object.hasOwn(input, name), true, `input env must not be mutated for ${name}`);
  }
  assert.equal(out.PATH, '/usr/bin');
  assert.equal(out.SAFE_VAR, 'keep-me');
});

test('importing mcp-server scrubs process.env and both callTool and callToolAsync leak zero trust-root keys', (t) => {
  const dir = tmp(t, 'adlc-mcp-scrub-');
  const fakeCli = join(dir, 'fake-cli.mjs');
  writeFileSync(
    fakeCli,
    `const names = ${JSON.stringify([...HOOK_SECRET_ENV_VARS])};
const leaked = names.filter((k) => process.env[k] !== undefined);
process.stdout.write(JSON.stringify({ leaked, safe: process.env.SAFE_PASS ?? null }));
`,
  );

  const probeScript = `
    import { callTool, callToolAsync } from ${JSON.stringify(MCP_SERVER_URL)};
    const names = ${JSON.stringify([...HOOK_SECRET_ENV_VARS])};
    const topRemaining = names.filter((k) => process.env[k] !== undefined);
    // Re-inject after import to prove scrubbedChildEnv still protects sync + async spawns even if mutated later.
    for (const k of names) process.env[k] = 'reinjected-' + k;
    const syncOut = JSON.parse(callTool('adlc_gate', { gate: 'rails-guard' }).content[0].text);
    const asyncOut = JSON.parse((await callToolAsync('adlc_gate', { gate: 'rails-guard' })).content[0].text);
    process.stdout.write(JSON.stringify({
      topRemaining,
      syncChild: JSON.parse(syncOut.stdout),
      asyncChild: JSON.parse(asyncOut.stdout),
    }));
  `;

  const raw = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      SAFE_PASS: 'present',
      ADLC_CLI_BIN: fakeCli,
      ADLC_MANIFEST_KEY: 'synth-1',
      ADLC_MANIFEST_PRIVATE_KEY: 'synth-2',
      ADLC_ADMIN_KEY: 'synth-3',
      ADLC_SIGNING_KEY: 'synth-4',
    },
  });

  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed.topRemaining, [], 'module load must delete all 4 trust-root keys from process.env');
  assert.deepEqual(parsed.syncChild, { leaked: [], safe: 'present' });
  assert.deepEqual(parsed.asyncChild, { leaked: [], safe: 'present' });
});
