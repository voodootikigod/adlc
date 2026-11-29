import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCustomTool, NON_FS_UI_TOOLS } from '../lib/rails-checker.mjs';
import { makeShutdownListener } from '../lib/shutdown.mjs';

describe('adlc-pi unbound UI tool relief, prose spoof protection, and shutdown usage harvest', () => {
  it('allows unbound non-FS UI tools and blocks prose spoofing when a railed ticket is active', (t) => {
    assert.ok(NON_FS_UI_TOOLS.has('exit_plan_mode'));
    const root = mkdtempSync(join(tmpdir(), 'adlc-pi-ui-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'app.mjs'), 'export const a = 1;\n', 'utf8');

    for (const tool of ['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
      const allowed = checkCustomTool(tool, { plan: 'Step 1: edit src/app.mjs' }, null, root);
      assert.equal(allowed.decision, 'allow', `${tool} should allow when unbound`);
    }

    const activeTicket = { id: 'T-PI-1', rails: ['test/rail.test.mjs'], scope: ['src/**'] };
    const deniedProseSpoof = checkCustomTool('update_steps', { summary: 'src/app.mjs' }, activeTicket, root);
    assert.equal(deniedProseSpoof.decision, 'deny');
    assert.equal(deniedProseSpoof.unvetted, true);

    const deniedExplicitRail = checkCustomTool('exit_plan_mode', { path: 'test/rail.test.mjs' }, activeTicket, root);
    assert.equal(deniedExplicitRail.decision, 'deny');
  });

  it('spawns record-session-usage on session_shutdown only when manifest and transcript exist, even with no active ticket', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-pi-shutdown-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(join(root, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');
    const tp = join(root, 'session.jsonl');

    const calls = [];
    const listener = makeShutdownListener({
      key: 'pi-test-key',
      getActive: () => ({ ticketId: null }),
      getCwd: () => root,
      spawnImpl: (bin, args, opts) => {
        calls.push({ bin, args, opts });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    await listener({ sessionId: 'pi-s1' }, { sessionManager: { getSessionFile: () => tp } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, 'adlc');
    assert.deepEqual(calls[0].args, ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'pi-s1']);
    assert.equal(calls[0].opts.env.ADLC_MANIFEST_KEY, 'pi-test-key');

    const greenRoot = mkdtempSync(join(tmpdir(), 'adlc-pi-green-'));
    t.after(() => rmSync(greenRoot, { recursive: true, force: true }));
    const greenCalls = [];
    const greenListener = makeShutdownListener({
      getActive: () => ({ ticketId: null }),
      getCwd: () => greenRoot,
      spawnImpl: (bin, args) => {
        greenCalls.push([bin, args]);
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    await greenListener({ transcriptPath: tp }, {});
    assert.equal(greenCalls.length, 0);
  });
});
