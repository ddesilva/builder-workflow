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

const {
  planPath,
  specPath,
  mode,             // 'greenfield' | 'feature'
  repoRoot,
  referencesPath,   // path to .claude/builder/references/ (may be empty dir)
  thorough = false,
  unattended = false,  // orchestrator-driven; workflow only logs it for traceability
} = args || {}

const REQUIRED = { planPath, specPath, mode, repoRoot, referencesPath }
const missing = Object.entries(REQUIRED).filter(([_, v]) => !v).map(([k]) => k)
if (missing.length) {
  throw new Error(`builder workflow: missing required args: ${missing.join(', ')}`)
}
if (mode !== 'greenfield' && mode !== 'feature') {
  throw new Error(`builder workflow: mode must be 'greenfield' or 'feature', got: ${mode}`)
}

log(`builder workflow starting: mode=${mode} thorough=${thorough} unattended=${unattended}`)
log(`repoRoot=${repoRoot}`)
log(`planPath=${planPath}`)
log(`referencesPath=${referencesPath}`)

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
