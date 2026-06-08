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
