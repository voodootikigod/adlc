// Issue routing, sweep batching, and audit document assembly for release-audit-collect.

/** Labels that force an issue onto the sweep agent no matter where it routed. */
export const ESCALATE_LABELS = new Set(['P0-critical', 'P1-high', 'security']);

/** Issues per sweep agent so every agent can inspect code behind each issue. */
export const SWEEP_BATCH_SIZE = 12;

/** How much of an issue body survives into the emitted document. */
export const ISSUE_EXCERPT = 200;

/**
 * The unit a repo-relative path belongs to, or null.
 * Longest matching dir wins so a nested path cannot be claimed by a shorter
 * sibling prefix.
 */
export function unitForPath(path, units) {
  const p = String(path ?? '').split('\\').join('/').replace(/^\.\//, '');
  let best = null;
  for (const u of units) {
    if (p === u.dir || p.startsWith(`${u.dir}/`)) {
      if (!best || u.dir.length > best.dir.length) best = u;
    }
  }
  return best ? best.id : null;
}

/** The literal directory prefix of a glob — everything before the first wildcard. */
export function globPrefix(glob) {
  const g = String(glob ?? '').split('\\').join('/');
  const star = g.search(/[*?[]/);
  if (star === -1) return g;
  const literal = g.slice(0, star);
  const cut = literal.lastIndexOf('/');
  return cut === -1 ? '' : literal.slice(0, cut);
}

/** GitHub issue numbers a ticket body backlinks to. */
export function linkedIssueNumbers(body) {
  const out = new Set();
  const re = /github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)/g;
  let m;
  while ((m = re.exec(String(body ?? ''))) !== null) out.add(Number(m[1]));
  return [...out];
}

/** True when an issue must reach the sweep agent regardless of where it routed. */
export function isEscalated(issue) {
  return (issue.labels ?? []).some((l) => ESCALATE_LABELS.has(typeof l === 'string' ? l : l?.name));
}

/**
 * Route one issue to a unit by descending evidence strength:
 *   1. explicit `packages/x` or `plugins/x` path in title or body
 *   2. linked ADLC ticket whose `scope` globs land in exactly one unit
 *   3. `@adlc/<name>` package name in title
 *   4. `area:<x>` label where `<x>` matches a unit slug
 */
export function routeIssue(issue, units, ticketsByIssue = new Map()) {
  const text = `${issue.title ?? ''}\n${issue.body ?? ''}`;

  const pathHits = new Set();
  const pathRe = /\b(packages|plugins)\/([A-Za-z0-9._-]+)/g;
  let m;
  while ((m = pathRe.exec(text)) !== null) {
    const id = unitForPath(`${m[1]}/${m[2]}`, units);
    if (id) pathHits.add(id);
  }
  if (pathHits.size === 1) return { unit: [...pathHits][0], via: 'path-mention' };

  const scopeHits = new Set();
  for (const ticket of ticketsByIssue.get(issue.number) ?? []) {
    for (const glob of ticket.scope ?? []) {
      const id = unitForPath(globPrefix(glob), units);
      if (id) scopeHits.add(id);
    }
  }
  if (scopeHits.size === 1) return { unit: [...scopeHits][0], via: 'ticket-scope' };

  const nameHits = new Set();
  for (const u of units) {
    if (u.name && !u.name.startsWith('(') && (issue.title ?? '').includes(u.name)) nameHits.add(u.id);
  }
  if (nameHits.size === 1) return { unit: [...nameHits][0], via: 'package-name' };

  const areaHits = new Set();
  for (const label of issue.labels ?? []) {
    const nm = typeof label === 'string' ? label : label?.name;
    if (!nm || !nm.startsWith('area:')) continue;
    const slug = nm.slice('area:'.length);
    for (const u of units) if (u.slug === slug) areaHits.add(u.id);
  }
  if (areaHits.size === 1) return { unit: [...areaHits][0], via: 'area-label' };

  if (pathHits.size > 1) return { unit: null, via: 'ambiguous-path' };
  if (scopeHits.size > 1) return { unit: null, via: 'ambiguous-ticket-scope' };
  return { unit: null, via: 'unrouted' };
}

/**
 * The sweep agents' workload: every unrouted issue plus every escalated issue,
 * de-duplicated by number and split into fixed-size batches (always >= 1 batch).
 */
export function sweepBatches(unmapped, escalated, size = SWEEP_BATCH_SIZE) {
  const byNumber = new Map();
  for (const i of [...unmapped, ...escalated]) if (!byNumber.has(i.number)) byNumber.set(i.number, i);
  const all = [...byNumber.values()].sort((a, b) => a.number - b.number);
  if (all.length === 0) return [[]];
  const out = [];
  for (let i = 0; i < all.length; i += size) out.push(all.slice(i, i + size));
  return out;
}

/** Drop issue bodies from an issue record, keeping a short excerpt. */
export function stripBody(issue) {
  const { body, ...rest } = issue;
  const text = String(body ?? '').trim();
  return { ...rest, excerpt: text.length > ISSUE_EXCERPT ? `${text.slice(0, ISSUE_EXCERPT)}…` : text };
}

/** Route every open issue and collect escalated issues for sweep agents. */
export function routeIssues(issues, units, ticketsByIssue = new Map()) {
  const byUnit = new Map();
  const unmapped = [];
  const escalated = [];
  for (const issue of issues) {
    const { unit, via } = routeIssue(issue, units, ticketsByIssue);
    const record = stripBody({ ...issue, routedVia: via, routedTo: unit });
    if (unit) {
      if (!byUnit.has(unit)) byUnit.set(unit, []);
      byUnit.get(unit).push(record);
    } else {
      unmapped.push(record);
    }
    if (isEscalated(issue)) escalated.push(record);
  }
  return { byUnit, unmapped, escalated };
}

/** Assemble the audit input document. */
export function assemble({ version, since, units, issues, routed, probeResults, churn, issuesUnconsultable, issuesTruncated = null }) {
  return {
    schema: 'release-audit-input/1',
    version,
    since,
    unitCount: units.length,
    units: units.map((u) => ({
      ...u,
      churn: churn.get(u.id) ?? null,
      issues: routed.byUnit.get(u.id) ?? [],
    })),
    issues: {
      open: issues.length,
      routed: [...routed.byUnit.values()].reduce((n, list) => n + list.length, 0),
      unmapped: routed.unmapped,
      escalated: routed.escalated,
      sweepBatches: sweepBatches(routed.unmapped, routed.escalated),
      unconsultable: issuesUnconsultable,
      truncated: issuesTruncated,
    },
    probes: probeResults,
  };
}

/** Project the collected document down to the fields workflow prompts read. */
export function workflowArgs(doc) {
  const slimIssue = ({ excerpt, ...rest }) => rest;
  return {
    version: doc.version,
    currentVersion: doc.currentVersion,
    since: doc.since,
    filtered: doc.filtered === true,
    units: (doc.units ?? []).map((u) => ({
      id: u.id, kind: u.kind, dir: u.dir, name: u.name, version: u.version,
      published: u.published, manifest: u.manifest, bin: u.bin, filesField: u.filesField,
      dependencies: u.dependencies, engines: u.engines, hasTests: u.hasTests,
      fileCount: u.fileCount, bytes: u.bytes, churn: u.churn,
      issues: (u.issues ?? []).map(slimIssue),
    })),
    issues: { sweepBatches: (doc.issues?.sweepBatches ?? [[]]).map((b) => b.map(slimIssue)) },
    probes: {
      versionDrift: doc.probes?.versionDrift ?? [],
      publishMetadata: doc.probes?.publishMetadata ?? [],
      hostDiscoveryNearMisses: doc.probes?.hostDiscoveryNearMisses ?? [],
    },
  };
}
