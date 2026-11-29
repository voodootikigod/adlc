import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNonFsUiTool, NON_FS_UI_TOOL_NAMES } from '../lib/command-verify.mjs';
import { decide, onStop } from '../lib/gemini-guard.mjs';
import { harvestStopUsage } from '../lib/gemini-stop-verify.mjs';
import { record } from '@adlc/gate-manifest/lib/record.mjs';

function makeRepo(t, { withTicket = false, withManifest = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-he-gemini-ui-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [
        { id: 'T-1', title: 'Railed 1', status: 'in-progress', scope: ['src/**'], rails: ['test/a.test.mjs'] },
        { id: 'T-2', title: 'Railed 2', status: 'in-progress', scope: ['src/**'], rails: ['test/b.test.mjs'] },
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

describe('hook-engine gemini unbound non-FS UI relief and stop usage harvest', () => {
  it('includes exitplanmode in NON_FS_UI_TOOL_NAMES and returns boolean from isNonFsUiTool', () => {
    assert.equal(NON_FS_UI_TOOL_NAMES.has('exitplanmode'), true);
    assert.equal(isNonFsUiTool('exit_plan_mode', { plan: 'Step 1' }), true);
    assert.equal(isNonFsUiTool('exit_plan_mode', { CommandLine: 'echo hi' }), false);
  });

  it('allows unbound non-FS UI tool outside an ADLC repo and denies on active-ticket conflict', (t) => {
    const nonAdlcDir = mkdtempSync(join(tmpdir(), 'adlc-non-repo-'));
    t.after(() => rmSync(nonAdlcDir, { recursive: true, force: true }));

    const outside = decide(
      { cwd: nonAdlcDir, toolCall: { name: 'todo_write', args: { summary: 'plan' } } },
      { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', HOME: nonAdlcDir } }
    );
    assert.equal(outside.decision, 'pass');

    const conflictedRoot = makeRepo(t, { withTicket: true });
    const conflicted = decide(
      { cwd: conflictedRoot, toolCall: { name: 'todo_write', args: { summary: 'plan' } } },
      { env: { ...process.env, ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T-2' } }
    );
    assert.equal(conflicted.decision, 'deny');
  });

  it('harvests Stop transcript usage when manifest exists and skips cleanly when transcriptPath is absent', (t) => {
    const root = makeRepo(t, { withTicket: false, withManifest: true });
    const tp = join(root, 'transcript.jsonl');
    writeFileSync(
      tp,
      JSON.stringify({ message: { id: 'm1', usage: { input_tokens: 120, output_tokens: 30 } } }) + '\n',
      'utf8'
    );

    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '0', AGY_WORKSPACE: root };
    delete env.ADLC_MANIFEST_KEY;
    delete env.ADLC_MANIFEST_KEY_FILE;

    const noTp = onStop({ cwd: root, sessionId: 's-no-tp' }, { env });
    assert.equal(noTp.decision, 'stop');
    assert.doesNotThrow(() => harvestStopUsage(null, tp, 's-null-root', null, env));
    assert.doesNotThrow(() => harvestStopUsage(root, null, 's-null-tp', null, env));

    const withTp = onStop({ cwd: root, sessionId: 's-with-tp', transcriptPath: tp }, { env });
    assert.equal(withTp.decision, 'stop');

    const lines = readFileSync(join(root, '.adlc', 'manifest.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const telemetry = lines.filter((e) => e.data?.sessionTelemetry === true);
    assert.equal(telemetry.length, 1);
    assert.equal(telemetry[0].data.usage.inputTokens, 120);
  });
});
