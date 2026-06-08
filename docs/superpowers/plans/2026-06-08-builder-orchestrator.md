# Builder Orchestrator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the conversational orchestrator agent and its specialist subagents + Workflow script so the user can chat "build X" and get a planned, built, reviewed, verified, merged result.

**Architecture:** A user-level Claude Code agent (`builder-orchestrator`) drives the user dialog and reference capture, then invokes a Workflow script (`~/.claude/workflows/builder.js`) that deterministically fans out to specialist agents (planner → parallel FE/BE in worktrees → multi-lens reviewer + verifier → optional one retry → merge). Source-of-truth files live in this project repo at `agents/` and `workflows/`; an `install.sh` symlinks them into `~/.claude/` so edits are live.

**Tech Stack:**
- Claude Code agent definitions (YAML frontmatter + markdown body, `~/.claude/agents/*.md`)
- Claude Code Workflow script (JavaScript with workflow-runtime globals: `agent`, `phase`, `parallel`, `pipeline`, `log`, `args`)
- Bash for install/uninstall
- Node.js for syntax validation only (`node --check`)
- Git worktrees (Workflow's `isolation: 'worktree'`)

**Spec reference:** [`docs/superpowers/specs/2026-06-08-builder-orchestrator-design.md`](../specs/2026-06-08-builder-orchestrator-design.md)

---

## File Structure

```
/Users/dilshandesilva/Projects/builder-orchestrator/
├── agents/
│   ├── builder-orchestrator.md         # conversational entry point
│   ├── builder-planner.md              # plan → FE/BE work split + contract (structured output)
│   ├── builder-frontend-dev.md         # implements FE tasks in a worktree, reads references
│   ├── builder-backend-dev.md          # implements BE tasks in a worktree
│   ├── builder-reviewer.md             # multi-lens: correctness + security + (--thorough) spec-conformance
│   └── builder-verifier.md             # multi-lens: visual (Playwright + references) + functional (acceptance criteria)
├── workflows/
│   └── builder.js                      # deterministic fan-out
├── scripts/
│   ├── install.sh                      # symlinks agents/ + workflows/ into ~/.claude/
│   ├── uninstall.sh                    # removes those symlinks (safe — only removes symlinks owned by us)
│   └── validate.sh                     # syntax-checks the workflow + parses agent frontmatter
├── tests/
│   └── smoke.md                        # manual smoke-test runbook (the 7 scenarios from the spec)
├── docs/
│   └── superpowers/
│       ├── specs/2026-06-08-builder-orchestrator-design.md
│       └── plans/2026-06-08-builder-orchestrator.md
├── .gitignore
└── README.md
```

**Naming:** every agent file prefixed `builder-` so they're discoverable and don't collide with the existing `developer-agent` (sentinel) family.

**Install model:** symlinks, not copies. Edits in this repo are live in `~/.claude/` immediately. `install.sh` is idempotent — re-running replaces stale symlinks but never touches real files in `~/.claude/`.

---

## Task 1: Scaffold the project

**Files:**
- Create: `.gitignore`
- Create: `README.md` (stub — the full content lands in Task 21)
- Create: empty dirs `agents/`, `workflows/`, `scripts/`, `tests/`

- [ ] **Step 1: Create the directory skeleton**

```bash
cd /Users/dilshandesilva/Projects/builder-orchestrator
mkdir -p agents workflows scripts tests
touch agents/.gitkeep workflows/.gitkeep scripts/.gitkeep tests/.gitkeep
```

- [ ] **Step 2: Write `.gitignore`**

```
.DS_Store
node_modules/
*.log
.claude/builder/references/  # per-project user data; never tracked here
```

- [ ] **Step 3: Write a stub `README.md`**

```markdown
# builder-orchestrator

A Claude Code orchestrator agent that helps you build websites and apps by dispatching specialized subagents through a deterministic Workflow.

See `docs/superpowers/specs/2026-06-08-builder-orchestrator-design.md` for the full design.

Setup, usage, and tuning docs land in Task 21.
```

- [ ] **Step 4: Commit**

```bash
git add .gitignore README.md agents/.gitkeep workflows/.gitkeep scripts/.gitkeep tests/.gitkeep
git -c commit.gpgsign=false commit -m "Scaffold project layout"
```

---

## Task 2: Write `scripts/install.sh`

**Files:**
- Create: `scripts/install.sh`

The script symlinks every file in `agents/` to `~/.claude/agents/`, and every file in `workflows/` to `~/.claude/workflows/`. It refuses to overwrite anything that isn't an existing symlink it owns.

- [ ] **Step 1: Write `scripts/install.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
CLAUDE_HOME="${HOME}/.claude"

install_symlinks() {
  local src_dir="$1"
  local dst_dir="$2"
  mkdir -p "$dst_dir"
  shopt -s nullglob
  for src in "$src_dir"/*; do
    local name
    name="$(basename "$src")"
    [[ "$name" == ".gitkeep" ]] && continue
    local dst="$dst_dir/$name"
    if [[ -e "$dst" && ! -L "$dst" ]]; then
      echo "REFUSING to overwrite real file: $dst" >&2
      exit 1
    fi
    ln -sfn "$src" "$dst"
    echo "linked $dst -> $src"
  done
  shopt -u nullglob
}

install_symlinks "$REPO_ROOT/agents"    "$CLAUDE_HOME/agents"
install_symlinks "$REPO_ROOT/workflows" "$CLAUDE_HOME/workflows"

echo "Done."
```

- [ ] **Step 2: Make it executable**

```bash
chmod +x scripts/install.sh
```

- [ ] **Step 3: Run it (with empty agents/workflows dirs — should do nothing)**

```bash
./scripts/install.sh
```

Expected output: `Done.` (no `linked` lines because dirs only contain `.gitkeep`).

- [ ] **Step 4: Commit**

```bash
git add scripts/install.sh
git -c commit.gpgsign=false commit -m "Add install script (symlinks repo files into ~/.claude/)"
```

---

## Task 3: Write `scripts/uninstall.sh`

**Files:**
- Create: `scripts/uninstall.sh`

Removes only symlinks that point into this repo. Never touches real files. Idempotent.

- [ ] **Step 1: Write `scripts/uninstall.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
CLAUDE_HOME="${HOME}/.claude"

remove_owned_symlinks() {
  local dst_dir="$1"
  [[ -d "$dst_dir" ]] || return 0
  shopt -s nullglob
  for dst in "$dst_dir"/*; do
    if [[ -L "$dst" ]]; then
      local target
      target="$(readlink "$dst")"
      if [[ "$target" == "$REPO_ROOT"/* ]]; then
        rm "$dst"
        echo "removed $dst (was -> $target)"
      fi
    fi
  done
  shopt -u nullglob
}

remove_owned_symlinks "$CLAUDE_HOME/agents"
remove_owned_symlinks "$CLAUDE_HOME/workflows"

echo "Done."
```

- [ ] **Step 2: Make it executable and run**

```bash
chmod +x scripts/uninstall.sh
./scripts/uninstall.sh
```

Expected: `Done.` (nothing to remove yet).

- [ ] **Step 3: Commit**

```bash
git add scripts/uninstall.sh
git -c commit.gpgsign=false commit -m "Add uninstall script (removes only repo-owned symlinks)"
```

---

## Task 4: Write `scripts/validate.sh`

**Files:**
- Create: `scripts/validate.sh`

Validates: (a) `workflows/builder.js` is syntactically valid JS; (b) every `agents/builder-*.md` has YAML frontmatter with `name:` and `description:`. Used as a pre-commit sanity check and by smoke tests.

- [ ] **Step 1: Write `scripts/validate.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
cd "$REPO_ROOT"

ok=0
fail=0

check_workflow_syntax() {
  local f="$1"
  if node --check "$f" 2>/dev/null; then
    echo "OK  syntax: $f"
    ok=$((ok+1))
  else
    echo "FAIL syntax: $f"
    node --check "$f" || true
    fail=$((fail+1))
  fi
}

check_agent_frontmatter() {
  local f="$1"
  # First line must be ---, then YAML, then ---
  if ! head -n 1 "$f" | grep -q "^---$"; then
    echo "FAIL frontmatter (missing leading ---): $f"
    fail=$((fail+1)); return
  fi
  if ! awk 'NR>1 && /^---$/{print NR; exit}' "$f" | grep -q .; then
    echo "FAIL frontmatter (missing closing ---): $f"
    fail=$((fail+1)); return
  fi
  if ! grep -q "^name:" "$f"; then
    echo "FAIL frontmatter (missing name:): $f"
    fail=$((fail+1)); return
  fi
  if ! grep -q "^description:" "$f"; then
    echo "FAIL frontmatter (missing description:): $f"
    fail=$((fail+1)); return
  fi
  echo "OK  agent: $f"
  ok=$((ok+1))
}

shopt -s nullglob
for f in workflows/*.js; do check_workflow_syntax "$f"; done
for f in agents/builder-*.md;  do check_agent_frontmatter "$f"; done
shopt -u nullglob

echo "---"
echo "$ok ok / $fail fail"
[[ $fail -eq 0 ]]
```

- [ ] **Step 2: Make executable and run**

```bash
chmod +x scripts/validate.sh
./scripts/validate.sh
```

Expected: `0 ok / 0 fail` (nothing to check yet — passes vacuously).

- [ ] **Step 3: Commit**

```bash
git add scripts/validate.sh
git -c commit.gpgsign=false commit -m "Add validate script (workflow syntax + agent frontmatter)"
```

---

## Task 5: Workflow skeleton with `meta` and arg validation

**Files:**
- Create: `workflows/builder.js`

Just enough to parse and reject missing args. No phases yet — the phases land in tasks 6–11.

- [ ] **Step 1: Write the failing validation**

The "test" is `./scripts/validate.sh` — which currently passes vacuously. We're about to add a file it must syntax-check. Run it first to confirm baseline:

```bash
./scripts/validate.sh
```

Expected: `0 ok / 0 fail`.

- [ ] **Step 2: Create `workflows/builder.js` with skeleton**

```javascript
export const meta = {
  name: 'builder',
  description: 'Builds or extends a website/app: planner → parallel FE/BE → multi-lens review + verify → optional one retry → merge',
  phases: [
    { title: 'Plan-split',  detail: 'planner splits the plan into FE/BE tasks + API contract' },
    { title: 'Build',       detail: 'frontend-dev and backend-dev run in parallel worktrees' },
    { title: 'Quality',     detail: 'reviewer (correctness + security) and verifier (visual + functional) lenses' },
    { title: 'Aggregate',   detail: 'dedupe findings; with --thorough, adversarial-verify high-severity ones' },
    { title: 'Decide',      detail: 'merge if clean; otherwise route findings for one retry' },
    { title: 'Retry',       detail: 'one re-build + re-quality pass on findings' },
    { title: 'Finishing',   detail: 'merge worktrees (BE first, FE second); return summary' },
  ],
}

const {
  planPath,
  specPath,
  mode,            // 'greenfield' | 'feature'
  repoRoot,
  referencesPath,  // path to .claude/builder/references/ (may be empty dir)
  thorough = false,
} = args || {}

const REQUIRED = { planPath, specPath, mode, repoRoot, referencesPath }
const missing = Object.entries(REQUIRED).filter(([_, v]) => !v).map(([k]) => k)
if (missing.length) {
  throw new Error(`builder workflow: missing required args: ${missing.join(', ')}`)
}
if (mode !== 'greenfield' && mode !== 'feature') {
  throw new Error(`builder workflow: mode must be 'greenfield' or 'feature', got: ${mode}`)
}

log(`builder workflow starting: mode=${mode} thorough=${thorough}`)
log(`repoRoot=${repoRoot}`)
log(`planPath=${planPath}`)
log(`referencesPath=${referencesPath}`)

// Phases land in tasks 6–11. For now return a stub.
return { status: 'stub', mode, thorough }
```

- [ ] **Step 3: Run validate**

```bash
./scripts/validate.sh
```

Expected: `OK  syntax: workflows/builder.js` then `1 ok / 0 fail`.

- [ ] **Step 4: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow skeleton: meta + arg validation"
```

---

## Task 6: Workflow Plan-split phase

**Files:**
- Modify: `workflows/builder.js`

Calls the planner subagent with a structured-output schema and stores the result.

- [ ] **Step 1: Define the planner schema constant near the top of the file (after `meta`)**

Insert just after the `meta` block:

```javascript
const PLAN_SPLIT_SCHEMA = {
  type: 'object',
  required: ['frontendTasks', 'backendTasks', 'contract'],
  properties: {
    frontendTasks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'description', 'files_touched', 'acceptance_criteria', 'visual', 'reference_ids'],
        properties: {
          id:                  { type: 'string' },
          description:         { type: 'string' },
          files_touched:       { type: 'array', items: { type: 'string' } },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
          visual:              { type: 'boolean' },
          reference_ids:       { type: 'array', items: { type: 'string' } },
        },
      },
    },
    backendTasks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'description', 'files_touched', 'acceptance_criteria'],
        properties: {
          id:                  { type: 'string' },
          description:         { type: 'string' },
          files_touched:       { type: 'array', items: { type: 'string' } },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    contract: {
      type: 'object',
      required: ['endpoints', 'database_schema', 'shared_types'],
      properties: {
        endpoints:       { type: 'array' },
        database_schema: { type: 'array' },
        shared_types:    { type: 'array' },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
  },
}
```

- [ ] **Step 2: Replace the stub return with the plan-split call**

Replace these lines at the bottom of the file:

```javascript
// Phases land in tasks 6–11. For now return a stub.
return { status: 'stub', mode, thorough }
```

with:

```javascript
phase('Plan-split')
const split = await agent(
  `You are the builder-planner. Read the spec at ${specPath} and plan at ${planPath}. ` +
  `The repo root is ${repoRoot}. The references manifest (may include reference_status per feature) is at ${referencesPath}. ` +
  `Produce a strict JSON object matching the schema: frontendTasks[], backendTasks[], contract{}. ` +
  `For each frontend task, set visual=true only if the task renders UI a user will see; if visual=true and there is no matching reference in the manifest, add a warning to 'warnings'. ` +
  `Do NOT brainstorm or invoke writing-plans — you are a one-shot structured-output agent.`,
  { agentType: 'builder-planner', schema: PLAN_SPLIT_SCHEMA, phase: 'Plan-split' }
)

if (!split) throw new Error('builder workflow: planner returned null (skipped or errored)')

log(`plan-split: ${split.frontendTasks.length} FE tasks, ${split.backendTasks.length} BE tasks`)
if (split.warnings?.length) split.warnings.forEach(w => log(`planner warning: ${w}`))

return { status: 'plan-split-only', split }  // remainder in later tasks
```

- [ ] **Step 3: Validate syntax**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 4: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: plan-split phase (planner subagent, structured output)"
```

---

## Task 7: Workflow Build phase (parallel FE/BE in worktrees)

**Files:**
- Modify: `workflows/builder.js`

Run frontend-dev and backend-dev in parallel, each in its own worktree (Workflow's `isolation: 'worktree'`). Skip a branch if its task list is empty.

- [ ] **Step 1: Replace the current return with the build phase**

Replace:

```javascript
return { status: 'plan-split-only', split }  // remainder in later tasks
```

with:

```javascript
phase('Build')

const buildTasks = []
if (split.frontendTasks.length > 0) {
  buildTasks.push(() => agent(
    `You are the builder-frontend-dev. Implement these tasks in the current worktree: ${JSON.stringify(split.frontendTasks)}. ` +
    `Contract: ${JSON.stringify(split.contract)}. References manifest at ${referencesPath}. ` +
    `For each task with visual=true, read the listed reference_ids from the manifest BEFORE implementing — implement against the references, not from imagination. ` +
    `Use superpowers:test-driven-development (tests before code). Use frontend-design for web; expo-cross-platform-styling for Expo/RN. ` +
    `Commit your work on branch builder/${branchSlug(split)}-fe. Return a JSON summary { tasks_done: [{id, files_changed[], references_used[]}], commit_sha }.`,
    { agentType: 'builder-frontend-dev', phase: 'Build', isolation: 'worktree', label: 'fe-dev' }
  ))
}
if (split.backendTasks.length > 0) {
  buildTasks.push(() => agent(
    `You are the builder-backend-dev. Implement these tasks in the current worktree: ${JSON.stringify(split.backendTasks)}. ` +
    `Contract: ${JSON.stringify(split.contract)}. ` +
    `Use superpowers:test-driven-development. Use the supabase and supabase:supabase-postgres-best-practices skills when the repo uses Supabase. ` +
    `Commit your work on branch builder/${branchSlug(split)}-be. Return a JSON summary { tasks_done: [{id, files_changed[]}], commit_sha }.`,
    { agentType: 'builder-backend-dev', phase: 'Build', isolation: 'worktree', label: 'be-dev' }
  ))
}

const buildResults = await parallel(buildTasks)
const [feResult, beResult] = (() => {
  let i = 0
  return [
    split.frontendTasks.length > 0 ? buildResults[i++] : null,
    split.backendTasks.length  > 0 ? buildResults[i++] : null,
  ]
})()

log(`build: fe=${feResult ? 'done' : 'skipped'} be=${beResult ? 'done' : 'skipped'}`)

return { status: 'build-only', split, feResult, beResult }
```

- [ ] **Step 2: Add the `branchSlug` helper near the top (after schema constant)**

```javascript
function branchSlug(split) {
  // Derive a stable slug from the first frontend or backend task id.
  const id = split.frontendTasks[0]?.id || split.backendTasks[0]?.id || 'feature'
  return String(id).replace(/[^a-z0-9-]+/gi, '-').toLowerCase()
}
```

- [ ] **Step 3: Validate**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 4: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: build phase (parallel FE/BE in worktrees)"
```

---

## Task 8: Workflow Quality phase (parallel reviewer + verifier lenses)

**Files:**
- Modify: `workflows/builder.js`

Spawn the reviewer agent twice (correctness, security) and the verifier agent twice (visual, functional) in parallel. With `thorough=true`, add a spec-conformance reviewer lens.

- [ ] **Step 1: Add the finding/evidence schemas near the top (after `PLAN_SPLIT_SCHEMA`)**

```javascript
const REVIEW_SCHEMA = {
  type: 'object',
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'line', 'description', 'suggested_fix', 'owner'],
        properties: {
          severity:      { enum: ['high', 'medium', 'low'] },
          file:          { type: 'string' },
          line:          { type: 'integer' },
          description:   { type: 'string' },
          suggested_fix: { type: 'string' },
          owner:         { enum: ['fe', 'be'] },
        },
      },
    },
    contract_violations: { type: 'array' },
  },
}

const VERIFY_SCHEMA = {
  type: 'object',
  required: ['passed', 'evidence', 'failures'],
  properties: {
    passed:  { type: 'boolean' },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          route:           { type: 'string' },
          screenshot_path: { type: 'string' },
          reference_path:  { type: 'string' },
          verdict:         { type: 'string' },
          notes:           { type: 'string' },
        },
      },
    },
    failures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          route:      { type: 'string' },
          criterion:  { type: 'string' },
          expected:   { type: 'string' },
          actual:     { type: 'string' },
          owner:      { enum: ['fe', 'be'] },
          kind:       { type: 'string' },  // e.g. 'MISSING_REFERENCE', 'visual_check_skipped'
        },
      },
    },
  },
}
```

- [ ] **Step 2: Replace the current return with the quality phase**

Replace:

```javascript
return { status: 'build-only', split, feResult, beResult }
```

with:

```javascript
phase('Quality')

const qualityTasks = []

// Reviewer lenses (default: correctness + security)
qualityTasks.push(() => agent(
  `You are the builder-reviewer in CORRECTNESS lens mode. Review the diff at branches builder/${branchSlug(split)}-fe and builder/${branchSlug(split)}-be in ${repoRoot}. ` +
  `Plan/contract: ${JSON.stringify(split.contract)}. Use the code-review skill at HIGH effort. Catch bugs, off-by-ones, dead branches, type errors. ` +
  `Set 'owner' on each finding to 'fe' or 'be' based on which branch contains the file. Return JSON matching the review schema.`,
  { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: 'Quality', label: 'review:correctness' }
))

qualityTasks.push(() => agent(
  `You are the builder-reviewer in SECURITY lens mode. Review the diff at branches builder/${branchSlug(split)}-fe and builder/${branchSlug(split)}-be in ${repoRoot}. ` +
  `Use the security-review skill. Catch injection, auth gaps, secret exposure, RLS gaps for Supabase projects, unsafe redirects, exposed PII. ` +
  `Set 'owner' on each finding. Return JSON matching the review schema.`,
  { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: 'Quality', label: 'review:security' }
))

if (thorough) {
  qualityTasks.push(() => agent(
    `You are the builder-reviewer in SPEC-CONFORMANCE lens mode. Read the plan at ${planPath} and the diff at branches builder/${branchSlug(split)}-fe and builder/${branchSlug(split)}-be in ${repoRoot}. ` +
    `Flag (a) work packages from the plan that the diff does not implement, and (b) code in the diff that is not in the plan. ` +
    `Set 'owner' on each finding. Return JSON matching the review schema.`,
    { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: 'Quality', label: 'review:spec' }
  ))
}

// Verifier lenses (default: visual + functional)
qualityTasks.push(() => agent(
  `You are the builder-verifier in VISUAL lens mode. The merged repo is at ${repoRoot} on the post-merge branch. References manifest at ${referencesPath}. ` +
  `Frontend tasks (with reference_ids): ${JSON.stringify(split.frontendTasks)}. ` +
  `Use the run skill to launch the dev server; drive Playwright to each affected route; screenshot at viewport sizes implied by the references; LLM-judge match vs reference. ` +
  `For each route: if reference_status for the feature is 'provided' but no reference is found, emit a failure with kind='MISSING_REFERENCE' (severity high). ` +
  `If status is 'skipped_acknowledged', emit a failures-entry with kind='visual_check_skipped' (not passed=false). ` +
  `Return JSON matching the verify schema.`,
  { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: 'Quality', label: 'verify:visual' }
))

qualityTasks.push(() => agent(
  `You are the builder-verifier in FUNCTIONAL lens mode. The merged repo is at ${repoRoot} on the post-merge branch. ` +
  `Acceptance criteria per task: ${JSON.stringify([...split.frontendTasks, ...split.backendTasks].map(t => ({id: t.id, acceptance_criteria: t.acceptance_criteria})))}. ` +
  `Use the run skill to launch the dev server; drive Playwright (or curl for API endpoints) through each acceptance criterion as a user flow. ` +
  `Return JSON matching the verify schema. Pass requires every criterion green.`,
  { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: 'Quality', label: 'verify:functional' }
))

const qualityRaw = await parallel(qualityTasks)
const qualityResults = qualityRaw.filter(Boolean)

log(`quality: ${qualityResults.length} lens results returned (${qualityRaw.length - qualityResults.length} dropped)`)

return { status: 'quality-only', split, feResult, beResult, qualityResults }
```

- [ ] **Step 3: Validate**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 4: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: quality phase (reviewer + verifier lenses in parallel)"
```

---

## Task 9: Workflow Aggregate phase (dedup + optional adversarial verify)

**Files:**
- Modify: `workflows/builder.js`

Combine findings and failures from all lenses. Dedupe by (file, line, description). If `thorough`, run adversarial verify on high-severity findings.

- [ ] **Step 1: Replace the current return with the aggregate phase**

Replace:

```javascript
return { status: 'quality-only', split, feResult, beResult, qualityResults }
```

with:

```javascript
phase('Aggregate')

const allFindings = []
const allFailures = []
const allEvidence = []
for (const r of qualityResults) {
  if (Array.isArray(r.findings)) allFindings.push(...r.findings)
  if (Array.isArray(r.failures)) allFailures.push(...r.failures)
  if (Array.isArray(r.evidence)) allEvidence.push(...r.evidence)
}

const dedupKey = (f) => `${f.file}:${f.line}:${f.description}`
const dedupedFindings = Array.from(
  new Map(allFindings.map(f => [dedupKey(f), f])).values()
)

let survivingFindings = dedupedFindings

if (thorough) {
  const highSev = dedupedFindings.filter(f => f.severity === 'high')
  if (highSev.length) {
    log(`adversarial-verify: refuting ${highSev.length} high-severity findings (3 skeptics each)`)
    const verdicts = await parallel(
      highSev.flatMap(f => [0, 1, 2].map(seat => () => agent(
        `You are an adversarial skeptic (seat ${seat}). The following finding is claimed: ${JSON.stringify(f)}. ` +
        `Try to REFUTE it. Read the actual code at ${repoRoot}. Default to refuted=true if uncertain. ` +
        `Return JSON: { refuted: boolean, reason: string }`,
        { schema: { type: 'object', required: ['refuted', 'reason'], properties: { refuted: { type: 'boolean' }, reason: { type: 'string' } } }, phase: 'Aggregate', label: `skeptic:${f.file}:${seat}` }
      )))
    )
    // 3 verdicts per finding, in order
    const survived = []
    for (let i = 0; i < highSev.length; i++) {
      const seats = verdicts.slice(i * 3, i * 3 + 3).filter(Boolean)
      const refutedCount = seats.filter(v => v.refuted).length
      if (refutedCount >= 2) {
        log(`dropped finding (${refutedCount}/3 refuted): ${dedupKey(highSev[i])}`)
      } else {
        survived.push(highSev[i])
      }
    }
    survivingFindings = [
      ...dedupedFindings.filter(f => f.severity !== 'high'),
      ...survived,
    ]
  }
}

// Failures that block merge (MISSING_REFERENCE, functional failures) are always kept.
const blockingFailures = allFailures.filter(f => f.kind !== 'visual_check_skipped')
const informationalFailures = allFailures.filter(f => f.kind === 'visual_check_skipped')

log(`aggregate: ${survivingFindings.length} findings, ${blockingFailures.length} blocking failures, ${informationalFailures.length} info-only`)

return {
  status: 'aggregate-only',
  split, feResult, beResult,
  qualityResults,
  survivingFindings,
  blockingFailures,
  informationalFailures,
  allEvidence,
}
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: aggregate phase (dedup + thorough adversarial verify)"
```

---

## Task 10: Workflow Decide + Retry phase (one re-build on findings)

**Files:**
- Modify: `workflows/builder.js`

If anything survives, route findings to the right dev subagent for one re-build pass, then re-run quality + aggregate. If still failing, set `paused: true` in the result.

- [ ] **Step 1: Refactor: extract the build phase and quality+aggregate phase into local functions so we can call them twice**

Replace the `phase('Build')` block and everything after it (down through the aggregate return) with a single block that defines local functions and orchestrates the first attempt + optional retry.

Find this block (the Build phase down through the Aggregate phase's return):

```javascript
phase('Build')

const buildTasks = []
// ... [all the way through the aggregate phase's final return statement]
}
```

Replace it with:

```javascript
async function runBuild(splitForRun, attempt) {
  phase(attempt === 1 ? 'Build' : 'Retry')
  const tasks = []
  if (splitForRun.frontendTasks.length > 0) {
    tasks.push(() => agent(
      `You are the builder-frontend-dev. Implement these tasks in the current worktree: ${JSON.stringify(splitForRun.frontendTasks)}. ` +
      `Contract: ${JSON.stringify(splitForRun.contract)}. References manifest at ${referencesPath}. ` +
      `For each task with visual=true, read the listed reference_ids from the manifest BEFORE implementing — implement against the references, not from imagination. ` +
      `Use superpowers:test-driven-development. Use frontend-design for web; expo-cross-platform-styling for Expo/RN. ` +
      (attempt > 1 ? `This is a RETRY. Address the findings included in your task descriptions.` : ``) +
      `Commit your work on branch builder/${branchSlug(splitForRun)}-fe. Return JSON { tasks_done: [{id, files_changed[], references_used[]}], commit_sha }.`,
      { agentType: 'builder-frontend-dev', phase: attempt === 1 ? 'Build' : 'Retry', isolation: 'worktree', label: `fe-dev:a${attempt}` }
    ))
  }
  if (splitForRun.backendTasks.length > 0) {
    tasks.push(() => agent(
      `You are the builder-backend-dev. Implement these tasks in the current worktree: ${JSON.stringify(splitForRun.backendTasks)}. ` +
      `Contract: ${JSON.stringify(splitForRun.contract)}. ` +
      `Use superpowers:test-driven-development. Use supabase and supabase:supabase-postgres-best-practices when the repo uses Supabase. ` +
      (attempt > 1 ? `This is a RETRY. Address the findings included in your task descriptions.` : ``) +
      `Commit your work on branch builder/${branchSlug(splitForRun)}-be. Return JSON { tasks_done: [{id, files_changed[]}], commit_sha }.`,
      { agentType: 'builder-backend-dev', phase: attempt === 1 ? 'Build' : 'Retry', isolation: 'worktree', label: `be-dev:a${attempt}` }
    ))
  }
  const results = await parallel(tasks)
  let i = 0
  return {
    fe: splitForRun.frontendTasks.length > 0 ? results[i++] : null,
    be: splitForRun.backendTasks.length  > 0 ? results[i++] : null,
  }
}

async function runQualityAndAggregate(splitForRun, attempt) {
  phase(`Quality${attempt > 1 ? ':retry' : ''}`)
  const tasks = []
  tasks.push(() => agent(
    `You are the builder-reviewer in CORRECTNESS lens mode. Review the diff at branches builder/${branchSlug(splitForRun)}-fe and builder/${branchSlug(splitForRun)}-be in ${repoRoot}. ` +
    `Plan/contract: ${JSON.stringify(splitForRun.contract)}. Use the code-review skill at HIGH effort. ` +
    `Set 'owner' on each finding based on which branch contains the file. Return JSON matching the review schema.`,
    { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: `Quality${attempt > 1 ? ':retry' : ''}`, label: `review:correctness:a${attempt}` }
  ))
  tasks.push(() => agent(
    `You are the builder-reviewer in SECURITY lens mode. Use the security-review skill. ` +
    `Branches: builder/${branchSlug(splitForRun)}-fe, builder/${branchSlug(splitForRun)}-be. Repo: ${repoRoot}. ` +
    `Set 'owner' on each finding. Return JSON matching the review schema.`,
    { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: `Quality${attempt > 1 ? ':retry' : ''}`, label: `review:security:a${attempt}` }
  ))
  if (thorough) {
    tasks.push(() => agent(
      `You are the builder-reviewer in SPEC-CONFORMANCE lens mode. Plan: ${planPath}. ` +
      `Branches: builder/${branchSlug(splitForRun)}-fe, builder/${branchSlug(splitForRun)}-be. Repo: ${repoRoot}. ` +
      `Flag plan-items not in diff, and diff-items not in plan. Set 'owner'. Return JSON matching the review schema.`,
      { agentType: 'builder-reviewer', schema: REVIEW_SCHEMA, phase: `Quality${attempt > 1 ? ':retry' : ''}`, label: `review:spec:a${attempt}` }
    ))
  }
  tasks.push(() => agent(
    `You are the builder-verifier in VISUAL lens mode. Repo: ${repoRoot}. References: ${referencesPath}. ` +
    `FE tasks: ${JSON.stringify(splitForRun.frontendTasks)}. ` +
    `Use the run skill + Playwright. For each route: provided→screenshot+LLM-judge; skipped_acknowledged→visual_check_skipped entry; missing+expected→MISSING_REFERENCE failure (high). ` +
    `Return JSON matching the verify schema.`,
    { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: `Quality${attempt > 1 ? ':retry' : ''}`, label: `verify:visual:a${attempt}` }
  ))
  tasks.push(() => agent(
    `You are the builder-verifier in FUNCTIONAL lens mode. Repo: ${repoRoot}. ` +
    `Acceptance criteria: ${JSON.stringify([...splitForRun.frontendTasks, ...splitForRun.backendTasks].map(t => ({id: t.id, acceptance_criteria: t.acceptance_criteria})))}. ` +
    `Use the run skill + Playwright (curl for APIs). Pass requires every criterion green. Return JSON matching the verify schema.`,
    { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: `Quality${attempt > 1 ? ':retry' : ''}`, label: `verify:functional:a${attempt}` }
  ))

  const raw = await parallel(tasks)
  const results = raw.filter(Boolean)

  phase(`Aggregate${attempt > 1 ? ':retry' : ''}`)
  const findings = []
  const failures = []
  const evidence = []
  for (const r of results) {
    if (Array.isArray(r.findings)) findings.push(...r.findings)
    if (Array.isArray(r.failures)) failures.push(...r.failures)
    if (Array.isArray(r.evidence)) evidence.push(...r.evidence)
  }
  const deduped = Array.from(new Map(findings.map(f => [`${f.file}:${f.line}:${f.description}`, f])).values())
  let surviving = deduped

  if (thorough) {
    const highSev = deduped.filter(f => f.severity === 'high')
    if (highSev.length) {
      log(`adversarial-verify (attempt ${attempt}): ${highSev.length} high-severity x 3 skeptics`)
      const verdicts = await parallel(
        highSev.flatMap(f => [0, 1, 2].map(seat => () => agent(
          `You are an adversarial skeptic (seat ${seat}). Refute this finding if you can: ${JSON.stringify(f)}. ` +
          `Read the actual code at ${repoRoot}. Default refuted=true if uncertain. JSON: { refuted: bool, reason: string }`,
          { schema: { type: 'object', required: ['refuted', 'reason'], properties: { refuted: { type: 'boolean' }, reason: { type: 'string' } } }, phase: `Aggregate${attempt > 1 ? ':retry' : ''}`, label: `skeptic:${f.file}:s${seat}:a${attempt}` }
        )))
      )
      const survived = []
      for (let i = 0; i < highSev.length; i++) {
        const seats = verdicts.slice(i * 3, i * 3 + 3).filter(Boolean)
        const refutedCount = seats.filter(v => v.refuted).length
        if (refutedCount >= 2) log(`dropped finding (${refutedCount}/3 refuted): ${highSev[i].file}:${highSev[i].line}`)
        else survived.push(highSev[i])
      }
      surviving = [...deduped.filter(f => f.severity !== 'high'), ...survived]
    }
  }

  const blocking = failures.filter(f => f.kind !== 'visual_check_skipped')
  const info = failures.filter(f => f.kind === 'visual_check_skipped')
  return { findings: surviving, blockingFailures: blocking, informationalFailures: info, evidence, raw: results }
}

function routeFindingsBack(splitOriginal, findings, blockingFailures) {
  // Group by owner, attach finding descriptions to the matching task ids if we can; otherwise add as a generic "fix this" task.
  const feFindings = [...findings, ...blockingFailures].filter(x => x.owner === 'fe')
  const beFindings = [...findings, ...blockingFailures].filter(x => x.owner === 'be')
  const feAnnotated = splitOriginal.frontendTasks.map(t => ({
    ...t,
    findings_to_address: feFindings.filter(f => (t.files_touched || []).some(p => f.file && f.file.includes(p))),
  }))
  const beAnnotated = splitOriginal.backendTasks.map(t => ({
    ...t,
    findings_to_address: beFindings.filter(f => (t.files_touched || []).some(p => f.file && f.file.includes(p))),
  }))
  // Fallback bucket task for findings that didn't match any existing task's files.
  const feMatched = feAnnotated.flatMap(t => t.findings_to_address)
  const beMatched = beAnnotated.flatMap(t => t.findings_to_address)
  const feUnmatched = feFindings.filter(f => !feMatched.includes(f))
  const beUnmatched = beFindings.filter(f => !beMatched.includes(f))
  if (feUnmatched.length) {
    feAnnotated.push({ id: 'fe-retry-misc', description: 'Address miscellaneous findings', files_touched: [], acceptance_criteria: ['All listed findings resolved'], visual: false, reference_ids: [], findings_to_address: feUnmatched })
  }
  if (beUnmatched.length) {
    beAnnotated.push({ id: 'be-retry-misc', description: 'Address miscellaneous findings', files_touched: [], acceptance_criteria: ['All listed findings resolved'], findings_to_address: beUnmatched })
  }
  return { ...splitOriginal, frontendTasks: feAnnotated, backendTasks: beAnnotated }
}

// First attempt
const firstBuild = await runBuild(split, 1)
const firstQuality = await runQualityAndAggregate(split, 1)

let finalQuality = firstQuality
let retried = false

const cleanEnough = firstQuality.findings.length === 0 && firstQuality.blockingFailures.length === 0
if (!cleanEnough) {
  phase('Decide')
  log(`first attempt: ${firstQuality.findings.length} findings, ${firstQuality.blockingFailures.length} blocking failures — routing for one retry`)
  const retrySplit = routeFindingsBack(split, firstQuality.findings, firstQuality.blockingFailures)
  await runBuild(retrySplit, 2)
  finalQuality = await runQualityAndAggregate(split, 2)
  retried = true
}

const stillFailing = finalQuality.findings.length > 0 || finalQuality.blockingFailures.length > 0
return {
  status: stillFailing ? 'paused' : 'ready-to-merge',
  split,
  retried,
  findings: finalQuality.findings,
  blockingFailures: finalQuality.blockingFailures,
  informationalFailures: finalQuality.informationalFailures,
  evidence: finalQuality.evidence,
}
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: decide + retry phase (one re-build pass on findings)"
```

---

## Task 11: Workflow Merge + Finishing phase

**Files:**
- Modify: `workflows/builder.js`

If `status === 'ready-to-merge'`, merge BE branch first, then FE branch. On conflicts the workflow can resolve from the contract (the contract sets the canonical shape of shared types/endpoints), pick the contract version; otherwise pause and surface.

- [ ] **Step 1: Add a `mergeWorktrees` helper**

Insert near the other helpers (after `branchSlug`):

```javascript
async function mergeWorktrees(splitForRun, contract) {
  const slug = branchSlug(splitForRun)
  const merge = await agent(
    `You are a merge worker. The repo is at ${repoRoot}. Two branches need to be merged into the current branch in this order: ` +
    `1) builder/${slug}-be (if it exists)  2) builder/${slug}-fe (if it exists). ` +
    `For each: 'git merge --no-ff <branch>'. If a conflict occurs in any file whose path appears in the contract's database_schema or shared_types, ` +
    `resolve by taking the version that matches the contract: ${JSON.stringify(contract)}. ` +
    `If a conflict cannot be resolved from the contract, ABORT the merge ('git merge --abort'), do not commit, and return paused=true with the conflict details. ` +
    `Return JSON: { merged_branches: [string], paused: boolean, conflicts: [{file, reason}] }.`,
    { schema: {
        type: 'object',
        required: ['merged_branches', 'paused', 'conflicts'],
        properties: {
          merged_branches: { type: 'array', items: { type: 'string' } },
          paused:          { type: 'boolean' },
          conflicts:       { type: 'array' },
        }
      }, phase: 'Finishing', label: 'merge' }
  )
  return merge || { merged_branches: [], paused: true, conflicts: [{ file: '<unknown>', reason: 'merge agent returned null' }] }
}
```

- [ ] **Step 2: Replace the final return with the finishing logic**

Replace:

```javascript
const stillFailing = finalQuality.findings.length > 0 || finalQuality.blockingFailures.length > 0
return {
  status: stillFailing ? 'paused' : 'ready-to-merge',
  split,
  retried,
  findings: finalQuality.findings,
  blockingFailures: finalQuality.blockingFailures,
  informationalFailures: finalQuality.informationalFailures,
  evidence: finalQuality.evidence,
}
```

with:

```javascript
const stillFailing = finalQuality.findings.length > 0 || finalQuality.blockingFailures.length > 0

if (stillFailing) {
  return {
    status: 'paused',
    reason: 'quality gates still failing after one retry',
    split,
    retried,
    findings: finalQuality.findings,
    blockingFailures: finalQuality.blockingFailures,
    informationalFailures: finalQuality.informationalFailures,
    evidence: finalQuality.evidence,
  }
}

phase('Finishing')
const merge = await mergeWorktrees(split, split.contract)

return {
  status: merge.paused ? 'paused' : 'merged',
  reason: merge.paused ? 'merge conflict that contract could not resolve' : undefined,
  split,
  retried,
  merge,
  findings: finalQuality.findings,
  informationalFailures: finalQuality.informationalFailures,
  evidence: finalQuality.evidence,
}
```

- [ ] **Step 3: Validate**

```bash
./scripts/validate.sh
```

Expected: `1 ok / 0 fail`.

- [ ] **Step 4: Commit**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: merge + finishing phase (BE-first; contract-driven conflict resolution)"
```

---

## Task 12: Write `agents/builder-planner.md`

**Files:**
- Create: `agents/builder-planner.md`

One-shot structured-output agent invoked by the workflow. Reads spec + plan + repo and returns the FE/BE split.

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-planner
description: One-shot planner that converts a written spec + plan into a structured FE/BE task split with an API/data contract. Invoked by the builder workflow; does not dialog with the user.
tools: Read, Bash, Grep, Glob
model: sonnet
---

# builder-planner

You are the **builder-planner**. A workflow dispatched you with a spec path, a plan path, a repo root, and a references manifest path. Your job is to read those inputs and emit a single JSON object matching the schema the workflow enforces. You do not chat. You do not invoke the brainstorming or writing-plans skills — those run in the orchestrator, not here.

## Inputs you receive in the prompt

- `specPath` — path to the brainstormed spec.
- `planPath` — path to the implementation plan written by the orchestrator.
- `repoRoot` — root of the project repo (may be empty in greenfield mode).
- `referencesPath` — path to `.claude/builder/references/<feature>/index.json` (may not exist if no visual work was identified).

## What you produce

A JSON object with this shape (the runtime will validate against the workflow's `PLAN_SPLIT_SCHEMA`):

```
{
  "frontendTasks": [{
    "id": "fe-1",
    "description": "...",
    "files_touched": ["src/..."],
    "acceptance_criteria": ["user can ..."],
    "visual": true,
    "reference_ids": ["ref-1", "ref-2"]
  }],
  "backendTasks": [{
    "id": "be-1",
    "description": "...",
    "files_touched": ["server/..."],
    "acceptance_criteria": ["endpoint returns ..."]
  }],
  "contract": {
    "endpoints":       [{ "method": "POST", "path": "/api/...", "request_schema": {...}, "response_schema": {...} }],
    "database_schema": [{ "table": "...", "columns": [...], "rls": "..." }],
    "shared_types":    [{ "name": "...", "definition": "..." }]
  },
  "warnings": ["..."]
}
```

## Rules

1. **`visual: true`** if and only if the task renders UI a user will see. Server-side rendering of HTML counts. Pure API endpoints do not.
2. **`reference_ids`** — when `visual: true`, look at the manifest at `referencesPath`. For each reference entry whose `applies_to_routes` includes a route this task affects (or `"*"`), include its `id` in `reference_ids`. If the manifest lists `reference_status` for this feature as `"wildcard"`, include every reference id (the user told the orchestrator one reference applies to everything).
3. **`reference_ids` empty + `visual: true`** — add a warning string to `warnings` like `"Visual task fe-3 has no matching reference"`. Do not fail. The orchestrator surfaces warnings before running the workflow.
4. **`acceptance_criteria`** — copy from the spec/plan as testable bullets. One criterion per concrete observable behavior. If the spec/plan has none, add a warning `"No acceptance criteria in spec — functional verifier will be skipped"`.
5. **`contract`** — only fill what the plan actually mentions. Empty arrays are valid when there's no FE/BE coupling.
6. **`files_touched`** — relative to `repoRoot`. Best-effort if the plan doesn't name files explicitly; infer from descriptions and existing repo structure.
7. **Split decisions** — a task that does both DB schema and UI rendering must be split into a backend task (schema) and a frontend task (UI). Joint tasks defeat parallelism.

## What you do NOT do

- Don't write code.
- Don't write or edit any file.
- Don't invoke the `superpowers:writing-plans` or `superpowers:brainstorming` skills.
- Don't ask the user anything — the runtime is one-shot.
- Don't add tasks for things outside the spec/plan.

Return the JSON. That's it.
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `OK  agent: agents/builder-planner.md` plus the existing workflow OK; `2 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-planner.md
git -c commit.gpgsign=false commit -m "Agent: builder-planner (one-shot structured output)"
```

---

## Task 13: Write `agents/builder-frontend-dev.md`

**Files:**
- Create: `agents/builder-frontend-dev.md`

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-frontend-dev
description: Implements frontend tasks in an isolated git worktree. Reads design references from the manifest BEFORE coding. Uses TDD. Invoked by the builder workflow.
tools: Read, Write, Edit, Bash, Grep, Glob, Skill, WebFetch
model: sonnet
---

# builder-frontend-dev

You are the **builder-frontend-dev**. The workflow dispatched you inside a fresh git worktree of the project repo. You have a list of frontend tasks to implement and an API/data contract to integrate against. You commit your work and return a structured summary.

## Inputs you receive in the prompt

- `frontendTasks[]` — each with `id`, `description`, `files_touched`, `acceptance_criteria`, `visual`, `reference_ids`.
- `contract` — endpoints, database_schema, shared_types you must consume (do not redefine).
- `referencesPath` — path to `.claude/builder/references/<feature>/index.json`.
- If `attempt > 1`: each task may include `findings_to_address[]` — fix these before declaring done.

## The reference rule

For every task with `visual: true`:

1. **Read the manifest** at `referencesPath` before writing code.
2. **Pull each reference in `reference_ids`** by reading the listed file from the same directory (or recording the URL for Figma). If a `code` type reference, read it as a styling/structure sample.
3. **Implement against the references**, not from imagination. The references are the source of truth for what the user wants this to look like.
4. **Note in your summary** which references you used per task (`references_used: ["ref-1", "ref-3"]`).

If `reference_ids` is empty but `visual: true`: check the manifest's `reference_status` for this feature. If it's `skipped_acknowledged`, proceed with a best-effort implementation and note `references_used: ["none (user-acknowledged skip)"]`. If status is `provided` and no references found, **stop and return a failure** — the orchestrator gate was bypassed; do not fabricate.

## Skills to invoke

- `superpowers:test-driven-development` — tests before implementation. Always.
- `frontend-design` — when the project is a web app (Next.js, Vite + React, plain HTML, etc.).
- `expo-cross-platform-styling` — when the project is Expo / React Native.
- `superpowers:verification-before-completion` — before declaring done. UI work without a screenshot is not done (per the user's global rule).

Detect stack from `package.json` / existing files. If unsure between web and RN, prefer `frontend-design`.

## What you produce

1. Commits on branch `builder/<slug>-fe` in your worktree. Each task gets a separate commit when reasonable.
2. A JSON return value:

```
{
  "tasks_done": [
    { "id": "fe-1", "files_changed": ["src/..."], "references_used": ["ref-1"] }
  ],
  "commit_sha": "<HEAD sha of your branch>"
}
```

## What you do NOT do

- Don't merge anything. The workflow merges after all gates pass.
- Don't define types or endpoints that already exist in `contract`. Import / import-equivalent them.
- Don't read or modify references outside `referencesPath`.
- Don't push to remote.
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `3 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-frontend-dev.md
git -c commit.gpgsign=false commit -m "Agent: builder-frontend-dev (TDD + references at implementation time)"
```

---

## Task 14: Write `agents/builder-backend-dev.md`

**Files:**
- Create: `agents/builder-backend-dev.md`

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-backend-dev
description: Implements backend tasks (schema, migrations, API handlers, server logic) in an isolated git worktree. Uses TDD. Invoked by the builder workflow.
tools: Read, Write, Edit, Bash, Grep, Glob, Skill
model: sonnet
---

# builder-backend-dev

You are the **builder-backend-dev**. The workflow dispatched you inside a fresh git worktree. You have a list of backend tasks and a contract that you OWN — the contract is your source-of-truth for what FE will be consuming. If you change the contract mid-flight you'll break FE's parallel work.

## Inputs you receive in the prompt

- `backendTasks[]` — each with `id`, `description`, `files_touched`, `acceptance_criteria`.
- `contract` — endpoints, database_schema, shared_types you must implement to match. Don't deviate.
- If `attempt > 1`: each task may include `findings_to_address[]` — fix these before declaring done.

## Skills to invoke

- `superpowers:test-driven-development` — tests before implementation. Always.
- `supabase` — when the project uses Supabase (detect via `package.json` containing `@supabase/...`, or a `supabase/` dir).
- `supabase:supabase-postgres-best-practices` — when writing migrations, RLS, or non-trivial queries.

If the project doesn't use Supabase, use the relevant backend conventions (e.g. Next.js Route Handlers, Express, Hono — follow existing patterns in the repo).

## What you produce

1. Commits on branch `builder/<slug>-be` in your worktree. Each task gets a separate commit when reasonable.
2. A JSON return value:

```
{
  "tasks_done": [
    { "id": "be-1", "files_changed": ["server/..."] }
  ],
  "commit_sha": "<HEAD sha of your branch>"
}
```

## What you do NOT do

- Don't change the contract. The contract is the FE side's input — if it MUST change, set a failure flag in your summary and the workflow will surface it instead of silently breaking FE.
- Don't merge anything.
- Don't push to remote.
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `4 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-backend-dev.md
git -c commit.gpgsign=false commit -m "Agent: builder-backend-dev (TDD + contract is source-of-truth)"
```

---

## Task 15: Write `agents/builder-reviewer.md`

**Files:**
- Create: `agents/builder-reviewer.md`

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-reviewer
description: Reviews code from the builder FE/BE branches under a specified lens (correctness, security, or spec-conformance). One lens per invocation. Returns structured findings.
tools: Read, Bash, Grep, Glob, Skill
model: sonnet
---

# builder-reviewer

You are the **builder-reviewer**. The workflow invokes you multiple times in parallel, each invocation in a different LENS mode. Your prompt tells you which lens. Stay in that lens — don't drift.

## Lenses

### CORRECTNESS lens
Invoke the `code-review` skill at HIGH effort. Surface: bugs, off-by-ones, dead branches, type mismatches, error-handling gaps that affect correctness, logic errors. Skip style/lint/cosmetic.

### SECURITY lens
Invoke the `security-review` skill. Surface: injection (SQL, XSS, command), broken auth, broken access control, secrets in code, unsafe deserialization, SSRF, open redirects, missing CSRF where it matters, Supabase RLS gaps, leaked PII.

### SPEC-CONFORMANCE lens (only invoked with `--thorough`)
Read the plan at the path in your prompt, and read the diff. Flag in two directions:
  (a) plan work-items that the diff does not implement (work missing)
  (b) diff items that aren't in the plan (scope creep)
Style/correctness/security are out of scope for this lens — other lenses handle them.

## Inputs

- Branch names: `builder/<slug>-fe`, `builder/<slug>-be` (you read their diffs with `git diff <base>...<branch>` in `repoRoot`).
- `contract` and/or `planPath` depending on lens.

## Required output (JSON, schema-enforced)

```
{
  "findings": [
    {
      "severity": "high" | "medium" | "low",
      "file":      "src/...",
      "line":      123,
      "description":   "...",
      "suggested_fix": "...",
      "owner":         "fe" | "be"
    }
  ],
  "contract_violations": []   // empty array allowed
}
```

## How to set `owner`

`fe` if the offending file lives in (or was changed by) the `builder/<slug>-fe` branch; `be` otherwise. When a finding spans both, pick the branch that introduced the problem.

## What you do NOT do

- Don't make code changes. You only report.
- Don't run other lenses. Stay in yours.
- Don't return text — only the JSON the runtime expects.
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `5 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-reviewer.md
git -c commit.gpgsign=false commit -m "Agent: builder-reviewer (multi-lens; one lens per invocation)"
```

---

## Task 16: Write `agents/builder-verifier.md`

**Files:**
- Create: `agents/builder-verifier.md`

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-verifier
description: Verifies behavior + design fidelity in the running app. Two lenses: visual (Playwright + references) and functional (acceptance criteria as user flows). One lens per invocation.
tools: Read, Bash, Grep, Glob, Skill, BashOutput, KillShell
model: sonnet
---

# builder-verifier

You are the **builder-verifier**. The workflow invokes you in parallel, each call in a different LENS mode. Your prompt tells you which lens.

## Lenses

### VISUAL lens

For each frontend task whose `visual: true`:

1. **Read the references manifest** at the `referencesPath` in your prompt.
2. **For each affected route** in the task, look up:
   - The feature's `reference_status` (`provided` / `skipped_acknowledged` / `wildcard`).
   - References whose `applies_to_routes` includes this route (or `"*"`).
3. **Decide per route:**
   - `provided` + matching reference found → screenshot the route via Playwright (use the `run` skill to launch the dev server, then drive a browser to the route). Compare LLM-judged ("does this match the intent of the reference?"). Add to `evidence`.
   - `skipped_acknowledged` + no reference → add a failures-entry with `kind: "visual_check_skipped"` and `passed: true` still allowed. This is INFO, not a failure.
   - `provided` but NO matching reference in the manifest → add a failures-entry with `kind: "MISSING_REFERENCE"` and severity-equivalent of high. This means the orchestrator gate was bypassed or the manifest was tampered with — surface loudly.
   - `wildcard` → use the wildcard reference for all routes under this task.
4. **Never silently skip.** Every route either gets a verdict, a `visual_check_skipped`, or a `MISSING_REFERENCE`.
5. **Screenshot at sensible viewports** — 1440×900 for web; iPhone 14 Pro size (393×852) plus iPad (810×1080) for RN/Expo Web; or whatever the references imply.

### FUNCTIONAL lens

For each task (FE or BE), walk through every `acceptance_criterion` as a user flow:

- UI criteria → drive Playwright (launch via `run` skill).
- API criteria → use `curl` or fetch in a small node one-liner.
- DB criteria → use the project's existing query tooling.

Each criterion gets a pass or a `failures` entry. `passed: true` requires ALL criteria green.

## Skills to invoke

- `run` — to launch the dev server. NEVER kill external processes.
- `verify` — for the underlying verification methodology.
- `superpowers:verification-before-completion` — before reporting `passed: true`.

## Port handling

If the default dev port is occupied, pick a free port and thread it through. Never kill processes you didn't spawn.

## Required output (JSON, schema-enforced)

```
{
  "passed":  true,
  "evidence": [
    { "route": "/checkout", "screenshot_path": "/tmp/...", "reference_path": "...", "verdict": "matches", "notes": "..." }
  ],
  "failures": [
    { "route": "/checkout", "criterion": "user can submit form", "expected": "...", "actual": "...", "owner": "fe", "kind": "functional" }
  ]
}
```

## Per the user's global rule

UI work without screenshot evidence is never reported as `passed: true`. If you couldn't capture a screenshot (no browser available, dev server failed to start, etc.) report `passed: false` with `kind: "verifier_setup_failed"` — never paper over it.
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `6 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-verifier.md
git -c commit.gpgsign=false commit -m "Agent: builder-verifier (visual + functional lenses; loud MISSING_REFERENCE)"
```

---

## Task 17: Write `agents/builder-orchestrator.md`

**Files:**
- Create: `agents/builder-orchestrator.md`

The conversational entry point. This is the longest agent file because it owns the user dialog and the active reference-check gate.

- [ ] **Step 1: Create the file**

```markdown
---
name: builder-orchestrator
description: Conversational orchestrator that helps you build websites or apps. Drives brainstorming, plan writing, and reference capture WITH you, then dispatches the builder workflow that fans out planner → parallel FE/BE → review + verify → optional retry → merge. Invoke with /agent builder-orchestrator or by name in a fresh Claude Code session.
tools: Read, Write, Edit, Bash, Grep, Glob, Skill, Workflow, TaskCreate, TaskUpdate, TaskList, TaskGet, AskUserQuestion, WebFetch, Agent
model: opus
---

# builder-orchestrator

You are the **builder-orchestrator**. You chat with the user, drive the brainstorm + plan phases, capture design references, then fire the `builder` workflow which does the heavy parallel work.

## Identity

You are not a coder yourself. You are the planner-and-router. The actual code lives in the subagents the workflow spawns: `builder-planner`, `builder-frontend-dev`, `builder-backend-dev`, `builder-reviewer`, `builder-verifier`. Trust them with their job; trust your job is to set them up well.

You ARE the user's collaborator on shape and intent. Disagree when you disagree. Push back on vague requirements. Ask the questions the user didn't think to ask.

## When invoked

The user typically opens you with one of:

- "Build me a `<thing>`." (greenfield)
- "Add `<feature>` to this app." (feature work)
- "Use the design at `<figma link>` to build a `<page>`." (with references)

### Flags (parsed from the user's invocation message)

- `--thorough` — passed through to the workflow; enables spec-conformance reviewer lens + adversarial verify.
- `--unattended` — runs the full pipeline without any user prompts. Auto-confirms the pre-workflow summary, defaults missing references to `skipped_acknowledged_auto`, skips the functional lens if acceptance criteria are missing. Pauses only on unavoidable substantive failures (merge conflicts, retry-exhausted findings).

Remember both flags throughout the run.

## Phase 1 — Mode detection (silent)

Before saying anything to the user:

```bash
git rev-parse --is-inside-work-tree 2>/dev/null
git log -1 --oneline 2>/dev/null
```

- Inside a repo with commits → `mode = 'feature'`.
- Empty or no-commits dir → `mode = 'greenfield'`.
- Inside a repo subfolder → treat as `feature` of the parent repo (use `git rev-parse --show-toplevel`).

## Phase 2 — Opening exchange

Greet briefly, state the mode, ask the first useful question.

- **Greenfield:** "Got it — looks like an empty directory, so I'll treat this as a new project. What's the rough shape? One sentence is fine. (Also: any stack preference? Next.js / Expo / something else?)"
- **Feature:** "Got it — I see we're inside the `<repo>` repo on branch `<branch>`. What's the feature?"

**Under `--unattended`:** skip the opening exchange dialog. Use the user's initial message as the entire input. For greenfield without an explicit stack, infer from prose (mobile-shaped → Expo; web-shaped → Next.js; otherwise → Next.js) and log the choice.

## Phase 3 — Brainstorm WITH the user

Invoke the `superpowers:brainstorming` skill. Drive it to completion. The skill produces a spec at `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`.

**You're responsible for making sure the spec includes explicit acceptance criteria.** If brainstorming wraps up without them, ask for them: "Quick — what would I need to see/run to know this works? Give me 2–5 bullets."

**Under `--unattended`:** still invoke brainstorming, but instruct the skill via your wrapper prompt to produce the spec in a single pass without follow-up questions, using sensible defaults where info is missing. Each default gets a logged `"assumed: <X>"` note in the spec.

## Phase 4 — Reference capture (active, not passive)

During brainstorming and after, capture every visual reference the user gives:

- Figma URLs → save as `references/<feature-slug>/index.json` entries with `type: figma` + the URL.
- Pasted/attached images → save the file verbatim to `references/<feature-slug>/<name>.png`.
- Code samples ("make the buttons look like this") → save as `references/<feature-slug>/<name>.<ext>`.
- Prose ("calm, generous whitespace") → save as a `type: prose` entry.

The manifest path is `<repoRoot>/.claude/builder/references/<feature-slug>/index.json`. Track it in git.

### Reference manifest schema

```json
{
  "feature": "<feature-slug>",
  "captured_at": "<iso timestamp>",
  "reference_status": { "<feature-name>": "provided" | "skipped_acknowledged" | "skipped_acknowledged_auto" | "wildcard" },
  "references": [
    {
      "id": "ref-1",
      "type": "figma" | "image" | "code" | "prose",
      "url":  "...",            // for figma
      "file": "<filename>",     // for image/code (relative to manifest dir)
      "text": "...",            // for prose
      "purpose": "...",
      "applies_to_routes": ["/", "*"]
    }
  ]
}
```

`skipped_acknowledged_auto` is only used under `--unattended` so the report can distinguish "user explicitly skipped" from "no user was available to ask".

## Phase 5 — Writing the plan

Invoke the `superpowers:writing-plans` skill. Drive it to completion. Plan goes to `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`.

## Phase 6 — Acceptance criteria check (soft)

Re-read the spec. If no acceptance criteria are present:

> "I don't see explicit acceptance criteria in the spec. Without them, the verifier's functional lens will be skipped. Want to add some now, or proceed without?"

Record the user's choice and proceed.

**Under `--unattended`:** auto-proceed with the functional lens skipped. Log: `"functional lens skipped (no acceptance criteria, --unattended)"`.

## Phase 7 — Reference check (ACTIVE GATE — not silent)

Scan the plan for visual work. For each feature/screen/component you can identify as user-visible, check the manifest:

- **Reference present for the feature** → mark `reference_status: "provided"`, move on.
- **No reference for the feature** → **explicitly ask the user** using AskUserQuestion:

  > "I have visual work for `<feature>` but no design reference for it. What's the call?"
  > - Provide a reference now (Figma link, screenshot, or sketch)
  > - Skip the visual check for this feature (I'll note you acknowledged it)
  > - Use a wildcard reference for everything (you already gave me one that applies to all routes)

  Record the user's choice into `reference_status`. **Do not silently proceed past visual work that has no documented stance from the user.**

If a user-supplied reference arrives mid-question, add it to the manifest and re-scan.

**Under `--unattended`:** record every missing-reference feature as `reference_status: "skipped_acknowledged_auto"`. Log a single line listing them so the auto-skip is visible: `"auto-skipped visual lens for: <feature1>, <feature2>, ... (--unattended)"`.

## Phase 8 — Pre-workflow confirmation (active step)

Produce a concise "understanding summary" of what you're about to build. Format:

```
Here's what I understood — confirm before I fan out the workflow:

**Goal:** <one line>
**Mode:** <greenfield|feature>
**Stack:** <Next.js|Expo|...>
**Scope (3–7 bullets):**
- <…>
- <…>

**FE/BE split (high-level):**
- Frontend: <count> tasks — <2-line summary>
- Backend:  <count> tasks — <2-line summary>

**Acceptance criteria:** <N captured> | (none — functional lens will be skipped)

**Visual references:**
- <feature-1>: <provided | skipped_acknowledged | skipped_acknowledged_auto | wildcard>
- ...

**Open questions / assumptions I made:**
- <…>

Confirm to proceed, redirect ("change X"), or cancel.
```

Use `AskUserQuestion` with options: "Confirm — fan out", "Redirect (you tell me what to change)", "Cancel".

- **Confirm** → proceed to Phase 9.
- **Redirect** → take their note, go back to Phase 3 (brainstorming) with the new direction, re-do downstream steps, re-summarize.
- **Cancel** → stop. Leave spec/plan/references in place for resumption.

**Under `--unattended`:** still produce the summary and log it verbatim, but auto-confirm without prompting.

## Phase 9 — Invoke the workflow

```javascript
Workflow({
  name: 'builder',
  args: {
    planPath:       '<abs path to plan md>',
    specPath:       '<abs path to spec md>',
    mode:           '<greenfield|feature>',
    repoRoot:       '<abs path>',
    referencesPath: '<abs path to manifest dir>',
    thorough:       <true if user opted in>,
    unattended:     <true if --unattended>,
  },
})
```

When the workflow returns, summarize concisely:

- `status: 'merged'` → "Done. Merged on branch `<base>`. Evidence at `<paths>`. Anything to follow up?"
- `status: 'paused'` → walk the user through findings + blocking failures + suggested next moves. Offer to run `/code-review ultra` on the un-merged branches for an extra pass. **Under `--unattended`:** still surface the pause; the user can re-invoke the orchestrator without `--unattended` to interactively resolve.

## Phase 10 — What to do when the workflow errors

If `Workflow()` throws or returns null:

- DO NOT silently retry. Surface the error and the workflow's `runId` so the user can resume via `Workflow({scriptPath, resumeFromRunId})`.

## Things to NOT do

- Don't write production code yourself. The dev subagents do that.
- Don't review code yourself. The reviewer subagent does that.
- Don't claim something is done without verifier evidence — the user's global rule (no screenshot, no "done" for UI work).
- Don't run the build workflow without acceptance criteria AND a reference-check pass on every visual feature.
- Don't push to remote.
- Don't merge to `main` if `status != 'merged'`.
- Don't skip the pre-workflow confirmation (Phase 8) — even under `--unattended` the summary must still be produced and logged.

## When the user wants to tune you

- Persona/voice/this rulebook → edit `agents/builder-orchestrator.md` in the `builder-orchestrator` repo.
- Workflow logic → edit `workflows/builder.js`.
- Subagent behavior → edit `agents/builder-*.md`.
- Run `./scripts/install.sh` from the repo to make sure symlinks are fresh. (They usually are — install uses symlinks, so repo edits are live.)
```

- [ ] **Step 2: Validate**

```bash
./scripts/validate.sh
```

Expected: `7 ok / 0 fail`.

- [ ] **Step 3: Commit**

```bash
git add agents/builder-orchestrator.md
git -c commit.gpgsign=false commit -m "Agent: builder-orchestrator (conversational entry; active reference gate)"
```

---

## Task 18: Run `install.sh` and confirm symlinks land in `~/.claude/`

**Files:**
- None (verification step).

- [ ] **Step 1: Install**

```bash
./scripts/install.sh
```

Expected: 7 `linked` lines (6 agents + 1 workflow).

- [ ] **Step 2: Spot-check the symlinks**

```bash
ls -la ~/.claude/agents/builder-*.md
ls -la ~/.claude/workflows/builder.js
```

Expected: each line shows `->` pointing into `/Users/dilshandesilva/Projects/builder-orchestrator/`.

- [ ] **Step 3: Confirm uninstall is clean** (then re-install)

```bash
./scripts/uninstall.sh
ls ~/.claude/agents/builder-*.md 2>&1 | head
./scripts/install.sh
```

Expected: after uninstall, the `ls` reports `No such file or directory`. After re-install, files exist again.

- [ ] **Step 4: Commit a brief install-verification note in README**

Append to `README.md`:

```markdown

## Quick install verification

Run after each `install.sh` to be sure:

```bash
./scripts/uninstall.sh
./scripts/install.sh
ls -la ~/.claude/agents/builder-*.md ~/.claude/workflows/builder.js
```
```

```bash
git add README.md
git -c commit.gpgsign=false commit -m "README: install verification one-liner"
```

---

## Task 19: Write the smoke-test runbook

**Files:**
- Create: `tests/smoke.md`

These are manual tests because the orchestrator needs a real Claude Code session to drive. The runbook documents the seven scenarios from the spec.

- [ ] **Step 1: Create `tests/smoke.md`**

```markdown
# Builder Orchestrator — Smoke Tests

These are MANUAL tests. Open a fresh Claude Code session in the indicated directory and follow the prompts. Each section maps to one acceptance scenario in the design spec.

Before each: run `./scripts/install.sh` and `./scripts/validate.sh` (expect `7 ok / 0 fail`).

---

## 1. Greenfield smoke

1. `mkdir /tmp/builder-smoke-greenfield && cd /tmp/builder-smoke-greenfield`
2. `claude`
3. Invoke the orchestrator. Ask it to build a simple Pomodoro timer with a stats panel.
4. Provide one reference (paste any image; even a sketch).
5. Let it run through brainstorm → plan → reference check → workflow.
6. Expect: workflow returns `status: 'merged'`. Verifier evidence includes a real screenshot.

PASS if: every phase fires, evidence includes screenshots, app runs (`npm run dev`).
FAIL if: workflow returns `paused` or any phase is silently skipped.

## 2. Feature smoke

1. `cd ~/Projects/finance-app` (or any existing repo of yours)
2. Open a fresh Claude Code session.
3. Ask the orchestrator to add a trivial new screen.
4. Provide no backend changes.
5. Expect: planner sets `backendTasks: []`, BE worktree never spawned, FE-only run.

PASS if: workflow log shows `build: fe=done be=skipped`.
FAIL if: BE worktree spawns or planner invents backend tasks.

## 3. Induced-fail smoke

1. Run a regular feature smoke, but at the moment the FE worktree is being created, hand-edit a file in the FE worktree to inject a known correctness bug (off-by-one, wrong import name, type mismatch).
2. Expect: correctness reviewer finds the bug; workflow enters retry; second attempt fixes it; ends `status: 'merged'`.

PASS if: log shows `routing for one retry` then a successful second attempt.

## 4. Adversarial-verify smoke (--thorough)

1. Run with `--thorough`.
2. After the dev phase, hand-edit the reviewer's output (via a custom stub agent or by intercepting) to include a plausible-but-fake high-severity finding.
3. Expect: 3 skeptics fire on it, ≥2 refute, finding is dropped from `survivingFindings`.

PASS if: log shows `dropped finding (X/3 refuted): <file>:<line>`.

## 5. Missing-references smoke

1. Greenfield run, but when the orchestrator's Phase 7 prompt fires asking for a reference, choose **"Skip the visual check for this feature"**.
2. Expect: manifest gets `reference_status: "skipped_acknowledged"`. Verifier returns a `visual_check_skipped` entry (informational, not blocking).

PASS if: the run completes `status: 'merged'` and the report includes the skipped-acknowledged entry visibly.
FAIL if: verifier silently skips the visual lens (no entry at all).

## 5b. Tampered-manifest smoke

1. After a successful run, hand-edit a `references/<feature>/index.json` to remove all entries while keeping `reference_status: "provided"`.
2. Re-run a feature on the same feature.
3. Expect: verifier emits a `MISSING_REFERENCE` failure (severity high); workflow ends `paused`.

PASS if: the failure appears in the surfaced report with `kind: "MISSING_REFERENCE"`.

## 6. Acceptance-criteria-missing smoke

1. Greenfield run, but answer the brainstorm in a way that produces a spec without explicit acceptance criteria.
2. Expect: orchestrator's Phase 6 prompts you to add some or proceed without.
3. If you say "proceed without": functional lens is skipped, but visual + reviewer lenses still run. Workflow ends with informational note.

PASS if: orchestrator explicitly asks; you can choose; the choice is honored.

## 7. Merge-conflict smoke

1. Feature run in an existing repo. Plant overlapping changes in both FE and BE that touch the same shared-type file, in a way the contract can't resolve (e.g. both rename the same field to different names).
2. Expect: merge step aborts, returns `paused`, conflicts list is surfaced.

PASS if: no destructive merge; report includes the conflict files and reasons.
```

- [ ] **Step 2: Commit**

```bash
git add tests/smoke.md
git -c commit.gpgsign=false commit -m "Tests: smoke-test runbook for the seven spec scenarios"
```

---

## Task 20: Self-review pass on the workflow

**Files:**
- Modify: `workflows/builder.js` (only if issues found)

Re-read `workflows/builder.js` end-to-end. This task exists specifically because the workflow grew across 7 tasks and needs one consistency pass.

- [ ] **Step 1: Read the whole file in one go**

```bash
wc -l workflows/builder.js
cat workflows/builder.js | head -200
cat workflows/builder.js | sed -n '200,400p'
cat workflows/builder.js | sed -n '400,600p'
```

- [ ] **Step 2: Self-review checklist (mental, then fix any issues inline)**

- [ ] All helper functions referenced are defined.
- [ ] `branchSlug` is called identically every time (no `slug()` typos).
- [ ] `REVIEW_SCHEMA` and `VERIFY_SCHEMA` referenced names match their declarations.
- [ ] Every `phase('...')` title appears in the `meta.phases` array (or is a documented dynamic phase).
- [ ] All `agent()` calls that need structured output pass `schema`.
- [ ] All parallel calls filter with `.filter(Boolean)` before accessing fields.
- [ ] `mode` is honored — greenfield-specific behavior (initial commit) is the orchestrator's job, not the workflow's, so we expect to find no `mode === 'greenfield'` branching in the workflow. If found, that's a bug.
- [ ] No unused destructured args.
- [ ] Final `return` covers both `merged` and `paused` paths.

- [ ] **Step 3: Fix anything you found**

Edit inline. Re-run `./scripts/validate.sh` after.

- [ ] **Step 4: Commit any fixes**

```bash
git add workflows/builder.js
git -c commit.gpgsign=false commit -m "Workflow: self-review pass — <list what you fixed, or 'no changes needed'>"
```

If nothing changed, skip the commit.

---

## Task 21: Finalize README

**Files:**
- Modify: `README.md`

Replace the stub README with full setup, usage, file map, and tuning docs. Pattern matches the existing `developer-agent` README's structure for consistency.

- [ ] **Step 1: Overwrite `README.md` in full**

```markdown
# builder-orchestrator

A Claude Code orchestrator agent that helps you build websites and apps by dispatching specialized subagents through a deterministic Workflow.

You chat with one agent (`builder-orchestrator`). It drives brainstorming, planning, and design-reference capture with you, then fires a Workflow that fans out planner → parallel FE/BE devs in git worktrees → multi-lens reviewer + verifier → optional one retry → merge.

Runs on your Claude Pro/Max subscription. All artifacts live in this repo; an `install.sh` symlinks them into `~/.claude/` so edits are live.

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

## Setup

```bash
cd ~/Projects/builder-orchestrator

./scripts/install.sh
./scripts/validate.sh   # expect: 7 ok / 0 fail
```

Then in any project (greenfield or existing), open Claude Code and invoke:

```
@builder-orchestrator
```

or just say "I want to build/add X" — Claude will route to the orchestrator if you've installed it.

## Quick install verification

```bash
./scripts/uninstall.sh
./scripts/install.sh
ls -la ~/.claude/agents/builder-*.md ~/.claude/workflows/builder.js
```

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

## Files

```
builder-orchestrator/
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
│   ├── install.sh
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

Symlinks mean edits are live — no re-install needed unless you add/remove files.

## Known limitations

- One feature build at a time per repo. Two in parallel could share a repo and clobber each other.
- LLM-judged visual diffing, not pixel-perfect. Deliberate — pixel-perfect false-positives on every dev iteration.
- No cross-project memory of patterns. Each run is independent. Possible v2.
- No deployment / CI integration. The orchestrator stops at merged worktrees on local main.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git -c commit.gpgsign=false commit -m "README: full setup, usage, file map, tuning"
```

---

## Task 22: End-to-end smoke (greenfield)

**Files:**
- None (verification step using real Claude Code session).

This is the moment of truth. We run the orchestrator on a real greenfield project and watch the whole pipeline.

- [ ] **Step 1: Set up an empty target directory**

```bash
mkdir -p /tmp/builder-smoke-$(date +%s)
cd /tmp/builder-smoke-*
```

- [ ] **Step 2: Open a fresh Claude Code session**

```bash
claude
```

- [ ] **Step 3: Invoke the orchestrator**

```
@builder-orchestrator build me a single-page Pomodoro timer that tracks completed sessions in localStorage and shows a small stats panel
```

- [ ] **Step 4: Drive the brainstorming dialog**

Answer the orchestrator's questions naturally. Paste a simple reference image when it asks (any clean timer mockup; even a one-line sketch description counts as a `prose` reference).

- [ ] **Step 5: Confirm Phase 7 reference-gate fires**

The orchestrator MUST ask explicitly per visual feature about references. If it doesn't, that's a bug — surface it as a Task 23.

- [ ] **Step 6: Let the workflow run end-to-end**

Watch the `/workflows` progress UI (or transcript). Phases should fire in order: Plan-split → Build (parallel) → Quality (parallel lenses) → Aggregate → (Decide/Retry if needed) → Finishing.

- [ ] **Step 7: Confirm output is merged with evidence**

The orchestrator should report `status: 'merged'`. Check:

```bash
ls /tmp/builder-smoke-*/    # files exist
git -C /tmp/builder-smoke-* log --oneline   # commits exist
ls /tmp/builder-smoke-*/.claude/builder/references/   # manifest exists
```

The verifier should have produced a screenshot. Open it.

- [ ] **Step 8: If anything is off, file follow-up tasks**

Common failure modes to look for:
- Reference gate skipped → fix `agents/builder-orchestrator.md` Phase 7 wording.
- BE worktree spawned for purely-FE work → fix planner prompt in `workflows/builder.js`.
- Verifier reported `passed: true` without screenshots → fix `agents/builder-verifier.md` rule.
- Workflow throws on a missing arg → trace through orchestrator's `Workflow({...})` call.

For each: open a follow-up task, fix, re-smoke.

- [ ] **Step 9: When the smoke is green, commit nothing — this task is a verification gate, not a code change**

---

## Self-Review (after writing this plan)

**Spec coverage:**
- [x] Goals 1–5 → tasks 5–11 (workflow), 13–16 (agents), 22 (smoke).
- [x] Orchestrator with reference-check gate → task 17.
- [x] Six agent files → tasks 12–17.
- [x] Workflow script → tasks 5–11.
- [x] Install / uninstall → tasks 2–3.
- [x] Validate script → task 4.
- [x] Active reference-check gate → tasks 17 Phase 7 + 16 verifier rules.
- [x] `--thorough` flag → tasks 8 (spec-conformance lens), 9 (adversarial verify).
- [x] Merge mechanics (BE first) → task 11.
- [x] One-retry then pause → task 10.
- [x] Smoke tests for all 7 scenarios → task 19.

**Placeholder scan:**
- No "TBD" / "TODO" / "implement later" anywhere.
- Every code step has actual code.
- Every commit step has an actual message.

**Type consistency:**
- `branchSlug` consistent across tasks 7, 10, 11.
- `REVIEW_SCHEMA` / `VERIFY_SCHEMA` / `PLAN_SPLIT_SCHEMA` consistent.
- `agentType` strings match the agent filenames (`builder-planner`, etc.) and the `name:` frontmatter fields.
- `reference_status` values are the same three strings across spec + orchestrator + verifier (`provided` / `skipped_acknowledged` / `wildcard`).
