import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from '../src/commands/host.ts'
import { Gateway, limits, type Limits } from '../src/gateway/gateway.ts'
import { Stream, classify } from '../src/gateway/adapters.ts'
import { fixture } from './fixture.mts'

let f: ReturnType<typeof fixture>, db: SqliteStore, host: Host, gateway: Gateway
let modes: string[], launches: string[], budget: Limits
function open() {
  db = new SqliteStore(join(f.state, 'agent.sqlite'), 'host')
  gateway = new Gateway(
    db,
    f.state,
    (engine) => {
      const trace = join(f.root, String(launches.length))
      launches.push(engine)
      return {
        bin: process.execPath,
        args: [join(import.meta.dirname, 'fake-cli.mjs'), engine, modes.shift() ?? 'ok', trace],
        env: {},
      }
    },
    budget,
  )
  host = new Host(db, f.state, f.file, gateway)
}
beforeEach(() => {
  f = fixture()
  for (const p of [f.config, f.config.projects[0]!])
    p.permissions.allow.push('codex.run', 'claude.run', 'model.write')
  f.save()
  budget = { ...limits, timeoutMs: 3000 }
  launches = []
  modes = []
  open()
})
afterEach(() => {
  db.close()
  rmSync(f.root, { recursive: true, force: true })
})
function call(op: string, args = {}, requestId: string = randomUUID()): any {
  return host.handle({ v: 1, op, requestId, args })
}
const submit = (engine = 'codex', write = true) =>
  call('submit', {
    project: 'A',
    objective: 'fix',
    file: 'same.txt',
    engine,
    ...(write ? { write } : {}),
  }).ticketId as string
const status = (ticketId: string) => call('status', { ticketId })
async function until(ticketId: string, condition: (s: any) => boolean) {
  for (let i = 0; i < 180; i++) {
    host.recover()
    const current = status(ticketId)
    if (condition(current)) return current
    await sleep(15)
  }
  throw Error(JSON.stringify(status(ticketId).runs))
}
const done = (id: string, count = 1) =>
  until(id, (s) => s.runs.length === count && s.runs.every((r: any) => r.stopped))

it.each(['codex', 'claude'])(
  'A09/A10 %s replay archives a scoped proposal and consumes each follow-up once',
  async (engine) => {
    modes.push('write')
    const ticketId = submit(engine)
    const msg = { ticketId, objective: 'verify' }
    call('send', msg, 'dup')
    call('send', msg, 'dup')
    const s = await done(ticketId, 2)
    expect(s.runs.map((r: any) => r.state)).toEqual(['succeeded', 'succeeded'])
    expect(s.usage).toEqual({ input: 2, output: 3 })
    expect(s.artifacts).toHaveLength(2)
    expect(s.pendingInputs).toBe(0)
    expect(s.outbox).toHaveLength(3)
    expect(s.assignment.report.state).toBe('waiting')
    expect(readFileSync(join(s.workspace.worktree, 'same.txt'), 'utf8')).toBe('fixed')
    expect(readFileSync(join(f.root, 'A', 'same.txt'), 'utf8')).toBe('A')
    const exported = call('export', { ticketId })
    expect(exported.runEvents.at(-1).kind).toBe('run.finished')
    expect(JSON.stringify(exported)).not.toContain('private-session')
    expect(exported.ticket.inputs[0].readAt).toBeTruthy()
  },
)

it('A10 cancels a live group including a child and confirms exit before releasing the lock', async () => {
  modes.push('child')
  const ticketId = submit()
  await until(ticketId, (s) => s.runs[0].turnStarted)
  const pid = Number(readFileSync(join(f.root, '0.pid')))
  call('cancel', { ticketId })
  expect(status(ticketId).cleanup).toBe('pending')
  const s = await done(ticketId)
  expect(s.runs[0].state).toBe('cancelled')
  expect(s.cleanup).toBe('released')
  expect(() => process.kill(pid, 0)).toThrow()
  expect(() => call('retry', { ticketId })).toThrow('NOT_RETRYABLE')
})

it('A11 reopens SQLite before handle ingestion, claims the original receipt once and ignores a late replay', async () => {
  modes.push('write')
  const ticketId = submit()
  const r = gateway.history(ticketId)[0]!
  expect(r.state).toBe('launching')
  db.close()
  open()
  const s = await done(ticketId)
  expect(s.artifacts).toHaveLength(1)
  expect(s.runs[0].runId).toBe(r.runId)
  db.close()
  open()
  expect(status(ticketId).artifacts).toHaveLength(1)
  expect(launches).toEqual(['codex'])
})

it('A11 rejects a foreign receipt and keeps the lease if cleanup is unknown', async () => {
  const ticketId = submit()
  const r = gateway.history(ticketId)[0]!
  const path = join(f.state, 'run-' + r.runId, 'receipt')
  while (!existsSync(path)) await sleep(15)
  const receipt = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...receipt, token: 'wrong' }))
  host.recover()
  expect(status(ticketId).runs[0].error).toBe('IDENTITY_CONFLICT')
  writeFileSync(path, JSON.stringify({ ...receipt, stopped: false }))
  call('cancel', { ticketId })
  expect(status(ticketId).cleanup).toBe('unknown')
  expect(db.records<any>('resource_lock').list()[0].owner).toBe(r.assignmentId)
  writeFileSync(path, JSON.stringify(receipt))
  host.recover()
  expect(status(ticketId).cleanup).toBe('released')
  expect(status(ticketId).artifacts).toEqual([])
})

it('A11 buffers gaps, accepts identical redelivery and rejects conflicting events', () => {
  const s = new Stream('claude')
  const event = { type: 'result', subtype: 'success', structured_output: { summary: 'ok', replacement: '' } }
  s.push(event, 2)
  expect(() => s.finish()).toThrow('EVENT_GAP')
  s.push({ type: 'system', subtype: 'init' }, 1)
  s.push(event, 2)
  expect(s.events.map((e) => e.sequence)).toEqual([1, 2])
  expect(s.finish().usage).toBe('unknown')
  expect(() => s.push({}, 2)).toThrow('EVENT_CONFLICT')
  expect(() => s.push(event, 2, 'new')).toThrow('EVENT_CONFLICT')
})

it.each([
  ['codex', 'claude'],
  ['claude', 'codex'],
])('A12 %s to %s transfers the verified file and pending request to a fresh assignment', async (from, to) => {
  modes.push('write', 'lost', 'ok')
  const ticketId = submit(from)
  await done(ticketId)
  call('send', { ticketId, objective: 'continue' })
  const failed = await done(ticketId, 2)
  expect(failed.delivery.error).toBe('SESSION_LOST')
  const args = { ticketId, engine: to }
  f.config.permissions.deny.push(to + '.run')
  f.save()
  expect(() => call('takeover', args)).toThrow('SCOPE_DENIED')
  f.config.permissions.deny.pop()
  f.save()
  call('takeover', args, 'takeover')
  call('takeover', args, 'takeover')
  const s = await done(ticketId, 3)
  expect(s.engine).toBe(to)
  expect(s.assignment.id).not.toBe(failed.assignment.id)
  expect(s.pendingInputs).toBe(0)
  expect(s.artifacts).toHaveLength(2)
  const data = JSON.parse(readFileSync(join(f.root, '2'), 'utf8'))
  expect(data).toMatchObject({
    file: 'fixed',
    request: 'continue',
    completed: { artifact: failed.artifacts[0].id },
  })
  expect(Object.keys(data).sort()).toEqual([
    'completed',
    'file',
    'instruction',
    'path',
    'previousRequests',
    'request',
  ])
  expect(launches).toEqual([from, from, to])
})

it('A12 disables takeover on an explicit authorization denial', async () => {
  modes.push('denied')
  const ticketId = submit()
  await done(ticketId)
  expect(() => call('takeover', { ticketId, engine: 'claude' })).toThrow('TAKEOVER_DENIED')
  expect(classify('429')).toBe('QUOTA_EXCEEDED')
  expect(classify('401')).toBe('AUTH_REQUIRED')
})
it.each([
  ['bad', 'INVALID_RESULT'],
  ['hang', 'TIMEOUT'],
  ['write', 'SCOPE_DENIED'],
])('fails closed on %s', async (mode, error) => {
  modes.push(mode!)
  budget.timeoutMs = 800
  const ticketId = submit('codex', false)
  const s = await done(ticketId)
  expect(s.runs[0]).toMatchObject({ error, state: 'failed' })
  expect(s.artifacts).toEqual([])
  expect(readFileSync(join(s.workspace.worktree, 'same.txt'), 'utf8')).toBe('A')
})
it('rejects unsupported cost guarantees and limits turn count and concurrency', async () => {
  budget.strictCost = 1
  expect(status(submit()).assignment.report.summary).toBe('UNSUPPORTED')
  delete budget.strictCost
  budget.concurrency = 1
  budget.turns = 1
  const a = submit(),
    b = submit()
  expect(launches).toHaveLength(1)
  await done(a)
  await done(b)
  call('send', { ticketId: a, objective: 'again' })
  expect(status(a).delivery.error).toBe('BUDGET_EXCEEDED')
  expect(launches).toHaveLength(2)
})

it('advisory router only sees the request and cannot create tickets or access a workspace', async () => {
  modes.push('router')
  call('pause')
  const { evalId } = call('suggest', { project: 'A', engine: 'claude', objective: 'help' })
  expect(call('suggestion', { evalId }).state).toBe('queued')
  call('resume')
  await expect
    .poll(
      () => {
        host.recover()
        return call('suggestion', { evalId }).state
      },
      { timeout: 3000 },
    )
    .toBe('done')
  expect(call('suggestion', { evalId }).suggestion).toBe('clarify')
  expect(db.tickets.list()).toEqual([])
  expect(db.records('workspace').list()).toEqual([])
  expect(Object.keys(JSON.parse(readFileSync(join(f.root, '0'), 'utf8')))).toEqual(['instruction', 'request'])
})

it('withdrawn or stale advisory evaluations cannot apply even if a successful answer arrived', async () => {
  modes.push('router')
  const { evalId } = call('suggest', { project: 'A', engine: 'claude', objective: 'help' })
  call('withdraw', { evalId })
  await expect
    .poll(
      () => {
        host.recover()
        return call('suggestion', { evalId }).run
      },
      { timeout: 3000 },
    )
    .toBe('cancelled')
  expect(call('suggestion', { evalId }).suggestion).toBeUndefined()
})

it('revocation during a turn cancels the writer and prevents archived output', async () => {
  modes.push('hang')
  const ticketId = submit()
  await until(ticketId, (s) => s.runs[0].turnStarted)
  f.config.permissions.deny.push('codex.run')
  f.save()
  await expect
    .poll(
      () => {
        host.recover()
        return gateway.history(ticketId)[0]?.state
      },
      { timeout: 3000 },
    )
    .toBe('cancelled')
  expect(() => status(ticketId)).toThrow('SCOPE_DENIED')
  expect(db.records('artifact').list()).toEqual([])
})

it('A11 preserves manual changes during a turn and refuses to overwrite them', async () => {
  modes.push('write')
  const ticketId = submit()
  const path = join(status(ticketId).workspace.worktree, 'same.txt')
  writeFileSync(path, 'manual')
  const s = await until(ticketId, (s) => s.cleanup === 'unknown')
  expect(s.runs[0].error).toBe('RECONCILIATION_REQUIRED')
  expect(readFileSync(path, 'utf8')).toBe('manual')
  expect(s.artifacts).toHaveLength(0)
})

it('A11 recovers a rename committed before SQLite acknowledgement without rerunning the engine', async () => {
  modes.push('write')
  const ticketId = submit()
  const path = join(status(ticketId).workspace.worktree, 'same.txt')
  writeFileSync(path, 'fixed')
  db.close()
  open()
  expect((await done(ticketId)).artifacts).toHaveLength(1)
  expect(launches).toHaveLength(1)
})

it('A11 SIGKILL after CLI launch recovers the supervised result with no re-execution', async () => {
  const { spawnSync } = await import('node:child_process')
  db.close()
  const crash = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'crash-gateway.mjs'), f.state, f.file, join(f.root, 'trace')],
    { encoding: 'utf8', timeout: 3000 },
  )
  expect(crash.signal, crash.stderr).toBe('SIGKILL')
  open()
  const id = db.tickets.list()[0]!.id
  const s = await done(id)
  expect(s.runs).toHaveLength(1)
  expect(s.artifacts).toHaveLength(1)
  expect(launches).toHaveLength(0)
  expect(readFileSync(join(s.workspace.worktree, 'same.txt'), 'utf8')).toBe('fixed')
})

it('A12 refuses an expanded grant and a modified handoff artifact', async () => {
  modes.push('write', 'lost')
  f.config.permissions.deny.push('claude.run')
  f.save()
  const ticketId = submit()
  await done(ticketId)
  call('send', { ticketId, objective: 'continue' })
  const s = await done(ticketId, 2)
  f.config.permissions.deny.pop()
  f.save()
  expect(() => call('takeover', { ticketId, engine: 'claude' })).toThrow('SCOPE_DENIED')
  writeFileSync(join(s.workspace.worktree, 'same.txt'), 'manual')
  expect(() => call('retry', { ticketId })).toThrow('RECONCILIATION_REQUIRED')
  expect(launches).toHaveLength(2)
})
