// defense-meta.mjs — structural metadata parsers for lesson-foundry defenses.
// Replaces naive substring `.includes()` checks so prose, URLs, git SHAs, or
// slug prefixes can never falsely credit unrelated clusters.

import { hasDefenseContent } from './artifact-io.mjs';

function unquoteYamlScalar(raw) {
  const s = String(raw ?? '').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      return typeof parsed === 'string' ? parsed.trim() : s;
    } catch {
      return s.slice(1, -1).trim();
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'").trim();
  }
  return s;
}

function parseMemberList(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((item) => unquoteYamlScalar(item))
      .filter(Boolean);
  }
  return unquoteYamlScalar(trimmed).split(/\s+/).filter(Boolean);
}

/**
 * Parse structural metadata from a `.lint.json` descriptor.
 * Returns null if the file is empty or not a valid JSON object.
 */
export function parseLintMetadata(text) {
  if (!hasDefenseContent(text)) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const recordsMembers = Object.prototype.hasOwnProperty.call(parsed, 'members')
    && Array.isArray(parsed.members);
  const members = new Set(
    recordsMembers
      ? parsed.members.filter((m) => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim())
      : [],
  );
  const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : null;
  const slug = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : null;
  return { id, slug, members, recordsMembers };
}

/**
 * Parse structural metadata from a `SKILL.md` file.
 * When YAML frontmatter is present, inspects ONLY the frontmatter block so body
 * prose or code blocks can never spoof `cluster-id:` or `cluster-members:`.
 * When no frontmatter block exists, inspects standalone metadata lines only.
 */
export function parseSkillMetadata(text) {
  if (!hasDefenseContent(text)) return null;
  const lines = String(text).split(/\r?\n/);

  let id = null;
  let slug = null;
  const members = new Set();
  let recordsMembers = false;

  if (lines[0] === '---') {
    const endIdx = lines.indexOf('---', 1);
    if (endIdx >= 1) {
      const fmLines = lines.slice(1, endIdx);
      for (let i = 0; i < fmLines.length; i++) {
        const line = fmLines[i];
        const m = line.match(/^(cluster-id|cluster-members|cluster):(.*)$/);
        if (!m) continue;
        const key = m[1];
        const val = m[2].trim();
        if (key === 'cluster-id') {
          const clean = unquoteYamlScalar(val);
          if (clean) id = clean;
        } else if (key === 'cluster') {
          const clean = unquoteYamlScalar(val);
          if (clean) slug = clean;
        } else if (key === 'cluster-members') {
          recordsMembers = true;
          for (const tok of parseMemberList(val)) members.add(tok);
          if (!val) {
            for (let j = i + 1; j < fmLines.length; j++) {
              const item = fmLines[j].match(/^\s+-\s+(.+)$/);
              if (!item) break;
              const tok = unquoteYamlScalar(item[1]);
              if (tok) members.add(tok);
              i = j;
            }
          }
        }
      }
      return { id, slug, members, recordsMembers };
    }
  }

  // Fallback for frontmatter-less legacy or hand-written skill files:
  // accept ONLY standalone metadata lines (optionally wrapped in HTML comments).
  for (const line of lines) {
    const m = line.match(/^\s*(?:<!--\s*)?(cluster-id|cluster-members|cluster):\s*(.*?)(?:\s*-->)?\s*$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim();
    if (key === 'cluster-id') {
      const clean = unquoteYamlScalar(val);
      if (clean) id = clean;
    } else if (key === 'cluster') {
      const clean = unquoteYamlScalar(val);
      if (clean) slug = clean;
    } else if (key === 'cluster-members') {
      recordsMembers = true;
      for (const tok of parseMemberList(val)) members.add(tok);
    }
  }

  return { id, slug, members, recordsMembers };
}

/**
 * Parse structural metadata from the trailing machine-annotation block of one
 * `interrogation-template.md` line (`*(...)*` or `<!-- ... -->` at EOL).
 */
export function parseTemplateLineMetadata(line) {
  const empty = { id: null, slug: null, members: new Set(), recordsMembers: false };
  if (typeof line !== 'string' || !line.trim()) return empty;

  const trimmed = line.trimEnd();
  let annot = null;
  if (trimmed.endsWith('-->')) {
    const openIdx = trimmed.lastIndexOf('<!--');
    if (openIdx !== -1 && openIdx + 4 <= trimmed.length - 3) {
      const candidate = trimmed.slice(openIdx + 4, -3);
      if (!candidate.includes('-->')) annot = candidate;
    }
  } else {
    const italicMatch = trimmed.match(/\*\(([^*)]*)\)\*$/);
    if (italicMatch) annot = italicMatch[1];
  }
  if (annot === null) return empty;

  const slugMatch = annot.match(/(?:^|[,\s])cluster:\s*([^\s,)]+)(?=[,\s)]|$)/);
  const idMatch = annot.match(/(?:^|[,\s])cluster-id:\s*([0-9a-zA-Z_]+(?:-[0-9a-zA-Z_]+)*)(?=[,\s)]|$)/);
  const membersMatch = annot.match(/(?:^|[,\s])cluster-members:\s*([^,)\r\n]*?)(?=[,)]|$)/);

  const members = new Set(
    membersMatch ? membersMatch[1].trim().split(/\s+/).filter(Boolean) : [],
  );
  return {
    id: idMatch ? idMatch[1] : null,
    slug: slugMatch ? slugMatch[1] : null,
    members,
    recordsMembers: membersMatch !== null,
  };
}
