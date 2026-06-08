# Builder Orchestrator — Design

A conversational orchestrator agent that helps the user build websites and apps by dispatching specialized subagents through a deterministic Workflow. Lives at user level (`~/.claude/`) so it works in any project.

## Goals

The orchestrator must help the user:

1. Minimize bugs in produced code.
2. Verify the rendered design matches what the user asked for (visual fidelity vs. references).
3. Confirm functions behave per requirements (acceptance criteria pass).
4. Surface security issues before merge.
5. Catch logical errors before they reach the user.

Out of scope for v1: deployment / CI integration, cross-project memory, custom UI, concurrent multi-feature builds, automatic stack recommendation engine.

## Architecture

```
You ──chat──▶ Orchestrator agent ──┬──▶ brainstorming skill (dialog with you)
                                   ├──▶ writing-plans skill (dialog with you)
                                   ├──▶ reference capture (.claude/builder/references/)
                                   └──▶ Build Workflow ──┬──▶ planner
                                                         ├──▶ frontend-dev   (worktree, parallel)
                                                         ├──▶ backend-dev    (worktree, parallel)
                                                         ├──▶ reviewer       (multi-lens)
                                                         └──▶ verifier       (multi-lens)
```

**Seam:** the orchestrator owns everything that needs multi-turn dialog with the user (mode detection, brainstorming, writing-plans, reference capture). The Workflow owns everything that benefits from determinism, parallelism, and structured outputs (planner → FE/BE → review → verify → optional retry → merge).

**Artifact layout:**

- `~/.claude/agents/builder-orchestrator.md` — the one the user chats with.
- `~/.claude/agents/builder-planner.md`
- `~/.claude/agents/builder-frontend-dev.md`
- `~/.claude/agents/builder-backend-dev.md`
- `~/.claude/agents/builder-reviewer.md`
- `~/.claude/agents/builder-verifier.md`
- `~/.claude/workflows/builder.js` — the deterministic fan-out script.

All six agent files prefixed `builder-` so they're discoverable and don't collide with the existing `developer-agent` (sentinel) family.

## Subagent contracts

### `builder-orchestrator` (conversational)

- **Owns:** mode detection (greenfield vs. feature, via `git rev-parse`), brainstorming dialog, plan writing, reference capture, Workflow invocation, final report.
- **Tools:** Skill, Workflow, Read, Write, Edit, Bash, TaskCreate, TaskUpdate, TaskList.
- **Mode detection:** if cwd is inside a git repo with prior commits → feature-mode. Else → greenfield (runs `git init` + initial commit so worktrees have a base).
- **Reference capture:** when the user provides a Figma URL, attached image, code sample, or prose description like "make it look like X", the orchestrator writes to `<project>/.claude/builder/references/<feature-slug>/`:
  - `index.json` with `{ feature, route, type, purpose, notes, files[] }`
  - the asset files themselves (images saved verbatim, URLs recorded, code samples saved as `.txt` or appropriate extension)
  - tracked in git so subagents read exactly what the user handed in.
- **Reference check gate (active, not passive):** after the spec is drafted, the orchestrator inspects it for visual work (any frontend task that touches a route or component the user will see). For each visual feature, it checks the manifest for at least one reference applying to that feature.
  - If a reference is missing for visual work, the orchestrator **explicitly asks the user**: "I have visual work for `<feature>` but no design reference for it — Figma link, screenshot, or a sketch? It's fine to skip, but the visual verification lens won't have anything to check against."
  - User can supply, skip with acknowledgement, or say "use what's there for everything" (record as a wildcard reference).
  - The user's choice per-feature is written into the manifest as `reference_status: 'provided' | 'skipped_acknowledged' | 'skipped_acknowledged_auto' | 'wildcard'`. `skipped_acknowledged_auto` is recorded only under `--unattended` so the report distinguishes "user explicitly skipped" from "no user available to ask". The verifier reads this and behaves accordingly — silent skip is not a valid state.
- **Pre-workflow confirmation (active step):** after the spec, plan, references, and acceptance criteria are in place — and before the Workflow is invoked — the orchestrator produces a concise "what I think you asked me to build" summary and asks the user to confirm. The summary contains: one-line goal, mode (greenfield/feature), 3–7 bullets of scope, FE/BE split outline, acceptance criteria count, reference status per visual feature, and any open questions the orchestrator has. The user can confirm, redirect ("change X"), or cancel. **No workflow invocation without an explicit confirm.** This is the last human checkpoint before tokens fan out.
- **Flags accepted:**
  - `--thorough` — enables the spec-conformance reviewer lens and adversarial verify on high-severity findings.
  - `--unattended` — runs the full pipeline without any prompts. Pre-workflow confirmation is auto-confirmed (the summary is still produced and logged). Missing references default to `skipped_acknowledged_auto` (a distinct state — see below) with a logged note. Missing acceptance criteria default to "functional lens skipped" with a log entry. The orchestrator still pauses on unavoidable failures (merge conflicts the contract can't resolve; findings that survive the one retry) — `--unattended` skips *optional* prompts, never substantive failure surfacing.

### `builder-planner` (one-shot, structured output)

- **Inputs:** spec path, plan path, repo snapshot summary.
- **Output schema:**
  ```
  {
    frontendTasks: [{
      id,
      description,
      files_touched,
      acceptance_criteria[],
      visual: bool,                          // true if task renders UI a user will see
      reference_ids: [string]                // ids of entries in references/<feature>/index.json
                                             // empty array on a visual task → planner emits a warning
                                             // that orchestrator surfaces before Workflow starts
    }],
    backendTasks:  [{id, description, files_touched, acceptance_criteria[]}],
    contract: {
      endpoints: [{method, path, request_schema, response_schema}],
      database_schema: [{table, columns, rls?}],
      shared_types: [{name, definition}]
    }
  }
  ```
- **Contract is the tie-breaker** between FE and BE when their work overlaps.
- **Skills invoked:** none — the planner is a one-shot structured-output agent that reads the already-written spec and plan. `writing-plans` runs in the orchestrator (interactive), not here.
- **Edge cases:**
  - Plan with only FE work → `backendTasks` is `[]`; BE worktree is not spawned.
  - Plan with only BE work → mirror.
  - No acceptance criteria in spec → planner emits a warning into the output; orchestrator surfaces it to the user before kicking the Workflow (soft warning, not a hard block).

### `builder-frontend-dev` (runs in worktree, parallel with BE)

- **Inputs:** `frontendTasks[]`, `contract`, repo path, **reference manifest path**.
- **Reference handling (implementation-time, not just verification-time):** for each task with `visual: true`, the dev resolves the listed `reference_ids` against `.claude/builder/references/<feature>/index.json` and reads the actual files (images, code samples, Figma URL → if MCP available, fetch; else record the URL for the verifier). The dev implements against these references — not from imagination. If `reference_ids` is empty on a visual task but `reference_status` for the feature is `skipped_acknowledged`, the dev proceeds with a best-effort implementation and notes the absence in its summary.
- **Skills invoked:**
  - `superpowers:test-driven-development` (tests before implementation).
  - `frontend-design` (for web projects).
  - `expo-cross-platform-styling` (when project is Expo/RN).
  - `superpowers:verification-before-completion` (before declaring done).
- **Output:** commits in its worktree on branch `builder/<feature>-fe`, plus a written changes summary that lists which references were used per task.

### `builder-backend-dev` (runs in worktree, parallel with FE)

- **Inputs:** `backendTasks[]`, `contract`, repo path.
- **Skills invoked:**
  - `superpowers:test-driven-development`.
  - `supabase` and `supabase:supabase-postgres-best-practices` when the project uses Supabase.
- **Output:** commits in its worktree on branch `builder/<feature>-be`, plus a written changes summary.

### `builder-reviewer` (multi-lens, after build)

- **Inputs:** diffs from both worktrees, contract, plan.
- **Default lenses (each spawned as a separate agent call by the Workflow):**
  - **correctness/logic** — invokes the `code-review` skill at high effort. Catches bugs, off-by-ones, dead branches.
  - **security** — invokes the `security-review` skill. Catches injection, auth gaps, secret exposure, RLS gaps for Supabase projects.
- **Additional lens with `--thorough`:**
  - **spec-conformance** — reads plan side-by-side with diff; flags work packages the diff doesn't implement, and code that wasn't in the plan.
- **Output schema (per lens):**
  ```
  {
    findings: [{
      severity: 'high'|'medium'|'low',
      file: string,
      line: number,
      description: string,
      suggested_fix: string,
      owner: 'fe'|'be'
    }],
    contract_violations: [...]
  }
  ```
- **`owner` field** is how the retry phase knows which dev subagent to route the finding back to.

### `builder-verifier` (multi-lens, after review)

- **Inputs:** repo path (post-merge or staged), feature description, reference manifest from `.claude/builder/references/`, acceptance criteria from the planner output.
- **Default lenses (each spawned as a separate agent call by the Workflow):**
  - **visual fidelity** — invokes `run` to launch the dev server, drives Playwright to each affected route, screenshots at the viewport sizes implied by the references, then LLM-judges "does this match the intent of the reference?" Not pixel-perfect (false-positives on every dev iteration).
  - **functional** — runs through the acceptance criteria as user flows in Playwright. Pass/fail per criterion.
- **Output schema:**
  ```
  {
    passed: bool,
    evidence: [{route, screenshot_path, reference_path?, verdict, notes}],
    failures: [{route, criterion?, expected, actual, owner}]
  }
  ```
- **Reference resolution per route (explicit, not silent):**
  - Visual lens loads `index.json` and, for each route under test, resolves applicable references via the `applies_to_routes` field plus the per-task `reference_ids` from the planner output.
  - **No reference + status `provided` expected** → emits a `MISSING_REFERENCE` failure (high severity) — this means the orchestrator gate was bypassed or the manifest was tampered with. Verifier does not paper over it.
  - **No reference + status `skipped_acknowledged`** → emits a `visual_check_skipped` evidence entry with the user's acknowledgement timestamp. Not a failure, but visible in the report.
  - **Wildcard reference present** → applies it to all routes under test.
  - **Reference present** → screenshots route, LLM-judges match vs. reference, emits verdict + side-by-side paths.
- Functional lens runs independently of visual lens — driven by acceptance criteria, not references.
- **Dev server port collision** → verifier picks a free port and threads it through; never kills external processes.
- **Per the user's global rule:** UI work without screenshot evidence is never reported as complete.

## Control flow

### Orchestrator phase (with user)

1. Detect mode (`git rev-parse` → feature vs. greenfield).
2. If greenfield: ask once for stack ("Next.js? Expo? something else?") and remember for the run. Then `git init` + initial commit. **Under `--unattended`:** infer stack from any hint in the prose; if none, default to Next.js for web-shaped requests, Expo for mobile-shaped, and log the choice.
3. Invoke `superpowers:brainstorming` — multi-turn dialog producing a spec doc with explicit acceptance criteria. **Under `--unattended`:** brainstorming runs in its single-pass mode — produce a spec from the initial prose without follow-up questions; missing details get sensible defaults with logged "assumed: X" notes.
4. Capture any references the user provided during brainstorming into `.claude/builder/references/<feature-slug>/`.
5. Invoke `superpowers:writing-plans` — produces the plan doc.
6. **Acceptance criteria check (soft):** if no acceptance criteria in spec → warn user, offer to add some, otherwise proceed (functional lens will be skipped). **Under `--unattended`:** auto-proceed with functional lens skipped + logged.
7. **Reference check (active gate):** scan spec/plan for visual work. For each visual feature with no captured reference, prompt the user explicitly to provide one or acknowledge skipping. Persist each per-feature decision into the manifest as `reference_status`. Orchestrator does **not** silently proceed past visual work that has no documented stance from the user. **Under `--unattended`:** record missing-reference features as `reference_status: "skipped_acknowledged_auto"` and log the list of features so the report makes the auto-skip visible.
8. **Pre-workflow confirmation:** produce the "understanding summary" (goal, mode, scope bullets, FE/BE split outline, acceptance criteria count, reference status per visual feature, open questions). Ask the user to confirm, redirect, or cancel. **Under `--unattended`:** the summary is produced and logged; auto-confirmed without prompting. On `cancel`: stop. On `redirect`: go back to step 3 (brainstorming) and re-do downstream steps with the new direction.
9. Invoke Workflow with `{ planPath, specPath, mode, repoRoot, referencesPath, thorough: bool, unattended: bool }`.

### Workflow phase (deterministic)

```
phase: Plan-split
  planner(spec, plan, repo) → {frontendTasks, backendTasks, contract}

phase: Build (parallel worktrees)
  parallel:
    frontend-dev(frontendTasks, contract) → fe-commits
    backend-dev(backendTasks, contract)   → be-commits

phase: Quality gates (parallel lenses)
  parallel:
    reviewer(lens=correctness, diff)  → findings
    reviewer(lens=security,    diff)  → findings
    if (thorough) reviewer(lens=spec, diff, plan) → findings
    verifier(lens=visual,      repo, refs)        → evidence
    verifier(lens=functional,  repo, criteria)    → evidence

phase: Aggregate
  dedupe findings (by file+line+description)
  if (thorough && high-severity findings exist):
    adversarialVerify(finding) for each high-severity:
      3 skeptic agents, each prompted to refute
      ≥2 refute → drop the finding

phase: Decide
  if surviving findings = ∅:
    merge worktrees (BE first, then FE)
    return success report
  else if first attempt:
    route findings by owner (fe|be) → dev subagents → re-build
    re-run Quality gates + Aggregate
  else (second attempt failed):
    pause; surface findings + diffs + suggested next moves
    (incl. "want me to run /code-review ultra for one more pass?")

phase: Finishing
  return: {merged, branches[], evidence[], remaining_findings[]}
```

### Merge mechanics

- BE merges first (it owns the contract source-of-truth: schema, migrations, route handlers).
- FE merges second into a tree that already has the API it imports.
- Conflict orchestrator can resolve from the contract → resolves automatically.
- Conflict it can't → pauses and surfaces (no destructive auto-resolution).
- Worktrees that made commits are kept on `builder/<feature>-{fe,be}` branches even on failure for user inspection. Empty worktrees auto-removed.

### Iteration

- One retry on review/verify failure (per user choice).
- Retry routes structured findings to the dev subagent named in `owner`.
- If still failing after retry, orchestrator pauses and surfaces — never silent-merges with known issues.

## Reference capture format

`<project>/.claude/builder/references/<feature-slug>/index.json`:

```json
{
  "feature": "checkout-page",
  "captured_at": "2026-06-08T...",
  "reference_status": {
    "checkout": "provided",
    "header": "skipped_acknowledged",
    "footer": "wildcard"
  },
  "references": [
    {
      "id": "ref-1",
      "type": "figma",
      "url": "https://figma.com/...",
      "purpose": "Primary checkout flow visual reference",
      "applies_to_routes": ["/checkout", "/checkout/confirm"]
    },
    {
      "id": "ref-2",
      "type": "image",
      "file": "hero-mockup.png",
      "purpose": "Hero section reference",
      "applies_to_routes": ["/"]
    },
    {
      "id": "ref-3",
      "type": "code",
      "file": "button-style-sample.tsx",
      "purpose": "Use this button styling pattern",
      "applies_to_routes": ["*"]
    },
    {
      "id": "ref-4",
      "type": "prose",
      "text": "Make it feel calm — generous whitespace, no harsh borders.",
      "applies_to_routes": ["*"]
    }
  ]
}
```

The frontend-dev reads `index.json` at implementation time (per task's `reference_ids`); the verifier reads it again at verification time (per route's `applies_to_routes` and per-feature `reference_status`). Both subagents fail loudly if the manifest's expectations don't match what they find.

## How requirements map to gates

| Requirement | Caught by |
|---|---|
| Minimize bugs | TDD in dev phase + reviewer/correctness lens + adversarial verify (`--thorough`) |
| Design matches request | Verifier/visual lens vs. `.claude/builder/references/` |
| Functions per requirements | Verifier/functional lens (acceptance criteria) + reviewer/spec-conformance lens (`--thorough`) |
| Secure | Reviewer/security lens (`security-review` skill) |
| No logical errors | Reviewer/correctness at high effort + adversarial verify (`--thorough`) |

## Testing the orchestrator itself

1. **Greenfield smoke**: empty dir → "build a Pomodoro timer with stats" → all phases fire, merge succeeds, verifier captures a real screenshot.
2. **Feature smoke**: in an existing project (e.g. `finance-app`), add a trivial new screen → FE-only path skips BE worktree.
3. **Induced-fail smoke**: plant a known bug → reviewer catches it, retry fires, second pass clears it.
4. **Adversarial-verify smoke** (`--thorough`): plant a plausible-but-fake finding → skeptics refute, finding dropped.
5. **Missing-references smoke**: run with no captured references for a visual feature → orchestrator's reference-check gate prompts user; if user acknowledges skip, manifest records `skipped_acknowledged`, verifier emits a visible `visual_check_skipped` entry (not silent).
5b. **Tampered-manifest smoke**: hand-edit the manifest to remove references after capture → verifier emits `MISSING_REFERENCE` failure (not silent skip).
6. **Acceptance-criteria-missing smoke**: spec with no criteria → orchestrator warns, proceeds, functional lens skipped.
7. **Merge conflict smoke**: induce a conflict that contract can't resolve → orchestrator pauses, surfaces, does not destructive-merge.

## Non-goals

- **No deployment / CI.** Orchestrator stops at merged worktrees on local main.
- **No cross-project memory of patterns.** Each run is independent. Possible v2.
- **No custom UI.** The orchestrator is a Claude Code chat session.
- **No multi-feature concurrency.** One feature build at a time per repo.
- **No automatic stack picker for greenfield.** Orchestrator asks once and remembers for the run.
- **No pixel-perfect visual diffing.** LLM-judged "matches intent" only — pixel-perfect false-positives on every dev iteration.
- **No silent overrides on conflicts or known findings.** Orchestrator always surfaces before merging known-bad code.
