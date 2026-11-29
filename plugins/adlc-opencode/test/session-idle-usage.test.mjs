import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkToolCall } from '../rails-checker.mjs';
import plugin from '../index.mjs';

describe('adlc-opencode unbound UI tool reason and session.idle sessionId forwarding', () => {
  it('returns unbound non-fs ui tool reason only when targets are empty', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-oc-reason-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(join(root, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }), 'utf8');

    const noTargets = checkToolCall({ tool: 'exit_plan_mode', args: { summary: 'plan' }, root, env: {} });
    assert.equal(noTargets.decision, 'allow');
    assert.equal(noTargets.reason, 'unbound non-fs ui tool');

    const withTarget = checkToolCall({ tool: 'exit_plan_mode', args: { path: 'src/a.mjs' }, root, env: {} });
    assert.equal(withTarget.decision, 'allow');
    assert.notEqual(withTarget.reason, 'unbound non-fs ui tool');
  });

  it('forwards sessionID and transcriptPath from session.idle event into record-session-usage', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-oc-idle-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(join(root, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }), 'utf8');
    writeFileSync(join(root, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');
    const tp = join(root, 'transcript.jsonl');
    writeFileSync(tp, '{"message":{"id":"m1","usage":{"input_tokens":10}}}\n', 'utf8');

    const binDir = mkdtempSync(join(tmpdir(), 'adlc-oc-bin-'));
    t.after(() => rmSync(binDir, { recursive: true, force: true }));
    const logFile = join(root, 'calls.jsonl');
    const adlcBin = join(binDir, 'adlc');
    writeFileSync(
      adlcBin,
      `#!/usr/bin/env node\nconst { appendFileSync } = require('node:fs');\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(0);\n`,
      'utf8'
    );
    chmodSync(adlcBin, 0o755);

    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    t.after(() => { process.env.PATH = prevPath; });

    let doneResolve;
    const done = new Promise((r) => { doneResolve = r; });
    const ctx = {
      location: { directory: root, project: { directory: root } },
      tool: { hook: async () => {}, transform: async () => {} },
      permission: { hook: async () => {} },
      chat: { hook: async () => {} },
      command: { hook: async () => {} },
      event: {
        async *subscribe({ signal }) {
          yield {
            type: 'session.idle',
            location: { directory: root },
            data: { sessionID: 'oc-sess-42', transcriptPath: tp },
          };
          doneResolve();
          await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
        },
      },
      ui: { notify: () => {} },
    };

    const dispose = await plugin.setup(ctx);
    t.after(() => dispose?.());
    await done;
    // Allow onEvent to finish running before asserting
    await new Promise((r) => setTimeout(r, 150));

    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(calls[0], ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'oc-sess-42']);
  });
});
