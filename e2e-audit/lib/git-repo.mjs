// Scratch temporary directory, real git repo, and active ticket fixture helpers.
// Every created directory supports guaranteed cleanup in after()/finally hooks.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { canonicalJson, sha256Hex } from './crypto.mjs';

const TICKET_HASH_DOMAIN = 'adlc:ticket:v1\0';

export function computeTicketHash(ticket) {
  return sha256Hex(TICKET_HASH_DOMAIN + canonicalJson(ticket));
}

export function ticketShardFilename(id) {
  const raw = String(id);
  const slug = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '') || 'ticket';
  const hash = createHash('sha256').update(Buffer.from(raw, 'utf8')).digest('hex');
  return `${slug}--${hash}.json`;
}

export function makeTempDir(prefix = 'adlc-e2e-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

export function cleanupDir(dir) {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup
  }
}

export async function withTempDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  try {
    return await fn(dir);
  } finally {
    cleanupDir(dir);
  }
}

function cleanGitEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR']) {
    delete env[k];
  }
  return { ...env, ...extra };
}

export function createScratchRepo({
  prefix = 'adlc-e2e-repo-',
  branch = 'main',
  initialFiles = { 'README.md': '# scratch repo\n' },
  initialCommit = true,
} = {}) {
  const dir = makeTempDir(prefix);

  const git = (args, opts = {}) => {
    return execFileSync('git', args, {
      cwd: opts.cwd ?? dir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: cleanGitEnv(opts.env),
    }).trim();
  };

  const writeFile = (relPath, content) => {
    const abs = join(dir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    return abs;
  };

  const commit = (message = 'commit', files = null) => {
    if (Array.isArray(files) && files.length > 0) {
      git(['add', '-f', '--', ...files]);
    } else {
      git(['add', '-A']);
    }
    git(['commit', '-m', message, '--allow-empty']);
    return headSha();
  };

  const headSha = () => git(['rev-parse', 'HEAD']);

  git(['init', '-b', branch]);
  git(['config', 'user.name', 'ADLC E2E']);
  git(['config', 'user.email', 'adlc-e2e@example.test']);
  git(['config', 'commit.gpgsign', 'false']);

  for (const [rel, content] of Object.entries(initialFiles)) {
    writeFile(rel, content);
  }
  if (initialCommit) {
    commit('initial commit');
  }

  return {
    dir,
    git,
    writeFile,
    commit,
    headSha,
    cleanup: () => cleanupDir(dir),
  };
}

export function writeActiveTicket(repoDir, {
  id = 'T1',
  title = 'Test ticket',
  rails = ['test/frozen.test.mjs'],
  scope = ['src/**'],
  status = 'open',
  completed = false,
  category = 'feature',
  priority = 'medium',
  setCurrentTicket = true,
  config = null,
  extra = {},
} = {}) {
  const ticketsDir = join(repoDir, '.adlc', 'tickets');
  mkdirSync(ticketsDir, { recursive: true });
  writeFileSync(
    join(ticketsDir, '.store.json'),
    `${JSON.stringify({ format: 'adlc-ticket-directory', version: 1 }, null, 2)}\n`,
    'utf8',
  );
  const ticket = {
    id,
    title,
    status,
    completed,
    category,
    priority,
    scope,
    rails,
    acceptance: ['All tests pass'],
    ...extra,
  };
  const shardName = ticketShardFilename(id);
  writeFileSync(
    join(ticketsDir, shardName),
    `${JSON.stringify(ticket, null, 2)}\n`,
    'utf8',
  );
  if (setCurrentTicket) {
    writeFileSync(
      join(repoDir, '.adlc', 'current-ticket.json'),
      `${JSON.stringify({ id, ticketHash: computeTicketHash(ticket) }, null, 2)}\n`,
      'utf8',
    );
  }
  if (config !== null) {
    writeFileSync(
      join(repoDir, '.adlc', 'config.json'),
      `${JSON.stringify(config, null, 2)}\n`,
      'utf8',
    );
  }
  return ticket;
}
