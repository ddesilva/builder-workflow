# builder-orchestrator

A Claude Code orchestrator agent that helps you build websites and apps by dispatching specialized subagents through a deterministic Workflow.

You chat with one agent (`builder-orchestrator`). It drives brainstorming, planning, and design-reference capture with you, then fires a Workflow that fans out planner → parallel FE/BE devs in git worktrees → multi-lens reviewer + verifier → optional one retry → merge.

Runs on your Claude Pro/Max subscription. Ships as a Claude Code plugin — install with two commands. No symlinks, no shell scripts.

## What it produces (quality bar)

For every build, you get:

- Code written via TDD (tests before implementation).
- A multi-lens review pass:
  - **correctness/logic** (high-effort code review)
  - **security** (`security-review` skill — injection, auth gaps, RLS gaps, etc.)
  - **spec-conformance** (only with `--thorough`)
- A multi-lens verification pass:
  - **visual fidelity** (Playwright screenshots compared against design references you provided)
  - **functional** (acceptance criteria run as real user flows)
- One auto-retry on any finding/failure, then a hard pause-and-report.
- A loud failure on missing/tampered design references — silent skips are not a valid state.

## Install

In any Claude Code session:

```
/plugin marketplace add <github-user>/builder-orchestrator
/plugin install builder
```

That's it. You now have:

- `/builder` — the slash command that fires the workflow
- `@builder-orchestrator` — the conversational driver (recommended entry point)
- Five supporting subagents (`builder-planner`, `builder-frontend-dev`, `builder-backend-dev`, `builder-reviewer`, `builder-verifier`)

Restart Claude Code (or run `/plugin reload`) if the agents don't appear immediately.

In any project (greenfield or existing), open Claude Code and invoke:

```
@builder-orchestrator
```

or just say "I want to build/add X" — Claude will route to the orchestrator if you've installed it.

## Local development (maintainers)

If you're working on the plugin itself, you can either:

**Use it as a local marketplace** (no symlinks, picks up edits on `/plugin reload`):

```
/plugin marketplace add ~/Projects/builder-orchestrator
/plugin install builder
```

**Or use the legacy symlink scripts** (faster live-edit iteration, but bypasses the plugin manager):

```bash
cd ~/Projects/builder-orchestrator
./scripts/install.sh
./scripts/validate.sh   # expect: 7 ok / 0 fail
```

Uninstall with `./scripts/uninstall.sh` or `/plugin uninstall builder` respectively.

## How to use it

### Greenfield

```
cd <empty-dir>
claude

# in the session:
@builder-orchestrator build me a Pomodoro timer with a stats panel
```

It will ask for a stack, brainstorm with you, capture any references you paste, write a spec + plan, then run the workflow.

### Feature work on an existing app

```
cd ~/Projects/<your-app>
claude

# in the session:
@builder-orchestrator add a /settings page with two toggles
```

### Pass --thorough for extra rigor

```
@builder-orchestrator --thorough add the checkout flow described in this Figma: <link>
```

`--thorough` adds the spec-conformance reviewer lens AND turns on adversarial verify (3 skeptic agents per high-severity finding; ≥2 refute = drop).

### Unattended mode

```
@builder-orchestrator --unattended build me a minimal task list app
```

`--unattended` runs the full pipeline without pausing for user confirmation at the pre-workflow gate. It auto-confirms the understanding summary, defaults missing design references to `skipped_acknowledged_auto`, and skips the functional lens if acceptance criteria are not present. The workflow still pauses on substantive failures (merge conflicts, findings that survive one retry) — use this when you want a fully deterministic run that you can review afterward, but you're not available to interactively approve each gate.

## Files

```
builder-orchestrator/
├── .claude-plugin/
│   ├── plugin.json                     # plugin manifest (name, version, author)
│   └── marketplace.json                # single-plugin marketplace manifest
├── commands/
│   └── builder.md                      # /builder slash command entry point
├── agents/
│   ├── builder-orchestrator.md         # the one you chat with
│   ├── builder-planner.md
│   ├── builder-frontend-dev.md
│   ├── builder-backend-dev.md
│   ├── builder-reviewer.md
│   └── builder-verifier.md
├── workflows/
│   └── builder.js                      # the deterministic fan-out
├── scripts/
│   ├── install.sh                      # legacy symlink installer (dev)
│   ├── uninstall.sh
│   └── validate.sh
├── tests/
│   └── smoke.md                        # 7-scenario manual runbook
├── docs/superpowers/
│   ├── specs/2026-06-08-builder-orchestrator-design.md
│   └── plans/2026-06-08-builder-orchestrator.md
└── README.md
```

## Tuning

| What | Edit |
|---|---|
| Orchestrator persona, dialog flow, reference-gate wording | `agents/builder-orchestrator.md` |
| Reviewer lens prompts and skills | `agents/builder-reviewer.md` |
| Verifier lens behavior (screenshot viewport, port handling) | `agents/builder-verifier.md` |
| FE/BE dev skills + TDD discipline | `agents/builder-frontend-dev.md` / `builder-backend-dev.md` |
| Planner output schema and split rules | `agents/builder-planner.md` + `PLAN_SPLIT_SCHEMA` in `workflows/builder.js` |
| Quality lens count, retry cap, merge order | `workflows/builder.js` |
| What scenarios to smoke-test | `tests/smoke.md` |

When installed as a plugin, run `/plugin reload` after editing to pick up changes. The legacy symlink installer keeps edits live without a reload.

## Known limitations

- One feature build at a time per repo. Two in parallel could share a repo and clobber each other.
- LLM-judged visual diffing, not pixel-perfect. Deliberate — pixel-perfect false-positives on every dev iteration.
- No cross-project memory of patterns. Each run is independent. Possible v2.
- No deployment / CI integration. The orchestrator stops at merged worktrees on local main.

## TODO:
Make backend and frontend dev verify their work by running the tests they wrote first, then implementing until they pass. This closes the TDD loop and raises the quality bar significantly.
The main verifier agent should test the app actually running. Which means driving a browser or hitting api endpoints.
