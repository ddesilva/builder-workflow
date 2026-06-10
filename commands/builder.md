---
description: 'Builds or extends a website/app: planner → parallel FE/BE → multi-lens review + verify → optional one retry → merge'
---

Run the **builder** workflow.

Phases:
- **Plan-split** — planner splits the plan into FE/BE tasks + API contract
- **Build** — frontend-dev and backend-dev run in parallel worktrees
- **Quality** — reviewer (correctness + security) and verifier (visual + functional) lenses
- **Aggregate** — dedupe findings; with `--thorough`, adversarial-verify high-severity ones
- **Decide** — merge if clean; otherwise route findings for one retry
- **Retry** — one re-build + re-quality pass on findings
- **Finishing** — merge worktrees (BE first, FE second); return summary

Invoke with:
```
Workflow({ scriptPath: "${CLAUDE_PLUGIN_ROOT}/workflows/builder.js" })
```

The `${CLAUDE_PLUGIN_ROOT}` placeholder is expanded at runtime to this plugin's install directory.

If the workflow needs args (planPath, specPath, mode, repoRoot, referencesPath, thorough, unattended), gather them from the conversation or delegate to the `builder-orchestrator` agent — the orchestrator drives the spec/plan/reference-capture phases before dispatching the workflow.
