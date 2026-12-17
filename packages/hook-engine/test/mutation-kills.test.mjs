import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GITATTRIBUTES_SHELL_RE } from '../lib/command-flags.mjs';
import { normalizeError } from '../lib/flail-transcript.mjs';
import { evaluateGeminiStop } from '../lib/gemini-stop-verify.mjs';
import {
  CANONICAL_IN_SESSION_TRUST_ROOT_RAILS,
  discoverLinkedWorktrees,
} from '../lib/rail-policy.mjs';
import { createPersistentTracker, TRUST_ROOT_PATHS } from '../lib/session-tracker.mjs';
import { classifyManifestEntryVerdict } from '../lib/verdict.mjs';

describe('@adlc/hook-engine mutation kills', () => {
  it('re-exports GITATTRIBUTES_SHELL_RE from command-flags', () => {
    assert.ok(GITATTRIBUTES_SHELL_RE instanceof RegExp);
    assert.equal(GITATTRIBUTES_SHELL_RE.test('.gitattributes'), true);
  });

  it('normalizes single-char directory path prefixes in flail-transcript', () => {
    assert.equal(normalizeError('at a/foo.js:12'), 'at');
  });

  it('rail-policy enforces 4096-byte gitdir pointer limit and includes non-.adlc trust roots', (t) => {
    assert.ok(CANONICAL_IN_SESSION_TRUST_ROOT_RAILS.includes('.gitattributes'));
    assert.equal(CANONICAL_IN_SESSION_TRUST_ROOT_RAILS.includes('.adlc'), false);
    assert.equal(CANONICAL_IN_SESSION_TRUST_ROOT_RAILS.includes('.env.local'), true);

    const dir = mkdtempSync(join(tmpdir(), 'he-wt-limit-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const repo = join(dir, 'repo');
    const wtOk = join(dir, 'wt-ok');
    const wtBig = join(dir, 'wt-big');
    mkdirSync(join(repo, '.git', 'worktrees', 'ok'), { recursive: true });
    mkdirSync(join(repo, '.git', 'worktrees', 'big'), { recursive: true });
    mkdirSync(wtOk, { recursive: true });
    mkdirSync(wtBig, { recursive: true });

    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(repo, '.git', 'worktrees', 'ok', 'commondir'), '../..\n');
    writeFileSync(join(repo, '.git', 'worktrees', 'ok', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(repo, '.git', 'worktrees', 'big', 'commondir'), '../..\n');
    writeFileSync(join(repo, '.git', 'worktrees', 'big', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(wtOk, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'ok')}\n`);
    writeFileSync(join(wtBig, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'big')}\n`);

    const okContent = `${join(wtOk, '.git')}\n`;
    const bigContent = `${join(wtBig, '.git')}\n${' '.repeat(4097 - join(wtBig, '.git').length)}`;
    writeFileSync(join(repo, '.git', 'worktrees', 'ok', 'gitdir'), okContent);
    writeFileSync(join(repo, '.git', 'worktrees', 'big', 'gitdir'), bigContent);

    const linked = discoverLinkedWorktrees(repo);
    assert.deepEqual(linked, [realpathSync(wtOk)]);
  });

  it('session-tracker TRUST_ROOT_PATHS includes .booster/**', () => {
    assert.ok(TRUST_ROOT_PATHS.includes('.booster/**'));
  });

  it('verdict recognizes reviewVerdict and state keys', () => {
    assert.equal(classifyManifestEntryVerdict({ data: { reviewVerdict: 'needs-attention' } }), 'fail');
    assert.equal(classifyManifestEntryVerdict({ data: { state: 'pending-human' } }), 'unapproved');
  });

  it('evaluateGeminiStop anchors tool paths via rawWd when present', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'he-gsv-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, 'repo');
    const outside = join(dir, 'outside');
    mkdirSync(join(repo, '.adlc'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(repo, '.adlc', 'tickets.json'), JSON.stringify({
      tickets: [{ id: 'T1', title: 't', rails: ['rails.txt'], scope: ['**'] }],
    }));
    writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
    writeFileSync(join(repo, '.adlc', 'sessions.json'), '{}');

    const sid = 'sess-gsv-1';
    const tpDir = join(dir, '.gemini', 'jetski', 'brain', sid, '.system_generated', 'logs');
    mkdirSync(tpDir, { recursive: true });
    const tpWithCwd = join(tpDir, 'transcript.jsonl');
    writeFileSync(tpWithCwd, `${JSON.stringify({
      type: 'assistant',
      toolCalls: [{ name: 'write_file', args: { file_path: 'escape.txt', cwd: outside } }],
    })}\n`);

    const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1', HOME: dir };
    const tr = createPersistentTracker(repo, env);
    tr.recordTranscript(sid, tpWithCwd);
    tr.recordActiveTicket(sid, 'T1');
    tr.recordToolCall(sid, { isMutating: true });

    const helpers = {
      PLUGIN_ROOT: dir,
      resolveWorkspaceRoot: () => repo,
      declaredOuterWorkspace: () => null,
      discoverRootFromTranscriptRecords: () => null,
      hasUnambiguousWorkspaceCwd: () => true,
      extractToolCalls: (rec) => rec.toolCalls ?? [],
      extractToolName: ({ toolCall }) => toolCall.name,
      extractArgs: ({ toolCall }) => toolCall.args,
      extractFilePaths: ({ toolCall }) => [toolCall.args.file_path],
      findAdlcRoot: (p) => (p.startsWith(repo) ? repo : null),
      canonicalizeExisting: (p) => p,
    };

    const resOutsideCwd = evaluateGeminiStop(
      { conversationId: sid, transcriptPath: tpWithCwd, workspacePaths: [repo] },
      { env, helpers },
    );
    assert.equal(resOutsideCwd.decision, 'continue');
    assert.match(resOutsideCwd.reason, /outside repository workspace/i);

    const sidNoCwd = 'sess-gsv-2';
    const tpDir2 = join(dir, '.gemini', 'jetski', 'brain', sidNoCwd, '.system_generated', 'logs');
    mkdirSync(tpDir2, { recursive: true });
    const tpNoCwd = join(tpDir2, 'transcript.jsonl');
    writeFileSync(tpNoCwd, `${JSON.stringify({
      type: 'assistant',
      toolCalls: [{ name: 'write_file', args: { file_path: 'inside.txt' } }],
    })}\n`);
    const tr2 = createPersistentTracker(repo, env);
    tr2.recordTranscript(sidNoCwd, tpNoCwd);
    tr2.recordActiveTicket(sidNoCwd, 'T1');
    tr2.recordToolCall(sidNoCwd, { isMutating: true });

    const resNoCwd = evaluateGeminiStop(
      { conversationId: sidNoCwd, transcriptPath: tpNoCwd, workspacePaths: [repo] },
      { env, helpers },
    );
    assert.doesNotMatch(resNoCwd.reason ?? '', /outside repository workspace/i);
  });
});
