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
          kind:       { type: 'string' },  // e.g. 'MISSING_REFERENCE', 'visual_check_skipped', 'functional'
          severity:   { enum: ['high', 'medium', 'low'] },  // MISSING_REFERENCE and functional failures are typically high
        },
      },
    },
  },
}

function branchSlug(split) {
  // Derive a stable slug from the first frontend or backend task id.
  const id = split.frontendTasks[0]?.id || split.backendTasks[0]?.id || 'feature'
  return String(id).replace(/[^a-z0-9-]+/gi, '-').toLowerCase()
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
// IMPORTANT: at this point in the workflow the FE and BE branches are NOT YET MERGED into
// the base branch — final merge happens in the Finishing phase only after quality gates pass.
// The verifier must integrate the two branches into a throwaway preview branch
// (BE first, then FE) in its own worktree before running the app. The verifier agent
// definition documents how to do this; it is not the workflow's job to pre-merge.
const buildBranches = `builder/${branchSlug(split)}-fe, builder/${branchSlug(split)}-be`

qualityTasks.push(() => agent(
  `You are the builder-verifier in VISUAL lens mode. The base repo is at ${repoRoot}. The build branches are: ${buildBranches} (NOT yet merged into the base). ` +
  `Per your agent definition, integrate both branches into a throwaway preview (BE first, FE second) in a fresh worktree, then launch the app from there. ` +
  `References manifest at ${referencesPath}. Frontend tasks (with reference_ids): ${JSON.stringify(split.frontendTasks)}. ` +
  `Use the run skill to launch the dev server; drive Playwright to each affected route; screenshot at viewport sizes implied by the references; LLM-judge match vs reference. ` +
  `For each route: if reference_status for the feature is 'provided' but no reference is found, emit a failure with kind='MISSING_REFERENCE' and severity='high'. ` +
  `If status is 'skipped_acknowledged' or 'skipped_acknowledged_auto', emit a failures-entry with kind='visual_check_skipped' (this is informational, not a failure). ` +
  `Return JSON matching the verify schema.`,
  { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: 'Quality', label: 'verify:visual' }
))

qualityTasks.push(() => agent(
  `You are the builder-verifier in FUNCTIONAL lens mode. The base repo is at ${repoRoot}. The build branches are: ${buildBranches} (NOT yet merged). ` +
  `Integrate both branches into a throwaway preview (BE first, FE second) in a fresh worktree, then launch the app from there. ` +
  `Acceptance criteria per task: ${JSON.stringify([...split.frontendTasks, ...split.backendTasks].map(t => ({id: t.id, acceptance_criteria: t.acceptance_criteria})))}. ` +
  `Use the run skill to launch the dev server; drive Playwright (or curl for API endpoints) through each acceptance criterion as a user flow. ` +
  `Each failure must include severity (typically 'high' for hard fails, 'medium' for partial), kind='functional', and owner ('fe'|'be'). ` +
  `Return JSON matching the verify schema. Pass requires every criterion green.`,
  { agentType: 'builder-verifier', schema: VERIFY_SCHEMA, phase: 'Quality', label: 'verify:functional' }
))

const qualityRaw = await parallel(qualityTasks)
const qualityResults = qualityRaw.filter(Boolean)

log(`quality: ${qualityResults.length} lens results returned (${qualityRaw.length - qualityResults.length} dropped)`)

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
