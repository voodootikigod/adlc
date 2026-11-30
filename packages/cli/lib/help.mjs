import { GROUPS, TOOLS } from './registry.mjs';

export const MCP_SERVER_USAGE_LINE = '  adlc mcp-server             run the MCP stdio server entrypoint';

export function renderHelp(version) {
  const lines = [];
  lines.push(`adlc ${version} - Agentic Development Lifecycle toolkit dispatcher`);
  lines.push('');
  lines.push('Usage:');
  lines.push('  adlc <tool> [args...]       run an ADLC tool');
  lines.push('  adlc run <phase> [args...]  assert phase evidence');
  lines.push('  adlc accept [args...]       record P6 acceptance evidence');
  lines.push('  adlc triage [args...]       classify diff into an ADLC execution track');
  lines.push('  adlc simplify [args...]     scan repository for structural duplication and core reinventions');
  lines.push(MCP_SERVER_USAGE_LINE);
  lines.push('  adlc --help                 this help');
  lines.push('  adlc --version              print the dispatcher version');
  lines.push('');
  lines.push('Exit codes mirror the routed tool: 0 = pass, 1 = operational error, 2 = gate fail.');
  lines.push('');
  lines.push(`Tools (${TOOLS.length}):`);

  const width = Math.max(...TOOLS.map((tool) => tool.name.length));
  for (const group of GROUPS) {
    lines.push('');
    lines.push(`  ${group.title}`);
    for (const tool of group.tools) {
      lines.push(`    ${tool.name.padEnd(width)}  ${tool.summary}`);
    }
  }

  lines.push('');
  lines.push('Note: "ticket" routes local/store verbs to @adlc/tickets; pull/push/sync');
  lines.push('      remain delegated to ticket-sync (@adlc/fleet).');
  lines.push('Note: "review" is a passthrough to `npx adversarial-review@^2.6.0`, an external');
  lines.push('      package (not a workspace tool). `prosecute` only records the P5');
  lines.push('      evidence a review like this one produces -- it does not review.');
  lines.push('Note: "mcp-server" honours operator-only `ADLC_CLI_BIN` (must be an absolute');
  lines.push('      path to an existing regular file) to override the `adlc.mjs` entrypoint.');

  return lines.join('\n');
}
