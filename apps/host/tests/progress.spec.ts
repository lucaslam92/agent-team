import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { teamFixture } from './team-fixture.mts'
import { deliveryFixture } from './delivery-fixture.mts'
import { enable } from './knowledge-fixture.mts'

let f: ReturnType<typeof teamFixture>
const request = {
  project: 'A',
  repos: 'api',
  workflow: 'direct',
  autoVerify: true,
  write: true,
  file: 'same.txt',
  objective: 'update',
}
const next = () => f.call('next', { project: 'A' })
const events = (ticketId: string) =>
  f.call('events', { ticketId }).filter((e: any) => e.type === 'verification.automatic')
function allow() {
  for (const policy of [f.config.permissions, f.config.projects[0]!.permissions])
    policy.allow.push('verification.auto')
  f.save()
}
function direct() {
  f = teamFixture()
  const p = f.config.projects[0]!
  p.acceptance = {
    version: 'v1',
    maxRework: 0,
    rules: [
      { id: 'exact', repo: 'api', path: [], requirement: 'update', hint: 'review', equals: 'A\nanswer 1 \n' },
    ],
  }
  p.required_checks = ['exact']
  allow()
  return p
}
afterEach(({ task }) => {
  if (process.env.PROGRESS_EVIDENCE)
    console.log(
      JSON.stringify({
        test: task.name,
        gates: f.db().records('delivery_state').list(),
        checks: f
          .db()
          .records<any>('verification')
          .list()
          .map((e) => ({
            id: e.subject.ticketId,
            version: e.subject.planVersion,
            exit: e.exitCode,
            fingerprint: e.fingerprint,
          })),
        automatic: f
          .db()
          .records<any>('audit')
          .list()
          .filter((e) => e.type === 'verification.automatic'),
        receipts: f.db().records('delivery_receipt').list().length,
        lessons: f.db().records('knowledge_entry').list().length,
      }),
    )
  f.close()
})
it('observes by default, filters projects and never runs a check from a query', async () => {
  const p = direct()
  const other = p.repositories.pop()!
  f.config.projects.push({ ...structuredClone(p), id: 'B', repositories: [{ ...other, id: 'api' }] })
  f.config.auto_delivery = true
  f.save()
  const { autoVerify, ...manual } = request
  const ticketId = f.call('submit', manual).ticketId
  await f.until(ticketId)
  const before = f.call('events', { ticketId })
  expect(next()).toEqual([
    expect.objectContaining({ ticketId, action: 'verify', autoVerify: false, version: 1 }),
  ])
  expect(f.call('next', { project: 'B' })).toEqual([])
  expect(() => f.call('next')).toThrow('INVALID_REQUEST')
  expect(() => f.call('next', { project: 'missing' })).toThrow('SCOPE_DENIED')
  expect(f.call('events', { ticketId })).toEqual(before)
  f.reopen()
  f.call('reconcile')
  expect(f.status(ticketId).acceptance).toBeUndefined()
  f.call('cancel', { ticketId })
  expect(next()).toEqual([])
}, 15000)
it('requires explicit team write, checks and global, project and task grants', () => {
  const p = direct()
  const { write, ...readonly } = request
  expect(() => f.call('submit', readonly)).toThrow('INVALID_REQUEST')
  expect(() =>
    f.call('submit', {
      ...request,
      permissions: p.permissions.allow.filter((x) => x !== 'verification.auto'),
    }),
  ).toThrow('SCOPE_DENIED')
  for (const layer of [f.config.permissions, p.permissions]) {
    layer.deny.push('verification.auto')
    f.save()
    expect(() => f.call('submit', request)).toThrow('SCOPE_DENIED')
    layer.deny.pop()
  }
  delete p.acceptance
  f.save()
  expect(() => f.call('submit', request)).toThrow('NO_CRITERIA')
  expect(f.db().tickets.list()).toHaveLength(0)
})
it('holds review through pause and restart, freezes delivery and validates the live subject', async () => {
  direct()
  const ticketId = f.call('submit', request, 'intake').ticketId
  f.call('pause')
  await f.until(ticketId)
  expect(next()[0].reason).toBe('PAUSED')
  f.config.auto_delivery = true
  f.save()
  f.reopen()
  expect(f.status(ticketId).acceptance).toBeUndefined()
  f.call('resume')
  const step = next()[0]
  expect(step).toMatchObject({ action: 'deliver', autoVerify: true, version: 1 })
  expect(step.subject).toBe(f.status(ticketId).acceptance.subjectDigest)
  f.reopen()
  f.call('submit', request, 'intake')
  f.call('reconcile')
  expect(events(ticketId).map((e: any) => e.ref)).toEqual(['1'])
  const ws = f.call('export', { ticketId }).teamWorkspaces[0].workspace
  writeFileSync(join(ws.worktree, 'same.txt'), 'tampered')
  expect(next()[0]).toMatchObject({ action: 'inspect', reason: 'CANDIDATE_CHANGED' })
  expect(() => f.call('deliver', { ticketId, expectedVersion: 1, subject: step.subject })).toThrow(
    'CANDIDATE_CHANGED',
  )
  expect(f.db().records('delivery_receipt').list()).toEqual([])
}, 15000)
it('revocation changes automatic review to manual without ending the ticket', async () => {
  const p = direct()
  const ticketId = f.call('submit', request).ticketId
  p.permissions.deny.push('verification.auto')
  f.save()
  await f.until(ticketId)
  expect(next()[0]).toMatchObject({ action: 'verify', autoVerify: false, reason: 'AUTO_VERIFY_DISABLED' })
  f.call('verify', { ticketId, expectedVersion: 1 })
  expect(events(ticketId)).toEqual([])
  expect(next()[0].action).toBe('deliver')
  expect(f.status(ticketId).ended).toBeUndefined()
}, 15000)
it('checks only the latest plan after a queued follow-up and stops on exhausted rework', async () => {
  direct()
  const ticketId = f.call('submit', request).ticketId
  f.call('pause')
  await f.until(ticketId)
  f.call('send', { ticketId, objective: 'revise the answer' })
  f.call('resume')
  const s = await f.until(ticketId, (s) => s.acceptance?.phase === 'manual')
  expect(s.team.planVersion).toBe(2)
  expect(s.acceptance.error).toBe('REWORK_LIMIT')
  f.reopen()
  f.call('reconcile')
  expect(next()[0]).toMatchObject({ version: 2, action: 'inspect', reason: 'REWORK_LIMIT' })
  expect(events(ticketId).map((e: any) => e.ref)).toEqual(['2'])
  expect(f.status(ticketId).acceptance.history).toHaveLength(1)
}, 15000)
it('blocks rule drift and records a failed preflight once per version', async () => {
  const p = direct()
  const ticketId = f.call('submit', request).ticketId
  p.acceptance!.version = 'newer'
  f.save()
  await f.until(ticketId)
  expect(next()[0]).toMatchObject({ action: 'inspect', reason: 'CRITERIA_CHANGED' })
  const work = f.call('export', { ticketId }).teamWorkspaces[0].workspace
  writeFileSync(join(work.worktree, 'same.txt'), 'different')
  p.acceptance!.version = 'v1'
  f.save()
  f.call('reconcile')
  f.reopen()
  expect(next()[0]).toMatchObject({ action: 'inspect', reason: 'CANDIDATE_CHANGED' })
  expect(f.status(ticketId).acceptance.history).toEqual([])
  expect(f.call('events', { ticketId }).filter((e: any) => e.type === 'delivery.stale')).toHaveLength(1)
}, 15000)
it('does not publish on a conflicting PR fact even if both automation switches are on', async () => {
  direct()
  f.config.auto_delivery = true
  f.save()
  const ticketId = f.call('submit', request).ticketId
  f.call('pr-fact', { ticketId, repo: 'api', pr: '9', revision: 1, outcome: 'merged', head: 'a'.repeat(64) })
  await f.until(ticketId)
  expect(next()[0]).toMatchObject({ action: 'inspect', reason: 'PR_HEAD_MISMATCH' })
  expect(f.status(ticketId).ended).toBeUndefined()
  expect(f.db().records('delivery_receipt').list()).toEqual([])
}, 15000)
it('automatically verifies, reworks only failed dependencies, delivers locally and learns once', async () => {
  const t = deliveryFixture()
  f = t
  f.config.auto_delivery = true
  allow()
  enable(f)
  const ticketId = f.call('submit', { ...t.request, autoVerify: true, learn: true }).ticketId
  await f.until(ticketId, (s) => s.acceptance?.phase === 'reworking')
  f.reopen()
  const delivered = await f.until(ticketId, (s) => s.acceptance?.phase === 'delivered')
  expect(delivered.acceptance.history.map((e: any) => e.exitCode)).toEqual([1, 0])
  expect(delivered.runs.filter((r: any) => r.planVersion === 2).map((r: any) => r.taskId)).toEqual([
    'client-web',
    'integration',
  ])
  expect(delivered.ended.outcome).toBe('completed')
  f.reopen()
  f.call('reconcile')
  expect(events(ticketId).map((e: any) => e.ref)).toEqual(['1', '2'])
  expect(f.db().records('delivery_receipt').list()).toHaveLength(1)
  expect(f.db().records('knowledge_entry').list()).toHaveLength(3)
  expect(f.db().records('remote_run').list()).toHaveLength(0)
  expect(next()).toEqual([])
}, 30000)

it('rechecks revocation before automatic re-verification and respects a disabled delivery switch', async () => {
  const t = deliveryFixture()
  f = t
  f.config.auto_delivery = true
  allow()
  const ticketId = f.call('submit', { ...t.request, autoVerify: true }).ticketId
  await f.until(ticketId, (s) => s.acceptance?.phase === 'reworking')
  f.config.permissions.deny.push('verification.auto')
  f.save()
  await f.until(ticketId)
  f.reopen()
  expect(next()[0]).toMatchObject({ action: 'verify', reason: 'AUTO_VERIFY_DISABLED', version: 2 })
  expect(events(ticketId)).toHaveLength(1)
  f.config.permissions.deny.pop()
  f.config.auto_delivery = false
  f.save()
  f.call('reconcile')
  expect(next()[0]).toMatchObject({ action: 'deliver', version: 2 })
  expect(events(ticketId)).toHaveLength(2)
  expect(f.db().records('delivery_receipt').list()).toHaveLength(0)
}, 30000)
