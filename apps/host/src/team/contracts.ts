import { digest, object, requireThat, type Binding, type EngineName } from '../intake/registry.ts'

export type Role = {
  roleId: string
  responsibility: string
  capabilities: string[]
  engines: EngineName[]
  tools: string[]
  sources: string[]
}
export type Task = {
  taskId: string
  revision: number
  objective: string
  dependsOn: string[]
  inputRefs: string[]
  outputSpec: string
  writeSet: string[]
  requiredChecks: string[]
  budget: number
  repo?: string
  roleId?: string
  skill?: string
}
export type Skill = { id: string; version: string; sha256: string }
export type Plan = {
  schemaVersion: 1
  mode: 'direct' | 'plan'
  roles: Role[]
  tasks: Task[]
  skills: Skill[]
  budget: number
  rationale: string
}
export type Handoff = {
  fromAttempt: string
  toTask: string
  completed: string
  revision: number
  artifactId: string
  digest: string
  unresolved: string[]
  effects: string[]
  next: string
}
export type Manifest = {
  knowledge?: import('../knowledge/index.ts').KnowledgeTrace
  taskId: string
  revision: number
  planVersion: number
  attemptId: string
  objective: string
  required: string[]
  optional: string[]
  active: Skill[]
  discoverable: Skill[]
  budget: number
  outputSpec: string
  requiredChecks: string[]
  repo?: string
  baseCommit?: string
  sourceDigest: string
  writeSet: string[]
  handoffs: Handoff[]
}
export type Artifact = {
  artifactId: string
  owner: string
  digest: string
  mediaType: 'application/json'
  size: number
  producerRun: string
  inputRefs: string[]
  summary: string
  repo?: string
  baseCommit?: string
  fileDigest?: string
}
export type Verification = {
  checkId: string
  verifierRun: string | null
  subjectDigest: string
  criteriaVersion: string
  verdict: 'pending' | 'pass' | 'fail'
  evidenceRefs: string[]
  failure?: string
  recheck: string[]
}
export type Attempt = { runId: string; manifest: Manifest; resources: string[] }
export type Node = {
  task: Task
  status: 'pending' | 'running' | 'review' | 'failed' | 'cancelled'
  attempt?: Attempt
  artifact?: Artifact
  checks?: Verification[]
  error?: string
}
export type State = {
  ticketId: string
  assignmentId: string
  triggerId: string
  planVersion: number
  lastSeq: number
  plan: Plan
  nodes: Node[]
  remaining: number
  phase: 'working' | 'blocked' | 'review' | 'cancelled'
  locks: Record<string, string[]>
  reason?: string
}
export type Decision = {
  plan: Plan
  reason: string
  affected: string[]
  reused: { taskId: string; ref: string }[]
}
export type Payload =
  | { type: 'planned'; plan: Plan; assignmentId: string; triggerId: string }
  | ({ type: 'replanned'; triggerId?: string } & Decision)
  | { type: 'started'; taskId: string; attempt: Attempt }
  | { type: 'produced'; taskId: string; runId: string; artifact: Artifact; checks: Verification[] }
  | { type: 'failed'; taskId: string; error: string; runId?: string }
  | { type: 'released'; attemptId: string }
  | { type: 'cancelled' }
export type Event = {
  schemaVersion: 1
  ticketId: string
  seq: number
  actor: string
  causationId: string
  time: string
  type: Payload['type']
  payloadRef: string
  payload: Payload
}

const id = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z][\w-]{0,79}$/.test(x)
const text = (x: unknown) => typeof x === 'string' && !!x.trim() && x.length <= 16384
const list = (xs: unknown): xs is string[] =>
  Array.isArray(xs) && xs.every(text) && new Set(xs).size === xs.length
const contains = (xs: string[], needs: string[]) => needs.every((x) => xs.includes(x))
const fields = [
  'taskId',
  'objective',
  'dependsOn',
  'inputRefs',
  'outputSpec',
  'writeSet',
  'requiredChecks',
  'budget',
  'repo',
  'roleId',
  'skill',
]

export function validate(plan: Plan, b: Binding) {
  requireThat(
    plan.schemaVersion === 1 &&
      ['plan', 'direct'].includes(plan.mode) &&
      text(plan.rationale) &&
      Array.isArray(plan.tasks) &&
      plan.tasks.length > 0 &&
      plan.tasks.length <= 24 &&
      (plan.mode !== 'direct' || plan.tasks.length === 1) &&
      Number.isSafeInteger(plan.budget) &&
      plan.budget >= plan.tasks.length &&
      plan.budget <= 32,
    'INVALID_PLAN',
  )
  const repos = b.team!.repositories.map((r) => r.repo.id)
  const ids = new Set(plan.tasks.map((t) => t.taskId))
  requireThat(
    ids.size === plan.tasks.length && new Set(plan.roles.map((r) => r.roleId)).size === plan.roles.length,
    'DUPLICATE_ID',
  )
  for (const role of plan.roles) {
    object(role, ['roleId', 'responsibility', 'capabilities', 'engines', 'tools', 'sources'], 'INVALID_ROLE')
    requireThat(
      id(role.roleId) &&
        text(role.responsibility) &&
        list(role.capabilities) &&
        list(role.engines) &&
        list(role.tools) &&
        list(role.sources),
      'INVALID_ROLE',
    )
    requireThat(
      role.engines.length === 1 &&
        role.engines[0] === b.engine &&
        role.tools.length === 0 &&
        contains(b.permissions, role.capabilities) &&
        contains(repos, role.sources),
      'SCOPE_DENIED',
    )
  }
  const tasks = new Map(plan.tasks.map((t) => [t.taskId, t]))
  for (const t of plan.tasks) {
    object(t, [...fields, 'revision'], 'INVALID_TASK')
    requireThat(
      id(t.taskId) &&
        text(t.objective) &&
        text(t.outputSpec) &&
        Number.isSafeInteger(t.revision) &&
        t.revision > 0 &&
        list(t.dependsOn) &&
        list(t.inputRefs) &&
        list(t.writeSet) &&
        list(t.requiredChecks),
      'INVALID_TASK',
    )
    requireThat(t.budget === 1, 'BUDGET_EXCEEDED')
    requireThat(contains(t.requiredChecks, [...b.requiredChecks, 'structure']), 'CHECK_DOWNGRADE')
    requireThat(
      t.dependsOn.every((x) => ids.has(x)) &&
        contains(t.dependsOn, t.inputRefs) &&
        contains(t.inputRefs, t.dependsOn),
      'INVALID_REFERENCE',
    )
    requireThat(t.repo === undefined || repos.includes(t.repo), 'SCOPE_DENIED')
    requireThat(
      !t.writeSet.length ||
        (b.writable && t.repo && b.target && t.writeSet.length === 1 && t.writeSet[0] === b.target),
      'SCOPE_DENIED',
    )
    if (t.roleId !== undefined) {
      const role = plan.roles.find((r) => r.roleId === t.roleId)
      requireThat(
        role &&
          (!t.repo || role.sources.includes(t.repo)) &&
          (!t.writeSet.length || role.capabilities.includes('worktree.write')),
        'INVALID_ROLE',
      )
    }
    requireThat(t.skill === undefined || plan.skills.some((s) => s.id === t.skill), 'INVALID_SKILL')
  }
  const visited = new Set<string>(),
    path = new Set<string>()
  function visit(x: string) {
    if (visited.has(x)) return
    requireThat(!path.has(x), 'PLAN_CYCLE')
    path.add(x)
    for (const d of tasks.get(x)!.dependsOn) visit(d)
    path.delete(x)
    visited.add(x)
  }
  for (const x of ids) visit(x)
}

// The host owns revision numbers. Preserve all earlier dependencies and required checks.
export function revise(
  state: State,
  b: Binding,
  expected: number,
  reason: string,
  changes: unknown[],
): Decision {
  requireThat(state.planVersion === expected, 'STALE_PLAN')
  requireThat(state.phase !== 'cancelled' && text(reason) && changes.length > 0, 'INVALID_PLAN')
  const plan = structuredClone(state.plan)
  const seen = new Set<string>(),
    affected = new Set<string>()
  for (const patch of changes) {
    object(patch, fields, 'INVALID_TASK')
    requireThat(id(patch.taskId) && !seen.has(patch.taskId), 'INVALID_TASK')
    seen.add(patch.taskId)
    const task = plan.tasks.find((t) => t.taskId === patch.taskId)
    if (!task) {
      requireThat(plan.mode === 'plan', 'INVALID_PLAN')
      plan.tasks.push({ ...patch, revision: 1 } as Task)
      affected.add(patch.taskId)
      continue
    }
    const before = digest(task)
    const updated = { ...task, ...patch } as Task
    requireThat(
      list(updated.requiredChecks) && contains(updated.requiredChecks, task.requiredChecks),
      'CHECK_DOWNGRADE',
    )
    requireThat(
      updated.repo === task.repo &&
        updated.roleId === task.roleId &&
        digest(updated.writeSet) === digest(task.writeSet),
      'SCOPE_DENIED',
    )
    requireThat(list(updated.dependsOn) && contains(updated.dependsOn, task.dependsOn), 'INVALID_REFERENCE')
    if (before !== digest(updated)) affected.add(task.taskId)
    Object.assign(task, updated)
  }
  validate(plan, b)
  requireThat(affected.size, 'NO_CHANGE')
  for (let n = -1; n !== affected.size; ) {
    n = affected.size
    for (const t of plan.tasks) if (t.inputRefs.some((x) => affected.has(x))) affected.add(t.taskId)
  }
  const reused: Decision['reused'] = []
  for (const node of state.nodes) {
    const task = plan.tasks.find((t) => t.taskId === node.task.taskId)!
    if (affected.has(task.taskId)) task.revision++
    else if (node.attempt)
      reused.push({ taskId: task.taskId, ref: node.artifact?.digest ?? node.attempt.runId })
  }
  requireThat(
    state.nodes.every((n) => n.status !== 'failed' || affected.has(n.task.taskId)),
    'FAILED_TASK_REQUIRED',
  )
  const pending = state.nodes.filter((n) => !affected.has(n.task.taskId) && n.status === 'pending').length
  requireThat(affected.size + pending <= state.remaining, 'BUDGET_EXCEEDED')
  return { plan, reason, affected: [...affected], reused }
}
