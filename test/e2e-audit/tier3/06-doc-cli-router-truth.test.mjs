// Tier 3 — File 6: Doc-vs-CLI Truth, Package Bin Contracts, Router Sync & Model Defaults Alignment
// Cross-feature boundary: scripts/check-doc-cli-truth.mjs <-> real package bins <->
// scripts/router/{router-model,gen-routers}.mjs <-> packages/cli/lib/registry.mjs <->
// packages/core/lib/{llm,cli-providers}.mjs <-> docs/models-by-phase.md <-> quartermaster/channels.mjs.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  getTargetRoot,
  importTarget,
  readTargetFile,
  targetExists,
  targetPath,
} from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
import { runNode, runTargetBin, scrubEnv } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

function runTargetBinAsync(relPath, args = [], { cwd = getTargetRoot(), env = {}, timeout = 15_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [targetPath(relPath), ...args], {
      cwd,
      env: scrubEnv(process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, error });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(null, 'SIGKILL', new Error(`Timed out after ${timeout}ms`));
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal, null));
  });
}

async function runPromptOnlyWithFallbacksAsync(relBin, argVariants, cwd) {
  let lastRes = null;
  for (const args of argVariants) {
    const res = await runTargetBinAsync(relBin, args, { cwd });
    lastRes = { args, ...res };
    if (res.status === 0 && res.stdout.trim().length > 0) {
      return { ok: true, ...lastRes };
    }
  }
  return { ok: false, ...lastRes };
}

describe('Tier 3 — File 6: Doc-vs-CLI Truth, Package Bin Contracts, Routers & Model Alignment', () => {
  it('T3-06.1: scripts/check-doc-cli-truth.mjs & its test suite <-> real umbrella adlc CLI <-> ADLC.md & docs/toolkit.md', async () => {
    // Positive controls (run FIRST concurrently):
    const [helpRes, phDecomp, phRelease, phQm] = await Promise.all([
      runTargetBinAsync('packages/cli/bin/adlc.mjs', ['--help']),
      runTargetBinAsync('packages/cli/bin/adlc.mjs', ['decompose']),
      runTargetBinAsync('packages/cli/bin/adlc.mjs', ['release-audit']),
      runTargetBinAsync('packages/cli/bin/adlc.mjs', ['quartermaster']),
    ]);
    assert.equal(helpRes.status, 0, `positive control: adlc --help exits 0 (stderr=${helpRes.stderr})`);
    for (const tool of ['spec-lint', 'rails-guard', 'prosecute', 'gate-manifest', 'lesson-foundry', 'model-router']) {
      assert.ok(helpRes.stdout.includes(tool), `positive control: adlc --help lists ${tool}`);
    }
    assert.equal(phDecomp.status, 1, 'positive control: real adlc CLI rejects phantom verb "decompose"');
    assert.equal(phRelease.status, 1, 'positive control: real adlc CLI rejects phantom verb "release-audit"');
    assert.equal(phQm.status, 1, 'positive control: real adlc CLI rejects phantom verb "quartermaster"');

    // Cross-layer assertions (non-masking):
    const failures = [];

    if (!targetExists('scripts/check-doc-cli-truth.mjs')) {
      failures.push('scripts/check-doc-cli-truth.mjs does not exist');
    } else {
      const truthRes = await runTargetBinAsync('scripts/check-doc-cli-truth.mjs', [], { cwd: targetPath() });
      if (truthRes.status !== 0) {
        failures.push(`scripts/check-doc-cli-truth.mjs exited ${truthRes.status} (stderr=${truthRes.stderr.trim()}, stdout=${truthRes.stdout.trim().slice(0, 200)})`);
      }
    }

    if (!targetExists('scripts/test/doc-cli-truth.test.mjs')) {
      failures.push('scripts/test/doc-cli-truth.test.mjs does not exist');
    } else {
      const testRes = runNode(targetPath('scripts/test/doc-cli-truth.test.mjs'), [], {
        cwd: targetPath(),
        nodeArgs: ['--test', '--test-reporter=tap'],
      });
      if (testRes.status !== 0 || !/# pass [1-9]\d*/.test(testRes.stdout) || !/# fail 0\b/.test(testRes.stdout)) {
        failures.push(
          `scripts/test/doc-cli-truth.test.mjs did not pass with >=1 TAP pass and 0 fails (status=${testRes.status}, stdout=${testRes.stdout.slice(0, 240)})`,
        );
      }
    }

    const phantomPatterns = [
      /\badlc\s+decompose\b/,
      /\bagb\s+plan\b/,
      /\badlc\s+release-audit\b/,
      /\badlc\s+quartermaster\b/,
      /\bhollow-test\b[^\n]*--record\b/,
      /\bgate-manifest\s+record\s+p6-accept(?![a-z0-9-])/,
    ];
    for (const docRel of ['ADLC.md', 'docs/toolkit.md']) {
      const content = readTargetFile(docRel);
      for (const re of phantomPatterns) {
        if (re.test(content)) {
          failures.push(`${docRel} still cites phantom CLI command/flag matching ${re}`);
        }
      }
    }

    assert.deepEqual(failures, [], `T3-06.1 doc-vs-CLI truth failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-06.2: Real package bins --prompt-only / --json / verify-repro CLI contract parity', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-06-bins-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, {
      id: 'T1',
      rails: ['test/frozen.test.mjs'],
      config: { securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });
    repo.commit('seed');

    // Positive controls (run FIRST concurrently):
    const [slHelp, prosHelp] = await Promise.all([
      runTargetBinAsync('packages/spec-lint/bin/spec-lint.mjs', ['--help']),
      runTargetBinAsync('packages/prosecute/bin/adlc-prosecute.mjs', ['--help']),
    ]);
    assert.equal(slHelp.status, 0, 'positive control: spec-lint --help exits 0');
    assert.equal(prosHelp.status, 0, 'positive control: adlc-prosecute --help exits 0');

    // Cross-bin contract assertions (run concurrently, collected non-maskingly):
    const failures = [];
    const promptOnlyTargets = [
      {
        name: 'adlc-decision',
        bin: 'packages/prosecute/bin/adlc-decision.mjs',
        variants: [
          ['--prompt-only'],
          ['evaluate', '--pack', 'change-risk-v1', '--prompt-only'],
          ['evaluate', '--mode', 'shadow', '--pack', 'change-risk-v1', '--prompt-only'],
        ],
      },
      {
        name: 'backlog-groom',
        bin: 'packages/backlog-groom/bin/backlog-groom.mjs',
        variants: [['--prompt-only']],
      },
      {
        name: 'fleet',
        bin: 'packages/fleet/bin/fleet.mjs',
        variants: [['--prompt-only'], ['run', '--prompt-only']],
      },
      {
        name: 'adlc-autopilot',
        bin: 'packages/autopilot/bin/adlc-autopilot.mjs',
        variants: [['--prompt-only'], ['once', '--prompt-only'], ['triage', '--prompt-only']],
      },
    ];

    const [poResults, rgHelp, rgJson, vrRes] = await Promise.all([
      Promise.all(
        promptOnlyTargets.map((t) =>
          runPromptOnlyWithFallbacksAsync(t.bin, t.variants, repo.dir).then((res) => ({ name: t.name, res })),
        ),
      ),
      runTargetBinAsync('packages/rails-guard/bin/rails-guard-ci.mjs', ['--help']),
      runTargetBinAsync('packages/rails-guard/bin/rails-guard-ci.mjs', ['--base', 'main', '--json'], { cwd: repo.dir }),
      runTargetBinAsync(
        'packages/prosecute/bin/adlc-prosecute.mjs',
        ['verify-repro', '--cmd', 'node -e "process.exit(0)"', '--unsafe-no-sandbox'],
        { cwd: repo.dir },
      ),
    ]);

    for (const { name, res } of poResults) {
      if (!res.ok) {
        failures.push(
          `${name} failed --prompt-only (last args=${JSON.stringify(res.args)}, status=${res.status}, stderr=${res.stderr.trim().slice(0, 140)})`,
        );
      }
    }

    if (!/--json\b/.test(rgHelp.stdout)) {
      failures.push('rails-guard-ci --help does not document --json');
    }
    let rgParsed = null;
    try {
      rgParsed = JSON.parse(rgJson.stdout);
    } catch {
      rgParsed = null;
    }
    if (rgJson.status !== 0 || !rgParsed || typeof rgParsed !== 'object') {
      failures.push(
        `rails-guard-ci --base main --json failed or emitted non-JSON stdout (status=${rgJson.status}, stdout=${rgJson.stdout.trim().slice(0, 140)})`,
      );
    }

    if (!/\bverify-repro\b/.test(prosHelp.stdout)) {
      failures.push('adlc-prosecute --help does not document verify-repro');
    }
    if (vrRes.status !== 0) {
      failures.push(`adlc-prosecute verify-repro failed (status=${vrRes.status}, stderr=${vrRes.stderr.trim().slice(0, 140)})`);
    }

    assert.deepEqual(failures, [], `T3-06.2 package bin contract failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-06.3: scripts/router/router-model.mjs <-> gen-routers.mjs --check <-> all 6 committed router files <-> real adlc CLI registry', async () => {
    // Positive control (run FIRST): committed routers stay in sync with router-model.mjs
    const checkRes = runTargetBin('scripts/router/gen-routers.mjs', ['--check'], { cwd: targetPath() });
    assert.equal(checkRes.status, 0, `positive control: gen-routers --check exits 0 (stderr=${checkRes.stderr})`);

    const genRouters = await importTarget('scripts/router/gen-routers.mjs');
    const registry = await importTarget('packages/cli/lib/registry.mjs');

    const validVerbs = new Set([
      ...registry.TOOLS.map((t) => t.name),
      'run',
      'accept',
      'triage',
      'simplify',
      'mcp-server',
      'help',
      '--version',
      '--help',
    ]);

    const allRouters = genRouters.generateAll();
    const routerEntries = Object.entries(allRouters);
    assert.ok(routerEntries.length >= 6, `positive control: generateAll returns >=6 routers (got ${routerEntries.length})`);

    const failures = [];
    for (const [relPath, content] of routerEntries) {
      if (/packages\/ticket-(?:prune|sync)\b|packages\/ticket-prune\|ticket-sync/.test(content)) {
        failures.push(`${relPath} still references deleted packages/ticket-prune|ticket-sync`);
      }
      if (/\badlc-runner\b/.test(content)) {
        failures.push(`${relPath} still references unlinked adlc-runner`);
      }
      if (/\[--audit-rails\]/.test(content)) {
        failures.push(`${relPath} still documents bare [--audit-rails] without <file>`);
      }
      if (/Bash is not gated in-session/i.test(content)) {
        failures.push(`${relPath} still carries stale "Bash is not gated in-session" note`);
      }
      for (const m of content.matchAll(/`adlc ([a-z][a-z0-9-]+)\b/g)) {
        const verb = m[1];
        if (!validVerbs.has(verb)) {
          failures.push(`${relPath} documents non-existent umbrella command "adlc ${verb}"`);
        }
      }
    }

    assert.deepEqual(failures, [], `T3-06.3 router truth failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-06.4: packages/core/lib/llm.mjs <-> packages/core/lib/cli-providers.mjs <-> docs/models-by-phase.md <-> quartermaster/channels.mjs alignment', async () => {
    const llmMod = await importTarget('packages/core/lib/llm.mjs');
    const cliProvMod = await importTarget('packages/core/lib/cli-providers.mjs');
    const channelsMod = await importTarget('packages/fleet/lib/quartermaster/channels.mjs');

    // Positive controls (run FIRST):
    const openaiLlm = llmMod.detectProvider({ OPENAI_API_KEY: 'synthetic-test' }, 'openai').models;
    assert.deepEqual(
      openaiLlm,
      cliProvMod.CODEX_CLI_MODELS,
      'positive control: OpenAI defaults match between llm.mjs and CODEX_CLI_MODELS',
    );
    assert.equal(
      channelsMod.hasKnownTransportPrefix('openrouter:anthropic'),
      false,
      'positive control: quartermaster/channels.mjs rejects openrouter: transport',
    );
    assert.equal(
      channelsMod.hasKnownTransportPrefix('gateway:openrouter'),
      true,
      'positive control: quartermaster/channels.mjs accepts gateway: transport',
    );

    // Cross-layer alignment assertions (non-masking):
    const failures = [];

    const anthropicLlm = llmMod.detectProvider({ ANTHROPIC_API_KEY: 'synthetic-test' }, 'anthropic').models;
    const claudeCli = cliProvMod.CLAUDE_CLI_MODELS;
    for (const tier of ['cheap', 'mid', 'frontier']) {
      if (anthropicLlm[tier] !== claudeCli[tier]) {
        failures.push(
          `Anthropic "${tier}" model drift: llm.mjs has "${anthropicLlm[tier]}" vs cli-providers.mjs "${claudeCli[tier]}"`,
        );
      }
    }

    const modelsDoc = readTargetFile('docs/models-by-phase.md');
    for (const [label, re] of [
      ['NEVER_DELEGATE_INVARIANTS', /\bNEVER_DELEGATE_INVARIANTS\b/],
      ['--require-direct-provider', /--require-direct-provider\b/],
      ['0.5x weight', /\b0\.5x\s+weight\b/i],
      ['openrouter:* transport', /\bopenrouter:[a-z0-9_*-]+/i],
      ['contradictory claude-sonnet-5', /\bclaude-sonnet-5\b/],
    ]) {
      if (re.test(modelsDoc)) {
        failures.push(`docs/models-by-phase.md still contains phantom/drifted claim: ${label}`);
      }
    }

    assert.deepEqual(failures, [], `T3-06.4 model & channel alignment failures:\n- ${failures.join('\n- ')}`);
  });
});
