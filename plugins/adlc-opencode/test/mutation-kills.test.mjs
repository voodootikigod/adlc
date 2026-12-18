import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../index.mjs';
import { runGateKeyless } from '../lib/keyless-bridge.mjs';
import { checkPreflight } from '../lib/session-hooks.mjs';

describe('@adlc/opencode mutation kills', () => {
  it('resolveRoot preserves symlink spelling without .. and kernelizes paths containing ..', async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'oc-launch-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));

    const outer = join(base, 'outer');
    const realBase = join(base, 'realBase');
    mkdirSync(join(outer, '.adlc'), { recursive: true });
    mkdirSync(join(outer, 'src'), { recursive: true });
    writeFileSync(
      join(outer, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-OUTER', title: 'Outer', rails: ['src/frozen.mjs'] }] }),
    );
    writeFileSync(join(outer, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-OUTER' }));
    writeFileSync(join(outer, 'src', 'frozen.mjs'), 'export const o = 1;\n');

    mkdirSync(join(realBase, 'sub'), { recursive: true });
    mkdirSync(join(realBase, '.adlc'), { recursive: true });
    mkdirSync(join(realBase, 'src'), { recursive: true });
    writeFileSync(
      join(realBase, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-REAL', title: 'Real', rails: ['src/real-frozen.mjs'] }] }),
    );
    writeFileSync(join(realBase, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T-REAL' }));
    writeFileSync(join(realBase, 'src', 'real-frozen.mjs'), 'export const r = 1;\n');

    const linkPath = join(outer, 'link');
    symlinkSync(join(realBase, 'sub'), linkPath);

    const prevEnf = process.env.ADLC_P4_ENFORCEMENT;
    process.env.ADLC_P4_ENFORCEMENT = '1';
    t.after(() => {
      if (prevEnf === undefined) delete process.env.ADLC_P4_ENFORCEMENT;
      else process.env.ADLC_P4_ENFORCEMENT = prevEnf;
    });

    const mount = async (directory) => {
      let beforeHook = null;
      const ac = new AbortController();
      t.after(() => ac.abort());
      await plugin.setup({
        location: { directory },
        signal: ac.signal,
        tool: {
          hook(stage, fn) {
            if (stage === 'execute.before') beforeHook = fn;
          },
          register() {},
        },
        permission: { hook() {} },
        event: {
          async *subscribe({ signal }) {
            await new Promise((res) => signal.addEventListener('abort', res, { once: true }));
          },
        },
      });
      return beforeHook;
    };

    const hookNoDotDot = await mount(linkPath);
    await assert.rejects(
      () => hookNoDotDot({ tool: 'write', sessionID: 's1', input: { path: 'src/frozen.mjs', content: 'x' } }),
      /frozen rail/,
    );

    const hookWithDotDot = await mount(`${linkPath}/..`);
    await assert.rejects(
      () => hookWithDotDot({ tool: 'write', sessionID: 's2', input: { path: 'src/real-frozen.mjs', content: 'x' } }),
      /frozen rail/,
    );
  });

  it('runGateKeyless rejects when bin is adlc and trusted binary cannot be resolved', async (t) => {
    const emptyBin = mkdtempSync(join(tmpdir(), 'oc-empty-path-'));
    t.after(() => rmSync(emptyBin, { recursive: true, force: true }));

    await assert.rejects(
      () => runGateKeyless({
        bin: 'adlc',
        args: ['coldstart'],
        ask: async () => 'ok',
        env: { PATH: emptyBin },
        resolveTrustedBinaryImpl: () => null,
        spawnImpl: () => ({ status: 0, stdout: 'prompt' }),
      }),
      /trusted adlc binary not found on PATH/,
    );
  });

  it('checkPreflight forwards scrubbed env object to spawnImpl', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-preflight-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '.adlc'), { recursive: true });
    writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }));

    const seenOpts = [];
    checkPreflight(dir, {
      env: { PATH: process.env.PATH ?? '', ADLC_TICKET: 'T-1' },
      resolveTrustedBinaryImpl: () => '/usr/bin/adlc',
      spawnImpl(_cmd, _args, opts) {
        seenOpts.push(opts);
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.ok(seenOpts.length > 0);
    for (const opts of seenOpts) {
      assert.equal(typeof opts.env, 'object');
      assert.notEqual(opts.env, null);
    }
  });
});
