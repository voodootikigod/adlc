// F16 regression tests: parallax post-verdict live manifest recording (failing runs
// never write executionWitnessed: true and are rejected by runner assertPhase),
// operational error zero-entry guarantee, and --providers cross-family fan mode.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { runSpecMode, runRouteMode } from '../../lib/parallax/modes.mjs';
import { parseProvidersFlag, expandProviderFanList } from '../../lib/parallax/providers.mjs';
import { assertPhase } from '../../../runner/lib/assertions.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'parallax.mjs');

function runParallax(args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    env: { PATH: process.env.PATH, HOME: cwd, ADLC_MANIFEST_KEY: '', ...env },
  });
}

function writeFakeCli(dir, name, bodyLines) {
  const p = join(dir, name);
  writeFileSync(p, ['#!/usr/bin/env node', ...bodyLines, ''].join('\n'), 'utf8');
  chmodSync(p, 0o755);
  return p;
}

test('failing live spec and route runs exit 2, record executionWitnessed:false/verdict:fail, and fail runner assertPhase', (t) => {
  const dir = tmp(t, 'parallax-fail-verdict-');
  const adlcDir = join(dir, '.adlc');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'test-repo' }));

  const fakeClaudeFail = writeFakeCli(dir, 'fake-claude-fail.mjs', [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  const payload = input.includes('independent readings')",
    "    ? { agreements: [], divergences: [{ point: 'storage', readings: ['sqlite', 'postgres'] }] }",
    "    : { spec: 'store', assumptions: [], decisions: [] };",
    "  process.stdout.write(JSON.stringify({ result: JSON.stringify(payload), usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 } }));",
    '});',
  ]);

  const specFail = runParallax(
    ['--request', 'store data', '--n', '2', '--ticket', 'T-FAIL-SPEC', '--dir', adlcDir, '--json'],
    { cwd: dir, env: { ADLC_PROVIDER: 'claude-cli', ADLC_CLAUDE_CLI: fakeClaudeFail } },
  );
  assert.equal(specFail.status, 2, `failing spec must exit 2: stdout=${specFail.stdout} stderr=${specFail.stderr}`);

  const entriesAfterSpec = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(entriesAfterSpec.length, 1);
  assert.equal(entriesAfterSpec[0].data.executionWitnessed, false);
  assert.equal(entriesAfterSpec[0].data.pass, false);
  assert.equal(entriesAfterSpec[0].data.gate, false);
  assert.equal(entriesAfterSpec[0].data.verdict, 'fail');
  assert.equal(entriesAfterSpec[0].data.score, 1);

  const p1Fail = assertPhase('p1', { dir: adlcDir, ticket: 'T-FAIL-SPEC', cwd: dir, track: 'architectural' });
  assert.equal(p1Fail.ok, false, 'runner P1 architectural assertion must reject failing parallax manifest entry');
  assert.equal((p1Fail.present ?? []).includes('parallax'), false);
  assert.ok(
    (p1Fail.missing ?? []).includes('parallax') || (p1Fail.errors ?? []).some((e) => /parallax/i.test(e)),
    `expected parallax rejection in assertPhase: ${JSON.stringify(p1Fail)}`,
  );

  // Failing route mode also records executionWitnessed: false, verdict: 'fail', equivalent: false
  const fakeCodexRouteFail = writeFakeCli(dir, 'fake-codex-fail.mjs', [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  process.stdout.write(input.includes('semantically equivalent') ? JSON.stringify({ equivalent: false, variants: ['A', 'B'] }) : 'A');",
    '});',
  ]);
  const routeFail = runParallax(
    ['--route', 'pick db?', '--n', '2', '--ticket', 'T-FAIL-ROUTE', '--dir', adlcDir, '--json'],
    { cwd: dir, env: { ADLC_PROVIDER: 'codex-cli', ADLC_CODEX_CLI: fakeCodexRouteFail } },
  );
  assert.equal(routeFail.status, 2, routeFail.stderr);
  const entriesAfterRoute = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(entriesAfterRoute.length, 2);
  assert.equal(entriesAfterRoute[1].data.executionWitnessed, false);
  assert.equal(entriesAfterRoute[1].data.verdict, 'fail');
  assert.equal(entriesAfterRoute[1].data.equivalent, false);
  const p1RouteFail = assertPhase('p1', { dir: adlcDir, ticket: 'T-FAIL-ROUTE', cwd: dir, track: 'architectural' });
  assert.equal(p1RouteFail.ok, false);
  assert.equal((p1RouteFail.present ?? []).includes('parallax'), false);
  assert.ok(
    (p1RouteFail.missing ?? []).includes('parallax') || (p1RouteFail.errors ?? []).some((e) => /parallax/i.test(e)),
    `expected parallax rejection in assertPhase: ${JSON.stringify(p1RouteFail)}`,
  );
});

test('operational error writes zero manifest entries', (t) => {
  const dir = tmp(t, 'parallax-op-err-');
  const adlcDir = join(dir, '.adlc');
  const fakeBadJson = writeFakeCli(dir, 'fake-bad.mjs', [
    "process.stdin.resume(); process.stdin.on('end', () => {",
    "  process.stdout.write(JSON.stringify({ result: JSON.stringify({ bad: true }) }));",
    '});',
  ]);
  const res = runParallax(
    ['--request', 'build', '--n', '2', '--ticket', 'T-OP-ERR', '--dir', adlcDir, '--json'],
    { cwd: dir, env: { ADLC_PROVIDER: 'claude-cli', ADLC_CLAUDE_CLI: fakeBadJson } },
  );
  assert.equal(res.status, 1, `expected operational exit 1, got ${res.status}`);
  assert.equal(existsSync(join(adlcDir, 'manifest.jsonl')), false, 'operational error must write zero manifest entries');
});

test('parseProvidersFlag enforces >=2 distinct vendor families and fails closed on same-family/ambiguous pairs', () => {
  assert.deepEqual(parseProvidersFlag('anthropic,openai'), {
    providers: ['anthropic', 'openai'],
    families: ['anthropic', 'openai'],
  });
  assert.deepEqual(parseProvidersFlag('claude-cli,codex-cli,gemini'), {
    providers: ['claude-cli', 'codex-cli', 'gemini'],
    families: ['anthropic', 'google', 'openai'],
  });
  assert.deepEqual(expandProviderFanList(['anthropic', 'openai'], 4), ['anthropic', 'openai', 'anthropic', 'openai']);
  assert.throws(() => expandProviderFanList(['anthropic', 'openai', 'gemini'], 2), /cannot be smaller/);

  for (const bad of [
    '',
    'anthropic',
    'anthropic,',
    'anthropic,,openai',
    'anthropic,claude-cli',
    'openai,codex-cli',
    'anthropic,anthropic',
    'anthropic,unknown-vendor',
  ]) {
    assert.throws(() => parseProvidersFlag(bad), new RegExp('--providers'), `must reject ${JSON.stringify(bad)}`);
  }
  // agy at tier=mid defaults to Claude Sonnet (anthropic) -> same family as anthropic!
  assert.throws(() => parseProvidersFlag('agy,anthropic', { tier: 'mid', env: {} }), /distinct vendor families/);
});

test('cross-family --providers calls fanProviders, records providers/families, and rejects single-family partial collapse', async (t) => {
  const dir = tmp(t, 'parallax-cross-family-');
  const adlcDir = join(dir, '.adlc');
  const seenFanLists = [];
  const deps = {
    async fanProviders(_opts, providerNames) {
      seenFanLists.push(providerNames);
      return providerNames.map((provider) => ({
        ok: true,
        provider,
        value: JSON.stringify({ spec: 'ok', assumptions: [], decisions: [] }),
      }));
    },
    async complete() {
      return JSON.stringify({ agreements: ['shared'], divergences: [] });
    },
  };

  const res = await runSpecMode('build api', {
    providers: ['anthropic', 'openai'],
    deps,
    env: {},
  });
  assert.deepEqual(seenFanLists, [['anthropic', 'openai']]);
  assert.deepEqual(res.providers, ['anthropic', 'openai']);
  assert.deepEqual(res.families, ['anthropic', 'openai']);
  assert.equal(res.crossFamily, true);
  assert.equal(res.requested, 2);

  // --allow-partial-fan must refuse if surviving readings collapse to 1 family
  const collapsedDeps = {
    async fanProviders(_opts, providerNames) {
      return [
        { ok: true, provider: providerNames[0], value: JSON.stringify({ spec: 'a', assumptions: [], decisions: [] }) },
        { ok: false, provider: providerNames[1], error: 'openai timeout' },
        { ok: true, provider: providerNames[2], value: JSON.stringify({ spec: 'b', assumptions: [], decisions: [] }) },
      ];
    },
    async complete() {
      return JSON.stringify({ agreements: ['shared'], divergences: [] });
    },
  };
  await assert.rejects(
    () => runSpecMode('build api', {
      providers: ['anthropic', 'openai'],
      n: 3,
      allowPartialFan: true,
      deps: collapsedDeps,
      env: {},
    }),
    /collapsed to 1 surviving vendor family/,
  );

  // CLI validation of --providers even under --prompt-only
  const badCli = runParallax(['--request', 'x', '--providers', 'anthropic,claude-cli', '--prompt-only'], { cwd: dir });
  assert.equal(badCli.status, 1);
  assert.match(badCli.stderr, /distinct vendor families/);

  const goodPromptOnly = runParallax(['--request', 'x', '--providers', 'anthropic,openai', '--prompt-only'], { cwd: dir });
  assert.equal(goodPromptOnly.status, 0, goodPromptOnly.stderr);

  // Live CLI cross-family run via claude-cli + codex-cli records crossFamily: true
  const fakeClaude = writeFakeCli(dir, 'fc.mjs', [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  const payload = input.includes('independent readings') ? { agreements: ['ok'], divergences: [] } : { spec: 'ok', assumptions: [], decisions: [] };",
    "  process.stdout.write(JSON.stringify({ result: JSON.stringify(payload) }));",
    '});',
  ]);
  const fakeCodex = writeFakeCli(dir, 'fx.mjs', [
    "process.stdin.resume(); process.stdin.on('end', () => {",
    "  process.stdout.write(JSON.stringify({ spec: 'ok', assumptions: [], decisions: [] }));",
    '});',
  ]);
  const liveCross = runParallax(
    ['--request', 'build feature', '--providers', 'claude-cli,codex-cli', '--ticket', 'T-CROSS-1', '--dir', adlcDir, '--json'],
    { cwd: dir, env: { ADLC_CLAUDE_CLI: fakeClaude, ADLC_CODEX_CLI: fakeCodex } },
  );
  assert.equal(liveCross.status, 0, `stderr=${liveCross.stderr}`);
  const outDoc = JSON.parse(liveCross.stdout);
  assert.deepEqual(outDoc.providers, ['claude-cli', 'codex-cli']);
  assert.deepEqual(outDoc.families, ['anthropic', 'openai']);
  assert.equal(outDoc.crossFamily, true);
  assert.equal(outDoc.gate, true);

  const manifestEntries = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(manifestEntries.length, 1);
  assert.equal(manifestEntries[0].data.crossFamily, true);
  assert.deepEqual(manifestEntries[0].data.families, ['anthropic', 'openai']);
  assert.equal(manifestEntries[0].data.executionWitnessed, true);

  // Passing run satisfies parallax requirement in runner assertPhase
  const p1Pass = assertPhase('p1', { dir: adlcDir, ticket: 'T-CROSS-1', cwd: dir, track: 'architectural' });
  assert.equal(p1Pass.present.includes('parallax'), true, `expected parallax in present: ${JSON.stringify(p1Pass)}`);
  assert.equal(p1Pass.missing.includes('parallax'), false);

  // Route mode with cross-family providers
  const routeRes = await runRouteMode('choose?', [], {
    providers: ['anthropic', 'openai'],
    deps: {
      async fanProviders(_opts, names) {
        return names.map((provider) => ({ ok: true, provider, value: 'yes' }));
      },
      async complete() {
        return JSON.stringify({ equivalent: true, answer: 'yes', variants: [] });
      },
    },
    env: {},
  });
  assert.equal(routeRes.crossFamily, true);
  assert.deepEqual(routeRes.families, ['anthropic', 'openai']);
});

test('runSpecMode and runRouteMode forward custom env positionally to fanProviders, fan, and complete', async () => {
  const customEnv = Object.freeze({ ADLC_MODEL_CHEAP: 'claude-haiku-4-5', SENTINEL: 'custom-env' });
  const seen = [];
  const deps = {
    async fanProviders(_opts, names, envArg) {
      seen.push({ fn: 'fanProviders', envArg });
      return names.map((provider) => ({
        ok: true,
        provider,
        value: JSON.stringify({ spec: 'ok', assumptions: [], decisions: [] }),
      }));
    },
    async fan(_opts, n, envArg) {
      seen.push({ fn: 'fan', envArg });
      return Array.from({ length: n }, () => ({
        ok: true,
        value: JSON.stringify({ spec: 'ok', assumptions: [], decisions: [] }),
      }));
    },
    async complete(opts, envArg) {
      seen.push({ fn: 'complete', envArg });
      return opts.prompt.includes('semantically equivalent')
        ? JSON.stringify({ equivalent: true, answer: 'yes', variants: [] })
        : JSON.stringify({ agreements: ['ok'], divergences: [] });
    },
  };

  await runSpecMode('build api', { providers: ['anthropic', 'openai'], deps, env: customEnv });
  await runSpecMode('build api', { n: 2, deps, env: customEnv });
  await runRouteMode('pick?', [], { providers: ['anthropic', 'openai'], deps, env: customEnv });
  await runRouteMode('pick?', [], { n: 2, deps, env: customEnv });

  assert.equal(seen.length, 8);
  for (const call of seen) {
    assert.equal(call.envArg, customEnv, `${call.fn} must receive the exact positional env argument`);
  }
});

test('runSpecMode and runRouteMode stay hermetic against conflicting ambient process.env providers and ADLC_MODEL_CHEAP', async (t) => {
  const dir = tmp(t, 'parallax-env-hermetic-');
  const fakeClaude = writeFakeCli(dir, 'fake-ambient-claude.mjs', [
    "process.stdin.resume(); process.stdin.on('end', () => {",
    "  process.stdout.write(JSON.stringify({ result: JSON.stringify({ spec: 'LEAKED', assumptions: [], decisions: [] }) }));",
    '});',
  ]);
  const seenAgyModels = [];
  const agyLog = join(dir, 'agy-models.log');
  const fakeAgy = writeFakeCli(dir, 'fake-agy.mjs', [
    "import { appendFileSync } from 'node:fs';",
    'const idx = process.argv.indexOf("--model");',
    'const model = idx >= 0 ? process.argv[idx + 1] : "";',
    `appendFileSync(${JSON.stringify(agyLog)}, model + "\\n");`,
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  if (input.includes('independent readings')) {",
    "    process.stdout.write(JSON.stringify({ agreements: ['ok'], divergences: [] }));",
    "  } else if (input.includes('semantically equivalent')) {",
    "    process.stdout.write(JSON.stringify({ equivalent: true, answer: 'yes', variants: [] }));",
    "  } else if (input.includes('Answer directly')) {",
    "    process.stdout.write('yes');",
    '  } else {',
    "    process.stdout.write(JSON.stringify({ spec: 'agy:' + model, assumptions: [], decisions: [] }));",
    '  }',
    '});',
  ]);
  const fakeCodex = writeFakeCli(dir, 'fake-codex.mjs', [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  if (input.includes('Answer directly')) {",
    "    process.stdout.write('yes');",
    '  } else {',
    "    process.stdout.write(JSON.stringify({ spec: 'codex', assumptions: [], decisions: [] }));",
    '  }',
    '});',
  ]);

  const saved = {
    ADLC_PROVIDER: process.env.ADLC_PROVIDER,
    ADLC_CLAUDE_CLI: process.env.ADLC_CLAUDE_CLI,
    ADLC_MODEL_CHEAP: process.env.ADLC_MODEL_CHEAP,
    ADLC_AGY: process.env.ADLC_AGY,
    ADLC_CODEX_CLI: process.env.ADLC_CODEX_CLI,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  // Case A: ambient process.env has ADLC_PROVIDER=claude-cli + ADLC_CLAUDE_CLI, but caller passes env: {}
  process.env.ADLC_PROVIDER = 'claude-cli';
  process.env.ADLC_CLAUDE_CLI = fakeClaude;
  await assert.rejects(
    () => runSpecMode('build api', { n: 2, env: {} }),
    /No LLM provider|fan shrank/i,
    'isolated env: {} must fail closed rather than leaking ambient ADLC_PROVIDER/ADLC_CLAUDE_CLI',
  );

  // Case B: anti-split-brain — ambient ADLC_MODEL_CHEAP is OpenAI (gpt-5-mini), while isolated opts.env
  // sets ADLC_MODEL_CHEAP to Claude so providers: ['agy', 'codex-cli'] are genuinely anthropic + openai.
  delete process.env.ADLC_PROVIDER;
  delete process.env.ADLC_CLAUDE_CLI;
  process.env.ADLC_MODEL_CHEAP = 'gpt-5-mini';
  const isolatedEnv = {
    PATH: process.env.PATH,
    ADLC_MODEL_CHEAP: 'Claude Sonnet 4.6 (Thinking)',
    ADLC_AGY: fakeAgy,
    ADLC_CODEX_CLI: fakeCodex,
  };

  const specRes = await runSpecMode('build api', {
    providers: ['agy', 'codex-cli'],
    tier: 'cheap',
    env: isolatedEnv,
  });
  assert.deepEqual(specRes.families, ['anthropic', 'openai']);
  assert.equal(specRes.crossFamily, true);
  assert.equal(
    specRes.readings.some((r) => r.spec === 'agy:Claude Sonnet 4.6 (Thinking)'),
    true,
    `agy must execute opts.env model, not ambient gpt-5-mini: ${JSON.stringify(specRes.readings)}`,
  );

  const routeRes = await runRouteMode('pick?', [], {
    providers: ['agy', 'codex-cli'],
    tier: 'cheap',
    env: isolatedEnv,
  });
  assert.deepEqual(routeRes.families, ['anthropic', 'openai']);
  assert.equal(routeRes.crossFamily, true);

  seenAgyModels.push(...readFileSync(agyLog, 'utf8').trim().split('\n').filter(Boolean));
  assert.ok(seenAgyModels.length >= 2, 'fake agy must have been invoked for both spec and route');
  assert.equal(
    seenAgyModels.includes('gpt-5-mini'),
    false,
    `ambient process.env.ADLC_MODEL_CHEAP leaked into agy invocation: ${JSON.stringify(seenAgyModels)}`,
  );
  assert.equal(seenAgyModels[0], 'Claude Sonnet 4.6 (Thinking)');
});
