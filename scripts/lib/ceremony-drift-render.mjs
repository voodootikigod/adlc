// Issue rendering, sanitization, and ref/id validation for ceremony-drift.

/** Durable identity marker embedded in managed tracking issues. */
export const MARKER = '<!-- adlc:ceremony-drift -->';

/** Dedicated label for fast deterministic tracking-issue lookup. */
export const LABEL = 'ceremony-drift';

/** Final backstop headroom under GitHub's ~65_536-byte issue-body limit. */
export const MAX_BODY = 60_000;

const MAX_BASE_REF = 256;
const SAFE_BASE_REF = /^[A-Za-z0-9][A-Za-z0-9._/@+=,-]*$/;
const UNRENDERABLE_REF = 'UNRENDERABLE-BASE-REF';
const SAFE_TICKET_HASH = /^[0-9a-f]{64}$/;
const MAX_TICKET_ID = 128;
const MAX_RAILS_SHOWN = 25;
const SAFE_TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const isRenderableRef = (ref) =>
  typeof ref === 'string' && ref.length <= MAX_BASE_REF && SAFE_BASE_REF.test(ref);

export const isRenderableHash = (hash) => typeof hash === 'string' && SAFE_TICKET_HASH.test(hash);

const isRenderableId = (id) =>
  typeof id === 'string' && id.length <= MAX_TICKET_ID && SAFE_TICKET_ID.test(id);

const commandRef = (baseRef) => (isRenderableRef(baseRef) ? baseRef : UNRENDERABLE_REF);

/** The git ref drift is measured against (`BASE_REF` env or `origin/main`). */
export function resolveDriftBaseRef(env = process.env) {
  return env.BASE_REF || 'origin/main';
}

export function reviewCommand(baseRef = resolveDriftBaseRef()) {
  return `adlc ticket-prune --base-ref ${commandRef(baseRef)} --infer-scope        # dry run: review the set`;
}

const completeCmd = (t) => {
  const id = typeof t === 'string' ? t : t?.id;
  const hash = typeof t === 'object' && t !== null ? t.ticketHash : undefined;
  const expectArg = isRenderableHash(hash) ? ` --expect ${hash}` : '';
  return `adlc ticket complete ${id}${expectArg} --write --authorize --json`;
};

const mdField = (value, { max = 200 } = {}) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\`*_{}\[\]()#+!|<>]/g, (c) => `\\${c}`)
    .slice(0, max);

function clampBody(body, baseRef = resolveDriftBaseRef()) {
  if (body.length <= MAX_BODY) return body;
  const notice =
    '\n\n---\n\n> ⚠ This issue was truncated: the full drift set exceeds GitHub\'s ' +
    `issue-body size limit. Run \`adlc ticket-prune --base-ref ${commandRef(baseRef)} --infer-scope\` locally ` +
    'to see every entry.';
  const budget = MAX_BODY - notice.length;
  const cut = body.lastIndexOf('\n', budget);
  return body.slice(0, cut > 0 ? cut : budget) + notice;
}

/**
 * Render the tracking-issue body deterministically (sorted by id) so unchanged
 * drift produces a byte-identical body for idempotent diffing in decideAction.
 */
export function renderIssueBody(
  needsCeremony,
  { activeTicketId = null, activeTicketUnknown = false, baseRef = resolveDriftBaseRef() } = {}
) {
  const entries = [...(needsCeremony ?? [])].sort((a, b) =>
    String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
  );

  const rowsFor = (list) =>
    list.map((t) => {
      const rails = Array.isArray(t?.rails) ? t.rails : [];
      const shown = rails.slice(0, MAX_RAILS_SHOWN).map((r) => `\`${mdField(r)}\``);
      const omitted = rails.length - shown.length;
      const railList = rails.length
        ? shown.join(', ') + (omitted > 0 ? `, _…and ${omitted} more_` : '')
        : '_(none)_';
      return [
        `### ${t?.id != null ? mdField(t.id) : '(unknown id)'}`,
        '',
        `- **Blocker:** \`${mdField(t?.blocker ?? 'unknown')}\``,
        `- **Frozen rails:** ${railList}`,
        `- **Detected because:** ${t?.reason != null ? mdField(t.reason) : '(no reason recorded)'}`,
      ].join('\n');
    });

  const railsFreeze = entries.filter((t) => t?.blocker === 'rails-freeze');
  const manual = entries.filter((t) => t?.blocker !== 'rails-freeze');

  const isConfirmedDone = (t) =>
    !activeTicketUnknown && String(t?.reason ?? '').startsWith('explicit status:');
  const isActive = (t) => activeTicketId != null && t?.id === activeTicketId;

  const activeEntries = railsFreeze.filter(isActive);
  const confirmed = railsFreeze.filter((t) => !isActive(t) && isConfirmedDone(t));
  const unconfirmed = railsFreeze.filter((t) => !isActive(t) && !isConfirmedDone(t));

  const completable = confirmed.filter((t) => isRenderableId(t?.id));
  const unsafeIds = confirmed.filter((t) => !isRenderableId(t?.id));

  const sections = [];

  if (activeEntries.length) {
    sections.push(
      `## ⚠ Currently active — do NOT complete (${activeEntries.length})`,
      '',
      'The active-ticket pointer names this ticket, so work on it is presumably in',
      'flight. It appears here only because its declared scope already resolves to',
      'tracked files, which is what in-progress work on existing paths looks like.',
      '',
      '**Completing it would expire its rails while it is still being built.**',
      '',
      'The ceremony command has no per-ticket filter — it completes every stale',
      'rail-freezing ticket it finds, including this one. It is not excluded by',
      'listing it here. If it is genuinely finished, clear the active-ticket',
      'pointer first; otherwise complete the other tickets individually.',
      '',
      ...rowsFor(activeEntries),
      ''
    );
  }

  if (confirmed.length) {
    sections.push(
      `## Explicitly done (${confirmed.length})`,
      '',
      'These carry an explicit done-shaped `status`, so the ticket itself asserts it',
      'is finished. Under T36 rails expire only once a ticket is marked `completed: true`,',
      'so until then they keep freezing paths for unrelated work.',
      '',
      '`rails-guard-ci.assertBaseTicketContractsPreserved` denies field changes to',
      'existing base tickets, so an ordinary PR cannot complete a railed ticket. This',
      'is reserved for the protected-base admin ceremony — see the procedure below.',
      '',
      ...rowsFor(confirmed),
      ''
    );
  }

  if (unconfirmed.length) {
    sections.push(
      `## Needs confirmation before completing (${unconfirmed.length})`,
      '',
      'These have **no explicit done-status**. Most were inferred shipped only',
      'because every declared scope glob already resolves to a tracked file — which',
      'is equally true of an active ticket whose work touches existing paths. That',
      'evidence cannot distinguish "finished" from "in progress on existing files".',
      'Entries whose evidence could not be read at all land here too, deliberately.',
      ...(activeTicketUnknown
        ? [
            '',
            '> The active-ticket pointer could not be resolved on this run, so **every**',
            '> entry is listed here: without knowing which ticket is in flight, none can',
            '> be advertised as safe to bulk-complete.',
          ]
        : []),
      '',
      'Completing a ticket expires its rails, so confirm each one is genuinely done',
      'before including it. The ceremony command has no per-ticket filter: if any of',
      'these is not finished, complete the finished ones individually instead.',
      '',
      ...rowsFor(unconfirmed),
      ''
    );
  }

  if (manual.length) {
    sections.push(
      `## Needs a manual decision (${manual.length})`,
      '',
      'These carry a `completed` field that is present but not `true`. The completion',
      'ceremony will **not** clear them — completing them means overwriting a value',
      'someone set deliberately, which it refuses to do by design. Decide per ticket',
      'whether the field is stale (set it to `true` via the protected-base path) or',
      'the ticket genuinely is not done (leave it, and it will keep being reported',
      'here until it is completed or its scope changes).',
      '',
      ...rowsFor(manual),
      ''
    );
  }

  const procedure = !railsFreeze.length
    ? []
    : [
        '## Clearing these',
        '',
        '> **Protected-base admin action.** Completing a rail-freezing ticket expires',
        "> its rails, and rails-guard-ci denies that diff on an ordinary PR, so these",
        '> land on `main` the way other protected-base ticket changes do.',
        '>',
        '> **This check runs in CI and cannot see whether a ticket is still being',
        "> built** — `.adlc/current-ticket.json` is gitignored, so a CI checkout never",
        '> has one and an empty checkout looks identical to "nothing in progress".',
        '> Run the review from a checkout where your active-ticket pointer lives, and',
        '> confirm each id is genuinely finished before completing it.',
        '',
        'Review the current drift set (read-only — expires no rails):',
        '',
        '```bash',
        reviewCommand(baseRef),
        '```',
        '',
        ...(completable.length
          ? [
              'Complete each finished ticket individually. Each command below is bound to',
              "one id, goes through the store's transaction (lock + expected-snapshot",
              'check), and records completion evidence to `.adlc/manifest.jsonl` — it',
              'completes exactly that ticket and nothing else:',
              '',
              '**Export `ADLC_MANIFEST_KEY` first.** Every ticket here declares a rail, so',
              'the store is a frozen trust root and each write is an audited override that',
              'must be signed. Without the key the command refuses and changes nothing.',
              '',
              '```bash',
              ...completable.map((t) => completeCmd(t)),
              '```',
              '',
            ]
          : []),
        ...(unconfirmed.length
          ? [
              (completable.length ? 'The' : 'No ready command is offered: the') +
                ` ${unconfirmed.length} ticket(s) under "Needs confirmation" were inferred` +
                ' shipped only because their scope already resolves to tracked files —',
              'indistinguishable from an active ticket editing existing files. Give each',
              'genuinely-done ticket an explicit done-`status` so it appears above, or, once',
              'you have verified one by hand, complete just that id:',
              '`adlc ticket complete <id> --write --authorize --json`.',
              '',
            ]
          : []),
        ...(unsafeIds.length
          ? [
              `⚠ ${unsafeIds.length} confirmed ticket(s) have an id that cannot be safely`,
              'rendered as a shell command (it contains characters outside',
              '`[A-Za-z0-9._-]`). No command is shown for them, deliberately — an id is',
              'interpolated into copy-paste shell, and a crafted id could inject. Complete',
              'them through tooling that takes the id as a real argument, and consider',
              `renaming: ${unsafeIds.map((t) => '`' + mdField(t?.id) + '`').join(', ')}.`,
              '',
            ]
          : []),
      ];

  const body = [
    MARKER,
    '',
    'Shipped tickets whose declared scope resolves to tracked files on `main`, but',
    'which are still active in the ticket store.',
    '',
    ...sections,
    ...procedure,
    '---',
    '',
    '_Maintained automatically by `.github/workflows/ceremony-drift.yml`. This issue',
    'closes on its own once the set is empty; edits to the body are overwritten._',
  ].join('\n');

  return clampBody(body, baseRef);
}

/** Title reflects the count so drift is legible from a notification alone. */
export function renderIssueTitle(needsCeremony) {
  const n = (needsCeremony ?? []).length;
  return `Ticket ceremony drift: ${n} shipped ticket${n === 1 ? '' : 's'} awaiting completion`;
}
