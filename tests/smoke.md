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
