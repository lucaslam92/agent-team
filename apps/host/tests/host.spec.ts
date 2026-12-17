import { afterEach, beforeEach, expect, it } from 'vitest'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from '../src/commands/host.ts'
import { digest, load, type Binding } from '../src/intake/registry.ts'
import { Resources } from '../src/execution/dispatcher.ts'
import { isolated, regular, prepare } from '../src/execution/workspace.ts'
import { fixture } from './fixture.mts'

let f: ReturnType<typeof fixture>
let host: Host, db: SqliteStore
function open() {
  db = new SqliteStore(join(f.state, 'agent.sqlite'), 'host')
  host = new Host(db, f.state, f.file)
}
beforeEach(() => {
  f = fixture()
  open()
})
afterEach(() => {
  db.close()
  rmSync(f.root, { recursive: true, force: true })
})
function run(op: string, args: object = {}, requestId: string = randomUUID()): any {
  return host.handle({ v: 1, requestId, op, args })
}
function submit(project: string, extra = {}) {
  return run('submit', { project, objective: project, issue: '42', file: 'same.txt', ...extra })
    .ticketId as string
}
const status = (ticketId: string) => run('status', { ticketId })
const hash = (x: string) => createHash('sha256').update(x).digest('hex')

it('A05 partitions subscriptions, comments and outbox even for identical source numbers', () => {
  const a = submit('A', { eventId: '1' }),
    b = submit('B', { eventId: '1' })
  expect(a).not.toBe(b)
  for (const [project, ticketId] of [
    ['A', a],
    ['B', b],
  ] as const) {
    expect(submit(project, { objective: project + '-comment', eventId: '2' })).toBe(ticketId)
    const address = project + '/app/issue/42'
    expect(db.threads.get('local:' + address)?.subscriptions).toEqual([ticketId])
    const { outbox, artifacts } = status(ticketId)
    expect(outbox.map((x: any) => x.channel.thread)).toEqual([address, address, address])
    expect(outbox.at(-1).text).toBe('fake · ' + project + '-comment')
    expect(artifacts[0].result.sha256).toEqual(hash(project))
  }
  for (const op of ['cancel', 'status', 'events', 'export', 'retry', 'send', 'attach']) {
    const input = op === 'send' ? { objective: 'x' } : op === 'attach' ? { objective: 'x', issue: '43' } : {}
    expect(() => run(op, { project: 'B', ticketId: a, ...input })).toThrow('SCOPE_DENIED')
  }
  run('attach', { project: 'A', ticketId: a, objective: 'attached', issue: '43' })
  expect(status(a).outbox.at(-1).channel.thread).toBe('A/app/issue/43')
  expect(submit('A', { issue: '43' })).toBe(a)
  expect(status(b).outbox).toHaveLength(3)
  expect(run('events', { ticketId: a, afterSeq: run('events', { ticketId: a }).at(-1).seq })).toEqual([])
})

it('A06 quarantines ambiguity without probing repos, then releases only once and pins replay', () => {
  const paths = f.config.projects.map((p) => p.repositories[0]!.path)
  f.config.projects.forEach((p) => (p.repositories[0]!.path += '-missing'))
  f.save()
  const args = { alias: '样例', objective: 'example', eventId: 'stable-1' }
  const item = run('submit', args)
  expect(item).toMatchObject({ state: 'needs_clarification', candidates: ['A', 'B'], ticketId: null })
  expect(run('submit', { objective: 'unknown' }).state).toBe('needs_clarification')
  expect(run('submit', { source: 'local/A', project: 'B', objective: 'conflict' }).state).toBe(
    'needs_clarification',
  )
  expect(db.threads.list()).toEqual([])
  expect(existsSync(join(f.state, 'work'))).toBe(false)
  f.config.projects.forEach((p, i) => (p.repositories[0]!.path = paths[i]!))
  f.save()
  const resolve = { intakeId: item.intakeId, project: 'A' }
  const answer = run('clarify', resolve, 'resolve')
  expect(run('clarify', resolve, 'resolve')).toEqual(answer)
  expect(() => run('clarify', resolve)).toThrow('ALREADY_RESOLVED')
  f.config.projects[0]!.aliases = []
  f.save()
  expect(run('submit', args)).toEqual(answer)
  expect(status(answer.ticketId).binding.projectId).toBe('A')
  expect(() => run('submit', { ...args, objective: 'changed' })).toThrow('EVENT_CONFLICT')
  expect(db.tickets.list()).toHaveLength(1)
})

it('A06 scopes personal work to empty repositories, rejects forged actors and conflicting commands', () => {
  const args = { personal: true, objective: '摘要。其余' }
  const result = run('submit', args, 'one')
  expect(run('submit', { objective: args.objective, personal: true }, 'one')).toEqual(result)
  expect(() => run('submit', { ...args, objective: 'two' }, 'one')).toThrow('REQUEST_CONFLICT')
  const s = status(result.ticketId)
  expect(s.assignment.report.summary).toBe('摘要')
  expect(s.workspace.worktree).toBeUndefined()
  expect(s.binding.repo).toBeUndefined()
  expect(() => run('submit', { ...args, file: 'same.txt' })).toThrow('SCOPE_DENIED')
  expect(() => run('submit', { ...args, actor: 'admin' })).toThrow('INVALID_REQUEST')
  expect(() => run('submit', { ...args, engine: 'codex' })).toThrow('CAPABILITY_UNAVAILABLE')
  expect(() => run('submit', { ...args, permissions: ['fake.run'] })).toThrow('SCOPE_DENIED')
})

it('A07 freezes baseline while paused and never redirects to a changed project path', () => {
  run('pause')
  const args = { source: 'local/A', file: 'same.txt', objective: 'base' }
  const item = run('submit', args)
  const cwd = join(f.root, 'A')
  writeFileSync(join(cwd, 'same.txt'), 'new')
  execFileSync(
    'git',
    [
      '-c',
      'user.name=M1',
      '-c',
      'user.email=m1@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qam',
      'advance',
    ],
    { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  run('resume')
  const ticketId = run('inbox').find((x: any) => x.intakeId === item.intakeId).ticketId
  const { binding, artifacts } = status(ticketId)
  expect(artifacts[0].result.sha256).toBe(hash('A'))
  f.config.projects[0]!.repositories[0]!.path = join(f.root, 'new-path')
  f.save()
  expect(() => run('send', { ticketId, objective: 'x' })).toThrow('BINDING_CHANGED')
  expect(db.records<Binding>('binding').get(ticketId)).toEqual(binding)
  expect(db.tickets.get(ticketId)?.ended?.outcome).toBe('stopped')
})

it('A07 revocation overrides grants, blocks queued work and leaves B usable', () => {
  const a = submit('A'),
    b = submit('B')
  run('pause')
  run('send', { ticketId: a, objective: 'queued' })
  f.config.projects[0]!.permissions.deny.push('repo.read')
  f.save()
  run('resume')
  expect(() => status(a)).toThrow('SCOPE_DENIED')
  expect(db.tickets.get(a)?.inputs).toHaveLength(0)
  expect(db.tickets.get(a)?.ended?.outcome).toBe('stopped')
  expect(status(b).assignment.state).toBe('running')
  f.config.permissions.deny.push('fake.run')
  f.save()
  expect(() => run('submit', { personal: true, objective: 'x' })).toThrow('SCOPE_DENIED')
})

it('A07 restricts actual child I/O to exact files and preserves dirty worktrees and immutable results', () => {
  const a = submit('A'),
    b = submit('B')
  const wa = status(a).workspace,
    wb = status(b).workspace
  const file = join(wa.worktree, 'same.txt'),
    other = join(wb.worktree, 'same.txt')
  const credential = join(f.root, 'token')
  writeFileSync(credential, 'secret')
  symlinkSync(credential, join(wa.worktree, 'escape'))
  const output = join(wa.root, 'probe')
  for (const target of [other, credential, join(f.state, 'agent.sqlite')]) {
    const read = isolated(wa.root, file, output, { file: target, output, text: 'probe' })
    expect(read.stderr).toContain('ERR_ACCESS_DENIED')
    const write = isolated(wa.root, file, output, { file, output: target, text: 'probe' })
    expect(write.stderr).toContain('ERR_ACCESS_DENIED')
  }
  expect(isolated(wa.root, undefined, output, { file, output, text: 'x' }).stderr).toContain(
    'ERR_ACCESS_DENIED',
  )
  expect(isolated(wa.root, file, output, { file, output, text: 'ok' }).status).toBe(0)
  expect(JSON.parse(readFileSync(output, 'utf8')).sha256).toBe(hash('A'))
  for (const x of ['../ready', 'escape', '.git', '/etc/passwd'])
    expect(() => regular(wa.worktree, x)).toThrow('UNSAFE_PATH')
  expect(() => submit('A', { file: '.env' })).toThrow('SCOPE_DENIED')
  const { id, ...artifact } = status(a).artifacts[0]
  expect(digest(artifact)).toBe(id)
  expect(() => db.records('artifact').put(id, {})).toThrow('Immutable')
  writeFileSync(file, 'unarchived')
  run('cancel', { ticketId: a })
  db.close()
  open()
  expect(readFileSync(file, 'utf8')).toBe('unarchived')
  expect(readFileSync(other, 'utf8')).toBe('B')
  expect(readFileSync(join(f.root, 'A', 'same.txt'), 'utf8')).toBe('A')
  expect(() => run('retry', { ticketId: a })).toThrow('NOT_RETRYABLE')
  expect(() => run('send', { ticketId: a, objective: 'later' })).toThrow('TICKET_STOPPED')
})

it('A07 rejects unsafe registry and filesystem layouts before execution', () => {
  const repo = f.config.projects[1]!.repositories[0]!
  repo.source_ref = 'local/A'
  f.save()
  expect(() => load(f.file)).toThrow('INVALID_CONFIG')
  repo.source_ref = 'local/B'
  repo.path = join(f.root, 'alias')
  symlinkSync(join(f.root, 'A'), repo.path)
  f.save()
  expect(() => submit('B')).toThrow('UNSAFE_PATH')
  mkdirSync(join(f.state, 'work'))
  symlinkSync(join(f.root, 'B'), join(f.state, 'work', 'A'))
  expect(status(submit('A')).assignment.report.summary).toBe('UNSAFE_PATH')
})

it('A08 atomically acquires ordered resources and rejects competing writers', () => {
  const r = new Resources(db)
  r.acquire('first', ['b'])
  expect(() => r.acquire('second', ['a', 'b'])).toThrow('RESOURCE_BUSY')
  r.acquire('third', ['a'])
  r.release('first')
  r.acquire('second', ['b'])
})

it('A08 reports missing tools without installing and retries failed assignments on the original binding', () => {
  const ticketId = submit('A')
  f.config.projects[0]!.required_tools.push('nonexistent-m1-test-tool')
  f.save()
  expect(() => run('validate', { project: 'A' })).toThrow('MISSING_TOOLS')
  run('send', { ticketId, objective: 'need tool' })
  expect(status(ticketId).delivery.error).toContain('MISSING_TOOLS')
  run('retry', { ticketId })
  const failed = status(ticketId)
  expect(failed.assignment.report).toMatchObject({
    state: 'failed',
    summary: 'MISSING_TOOLS nonexistent-m1-test-tool',
  })
  expect(failed.workspace).toBeUndefined()
  f.config.projects[0]!.required_tools.pop()
  f.save()
  run('retry', { ticketId })
  const result = run('export', { ticketId })
  expect(result.binding).toEqual(failed.binding)
  expect(result.assignment.state).toBe('running')
  expect(result.ticket.assignments).toHaveLength(3)
  expect(result.ticket.undelivered).toEqual([])
  expect(result.outbox.filter((m: any) => m.text === 'fake · need tool')).toHaveLength(1)
})

it('A08 resumes the durable inbox in order after restart, with one launch and no duplicate answers', () => {
  const ticketId = submit('A')
  run('pause')
  for (const objective of ['first', 'second']) run('send', { ticketId, objective })
  db.close()
  open()
  expect(run('doctor')).toMatchObject({ paused: true, pending: 2 })
  expect(status(ticketId).outbox).toHaveLength(2)
  run('resume')
  run('reconcile')
  const s = run('export', { ticketId })
  expect(s.outbox.map((m: any) => m.text)).toEqual(['accepted', 'fake · A', 'fake · first', 'fake · second'])
  expect(s.ticket.inputs.every((i: any) => i.readAt)).toBe(true)
  expect(s.events.filter((e: any) => e.type === 'assignment.started')).toHaveLength(1)
})

it('A07 blocks a tracked symlink, keeps failure retryable and fails closed on engine switches', () => {
  const ticketId = submit('A', { file: 'link' })
  expect(status(ticketId).assignment.report).toMatchObject({ state: 'failed', summary: 'UNSAFE_PATH' })
  expect(() => run('send', { ticketId, objective: 'new' })).toThrow('RETRY_REQUIRED')
  expect(status(ticketId).artifacts).toEqual([])
  f.config.engine_enabled = false
  f.save()
  const pending = run('submit', { personal: true, objective: 'later' })
  expect(pending.state).toBe('bound')
  f.config.accept_new = false
  f.config.engine_enabled = true
  f.save()
  expect(() => submit('B')).toThrow('ACCEPT_DISABLED')
  run('reconcile')
  expect(run('inbox').find((i: any) => i.intakeId === pending.intakeId).state).toBe('routed')
})

it('A08 keeps a half-prepared worktree for diagnosis instead of overwriting it', () => {
  const ticketId = submit('A')
  const { binding, assignment } = status(ticketId)
  const { root } = status(ticketId).workspace
  chmodSync(join(root, 'ready'), 0o600)
  writeFileSync(join(root, 'ready'), 'incomplete')
  const note = join(root, 'manual.txt')
  writeFileSync(note, 'manual changes')
  expect(() => prepare(f.state, binding, ticketId, assignment.id)).toThrow('RECONCILIATION_REQUIRED')
  expect(readFileSync(note, 'utf8')).toBe('manual changes')
})
