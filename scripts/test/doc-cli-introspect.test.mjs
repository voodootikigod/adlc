import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { collectLivingDocs, introspectWorkspaceCli } from '../lib/doc-cli-introspect.mjs';

function write(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

test('introspectWorkspaceCli discovers bins, delegates adlc-ticket-sync flags into adlc-tickets, and isolates multi-bin packages', (t) => {
  const root = tmp(t, 'adlc-doc-introspect-');
  write(root, 'packages/cli/package.json', JSON.stringify({ name: '@adlc/cli', bin: { adlc: 'bin/adlc.mjs' } }));
  write(root, 'packages/cli/bin/adlc.mjs', "if (first === 'run' || first === 'mcp-server') {}\n");
  write(root, 'packages/cli/lib/registry.mjs', `
    export const GROUPS = [{ tools: [
      { name: 'ticket', packageName: '@adlc/tickets', binName: 'adlc-tickets' },
      { name: 'alpha', packageName: '@adlc/multi', binName: 'alpha-bin' },
      { name: 'beta', packageName: '@adlc/multi', binName: 'beta-bin' },
    ]}];
  `);
  write(root, 'packages/tickets/package.json', JSON.stringify({ name: '@adlc/tickets', bin: { 'adlc-tickets': 'bin/t.mjs' } }));
  write(root, 'packages/tickets/bin/t.mjs', "export const o = { options: { write: { type: 'boolean' } } };\n");
  write(root, 'packages/fleet/package.json', JSON.stringify({ name: '@adlc/fleet', bin: { 'adlc-ticket-sync': 'bin/sync.mjs' } }));
  write(root, 'packages/fleet/bin/sync.mjs', "export const o = { options: { 'dry-run': { type: 'boolean' } } };\n");
  write(root, 'packages/multi/package.json', JSON.stringify({ name: '@adlc/multi', bin: { 'alpha-bin': 'bin/a.mjs', 'beta-bin': 'bin/b.mjs' } }));
  write(root, 'packages/multi/bin/a.mjs', "import '../lib/a-flags.mjs';\n");
  write(root, 'packages/multi/lib/a-flags.mjs', "export const F = [{ name: 'only-alpha', type: 'boolean' }];\n");
  write(root, 'packages/multi/bin/b.mjs', "export const B = '--only-beta';\n");
  write(root, 'packages/runner/lib/assertions.mjs', "export const G = 'p6-acceptance-packet';\n");

  const truth = introspectWorkspaceCli(root);
  assert.ok(truth.pkgNames.has('@adlc/multi'));
  assert.equal(truth.requiresP6AcceptancePacket, true);
  assert.equal(truth.bins.get('adlc-tickets').flags.has('dry-run'), true);
  assert.equal(truth.bins.get('alpha-bin').flags.has('only-alpha'), true);
  assert.equal(truth.bins.get('alpha-bin').flags.has('only-beta'), false);
  assert.equal(truth.bins.get('beta-bin').flags.has('only-beta'), true);
  assert.equal(truth.bins.get('beta-bin').flags.has('only-alpha'), false);
});

test('collectLivingDocs excludes *-plan.md and historical dirs and deduplicates symlinked directories', (t) => {
  const root = tmp(t, 'adlc-doc-living-');
  write(root, 'ADLC.md', '# ADLC\n');
  write(root, 'docs/toolkit.md', '# Toolkit\n');
  write(root, 'docs/herdr-integration-plan.md', '# Plan\n');
  write(root, 'docs/adr/0001-old.md', '# ADR\n');
  write(root, 'docs/integrations/cursor.md', '# Cursor\n');
  write(root, 'plugins/adlc-cursor/command/run.md', '# Run\n');
  symlinkSync(join(root, 'plugins/adlc-cursor/command'), join(root, 'plugins/adlc-cursor/commands'), 'dir');

  const docs = collectLivingDocs(root).map((d) => d.rel);
  assert.deepEqual(docs, [
    'ADLC.md',
    'docs/integrations/cursor.md',
    'docs/toolkit.md',
    'plugins/adlc-cursor/command/run.md',
  ]);
});
