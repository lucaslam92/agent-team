import { describe, it, expect, afterEach } from 'vitest'
import { Engine, latestAssignment, type Ticket } from '@auto-dev/core'
import { MemoryStore, SqliteStore } from '@auto-dev/storage'
import { TestHost, message, versionOf } from '../src/host.ts'
import { FakeAdapter, FakeAssessor, FakeExecutor, FakeOutbox, identity } from '../src/ports.ts'

const pr = { source: 'github', id: 'fixture/repo/42' }
function owner(t: Ticket) {
  return identity(t, latestAssignment(t)!)
}

for (const backend of ['memory', 'sqlite'])
  describe(backend, () => {
    const setup = () => {
      const store = backend === 'memory' ? new MemoryStore() : new SqliteStore(':memory:')
      afterEachStore = store
      const adapter = new FakeAdapter()
      const host = new TestHost(store, adapter)
      const ticket = () => store.tickets.list()[0]!
      const submit = () => {
        host.submit(message('first'))
        host.drain()
        return owner(ticket())
      }
      return { store, adapter, host, ticket, submit }
    }
    let afterEachStore: MemoryStore | SqliteStore
    afterEach(() => afterEachStore.close())

    it('A02 deduplicates 10 requests, repeated eval and outbox acknowledgement', () => {
      const { host, adapter, ticket, store } = setup()
      expect(host.submit(message('first'))).toBe('stored')
      const op = host.journal.effects.list()[0]!.op
      if (op.kind !== 'assess') throw new Error('missing assessment')
      for (let n = 1; n < 10; n++) expect(host.submit(message('first'))).toBe('duplicate')
      expect(host.decide(op.triggerId, op.evalId)).toBe(true)
      expect(host.decide(op.triggerId, op.evalId)).toBe(false)
      expect(adapter.calls).toEqual([])
      host.drain()
      expect(store.tickets.list()).toHaveLength(1)
      expect(store.decisions.byThread('local:demo')).toHaveLength(1)
      expect(ticket().assignments[0]?.state).toBe('running')
      expect(adapter.calls.map((c) => c.kind).sort()).toEqual(['send', 'start'])
      const ack = adapter.calls.find((c) => c.kind === 'send')!
      expect(host.journal.receipts.get(ack.message.id)?.status).toBe('sent')
      expect(() => host.submit(message('first', 'changed'))).toThrow('Conflicting')
    })
    it('delivers a follow-up once, separates delivery from reading, deduplicates callbacks', () => {
      const { host, ticket, submit, adapter } = setup()
      const current = submit()
      const oldVersion = versionOf(ticket())
      host.submit(message('second'))
      host.submit(message('second'))
      const ids = ticket().undelivered
      expect(ids).toHaveLength(1)
      expect(() => host.read(current, 'read', ids)).toThrow('not delivered')
      host.drain()
      expect(adapter.calls.filter((c) => c.kind === 'deliver')).toHaveLength(1)
      expect(ticket().inputs[0]).toMatchObject({ readAt: null, deliveredTo: current.assignmentId })
      expect(() => host.verified(current, 'v', 'ok', versionOf(ticket()))).toThrow('unread')
      expect(host.read(current, 'read', ids)).toBe('accepted')
      expect(host.read(current, 'read', ids)).toBe('duplicate')
      expect(() => host.report(current, 'read', { state: 'progress', summary: 'bad' })).toThrow('Conflicting')
      expect(() => host.verified(current, 'v', 'ok', oldVersion)).toThrow('changed')
      expect(host.verified(current, 'v', 'ok', versionOf(ticket()))).toBe('accepted')
      host.drain()
      expect(ticket().ended?.outcome).toBe('completed')
      expect(adapter.calls.filter((c) => c.kind === 'stop')).toHaveLength(1)
    })
    it('A04 rejects late reports, reads, forged run IDs and old verification after retry', () => {
      const { host, ticket, submit, adapter } = setup()
      const first = submit()
      host.submit(message('more'))
      host.drain()
      const ids = ticket().inputs.map((i) => i.id)
      host.report(first, 'bad', { state: 'failed', summary: 'fixture' })
      host.retry(first.ticketId)
      host.drain()
      const current = owner(ticket())
      const before = ticket()
      expect(first.assignmentId).not.toBe(current.assignmentId)
      expect(adapter.calls.map((c) => c.kind).slice(-3)).toEqual(['stop', 'start', 'deliver'])
      expect(host.report(first, 'late', { state: 'failed', summary: 'old' })).toBe('stale')
      expect(host.read(first, 'late-read', ids)).toBe('stale')
      expect(host.read({ ...current, runId: 'forged' }, 'forged', ids)).toBe('stale')
      expect(host.verified(first, 'old', 'stale ready', versionOf(ticket()))).toBe('stale')
      expect(ticket()).toEqual(before)
      const audit = host.store.records<{ reason?: string }>('callback').list()
      expect(audit.filter((row) => row.reason === 'superseded-assignment')).toHaveLength(3)
      expect(host.read(current, 'read', ids)).toBe('accepted')
      expect(host.verified(current, 'v', 'ok', versionOf(ticket()))).toBe('accepted')
    })
    it('holds PR close until independent verification and rejects self-approval', () => {
      const { host, ticket, submit } = setup()
      const current = submit()
      host.bind(current, pr)
      host.report(current, 'p', { state: 'progress', summary: 'working' })
      expect(host.closed(current, pr, 'merged')).toBe('held')
      expect(ticket().ended).toBeUndefined()
      expect(() => host.report(current, 'r', { state: 'ready', summary: 'self' })).toThrow('Verification')
      host.verified(current, 'ok', 'checked', versionOf(ticket()))
      expect(ticket().ended?.outcome).toBe('merged')
      expect(host.closed(current, pr, 'merged')).toBe('stale')
    })
    it('invalidates verification if a new input arrives before a PR closes', () => {
      const { host, ticket, submit } = setup()
      const current = submit()
      host.bind(current, pr)
      host.verified(current, 'v', 'ok', versionOf(ticket()))
      host.submit(message('more'))
      expect(host.closed(current, pr, 'merged')).toBe('held')
      expect(ticket().ended).toBeUndefined()
    })
    it('prevents unauthorized follow-ups and cannot revive a human stop', () => {
      const { host, ticket, submit } = setup()
      const current = submit()
      expect(() => host.submit({ ...message('x'), actor: { source: 'local', id: 'other' } })).toThrow(
        'Unauthorized',
      )
      expect(ticket().inputs).toHaveLength(0)
      host.stop(current.ticketId)
      host.drain()
      expect(ticket().ended?.outcome).toBe('stopped')
      expect(() => host.retry(current.ticketId)).toThrow()
      expect(host.report(current, 'late', { state: 'progress', summary: 'late' })).toBe('stale')
    })
    it('rolls back queue, receipts and Core together and refuses dispatch inside atomic', () => {
      const { host, store, adapter } = setup()
      expect(() =>
        store.atomic(() => {
          host.submit(message('first'))
          const op = host.journal.effects.list()[0]!.op
          if (op.kind === 'assess') host.decide(op.triggerId, op.evalId)
          expect(store.tickets.list()).toHaveLength(1)
          host.step()
        }),
      ).toThrow('Cannot dispatch')
      expect(store.tickets.list()).toEqual([])
      expect(store.triggers.get('first')).toBeUndefined()
      expect(host.journal.effects.list()).toEqual([])
      expect(host.journal.receipts.list()).toEqual([])
      expect(adapter.calls).toEqual([])
    })
  })

// These two reproductions deliberately bypass the host guard using real upstream Engine methods.
function unguarded() {
  const repo = new MemoryStore()
  const host = new TestHost(repo, new FakeAdapter())
  const journal = host.journal
  const engine = new Engine({
    repo,
    executor: new FakeExecutor(journal),
    assessor: new FakeAssessor(journal),
    outbox: new FakeOutbox(journal),
    scope: { scope: () => ({ listened: true, observed: false }) },
    policy: () => ({
      version: 'm0',
      paused: false,
      evalTimeoutMs: 60000,
      gate: () => ({ admissible: false, reason: 'fixture' }),
      admitsInferred: () => false,
      revalidate: () => true,
    }),
  })
  host.submit(message('first'))
  host.drain()
  const id = repo.tickets.list()[0]!.id
  return { engine, id, host, repo }
}
it('raw Core accepts an unscoped late ready on the replacement assignment', () => {
  const { engine, id, host } = unguarded()
  engine.report(id, { state: 'failed', summary: 'first' })
  engine.retryTicket(id)
  host.drain()
  const result = engine.report(id, { state: 'ready', summary: 'old' })
  expect(result.assignments[1]?.report?.summary).toBe('old')
  expect(result.ended?.outcome).toBe('completed')
})
it('raw Core closes a progress-only ticket on PR merge', () => {
  const { engine, id, repo } = unguarded()
  engine.bindThread(id, pr, true)
  engine.report(id, { state: 'progress', summary: 'working' })
  engine.threadClosed(pr, 'merged', new Date().toISOString())
  expect(repo.tickets.get(id)?.ended?.outcome).toBe('merged')
})
