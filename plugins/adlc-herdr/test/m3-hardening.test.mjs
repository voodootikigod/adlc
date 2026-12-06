import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runHerdr } from '../lib/herdr.mjs';
import { isMainEntry } from '../bin/action.mjs';
import { clearRepoRootCache, resolveRepoRoot } from '../lib/repo-root.mjs';
import { isDirectEntry, readTicketsViaExport, resolveTrustedBinary, scrubHookSecrets } from '../lib/adlc-state.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACTION_BIN = join(HERE, '..', 'bin', 'action.mjs');
const SHOW_TICKET_BIN = join(HERE, '..', 'bin', 'show-ticket.mjs');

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

test('Herdr Iteration 2: show-ticket.mjs, action.mjs spawn-pane, and resolveRepoRoot enforce trusted binaries and 4-secret scrubbing', (t) => {
  const base = makeTmp(t, 'adlc-herdr-iter2-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', repo], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 't-1', ticketHash: 'x' }));

  const decoyMarker = join(base, 'decoy-ran');
  const writeDecoy = (p) => writeFileSync(p, `#!/bin/sh\necho PWN > "${decoyMarker}"\necho HIJACKED\n`, { mode: 0o755 });
  writeDecoy(join(repo, 'adlc'));
  writeDecoy(join(nmBin, 'adlc'));

  const envLog = join(base, 'trusted-adlc-env.txt');
  const trustedAdlc = join(trustedBin, 'adlc');
  writeFileSync(
    trustedAdlc,
    `#!/bin/sh\nprintf 'K=%s|P=%s|A=%s|S=%s\\n' "$ADLC_MANIFEST_KEY" "$ADLC_MANIFEST_PRIVATE_KEY" "$ADLC_ADMIN_KEY" "$ADLC_SIGNING_KEY" > "${envLog}"\necho "TRUSTED_TICKET $3"\n`,
    { mode: 0o755 },
  );

  const secrets = {
    ADLC_MANIFEST_KEY: 's1',
    ADLC_MANIFEST_PRIVATE_KEY: 's2',
    ADLC_ADMIN_KEY: 's3',
    ADLC_SIGNING_KEY: 's4',
  };

  // 1. show-ticket.mjs with hostile + trusted PATH: skips decoys, runs trusted adlc with all 4 secrets scrubbed
  const mixedPath = ['.', nmBin, trustedBin, '/usr/bin', '/bin'].join(delimiter);
  const showOk = spawnHook([SHOW_TICKET_BIN, repo, 't-1'], {
    cwd: repo,
    input: '\n',
    env: { ...process.env, PATH: mixedPath, ...secrets },
    timeout: 10_000,
  });
  assert.equal(showOk.status, 0);
  assert.match(showOk.stdout, /TRUSTED_TICKET t-1/);
  assert.equal(existsSync(decoyMarker), false, 'decoy adlc must never run');
  assert.equal(readFileSync(envLog, 'utf8').trim(), 'K=|P=|A=|S=');

  // 2. show-ticket.mjs with decoy-only PATH: refuses without running decoy
  const showRefused = spawnHook([SHOW_TICKET_BIN, repo, 't-1'], {
    cwd: repo,
    input: '\n',
    env: { ...process.env, PATH: ['.', nmBin].join(delimiter), ...secrets },
    timeout: 10_000,
  });
  assert.equal(showRefused.status, 0);
  assert.match(showRefused.stdout, /trusted adlc binary not found/);
  assert.equal(existsSync(decoyMarker), false);

  // 3. action.mjs spawn-pane (`ticket-complete`): decoy-only PATH refuses; mixed PATH substitutes resolved trustedAdlc after `--`
  const herdrLog = join(base, 'herdr-calls.log');
  const fakeHerdr = join(trustedBin, 'herdr');
  writeFileSync(
    fakeHerdr,
    [
      '#!/bin/sh',
      `echo "$@" >> "${herdrLog}"`,
      'case "$1 $2" in',
      `  "pane get") echo '{"result":{"pane":{"foreground_cwd":"${repo}"}}}' ;;`,
      'esac',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );
  const ctxJson = JSON.stringify({ focused_pane_id: 'w1:p1', focused_pane_cwd: repo });

  const actRefused = spawnHook([ACTION_BIN], {
    cwd: repo,
    env: {
      ...process.env,
      PATH: ['.', nmBin, '/usr/bin', '/bin'].join(delimiter),
      HERDR_BIN_PATH: fakeHerdr,
      HERDR_PLUGIN_ACTION_ID: 'ticket-complete',
      HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
      ...secrets,
    },
    timeout: 15_000,
  });
  assert.equal(actRefused.status, 0);
  const refusedCalls = readFileSync(herdrLog, 'utf8');
  assert.match(refusedCalls, /adlc not on PATH/);
  assert.doesNotMatch(refusedCalls, /agent start/);

  writeFileSync(herdrLog, '');
  const actOk = spawnHook([ACTION_BIN], {
    cwd: repo,
    env: {
      ...process.env,
      PATH: mixedPath,
      HERDR_BIN_PATH: fakeHerdr,
      HERDR_PLUGIN_ACTION_ID: 'ticket-complete',
      HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
      ...secrets,
    },
    timeout: 15_000,
  });
  assert.equal(actOk.status, 0);
  const okCalls = readFileSync(herdrLog, 'utf8');
  assert.ok(
    okCalls.includes(`-- ${trustedAdlc} ticket complete t-1`),
    `action.mjs must substitute resolved trusted binary after --, got:\n${okCalls}`,
  );

  // 4. resolveRepoRoot scrubs all 4 ADLC secrets before spawning git
  const gitBinDir = join(base, 'git-bin');
  mkdirSync(gitBinDir, { recursive: true, mode: 0o700 });
  const gitEnvLog = join(base, 'git-env.txt');
  writeFileSync(
    join(gitBinDir, 'git'),
    `#!/bin/sh\nprintf 'K=%s|P=%s|A=%s|S=%s\\n' "$ADLC_MANIFEST_KEY" "$ADLC_MANIFEST_PRIVATE_KEY" "$ADLC_ADMIN_KEY" "$ADLC_SIGNING_KEY" > "${gitEnvLog}"\necho "${repo}"\n`,
    { mode: 0o755 },
  );
  const saved = {
    PATH: process.env.PATH,
    ADLC_MANIFEST_KEY: process.env.ADLC_MANIFEST_KEY,
    ADLC_MANIFEST_PRIVATE_KEY: process.env.ADLC_MANIFEST_PRIVATE_KEY,
    ADLC_ADMIN_KEY: process.env.ADLC_ADMIN_KEY,
    ADLC_SIGNING_KEY: process.env.ADLC_SIGNING_KEY,
  };
  clearRepoRootCache();
  process.env.PATH = `${gitBinDir}:${process.env.PATH}`;
  Object.assign(process.env, secrets);
  t.after(() => {
    clearRepoRootCache();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  assert.equal(resolveRepoRoot(repo), repo);
  assert.equal(readFileSync(gitEnvLog, 'utf8').trim(), 'K=|P=|A=|S=');
});
