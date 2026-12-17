import { afterEach, beforeEach, expect, it } from 'vitest'
import { readFileSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { teamFixture, software } from './team-fixture.mts'
import { digest, type Binding } from '../src/intake/registry.ts'
import { revise, validate, type Event, type State } from '../src/team/contracts.ts'
import { replay } from '../src/team/journal.ts'
import { activate, discover } from '../src/team/worker.ts'

let f: ReturnType<typeof teamFixture>
beforeEach(() => {
  f = teamFixture()
})
afterEach(() => f.close())
const start = () => f.call('submit', software).ticketId as string
const details = (ticketId: string) => f.call('export', { ticketId })
const pendingClients = (s: any) =>
  s.team.nodes.filter((n: any) => n.status === 'running' && n.task.repo).length === 2
const live = (s: any) => s.runs.some((r: any) => !r.stopped)

it('A13 direct and non-development workflows need no repo, extra roles or delivery rights', async () => {
  const submit = (objective: string) =>
    f.call('submit', { workflow: 'auto', personal: true, objective }).ticketId
  const id = submit('简单问答')
  const a = await f.until(id)
  expect(a.team.plan.mode).toBe('direct')
  expect(a.team.plan.roles).toEqual([])
  expect(a.runs).toHaveLength(1)
  expect(a.team.nodes[0].attempt.manifest.active).toEqual([])
  f.call('send', { ticketId: id, objective: '追问' })
  const next = await f.until(id)
  expect(next.runs).toHaveLength(2)
  expect(next.pendingInputs).toBe(0)
  const b = await f.until(submit('汇总资料。甲完成。乙待定。'))
  expect(b.team.nodes.map((n: any) => n.task.taskId)).toEqual(['extract', 'summary'])
  expect(b.assignment.report.summary).toContain('甲完成、乙待定')
  for (const ws of f.db().records<any>('workspace').list()) expect(ws.worktree).toBeUndefined()
  expect(b.ended).toBeUndefined()
})

it('A13 dependency barriers, parallel intervals, input digests and private projections', async () => {
  const id = start()
  await f.until(id)
  const s = details(id)
  expect(s.projectionMatches).toBe(true)
  const times = (task: string) => {
    const r = s.runs.find((r: any) => r.taskId === task)
    const ev = s.runEvents.filter((e: any) => e.runId === r.runId)
    return [Date.parse(ev[0].occurredAt), Date.parse(ev.at(-1).occurredAt)] as const
  }
  const [a, b] = times('client-api'),
    [c, d] = times('client-web')
  expect(Math.min(b, d)).toBeGreaterThan(Math.max(a, c))
  expect(times('assessment')[1]).toBeLessThanOrEqual(Math.min(a, c))
  expect(times('integration')[0]).toBeGreaterThanOrEqual(Math.max(b, d))
  const state: State = s.team
  for (const node of state.nodes) {
    const manifest = node.attempt!.manifest
    expect(manifest.active.map((x) => x.id)).toEqual([node.task.skill])
    expect(manifest.discoverable).toEqual(discover())
    for (const h of manifest.handoffs) {
      const source = state.nodes.find((n) => n.task.taskId === h.completed)!
      expect(h.digest).toBe(source.artifact!.digest)
      expect(h.revision).toBe(source.task.revision)
      expect(h.fromAttempt).toBe(source.attempt!.manifest.attemptId)
    }
    expect(
      node.checks!.every((c) => c.verdict === 'pending' && c.subjectDigest === node.artifact!.digest),
    ).toBe(true)
    const root = join(f.state, 'tickets', id)
    const path = join(root, 'manifests', manifest.attemptId + '.json')
    expect(statSync(path).mode & 0o777).toBe(0o400)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject(manifest)
    expect(existsSync(join(root, 'artifacts', node.artifact!.artifactId + '.json'))).toBe(true)
  }
  expect(state.locks).toEqual({})
  expect(readFileSync(join(f.root, 'A', 'same.txt'), 'utf8')).toBe('A')
  expect(readFileSync(join(f.root, 'B', 'same.txt'), 'utf8')).toBe('B')
  expect(s.assignment.report.state).toBe('waiting')
}, 12000)

it('A13 same repository writers serialize across tickets, while stop and pause stay available', async () => {
  const submit = () => f.call('submit', { ...software, repos: 'api' }).ticketId
  const a = submit(),
    b = submit()
  expect(f.status(a).runs).toHaveLength(1)
  expect(f.status(b).runs).toEqual([])
  f.call('pause')
  await f.until(a)
  expect(f.status(b).runs).toEqual([])
  f.call('resume')
  await f.until(b)
  expect(f.status(b).runs[0].started).toBeGreaterThanOrEqual(
    f.status(a).runs[0].started + f.status(a).runs[0].elapsedMs,
  )
  expect(
    f
      .db()
      .records<any>('resource_lock')
      .list()
      .every((r) => r.owner === null),
  ).toBe(true)
})

it('A14 rejects invalid patches atomically while preserving live authority, locks, event log and budget', async () => {
  const id = start()
  const s = await f.until(id, pendingClients)
  const snapshot = () =>
    digest([
      details(id).team,
      details(id).teamEvents,
      f.db().records('resource_lock').list(),
      f.status(id).runs,
      f.db().records('command_receipt').list(),
    ])
  const before = snapshot()
  const invalid: [number, object, string][] = [
    [1, { taskId: 'requirements', dependsOn: ['integration'], inputRefs: ['integration'] }, 'PLAN_CYCLE'],
    [
      1,
      { taskId: 'rules', dependsOn: ['requirements', 'gone'], inputRefs: ['requirements', 'gone'] },
      'INVALID_REFERENCE',
    ],
    [1, { taskId: 'rules', requiredChecks: ['structure'] }, 'CHECK_DOWNGRADE'],
    [1, { taskId: 'client-web', repo: 'api' }, 'SCOPE_DENIED'],
    [1, { taskId: 'client-web', writeSet: ['../private'] }, 'SCOPE_DENIED'],
    [1, { taskId: 'rules', skill: 'unapproved' }, 'INVALID_SKILL'],
    [1, { taskId: 'rules', budget: 2 }, 'BUDGET_EXCEEDED'],
    [1, { taskId: 'rules', revision: 99 }, 'INVALID_TASK'],
    [2, { taskId: 'rules', objective: 'late' }, 'STALE_PLAN'],
  ]
  for (const [v, patch, code] of invalid) {
    expect(() => f.replan(id, v, [patch])).toThrow(code)
    expect(snapshot()).toBe(before)
  }
  expect(() =>
    revise({ ...s.team, remaining: 1 }, s.binding, 1, 'change', [{ taskId: 'rules', objective: 'x' }]),
  ).toThrow('BUDGET_EXCEEDED')
  const plan = structuredClone(s.team.plan)
  plan.roles[0].tools.push('shell')
  expect(() => validate(plan, s.binding as Binding)).toThrow('SCOPE_DENIED')
  const [skill] = discover()
  expect(() => activate({ ...skill!, sha256: 'changed' })).toThrow('SKILL_CHANGED')
  await f.until(id)
}, 12000)

it('A15 only reopens referenced work, reuses unchanged evidence and reconstructs a lost projection without launching', async () => {
  const id = start()
  const s = await f.until(id)
  const records = f.db().records('team_event')
  expect(() => records.put(id + '/1', {})).toThrow('Immutable record')
  const change = {
    ticketId: id,
    expectedVersion: 1,
    changes: [{ taskId: 'client-web', objective: '修复 Web 缓存' }],
    reason: '缓存错误',
  }
  f.call('replan', change, 'revise')
  f.call('replan', change, 'revise')
  const run = f.status(id).runs.at(-1).runId
  f.reopen()
  const v2 = await f.until(id)
  expect(v2.runs[6].runId).toBe(run)
  expect(v2.runs.slice(6).map((r: any) => r.taskId)).toEqual(['client-web', 'integration'])
  expect(v2.team.nodes[3].artifact).toEqual(s.team.nodes[3].artifact)
  f.replan(id, 2, [{ taskId: 'rules', objective: '更新共享规则' }])
  const v3 = await f.until(id)
  expect(v3.runs.slice(8).map((r: any) => r.taskId)).toEqual([
    'rules',
    'assessment',
    'client-api',
    'client-web',
    'integration',
  ])
  expect(v3.team.remaining).toBe(19)
  expect(v3.team.nodes.map((n: any) => n.task.revision)).toEqual([1, 2, 2, 2, 3, 3])
  const rows: Event[] = details(id).teamEvents
  expect(digest(replay(rows))).toBe(digest(v3.team))
  expect(() => replay(rows.slice(1))).toThrow('INVALID_TEAM_EVENT')
  expect(() => replay([{ ...rows[0]!, payloadRef: 'broken' }])).toThrow('INVALID_TEAM_EVENT')
  const history = f.db().records('execution_run').list()
  f.db().records('team_state').put(id, { corrupt: true })
  writeFileSync(join(f.state, 'tickets', id, 'unrelated'), 'keep')
  f.reopen()
  expect(f.status(id).team).toEqual(v3.team)
  expect(f.db().records('execution_run').list()).toEqual(history)
  expect(details(id).projectionMatches).toBe(true)
}, 18000)

it('A15 invalidates a running Web attempt and explicitly carries forward the API run', async () => {
  const id = start()
  const s = await f.until(id, pendingClients)
  f.replan(id, 1, [{ taskId: 'client-web', objective: '修正缓存' }])
  const v = await f.until(id)
  const api = s.runs.find((r: any) => r.taskId === 'client-api')
  const web = s.runs.find((r: any) => r.taskId === 'client-web')
  expect(v.team.nodes[3].artifact.producerRun).toBe(api.runId)
  expect(v.team.nodes[4].artifact.producerRun).not.toBe(web.runId)
  expect(v.runs.find((r: any) => r.runId === web.runId).state).toBe('cancelled')
  const revision = details(id).teamEvents.find((e: any) => e.type === 'replanned').payload
  expect(revision.reused).toContainEqual({ taskId: 'client-api', ref: api.runId })
  expect(v.team.locks).toEqual({})
  expect(v.runs).toHaveLength(7)
}, 12000)

it('the team switch pauses at a safe point without falling back to a single worker', async () => {
  const ticketId = start()
  f.config.team_enabled = false
  f.save()
  await f.until(ticketId, (s) => !live(s))
  expect(f.status(ticketId).runs).toHaveLength(1)
  expect(() => start()).toThrow('TEAM_DISABLED')
  f.reopen()
  expect(f.status(ticketId).team.phase).toBe('working')
  f.config.team_enabled = true
  f.save()
  await f.until(ticketId, pendingClients)
  f.call('cancel', { ticketId })
  const end = await f.until(ticketId, (s) => s.cleanup === 'released')
  expect(end.team.phase).toBe('cancelled')
  expect(end.team.locks).toEqual({})
  expect(end.runs).toHaveLength(5)
  expect(() => f.replan(ticketId, 1, [{ taskId: 'rules', objective: 'revive' }])).toThrow('NO_PLAN')
}, 12000)

it('rejects ungranted repositories, duplicate IDs and files outside the frozen allowlists', () => {
  for (const [patch, code] of [
    [{ repos: 'api,unknown' }, 'SCOPE_DENIED'],
    [{ repos: 'api,api' }, 'INVALID_REPOSITORIES'],
    [{ file: 'private' }, 'SCOPE_DENIED'],
  ] as const)
    expect(() => f.call('submit', { ...software, ...patch })).toThrow(code)
  expect(f.db().tickets.list()).toHaveLength(0)
})

it('A15 refuses reuse when a candidate was modified outside the run', async () => {
  const id = start()
  await f.until(id)
  const api = details(id).teamWorkspaces.find((w: any) => w.taskId === 'client-api')
  writeFileSync(join(api.workspace.worktree, 'same.txt'), 'manual edits')
  expect(() => f.replan(id, 1, [{ taskId: 'client-web', objective: 'new' }])).toThrow(
    'RECONCILIATION_REQUIRED',
  )
  expect(f.status(id).team.planVersion).toBe(1)
  expect(f.status(id).runs).toHaveLength(6)
}, 12000)
