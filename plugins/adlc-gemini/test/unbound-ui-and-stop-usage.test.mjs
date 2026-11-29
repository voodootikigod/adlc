import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNonFsUiTool, NON_FS_UI_TOOL_NAMES } from '../../../packages/hook-engine/lib/command-verify.mjs';
import { decide, runFromStdin, onStop } from '../../../packages/hook-engine/lib/gemini-guard.mjs';
import { record } from '../../../packages/gate-manifest/lib/record.mjs';

function makeRepo(t, { withTicket = false, withManifest = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-gemini-ui-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [
        { id: 'T-1', title: 'Railed ticket', status: 'in-progress', scope: ['src/**'], rails: ['test/rail.test.mjs'] },
      ],
    }),
    'utf8'
  );
  if (withTicket) {
    writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-1' }), 'utf8');
  }
  if (withManifest) {
    record({ gate: 'coldstart', dir: join(dir, '.adlc'), key: null });
  }
  return dir;
}

describe('adlc-gemini unbound non-FS UI tool relief and Stop usage harvesting', () => {
  it('classifies non-FS UI tools only when free of mutating/command/code args', () => {
    assert.ok(NON_FS_UI_TOOL_NAMES.has('exitplanmode'));
    assert.equal(isNonFsUiTool('exit_plan_mode', { plan: 'Step 1' }), true);
    assert.equal(isNonFsUiTool('update_steps', { steps: [{ title: 'A', status: 'done' }] }), true);
    assert.equal(isNonFsUiTool('exit_plan_mode', { TargetFile: 'test/rail.test.mjs' }), false);
    assert.equal(isNonFsUiTool('update_steps', { CommandLine: 'rm -rf /' }), false);
    assert.equal(isNonFsUiTool('unknown_mutator', {}), false);
  });

  it('allows unbound non-FS UI tools under ADLC_P4_ENFORCEMENT=1 and keeps denying when a ticket is bound', (t) => {
    const unboundRoot = makeRepo(t, { withTicket: false });
    const boundRoot = makeRepo(t, { withTicket: true });
    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1' };

    for (const toolName of ['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
      const allowed = decide(
        { cwd: unboundRoot, toolCall: { name: toolName, args: { summary: 'plan update' } } },
        { env }
      );
      assert.equal(allowed.decision, 'pass', `${toolName} should pass when unbound`);
    }

    const deniedWhenBound = decide(
      { cwd: boundRoot, toolCall: { name: 'todo_write', args: { summary: 'plan update' } } },
      { env }
    );
    assert.equal(deniedWhenBound.decision, 'deny');

    const deniedWithFileArg = decide(
      { cwd: unboundRoot, toolCall: { name: 'exit_plan_mode', args: { TargetFile: join(unboundRoot, '.adlc', 'tickets.json') } } },
      { env }
    );
    assert.equal(deniedWithFileArg.decision, 'deny');
  });

  it('keeps runFromStdin + onStop depth in lockstep for unbound non-FS UI tools and harvests transcript usage when manifest exists', (t) => {
    const root = makeRepo(t, { withTicket: false, withManifest: true });
    const tp = join(root, 'transcript.jsonl');
    writeFileSync(
      tp,
      [
        JSON.stringify({
          toolCall: { name: 'exit_plan_mode', args: { plan: 'Run steps' } },
          message: { id: 'm1', usage: { input_tokens: 320, output_tokens: 75, cache_read_input_tokens: 15 } },
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '1', AGY_WORKSPACE: root };
    delete env.ADLC_MANIFEST_KEY;
    delete env.ADLC_MANIFEST_KEY_FILE;

    const pre = runFromStdin(
      JSON.stringify({
        cwd: root,
        sessionId: 'gem-s1',
        transcriptPath: tp,
        toolCall: { name: 'exit_plan_mode', args: { plan: 'Run steps' } },
      }),
      env
    );
    assert.equal(pre.decision, 'pass');

    const stop = onStop({ cwd: root, sessionId: 'gem-s1', transcriptPath: tp }, { env });
    assert.equal(stop.decision, 'stop');

    const lines = readFileSync(join(root, '.adlc', 'manifest.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const usageEntries = lines.filter((e) => e.data?.sessionTelemetry === true);
    assert.equal(usageEntries.length, 1);
    assert.equal(usageEntries[0].data.usage.inputTokens, 320);
    assert.equal(usageEntries[0].data.usage.outputTokens, 75);
    assert.equal(usageEntries[0].data.usage.cachedTokens, 15);
  });

  it('does NOT mint an unsigned root manifest.jsonl on greenfield repos without an existing manifest', (t) => {
    const root = makeRepo(t, { withTicket: false, withManifest: false });
    const tp = join(root, 'session.jsonl');
    writeFileSync(
      tp,
      JSON.stringify({ message: { id: 'm1', usage: { input_tokens: 100, output_tokens: 20 } } }) + '\n',
      'utf8'
    );
    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '0' };
    const stop = onStop({ cwd: root, sessionId: 'gem-greenfield', transcriptPath: tp }, { env });
    assert.equal(stop.decision, 'stop');
    assert.throws(() => readFileSync(join(root, '.adlc', 'manifest.jsonl'), 'utf8'));
  });
});
