// Core orchestration logic for lesson-foundry — pure/near-pure functions.
// Reads findings, clusters, routes, and produces emission plans.

import { readFileSync, readdirSync } from 'node:fs';
import { readEntries } from '@adlc/core';
import { clusterFindings } from './cluster.mjs';
import { routeCluster, clusterName, clusterId, clusterMembers, findingHash } from './route.mjs';
import { planEmissions } from './emit.mjs';
import { hasDefenseContent } from './artifact-io.mjs';
import { safeArtifactStem } from './sanitize.mjs';
import { parseLintMetadata, parseSkillMetadata, parseTemplateLineMetadata } from './defense-meta.mjs';

/**
 * Load findings from the ledger.
 * Returns { findings, skipped, filtered }
 * - findings: valid entries with verdict !== 'killed'
 * - skipped: count of malformed lines
 * - filtered: count of killed entries
 */
export function loadFindings(ledgerName, dir) {
  const { entries, skipped } = readEntries(ledgerName, dir);

  const live = [];
  let filtered = 0;
  let malformed = 0;

  for (const e of entries) {
    if (e === null || typeof e !== 'object' || Array.isArray(e) || typeof e.desc !== 'string' || e.desc.trim() === '') {
      malformed++;
      continue;
    }
    if (e.verdict === 'killed') {
      filtered++;
    } else {
      live.push(e);
    }
  }

  return { findings: live, skipped: skipped.length + malformed, filtered };
}

/**
 * Build clusters from findings.
 * Returns array of cluster objects:
 * { name, indices, size, route, sample }
 */
export function buildClusters(findings, minSize, threshold = 0.5) {
  if (findings.length === 0) return [];

  const rawClusters = clusterFindings(findings, threshold);

  return rawClusters
    .filter((indices) => indices.length >= minSize)
    .map((indices) => {
      const clusterFinds = indices.map((i) => findings[i]);
      const route = routeCluster(clusterFinds);
      const name = clusterName(clusterFinds);
      const id = clusterId(clusterFinds);
      const members = clusterMembers(clusterFinds);
      const sample = clusterFinds[0]?.desc ?? '';
      return { id, members, name, indices, size: indices.length, route, sample };
    });
}

/**
 * Check gate condition: is every cluster actually defended?
 *
 * Uses structural metadata parsing (`defense-meta.mjs`) so prose, git SHAs, or
 * slug prefix collisions never falsely credit unrelated clusters. Discovers
 * both canonical `<outDir>/<safeName>/SKILL.md` and legacy `<outDir>/<name>.SKILL.md`.
 */
export function findUnbankedClusters(
  clusters,
  outDir,
  existsSync,
  readFile = defaultReadFile,
  readDir = defaultReadDir,
  minSize = 2,
  findings = null,
  threshold = 0.5,
) {
  const templatePath = `${outDir}/interrogation-template.md`;
  let templateMeta = null;
  const getTemplateMeta = () => {
    if (templateMeta === null) {
      const content = (existsSync(templatePath) ? readFile(templatePath) : '') ?? '';
      templateMeta = content.split(/\r?\n/).map(parseTemplateLineMetadata);
    }
    return templateMeta;
  };

  let dirEntries = null;
  const listDir = () => {
    if (dirEntries === null) dirEntries = readDir(outDir);
    return dirEntries;
  };

  const safeRead = (path) => {
    try {
      return readFile(path);
    } catch {
      return null;
    }
  };

  const hasLintScript = (stem) => {
    const checkPath = `${outDir}/check-${stem}.mjs`;
    if (!existsSync(checkPath)) return false;
    return hasDefenseContent(safeRead(checkPath));
  };

  return clusters.filter((cluster) => {
    const { route, name, id, members = [] } = cluster;
    const safeName = safeArtifactStem(name);

    // Slug-named legacy credit ONLY when the file exists, parses cleanly, and
    // records no member keys (pre-overlap defense).
    if (route === 'lint') {
      const lintPath = `${outDir}/${name}.lint.json`;
      if (existsSync(lintPath)) {
        const meta = parseLintMetadata(safeRead(lintPath));
        if (meta !== null && !meta.recordsMembers && hasLintScript(name)) return false;
      }
    } else if (route === 'skill') {
      const skillPaths = [`${outDir}/${safeName}/SKILL.md`, `${outDir}/${name}.SKILL.md`];
      for (const skillPath of skillPaths) {
        if (!existsSync(skillPath)) continue;
        const meta = parseSkillMetadata(safeRead(skillPath));
        if (meta !== null && !meta.recordsMembers) return false;
      }
    }

    let candidates;
    if (route === 'lint') {
      candidates = listDir()
        .filter((e) => e.endsWith('.lint.json') && hasLintScript(e.slice(0, -'.lint.json'.length)))
        .map((e) => parseLintMetadata(safeRead(`${outDir}/${e}`)));
    } else if (route === 'skill') {
      const skillFiles = [];
      for (const e of listDir()) {
        if (e.endsWith('.SKILL.md')) {
          skillFiles.push(`${outDir}/${e}`);
        } else if (
          e !== '.' &&
          e !== '..' &&
          !e.includes('/') &&
          !e.includes('\\') &&
          existsSync(`${outDir}/${e}/SKILL.md`)
        ) {
          skillFiles.push(`${outDir}/${e}/SKILL.md`);
        }
      }
      candidates = skillFiles.map((p) => parseSkillMetadata(safeRead(p)));
    } else {
      candidates = getTemplateMeta();
    }

    const related = candidates.filter((meta) =>
      meta !== null && (
        members.some((m) => meta.members.has(m))
        || (Boolean(id) && meta.id === id)
        || meta.slug === name
        || meta.slug === safeName
      ),
    );

    if (related.length === 0) return true;

    const covered = members.filter((m) => related.some((meta) => meta.members.has(m)));
    if (covered.length === 0) return related.every((meta) => meta.recordsMembers);

    const coveredSet = new Set(covered);
    if (Array.isArray(findings) && Array.isArray(cluster.indices)) {
      const uncoveredFindings = cluster.indices
        .map((i) => findings[i])
        .filter((f) => f && !coveredSet.has(findingHash(f).slice(0, 12)));
      if (uncoveredFindings.length < minSize) return false;
      const subclusters = clusterFindings(uncoveredFindings, threshold);
      return subclusters.some((sub) => sub.length >= minSize);
    }
    return members.length - covered.length >= minSize;
  });
}

function defaultReadFile(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function defaultReadDir(path) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/**
 * Run the full foundry pipeline (pure orchestration — no I/O beyond ledger read).
 * Returns { findings, skipped, filtered, clusters, plan, unbanked }
 */
export async function runFoundry({
  ledgerName,
  ledgerDir,
  minSize,
  outDir,
  threshold = 0.5,
  llmRefinements = new Map(),
}) {
  const { findings, skipped, filtered } = loadFindings(ledgerName, ledgerDir);
  const clusters = buildClusters(findings, minSize, threshold);
  const plan = planEmissions(clusters, findings, outDir, llmRefinements);

  return { findings, skipped, filtered, clusters, plan };
}
