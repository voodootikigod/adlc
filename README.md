# ADLC — Agentic Development Lifecycle Toolkit

[![CI](https://github.com/voodootikigod/adlc/actions/workflows/ci.yml/badge.svg)](https://github.com/voodootikigod/adlc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)

A workspace of **zero-dependency, gate-shaped Node.js CLIs** for running software
development the way frontier models actually behave — not the way humans do.

The SDLC is 60 years of defenses against *human* failure modes (forgetfulness, ego,
fatigue). Models have a different flaw profile: premature satisfaction, sycophancy,
context rot, confident hallucination, reward hacking. The **Agentic Development
Lifecycle (ADLC)** redesigns every phase, gate, and loop around those flaws. Read the
full thesis in [ADLC.md](./ADLC.md).

---

## Why this exists

> Cut SDLC human-coordination rituals whose failure modes models do not share; every
> phase, gate, and loop in this lifecycle traces either to a model failure mode it
> defends against (or model property it exploits), or to a human-at-the-gate failure
> mode at the two mandatory human gates (P1 and P6).

Each tool is a small CLI that enforces one machine-checkable gate. They share a runtime
convention (`.adlc/` for tickets, ledgers, and gate evidence) and a common contract
(see [CONVENTIONS.md](./CONVENTIONS.md)) so independently built tools feel like one
product.

## Install

One command installs the gate toolkit **and** the native ADLC integration for
every agent harness it finds on your machine:

```sh
curl -fsSL https://www.agenticlifecycle.ai/install.sh | sh
```

Then `cd` into a repo and run `adlc init`.

Requires **macOS or Linux** and **Node.js 18+** — the installer checks Node and
stops if it is missing rather than installing a runtime for you. Harnesses you
do not have are left alone.

Automated: Claude Code, Codex, GitHub Copilot, pi, Google Antigravity, herdr.
Two need a step the installer cannot take for you, and it prints them:
**Cursor** installs plugins through its in-app marketplace, and **OpenCode**
scaffolds the current directory, so it must be run inside your repo rather than
from wherever you invoked the installer. pi is also skipped below Node 22.19,
which is its own floor.

**Windows is not supported yet.** A `windows-latest` run of the core gate suites
passed 6 of 28: the shared bin-resolution path builds `D:\D:\…` from an
already-absolute Windows path, and most gates die on it. Use WSL until that is
fixed. (`adlc fleet` is POSIX-only by design regardless.)

Piping a remote script to a shell is a real tradeoff — see
[ADR-0018](./docs/adr/0018-first-party-curl-installer.md) for why we serve one
and what controls sit behind it.

**For CI, or to read it first**, fetch and run as separate steps:

```sh
tmp=$(mktemp -d) \
  && curl -fsSL https://www.agenticlifecycle.ai/install.sh -o "$tmp/install.sh" \
  && [ -s "$tmp/install.sh" ] \
  && sh "$tmp/install.sh"
```

Every link matters, including the first: if `mktemp` fails, `$tmp` is empty and
an unchained `curl -o "$tmp/install.sh"` resolves to `/install.sh` — a write to
the filesystem root. Without the non-empty check, a failed download still runs
`sh` on an empty file and reports success anyway.

In the piped one-liner the exit status is `sh`'s, not `curl`'s — a failed or
empty download makes `sh` read nothing and exit 0, reporting success having
installed nothing. Two steps make a failed download fail.

### Just the toolkit

Each package publishes independently under the `@adlc` npm scope. For normal use,
install the dispatcher and run tools through the stable `adlc <tool>` surface:

```sh
npm install -g @adlc/cli
adlc spec-lint <spec.md>

# or run without installing
npx @adlc/cli spec-lint <spec.md>
```

Individual packages can still be installed for package development, but Codex skills,
hooks, CI, and lifecycle docs should use the dispatcher.

## The toolkit

| Phase | Packages |
| --- | --- |
| **Spec & ticket shaping** | [`parallax`](./packages/fleet/docs/parallax.md) · [`spec-lint`](./packages/spec-lint) · [`premortem`](./packages/fleet/docs/premortem.md) · [`coldstart`](./packages/coldstart) · [`ticket-prune`](./packages/fleet/docs/ticket-prune.md) · [`tickets`](./packages/tickets) · [`ticket-sync`](./packages/fleet/docs/ticket-sync.md) · [`backlog-groom`](./packages/backlog-groom) |
| **Execution supervision & rails** | [`preflight`](./packages/fleet/docs/preflight.md) · [`model-router`](./packages/model-router) · [`merge-forecast`](./packages/merge-forecast) · [`rails-guard`](./packages/rails-guard) · [`build-gate`](./packages/build-gate) · [`flail-detector`](./packages/flail-detector) · [`consensus-fix`](./packages/prosecute/docs/consensus-fix.md) · [`context-handoff`](./packages/context-handoff) · [`fleet`](./packages/fleet) · [`autopilot`](./packages/autopilot) · [`runner`](./packages/runner) |
| **Review evidence & calibration** | [`behavior-diff`](./packages/hollow-test/docs/behavior-diff.md) · [`gate-manifest`](./packages/gate-manifest) · [`hollow-test`](./packages/hollow-test) · [`prosecute`](./packages/prosecute) · [`review-calibration`](./packages/review-calibration) · [`model-ratchet`](./packages/prosecute/docs/model-ratchet.md) · [`gate-fuzzing`](./packages/hollow-test/docs/gate-fuzzing.md) · [`decision-layer`](./packages/prosecute/docs/decision-layer.md) |
| **Compounding defenses** | [`lesson-foundry`](./packages/lesson-foundry) · [`rejection-mining`](./packages/rejection-mining) · [`skill-rot`](./packages/lesson-foundry/docs/skill-rot.md) |
| **Shared foundation** | [`@adlc/cli`](./packages/cli) · [`@adlc/core`](./packages/core) · [`@adlc/hook-engine`](./packages/hook-engine) · [`init`](./packages/init) · [`quartermaster`](./packages/fleet/docs/quartermaster.md) |

See [docs/package-reference.md](./docs/package-reference.md) for binaries, command forms,
and per-package detail, and [docs/toolkit.md](./docs/toolkit.md) for how the packages fit
the ADLC flow.

## Use it in Claude Code

This repo is also a Claude Code plugin — it makes the whole lifecycle usable from
inside the editor (phase-routing skill, ticket/distill/maintain commands, a
prosecutor subagent, and hooks that fire the gates automatically), with no API
keys (Claude is the model via `--prompt-only`).

**Recommended:** install with [`plugins`](https://www.npmjs.com/package/plugins), the
vendor-neutral installer that auto-detects your agent tools and installs the plugin
into each (Claude Code today; other harnesses as their plugin packages publish — each
has a native install path below; see [ADR-0009](./docs/adr/0009-universal-install-via-plugins.md)
for why this is the preferred path):

```sh
npx plugins add voodootikigod/adlc   # install the plugin into your agent tool(s)
npm install -g @adlc/cli             # the gate toolkit the plugin shells out to
/adlc:adlc-init                      # bootstrap .adlc/ in your repo (once)
```

Already using Claude Code's native plugin marketplace? That path still works:

```sh
npm install -g @adlc/cli
/plugin marketplace add voodootikigod/adlc
/plugin install adlc@adlc
/adlc:adlc-init
```

See **[docs/integrations/claude-code.md](./docs/integrations/claude-code.md)** for the full adoption guide.

## Use it in other editors

Each agent tool has its own native integration. See the guides:

- **[Codex](./docs/integrations/codex.md)** — hooks-based integration.
- **[Cursor](./docs/integrations/cursor.md)** — preToolUse rails dispatcher, hook parity, command suite + prosecutor loop, rules.
- **[GitHub Copilot](./docs/integrations/copilot.md)** — skills, preToolUse rails hook, allowlisted MCP gate tools, and read-only prosecution agents.
- **[Google Gemini](./docs/integrations/gemini.md)** — native plugin system.
- **[OpenCode](./docs/integrations/opencode.md)** — full phase-router coverage.
- **[Pi](./docs/integrations/pi.md)** — TypeScript Extension integration.
- **[herdr](./plugins/adlc-herdr/README.md)** — terminal-multiplexer cockpit observing `.adlc/` state and `adlc fleet` runs across all seven harnesses.

Compare all seven native harnesses side by side in the **[Harness capability matrix](./docs/integrations/harness-capability-matrix.md)**.

## Use it in any other agent

For the ~70 harnesses that support [skills.sh](https://skills.sh) but have no
native ADLC plugin, the harness-neutral skill catalog is one command:

```sh
npx skills add voodootikigod/adlc   # the harness-neutral skill catalog
npm install -g @adlc/cli            # the gate toolkit the skills shell out to
adlc init                           # bootstrap .adlc/ in your repo (once)
```

This channel installs **skills only** — the phase router, the bootstrap guide,
and the P5 prosecution workflow, all driven through the `adlc` CLI. It does
**not** install hooks, MCP tools, agents, or in-session rail enforcement. If
your agent is one of the seven with a native plugin above, install that
instead: it is a strictly stronger integration. With the skills catalog, the CI
`rails-guard` job in [docs/ci/rails-guard.yml](./docs/ci/rails-guard.yml) is
your only rail control — wire it and make it a required check.

## Project layout

| Directory | Contents |
|---|---|
| `packages/` | The toolkit: zero-dependency, gate-shaped CLIs, one directory per tool |
| `plugins/` | Native harness integrations, one `adlc-<name>/` directory each (including `adlc-herdr`) |
| `skills/` | Harness-neutral [skills.sh](https://skills.sh) skill catalog (`npx skills add voodootikigod/adlc`) |
| `docs/` | Lifecycle thesis, integration guides, ADRs, CI templates |
| `apps/docs/` | Public documentation and marketing site (Next.js / Fumadocs) and served `install.sh` |
| `.claude/skills/` | Maintainer skills for this repo; the release procedure is `.claude/release-profile.md` |
| `scripts/` | Release, smoke test, and CI helper scripts (not published; run by `npm test` and CI) |
| `.adlc/` | Runtime data directory: the ticket store, specs, lessons and gate-evidence manifest are tracked; session-local state is gitignored |
| `.claude-plugin/` | Repo-root marketplace manifest (`marketplace.json`) — the index `npx plugins add voodootikigod/adlc` (and the native `/plugin marketplace add voodootikigod/adlc`) read to resolve the plugin. See [ADR 0003](./docs/adr/0003-adlc-claude-code-plugin.md) for the subdirectory-source assumption and Pre-GA checklist. |
| `.cursor-plugin/` | Cursor plugin marketplace manifest (`marketplace.json`) listing `adlc-cursor` |
| `.agents/plugins/` | Generic agents plugin marketplace manifest (`marketplace.json`) listing `adlc-codex` and `adlc-gemini` |

## Design principles

Every tool follows the same contract ([CONVENTIONS.md](./CONVENTIONS.md)):

- **Zero external runtime dependencies** — Node 18+ built-ins and internal `@adlc/*` workspace packages only.
- **`--prompt-only`** on every LLM-backed tool — print the exact prompt and exit, so the
  tool is usable with zero API keys (paste into any harness).
- **`--json`** on every tool — machine-readable output for orchestrators.
- **Exit codes are the gate**: `0` = gate passes · `1` = operational error · `2` = gate fails.
- **Never mutate the working tree without a flag** — writers default to dry-run.
- **Tests run offline** — no network, no API keys, no trace left behind.

## Quick start (from source)

```sh
git clone https://github.com/voodootikigod/adlc.git
cd adlc
npm install
npm test
```

Requires **Node.js 18 or newer**.

## Documentation

- [ADLC.md](./ADLC.md) — the full lifecycle thesis and flaw inventory.
- [docs/toolkit.md](./docs/toolkit.md) — how the toolkit maps across ADLC phases.
- [docs/package-reference.md](./docs/package-reference.md) — package, binary, and command reference.
- [docs/models-by-phase.md](./docs/models-by-phase.md) — `@adlc/core` model defaults and phase-by-tier guidance.
- [docs/integrations/harness-capability-matrix.md](./docs/integrations/harness-capability-matrix.md) — side-by-side capability comparison across all seven harnesses.
- [docs/integrations/claude-code.md](./docs/integrations/claude-code.md) — adopt the ADLC inside Claude Code (plugin).
- [docs/integrations/codex.md](./docs/integrations/codex.md) — native Codex integration guide.
- [docs/integrations/copilot.md](./docs/integrations/copilot.md) — GitHub Copilot CLI plugin guide.
- [docs/integrations/cursor.md](./docs/integrations/cursor.md) — Cursor marketplace plugin guide.
- [docs/integrations/gemini.md](./docs/integrations/gemini.md) — Google Gemini (Antigravity / JetSki) integration guide.
- [docs/integrations/opencode.md](./docs/integrations/opencode.md) — OpenCode v2 plugin guide.
- [docs/integrations/pi.md](./docs/integrations/pi.md) — pi coding-agent harness integration guide.
- [docs/](./docs/README.md) — toolkit guide, package reference, ADRs, and narrative essays.
- [CONVENTIONS.md](./CONVENTIONS.md) — the contract every package follows.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for the dev
setup, the package contract, the testing requirements, and the PR process. By
participating you agree to our [Code of Conduct](./CODE_OF_CONDUCT.md).

- 🐛 [Report a bug](https://github.com/voodootikigod/adlc/issues/new?template=bug_report.yml)
- 💡 [Request a feature](https://github.com/voodootikigod/adlc/issues/new?template=feature_request.yml)
- 🔒 [Report a vulnerability](./SECURITY.md)

## License

[MIT](./LICENSE) © Chris Williams
