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
  // Lowercase BEFORE the regex so uppercase chars become valid lowercase
  // rather than getting stripped/replaced by the [^a-z0-9-]+ pattern.
  const id = split.frontendTasks[0]?.id || split.backendTasks[0]?.id || 'feature'
  return String(id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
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
  // Group by owner, attach each finding to the FIRST task whose files_touched match.
  // Single-attribution prevents the same finding from being listed across multiple tasks
  // (which would duplicate work and confuse the retry dev about which task is the home).
  const feFindings = [...findings, ...blockingFailures].filter(x => x.owner === 'fe')
  const beFindings = [...findings, ...blockingFailures].filter(x => x.owner === 'be')

  const assignFindings = (tasks, findings) => {
    const assigned = new Set()
    const annotated = tasks.map(t => {
      const matched = findings.filter(f =>
        !assigned.has(f) &&
        (t.files_touched || []).some(p => f.file && f.file.includes(p))
      )
      matched.forEach(f => assigned.add(f))
      return { ...t, findings_to_address: matched }
    })
    const unmatched = findings.filter(f => !assigned.has(f))
    return { annotated, unmatched }
  }

  const fe = assignFindings(splitOriginal.frontendTasks, feFindings)
  const be = assignFindings(splitOriginal.backendTasks, beFindings)

  if (fe.unmatched.length) {
    fe.annotated.push({ id: 'fe-retry-misc', description: 'Address miscellaneous findings', files_touched: [], acceptance_criteria: ['All listed findings resolved'], visual: false, reference_ids: [], findings_to_address: fe.unmatched })
  }
  if (be.unmatched.length) {
    be.annotated.push({ id: 'be-retry-misc', description: 'Address miscellaneous findings', files_touched: [], acceptance_criteria: ['All listed findings resolved'], findings_to_address: be.unmatched })
  }
  return { ...splitOriginal, frontendTasks: fe.annotated, backendTasks: be.annotated }
}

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

// First attempt
await runBuild(split, 1)
const firstQuality = await runQualityAndAggregate(split, 1)

let finalQuality = firstQuality
let retried = false

const cleanEnough = firstQuality.findings.length === 0 && firstQuality.blockingFailures.length === 0
if (!cleanEnough) {
  phase('Decide')
  log(`first attempt: ${firstQuality.findings.length} findings, ${firstQuality.blockingFailures.length} blocking failures — routing for one retry`)
  const retrySplit = routeFindingsBack(split, firstQuality.findings, firstQuality.blockingFailures)
  // Note: runBuild uses isolation: 'worktree', which creates a fresh worktree.
  // The dev agent prompts instruct the retry pass to commit on the EXISTING branch
  // (builder/<slug>-fe / -be) — if the worktree starts on base, the agent must
  // 'git checkout' the existing branch first. The branches were created on the
  // first attempt and are visible across worktrees in the same repo.
  await runBuild(retrySplit, 2)
  // Intentional: pass the ORIGINAL `split` (not `retrySplit`) to quality on retry.
  // Quality lenses review the diff on the current branch HEADs — which now contain
  // the retry commits — but we want the spec-conformance lens and verifier to
  // check against the originally-planned tasks/acceptance-criteria, not the
  // retry's "address these findings" annotations.
  finalQuality = await runQualityAndAggregate(split, 2)
  retried = true
}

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
