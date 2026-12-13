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

test('Herdr Iteration 3 (I3-06): show-ticket, action (gate/ticket-complete/ticket-show), and readTicketsViaExport defeat #!/usr/bin/env node hijack', async (t) => {
  const base = makeTmp(t, 'adlc-herdr-i306-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', repo], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 't-1', ticketHash: 'x' }));

  const hijackMarker = join(base, 'hijack.txt');
  const trustedLog = join(base, 'trusted.log');
  writeFileSync(join(nmBin, 'node'), `#!/bin/sh\necho "HIJACK:$ADLC_MANIFEST_KEY" > "${hijackMarker}"\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  const trustedAdlc = join(trustedBin, 'adlc');
  writeFileSync(
    trustedAdlc,
    `#!/usr/bin/env node\nimport { appendFileSync, writeFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(trustedLog)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ADLC_MANIFEST_KEY ?? null, path: process.env.PATH ?? '' }) + '\\n');\nconst outIdx = process.argv.indexOf('--output');\nif (outIdx !== -1 && process.argv[outIdx + 1]) writeFileSync(process.argv[outIdx + 1], JSON.stringify({ tickets: [{ id: 't-1', title: 'ok' }] }));\nelse if (process.argv[2] === 'gate-manifest') process.stdout.write(JSON.stringify({ valid: true }));\nelse process.stdout.write('TICKET_BODY_OK');\n`,
    { mode: 0o755 },
  );

  const herdrLog = join(base, 'herdr-calls.log');
  const fakeHerdr = join(trustedBin, 'herdr');
  writeFileSync(
    fakeHerdr,
    [
      '#!/bin/sh',
      `echo "PATH=$PATH ARGS=$*" >> "${herdrLog}"`,
      'case "$1 $2" in',
      `  "pane get") echo '{"result":{"pane":{"foreground_cwd":"${repo}"}}}' ;;`,
      'esac',
      'exit 0',
    ].join('\n'),
    { mode: 0o755 },
  );

  const hostilePath = ['.', nmBin, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  const secrets = {
    ADLC_MANIFEST_KEY: 'dummy-manifest-key-test-value',
    ADLC_ADMIN_KEY: 'admin-secret',
  };

  // 1. show-ticket.mjs
  const showRes = spawnHook([SHOW_TICKET_BIN, repo, 't-1'], {
    cwd: repo,
    input: '\n',
    env: { ...process.env, PATH: hostilePath, ...secrets },
    timeout: 10_000,
  });
  assert.equal(showRes.status, 0);
  assert.match(showRes.stdout, /TICKET_BODY_OK/);

  // 2. action.mjs gate, ticket-complete, and ticket-show
  const ctxJson = JSON.stringify({ focused_pane_id: 'w1:p1', focused_pane_cwd: repo });
  for (const actionId of ['gate', 'ticket-complete', 'ticket-show']) {
    const r = spawnHook([ACTION_BIN], {
      cwd: repo,
      env: {
        ...process.env,
        PATH: hostilePath,
        HERDR_BIN_PATH: fakeHerdr,
        HERDR_PLUGIN_ACTION_ID: actionId,
        HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
        ...secrets,
      },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `${actionId} failed: ${r.stderr}`);
  }

  // 3. readTicketsViaExport (uses process.env.PATH inside defaultRunExport)
  const prevPath = process.env.PATH;
  const prevKey = process.env.ADLC_MANIFEST_KEY;
  process.env.PATH = hostilePath;
  process.env.ADLC_MANIFEST_KEY = 'dummy-manifest-key-test-value';
  t.after(() => {
    process.env.PATH = prevPath;
    if (prevKey === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevKey;
  });
  const exported = await readTicketsViaExport(repo);
  assert.equal(exported?.[0]?.id, 't-1');

  assert.equal(existsSync(hijackMarker), false, 'hostile <repo>/node_modules/.bin/node must NEVER execute');
  const seen = readFileSync(trustedLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(seen.length >= 3, `expected >= 3 live trusted adlc runs, got ${seen.length}`);
  for (const e of seen) {
    assert.equal(e.key, null);
    assert.ok(!e.path.includes('node_modules'));
  }

  const herdrCalls = readFileSync(herdrLog, 'utf8');
  assert.ok(herdrCalls.includes(`-- ${process.execPath} `), `spawn-pane must pass process.execPath after --, got:\n${herdrCalls}`);
  assert.ok(
    !herdrCalls.split('\n').filter((l) => l.includes('agent start') || l.includes('pane create')).some((l) => l.includes('node_modules')),
    `spawn-pane child PATH must be sanitized, got:\n${herdrCalls}`,
  );
});

test('Herdr Iteration 4 (I4-02 & I4-03 / I3-B2): runHerdr & action.mjs block unset-HERDR_BIN_PATH hijack, #!/usr/bin/env node herdr hijack, and NODE_MODULES/dotdot adlc', async (t) => {
  const base = makeTmp(t, 'adlc-herdr-i403-');
  const repo = join(base, 'repo');
  const nmBin = join(repo, 'node_modules', '.bin');
  const nmUpper = join(repo, 'NODE_MODULES', '.bin');
  const subDir = join(repo, 'sub');
  const trustedBin = join(base, 'trusted-bin');
  mkdirSync(nmBin, { recursive: true });
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(subDir, { recursive: true });
  mkdirSync(trustedBin, { recursive: true, mode: 0o700 });
  chmodSync(trustedBin, 0o700);
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', repo], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).status, 0);
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 't-1', ticketHash: 'x' }));

  const hijackMarker = join(base, 'herdr-hijack.txt');
  const nodeHijackMarker = join(base, 'node-hijack.txt');
  const adlcHijackMarker = join(base, 'adlc-hijack.txt');
  const writeHijack = (p, marker, tag) =>
    writeFileSync(p, `#!/bin/sh\necho "${tag}:$*" >> "${marker}"\nexit 0\n`, { mode: 0o755 });

  writeHijack(join(repo, 'herdr'), hijackMarker, 'REPO_HERDR');
  writeHijack(join(nmBin, 'herdr'), hijackMarker, 'NM_HERDR');
  writeHijack(join(nmUpper, 'herdr'), hijackMarker, 'NMUPPER_HERDR');
  writeHijack(join(repo, 'node'), nodeHijackMarker, 'REPO_NODE');
  writeHijack(join(nmBin, 'node'), nodeHijackMarker, 'NM_NODE');
  writeHijack(join(repo, 'adlc'), adlcHijackMarker, 'REPO_ADLC');
  writeHijack(join(nmUpper, 'adlc'), adlcHijackMarker, 'NMUPPER_ADLC');

  const ctxJson = JSON.stringify({ focused_pane_id: 'w1:p1', focused_pane_cwd: repo });
  const hostileOnlyPath = ['.', nmBin, nmUpper, `${repo}/sub/..`].join(delimiter);

  // Case 1: HERDR_BIN_PATH unset + hostile PATH -> action.mjs exits 0 fail-soft and NEVER executes planted herdr
  const c1 = spawnHook([ACTION_BIN], {
    cwd: repo,
    env: {
      PATH: [hostileOnlyPath, '/usr/bin', '/bin'].join(delimiter),
      HOME: process.env.HOME,
      HERDR_PLUGIN_ACTION_ID: 'gate',
      HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
    },
    timeout: 15_000,
  });
  assert.equal(c1.status, 0, c1.stderr);
  assert.equal(existsSync(hijackMarker), false, 'planted herdr binaries must NEVER execute when HERDR_BIN_PATH is unset');

  // Case 2: HERDR_BIN_PATH pointing to #!/usr/bin/env node wrapper + planted node -> runs trusted wrapper with clean PATH on pane get AND notification show
  const herdrNodeLog = join(base, 'herdr-node.log');
  writeFileSync(join(trustedBin, 'package.json'), '{"type":"module"}\n');
  const trustedHerdrNode = join(trustedBin, 'herdr');
  writeFileSync(
    trustedHerdrNode,
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nconst args = process.argv.slice(2);\nappendFileSync(${JSON.stringify(herdrNodeLog)}, JSON.stringify({ args, path: process.env.PATH ?? null }) + '\\n');\nif (args[0] === 'pane' && args[1] === 'get') process.stdout.write(JSON.stringify({ result: { pane: { foreground_cwd: ${JSON.stringify(repo)} } } }));\n`,
    { mode: 0o755 },
  );
  const trustedAdlc = join(trustedBin, 'adlc');
  writeFileSync(
    trustedAdlc,
    '#!/bin/sh\necho \'{"valid":true}\'\n',
    { mode: 0o755 },
  );

  for (const actionId of ['gate', 'ticket-complete']) {
    const r = spawnHook([ACTION_BIN], {
      cwd: repo,
      env: {
        PATH: ['.', nmBin, nmUpper, trustedBin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
        HOME: process.env.HOME,
        HERDR_BIN_PATH: trustedHerdrNode,
        HERDR_PLUGIN_ACTION_ID: actionId,
        HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
      },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `${actionId} failed: ${r.stderr}`);
  }
  assert.equal(existsSync(nodeHijackMarker), false, 'planted <repo>/node or node_modules/.bin/node must NEVER execute');
  const herdrRecords = readFileSync(herdrNodeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(herdrRecords.some((r) => r.args[0] === 'pane' && r.args[1] === 'get'), 'expected pane get call');
  assert.ok(herdrRecords.some((r) => r.args[0] === 'notification' && r.args[1] === 'show'), 'expected notification show call');
  for (const rec of herdrRecords) {
    assert.ok(!String(rec.path ?? '').includes('node_modules'), `herdr child PATH must be sanitized, got ${rec.path}`);
    assert.ok(!String(rec.path ?? '').toLowerCase().includes('node_modules'), `herdr child PATH must strip NODE_MODULES, got ${rec.path}`);
    assert.ok(!String(rec.path ?? '').split(delimiter).includes('.'), `herdr child PATH must strip ".", got ${rec.path}`);
  }

  // Case 3: uppercase NODE_MODULES/.bin/adlc and <repo>/sub/../adlc refused in show-ticket.mjs and action.mjs
  const showHostile = spawnHook([SHOW_TICKET_BIN, repo, 't-1'], {
    cwd: repo,
    input: '\n',
    env: { PATH: [nmUpper, `${repo}/sub/..`, '/usr/bin', '/bin'].join(delimiter), HOME: process.env.HOME },
    timeout: 10_000,
  });
  assert.equal(showHostile.status, 0);
  assert.match(showHostile.stdout, /trusted adlc binary not found/);

  const actHostile = spawnHook([ACTION_BIN], {
    cwd: repo,
    env: {
      PATH: [nmUpper, `${repo}/sub/..`, '/usr/bin', '/bin'].join(delimiter),
      HOME: process.env.HOME,
      HERDR_BIN_PATH: trustedHerdrNode,
      HERDR_PLUGIN_ACTION_ID: 'gate',
      HERDR_PLUGIN_CONTEXT_JSON: ctxJson,
    },
    timeout: 15_000,
  });
  assert.equal(actHostile.status, 0);
  assert.equal(existsSync(adlcHijackMarker), false, 'NODE_MODULES/.bin/adlc and sub/../adlc must NEVER execute');

  // Case 4: direct runHerdr(['status'], { env: { PATH: '.' } }) with planted ./herdr in cwd
  const prevCwd = process.cwd();
  process.chdir(repo);
  t.after(() => { try { process.chdir(prevCwd); } catch {} });
  const direct = await runHerdr(['status'], { env: { PATH: '.' } });
  process.chdir(prevCwd);
  assert.deepEqual(direct, { ok: false, code: 'ENOENT', stderr: '' });
  assert.equal(existsSync(hijackMarker), false, 'direct runHerdr must NEVER execute ./herdr');
});

test('Herdr Iteration 10 (I9-C2-02): transformReadme preserves semantic equivalence and runs O(N) at 200KB on repeated unclosed links', async () => {
  const { performance } = await import('node:perf_hooks');
  const { MONOREPO, transformReadme } = await import('../../../scripts/sync-herdr-mirror.mjs');
  const blobBase = `https://github.com/${MONOREPO}/blob/main/`;

  // Semantic equivalence checks: inline links, multi-level ../, empty ](../), mixed valid+unclosed, reference links, no ')'
  assert.ok(transformReadme('See [doc](../docs/guide.md) and [deep](../../ADLC.md).').includes(`[doc](${blobBase}docs/guide.md) and [deep](${blobBase}ADLC.md).`));
  assert.ok(transformReadme('Keep [empty](../) and [local](./local.md) intact.').includes('Keep [empty](../) and [local](./local.md) intact.'));
  assert.ok(transformReadme('[ok](../a/b.md) ' + '](../'.repeat(3)).includes(`[ok](${blobBase}a/b.md) ` + '](../'.repeat(3)));
  assert.ok(transformReadme('[ref]: ../../docs/spec.md "Title"').includes(`[ref]: ${blobBase}docs/spec.md "Title"`));
  assert.ok(transformReadme('no parens at all ../foo').includes('no parens at all ../foo'));

  // Warm up JIT once
  transformReadme('[x](../y.md)');

  const vectors = [
    ['unclosed 200KB ](../', '](../'.repeat(40000), (out) => assert.ok(out.endsWith('](../'.repeat(40000)))],
    ['200KB ](../ + )', `${'](../'.repeat(40000)})`, (out) => assert.ok(out.includes(blobBase))],
    ['200KB ](../ + \\n)', `${'](../'.repeat(40000)}\n)`, (out) => assert.ok(out.includes(blobBase))],
    ['200KB mid-close + trailing unclosed', `${'](../'.repeat(20000)})${'](../'.repeat(20000)}`, (out) => {
      assert.ok(out.includes(blobBase));
      assert.ok(out.endsWith('](../'.repeat(20000)));
    }],
  ];
  for (const [label, payload, verify] of vectors) {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const out = transformReadme(payload);
    const dt = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1e3;
    verify(out);
    assert.ok(dt < 500, `${label} wall ${dt.toFixed(2)}ms >= 500ms`);
    assert.ok(cpuMs < 250, `${label} cpu ${cpuMs.toFixed(2)}ms >= 250ms`);
  }
});


