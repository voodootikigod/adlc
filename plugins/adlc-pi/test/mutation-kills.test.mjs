import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtension } from '../lib/extension.mjs';
import { makeProsecuteExecute } from '../lib/prosecute-tool.mjs';
import { touchedSince } from '../lib/reactive-gate.mjs';

describe('@adlc/pi mutation kills', () => {
  it('kernelizeCwd rejects whitespace-only ctx.cwd and retains enclosing ADLC root', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-ws-cwd-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '.adlc'), { recursive: true });
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T1', title: 'WS', rails: ['src/frozen.js'] }] }),
    );
    writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
    writeFileSync(join(dir, 'src', 'frozen.js'), 'const x = 1;\n');

    const handlers = new Map();
    const pi = {
      on(evt, fn) {
        handlers.set(evt, fn);
      },
      registerTool() {},
      registerCommand() {},
      sendMessage() {},
      async exec() {
        return { stdout: '', stderr: '', code: 0 };
      },
    };
    createExtension({ env: {} })(pi);

    const makeCtx = (cwd) => ({
      cwd,
      ui: { notify() {}, setWidget() {}, setStatus() {} },
      getContextUsage: () => ({ percent: 10 }),
      sessionManager: { getSessionId: () => 'sess-ws-1', getEntries: () => [], getBranch: () => [] },
    });

    await handlers.get('session_start')({}, makeCtx(dir));
    await handlers.get('turn_start')({}, makeCtx('   '));
    const blocked = await handlers.get('tool_call')(
      { toolName: 'write', input: { path: 'src/frozen.js', content: 'tamper' } },
      makeCtx('   '),
    );
    assert.equal(blocked?.block, true);
  });

  it('makeProsecuteExecute falls back to git merge-base HEAD main when no base param given', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-pros-mb-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '.adlc'), { recursive: true });

    const calls = [];
    const pi = {
      async exec(cmd, args) {
        calls.push({ cmd, args });
        if (args[0] === 'merge-base') return { stdout: 'abcdef1\n', code: 0 };
        return { stdout: '', code: 0 };
      },
    };
    const execute = makeProsecuteExecute({
      pi,
      getActive: () => ({ ticketId: null, ticket: null }),
      getCwd: () => dir,
      runLensFactory: () => async () => ({ findings: [] }),
    });
    await execute('tc-1', {});
    assert.deepEqual(calls[0], { cmd: 'git', args: ['merge-base', 'HEAD', 'main'] });
  });

  it('touchedSince caps walkRegularFiles expansion at 4096 entries per directory', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-walk-cap-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bulk = join(dir, 'd');
    mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 4097; i += 1) {
      writeFileSync(join(bulk, `f${i}`), '');
    }
    const touched = touchedSince(dir, new Map(), '?? d/\n');
    assert.equal(touched.length, 4096);
  });
});
