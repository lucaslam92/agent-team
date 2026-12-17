import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { teamFixture } from './team-fixture.mts'
import { service, baseline, submit, configure, content } from './remote-fixture.mts'
import type { Request } from '../dist/remote/ssh.js'
import { sha } from '../src/execution/candidate.ts'
import { load } from '../src/intake/registry.ts'

let f: ReturnType<typeof teamFixture>
let app: Awaited<ReturnType<typeof service>> | undefined
afterEach(({ task }) => {
  if (process.env.M5_EVIDENCE)
    console.log(
      JSON.stringify({
        test: task.name,
        runs: f.db().records('remote_run').list(),
        events: f
          .db()
          .records<{ type: string }>('audit')
          .list()
          .map((e) => e.type)
          .filter((x) => x.startsWith('remote.')),
      }),
    )
  app?.close()
  app = undefined
  f.close()
})
async function setup() {
  const calls: Request[] = []
  const faults = { disconnect: '', invalid: false, corrupt: false }
  f = teamFixture(undefined, async (_, q, signal) => {
    expect(f.db().inTransaction()).toBe(false)
    calls.push(q)
    if (faults.disconnect === 'hang')
      return new Promise<string>((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
      })
    if (faults.disconnect === 'before') throw Error('SECRET-DO-NOT-LOG')
    const reply = await app!.send(q)
    if (faults.disconnect === 'after') throw Error('SECRET-DO-NOT-LOG')
    if (faults.invalid) return JSON.stringify({ ...JSON.parse(reply), targetId: 'other' })
    if (faults.corrupt) return JSON.stringify({ ...JSON.parse(reply), download: 'AAAA' })
    return reply
  })
  const target = configure(f)
  app = await service(f.root)
  const ticketId = f.call('submit', submit).ticketId
  await f.until(ticketId)
  const status = () => f.status(ticketId)
  f.call('verify', { ticketId, expectedVersion: 1 })
  const subject = status().acceptance.subjectDigest
  const remote = (action: string, args: object = {}, id?: string) =>
    f.call('remote', { ticketId, target: target.id, action, ...args }, id)
  expect(() => remote('transfer', { subject })).toThrow('NOT_APPROVED')
  f.call('deliver', { ticketId, subject, expectedVersion: 1 })
  expect(status().acceptance.phase).toEqual('delivered')
  async function done() {
    for (let i = 0; i < 240; i++) {
      const r = status().remote.at(-1)
      if (!['running', 'queued'].includes(r.state)) return r
      await sleep(25)
    }
    throw Error('TIMEOUT')
  }
  async function run(action: string, args: object = {}) {
    remote(action, args)
    return done()
  }
  return {
    ticketId,
    target,
    remote,
    run,
    done,
    status,
    subject,
    calls,
    app,
    faults,
    deploy: { subject, previous: baseline },
  }
}

it('M5 rejects production, arbitrary operations, injected parameters and unregistered targets', () => {
  f = teamFixture()
  const target = configure(f)
  for (const invalid of [
    { environment: 'production' },
    { operations: ['remote_exec'] },
    { host: '-oProxyCommand' },
    { credential_ref: '../escape' },
    { user: 'root' },
    { password: 'secret' },
  ]) {
    f.config.remote_targets = [{ ...target, ...invalid }]
    f.save()
    expect(() => load(f.file)).toThrow('INVALID_CONFIG')
  }
  f.config.remote_targets = [target]
  f.save()
  expect(() => f.call('submit', { ...submit, target: 'other' })).toThrow('REMOTE_DENIED')
  expect(() => f.call('remote', { ticketId: 'x', target: target.id, action: 'remote_exec' })).toThrow(
    'INVALID_REQUEST',
  )
  expect(() =>
    f.call('remote', { ticketId: 'x', target: target.id, action: 'deploy', command: 'shell' }),
  ).toThrow('INVALID_REQUEST')
  f.config.permissions.deny.push('remote.read')
  f.save()
  expect(() => f.call('submit', submit)).toThrow('REMOTE_DENIED')
})

it('M5 enforces frozen task grants, project revocation, target identity and accepted artifact', async () => {
  const { target, subject, status, remote, calls, deploy } = await setup()
  expect(() => remote('deploy', deploy)).toThrow('TRANSFER_REQUIRED')
  expect(() => remote('transfer', { subject: '0'.repeat(64) })).toThrow('NOT_APPROVED')
  expect(() => remote('rollback', { deployment: '1'.repeat(64) })).toThrow('ROLLBACK_DENIED')
  target.port = 2222
  f.save()
  expect(() => remote('probe')).toThrow('REMOTE_DENIED')
  target.port = 22
  const p = f.config.projects[0]!
  p.permissions.deny.push('remote.transfer')
  f.save()
  expect(() => remote('transfer', { subject })).toThrow('REMOTE_DENIED')
  p.permissions.deny.pop()
  f.save()
  p.acceptance!.version = 'changed'
  f.save()
  expect(() => remote('transfer', { subject })).toThrow('BINDING_CHANGED')
  p.acceptance!.version = '1'
  f.save()
  const id = f.call('submit', {
    ...submit,
    permissions: p.permissions.allow.filter((x) => x !== 'remote.deploy'),
  }).ticketId
  await f.until(id)
  expect(() => f.call('remote', { ticketId: id, target: target.id, action: 'deploy', ...deploy })).toThrow(
    'REMOTE_DENIED',
  )
  writeFileSync(join(f.state, 'deliveries', status().acceptance.receipt.key, 'input.json'), '{}')
  expect(() => remote('transfer', { subject })).toThrow('BUNDLE_CHANGED')
  expect(calls).toHaveLength(0)
}, 15000)

it('M5 checks bytes both ways, preconditions, status, health, business verification, logs and rollback', async () => {
  const { run, subject, deploy, app, status, remote, done, calls } = await setup()
  expect((await run('probe')).result.revision).toBe(baseline)
  const first = remote('transfer', { subject }, 'transfer')
  expect(remote('transfer', { subject }, 'transfer')).toEqual(first)
  expect(() => remote('probe', {}, 'transfer')).toThrow('REQUEST_CONFLICT')
  expect(() => remote('deploy', deploy)).toThrow('TARGET_LOCKED')
  expect((await done()).artifact).toBe(sha(content))
  expect(calls.filter((q) => q.action === 'transfer')).toHaveLength(1)
  expect((await run('deploy', { ...deploy, previous: '1'.repeat(64) })).error).toBe('REMOTE_REJECTED')
  const r = await run('deploy', deploy)
  expect(r.state).toBe('succeeded')
  expect(app.snapshot().current).toBe(sha(content))
  expect((await run('service_status')).result.revision).toBe(r.executionId)
  for (const action of ['health', 'verify']) expect((await run(action)).state).toBe('succeeded')
  expect((await run('logs')).result.logs).toEqual(['transfer', 'deploy', 'deploy'])
  f.call('pause')
  expect(() => remote('deploy', deploy)).toThrow('PAUSED')
  const rollback = { deployment: r.executionId }
  expect((await run('rollback', rollback)).state).toBe('succeeded')
  expect(app.snapshot().current).toBe(baseline)
  expect((await run('rollback', rollback)).error).toBe('REMOTE_REJECTED')
  expect(JSON.stringify(status())).not.toContain('SECRET-DO-NOT-LOG')
}, 15000)

it('M5 rejects damaged uploads and corrupted target bytes before switching the active release', async () => {
  const { run, subject, deploy, app, calls } = await setup()
  await run('transfer', { subject })
  const reply = JSON.parse(await app.send({ ...calls[0]!, executionId: 'f'.repeat(64), upload: 'AAAA' }))
  expect(reply.outcome).toBe('rejected')
  writeFileSync(join(app.dir, 'releases', sha(content)), 'changed')
  expect((await run('deploy', deploy)).error).toBe('REMOTE_REJECTED')
  expect(app.snapshot().current).toBe(baseline)
})

for (const fault of ['health', 'verify'] as const)
  it('M5 records applied but failed ' + fault + ' and verifies manual rollback', async () => {
    const { run, subject, deploy, app } = await setup()
    await run('transfer', { subject })
    app.fault[fault] = true
    const r = await run('deploy', deploy)
    expect(r.error).toBe(fault === 'health' ? 'UNHEALTHY' : 'VERIFY_FAILED')
    expect(r.result.applied).toBe(true)
    expect((await run('rollback', { deployment: r.executionId })).result).toMatchObject({
      current: baseline,
      healthy: true,
      verified: true,
    })
    app.fault.wrongVersion = true
    expect((await run('health')).error).toBe('UNHEALTHY')
  })

it('M5 retains an unknown lock after restart and reconciles the exact write without retransmission', async () => {
  const { run, remote, done, subject, deploy, app, calls, faults, ticketId } = await setup()
  faults.corrupt = true
  expect((await run('transfer', { subject })).state).toBe('unknown')
  faults.corrupt = false
  f.call('reconcile')
  expect((await done()).state).toBe('succeeded')
  faults.disconnect = 'after'
  const r = await run('deploy', deploy)
  expect(r.state).toBe('unknown')
  const before = app.snapshot()
  expect(before.current).toBe(sha(content))
  f.reopen()
  expect(f.call('doctor').remote[0].executionId).toBe(r.executionId)
  const other = f.call('submit', submit).ticketId
  await f.until(other)
  expect(() => f.call('remote', { ticketId: other, action: 'probe', target: submit.target })).toThrow(
    'TARGET_LOCKED',
  )
  f.config.permissions.deny.push('remote.deploy')
  f.save()
  f.call('reconcile')
  expect((await done()).state).toBe('unknown')
  expect(calls.filter((q) => q.action === 'deploy' && q.lookup)).toHaveLength(0)
  f.config.permissions.deny.pop()
  f.save()
  expect(() => remote('deploy', deploy)).toThrow('TARGET_LOCKED')
  expect(() => remote('rollback', { deployment: r.executionId })).toThrow('TARGET_LOCKED')
  faults.disconnect = ''
  faults.invalid = true
  f.call('reconcile')
  expect((await done()).state).toBe('unknown')
  faults.invalid = false
  f.call('pause')
  f.call('reconcile')
  expect((await done()).state).toBe('succeeded')
  expect(calls.filter((q) => q.action === 'deploy' && !q.lookup)).toHaveLength(1)
  expect(app.snapshot()).toEqual(before)
  expect(JSON.stringify(f.call('export', { ticketId }))).not.toContain('SECRET-DO-NOT-LOG')
  faults.disconnect = 'after'
  expect((await run('rollback', { deployment: r.executionId })).state).toBe('unknown')
  faults.disconnect = ''
  f.call('reconcile')
  expect((await done()).result.current).toBe(baseline)
}, 15000)

it('M5 seals a missing request under the target lock so a delayed deployment cannot arrive later', async () => {
  const { run, done, subject, deploy, app, calls, faults } = await setup()
  await run('transfer', { subject })
  faults.disconnect = 'before'
  expect((await run('deploy', deploy)).state).toBe('unknown')
  const late = calls.at(-1)!
  faults.disconnect = ''
  f.call('reconcile')
  expect((await done()).error).toBe('NOT_APPLIED')
  const reply = JSON.parse(await app.send(late))
  expect(reply.outcome).toBe('fenced')
  expect(app.snapshot().current).toBe(baseline)
  expect((await run('deploy', deploy)).state).toBe('succeeded')
})

it('M5 stops the local client without assuming a remote cancellation', async () => {
  const { ticketId, subject, remote, faults, done } = await setup()
  faults.disconnect = 'hang'
  const receipt = remote('transfer', { subject })
  expect(() => f.call('remote-stop', { ticketId, executionId: '0'.repeat(64) })).toThrow('NOT_RUNNING')
  f.call('remote-stop', receipt)
  expect((await done()).state).toBe('unknown')
  expect(() => remote('transfer', { subject })).toThrow('TARGET_LOCKED')
  faults.disconnect = ''
  f.call('reconcile')
  expect((await done()).error).toBe('NOT_APPLIED')
})
