import {
  Engine,
  key,
  latestAssignment,
  threadKey,
  type ThreadRef,
  type Trigger,
  type Ticket,
  type WorkerReport,
} from '@auto-dev/core'
import type { Store } from '@auto-dev/storage'
import {
  FakeAssessor,
  FakeExecutor,
  FakeOutbox,
  Journal,
  identity,
  type Identity,
  type Adapter,
  type Effect,
  type External,
} from './ports.ts'

type Close = { owner: Identity; thread: ThreadRef; outcome: 'merged' | 'closed'; at: string }
type Callback = {
  signature: string
  result: 'accepted' | 'stale'
  inputVersion?: string
  owner?: Identity
  reason?: string
}
type Update =
  | { type: 'read'; ids: string[] }
  | { type: 'report'; report: WorkerReport }
  | { type: 'verified'; summary: string; inputVersion: string }

export function message(id: string, text = 'sample request', conversation = 'demo'): Trigger {
  return {
    id,
    text,
    source: 'local',
    actor: { source: 'local', id: 'tester' },
    human: true,
    addressed: 'direct',
    threads: [{ source: 'local', id: conversation }],
    at: new Date().toISOString(),
    meta: {},
    channel: { source: 'local', thread: conversation, address: { id } },
  }
}
export const versionOf = (t: Ticket) => key('inputs', t.id, ...t.inputs.map((i) => i.id))

// Deterministic, single-writer test host. The adapter runs only between committed transactions.
export class TestHost {
  readonly journal
  private readonly callbacks
  private readonly closures
  private readonly engine
  constructor(
    readonly store: Store,
    private adapter: Adapter,
  ) {
    const journal = (this.journal = new Journal(store))
    this.callbacks = store.records<Callback>('callback')
    this.closures = store.records<Close>('closure')
    this.engine = new Engine({
      repo: store,
      assessor: new FakeAssessor(journal),
      executor: new FakeExecutor(journal),
      outbox: new FakeOutbox(journal),
      scope: {
        scope: (t) =>
          t.source === 'local'
            ? { listened: true, observed: false }
            : { listened: false, reason: 'notLocal' },
      },
      policy: () => ({
        version: 'm0',
        paused: false,
        evalTimeoutMs: 60000,
        gate: (t) =>
          t.human && t.actor.id === 'tester'
            ? { admissible: true, strength: 'explicit', basis: { via: 'addressed', addressed: 'direct' } }
            : { admissible: false, reason: 'notAllowed' },
        revalidate: (m) => m.actor.id === 'tester',
        admitsInferred: () => false,
      }),
    })
  }
  submit(t: Trigger) {
    return this.store.atomic(() => {
      // Subscribed threads can deliver follow-ups before Policy.gate is called.
      if (
        t.source !== 'local' ||
        !t.human ||
        t.actor.source !== 'local' ||
        t.actor.id !== 'tester' ||
        t.threads.some((r) => r.source !== 'local')
      )
        throw new Error('Unauthorized input')
      const original = this.store.triggers.get(t.id)
      if (
        original &&
        (original.text !== t.text || JSON.stringify(original.threads) !== JSON.stringify(t.threads))
      ) {
        throw new Error('Conflicting request')
      }
      const result = this.engine.receive(t)
      this.engine.evaluateDue()
      return result
    })
  }
  stop(ticketId: string) {
    return this.engine.stopTicket(ticketId)
  }
  retry(ticketId: string) {
    return this.engine.retryTicket(ticketId)
  }

  private current(owner: Identity, state: 'pending' | 'running' = 'running') {
    const t = this.store.tickets.get(owner.ticketId)
    if (!t || t.ended) return
    const a = latestAssignment(t)
    if (a && a.state === state && a.id === owner.assignmentId && identity(t, a).runId === owner.runId)
      return t
  }

  // Only this deterministic assessor accepts locally authorized explicit requests.
  decide(triggerId: string, evalId: string) {
    return this.store.atomic(() => {
      const c = this.engine.candidate(triggerId)
      if (!c || c.evalId !== evalId || c.strength !== 'explicit') return false
      this.engine.candidateDelivered(evalId)
      this.engine.decide(triggerId, {
        kind: 'accept',
        evalId,
        title: 'M0',
        scope: 'fixture',
        reason: 'authorized local request',
        acknowledgement: 'accepted',
      })
      return true
    })
  }

  // A claimed operation must be reconciled before any new external calls.
  // M0 deliberately blocks the queue on an unknown outcome.
  step() {
    if (this.store.inTransaction()) throw new Error('Cannot dispatch in transaction')
    const row = this.journal.effects.list().find((e) => !['cancelled', 'done'].includes(e.state))
    if (!row) return 'idle'
    const { id, op } = row
    if (op.kind === 'assess') {
      this.store.atomic(() => {
        this.decide(op.triggerId, op.evalId)
        this.journal.effects.put(id, { ...row, state: 'done' })
      })
      return 'advanced'
    }

    const lookup = row.state === 'queued' ? ({ state: 'absent' } as const) : this.adapter.lookup(id)
    if (lookup.state === 'unknown') {
      this.store.atomic(() => this.journal.effects.put(id, { ...row, state: 'unknown' }))
      return 'unknown'
    }
    if (lookup.state === 'absent') {
      const permitted = this.store.atomic(() => {
        const active =
          op.kind === 'start'
            ? this.current(op, 'pending')
            : op.kind === 'deliver'
              ? this.current(op)?.undelivered.includes(op.inputId)
              : true
        this.journal.effects.put(id, { ...row, state: active ? 'claimed' : 'cancelled' })
        return active
      })
      if (!permitted) return 'advanced'
    }
    const externalId = lookup.state === 'confirmed' ? lookup.externalId : this.adapter.execute(id, op)
    this.complete(row, op, externalId)
    return 'advanced'
  }
  private complete(row: Effect, op: External, externalId: string) {
    this.store.atomic(() => {
      if (op.kind === 'start' && this.current(op, 'pending')) {
        this.engine.assignmentStarted(op.ticketId, op.assignmentId)
      } else if (op.kind === 'deliver' && this.current(op)?.undelivered.includes(op.inputId)) {
        this.engine.inputsDelivered(op.ticketId, op.assignmentId, [op.inputId])
      }
      const receiptId = op.kind === 'send' ? op.message.id : row.id
      this.journal.receipts.put(receiptId, { id: receiptId, status: 'sent', externalId })
      this.journal.effects.put(row.id, { ...row, state: 'done' })
    })
  }
  drain() {
    while (true) {
      const state = this.step()
      if (state !== 'advanced') return state
    }
  }

  // Worker-facing reports can never self-approve. A separate test verifier owns verified().
  report(owner: Identity, eventId: string, report: WorkerReport) {
    if (report.state === 'ready' || report.state === 'dropped') throw new Error('Verification required')
    return this.apply(owner, eventId, { type: 'report', report })
  }
  read(owner: Identity, eventId: string, ids: string[]) {
    return this.apply(owner, eventId, { type: 'read', ids })
  }
  verified(owner: Identity, eventId: string, summary: string, inputVersion: string) {
    return this.apply(owner, eventId, { type: 'verified', summary, inputVersion })
  }
  private apply(owner: Identity, eventId: string, update: Update) {
    return this.store.atomic(() => {
      const id = key('callback', owner.runId, eventId)
      const signature = key(owner.ticketId, owner.assignmentId, JSON.stringify(update))
      const seen = this.callbacks.get(id)
      if (seen) {
        if (seen.signature !== signature) throw new Error('Conflicting callback')
        return 'duplicate'
      }
      const t = this.current(owner)
      if (!t) {
        const live = this.store.tickets.get(owner.ticketId)
        const reason =
          !live || live.ended
            ? 'ticket-not-live'
            : latestAssignment(live)?.id !== owner.assignmentId
              ? 'superseded-assignment'
              : 'inactive-or-unknown-run'
        this.callbacks.put(id, { signature, result: 'stale', reason, owner })
        return 'stale'
      }
      if (update.type === 'read') {
        for (const id of update.ids) {
          const input = t.inputs.find((i) => i.id === id)
          if (
            input?.kind !== 'trigger' ||
            input.deliveredTo !== owner.assignmentId ||
            t.undelivered.includes(id)
          ) {
            throw new Error('Input not delivered to this assignment')
          }
        }
        this.engine.inputsRead(t.id, update.ids)
      } else if (update.type === 'verified') {
        if (
          versionOf(t) !== update.inputVersion ||
          t.undelivered.length ||
          t.inputs.some((i) => i.kind === 'trigger' && i.readAt === null)
        )
          throw new Error('Inputs changed or unread')
        this.callbacks.put(key('verified', owner.runId), {
          signature,
          result: 'accepted',
          inputVersion: update.inputVersion,
        })
        this.engine.report(t.id, { state: 'ready', summary: update.summary })
        this.releaseClosure(owner)
      } else {
        this.engine.report(t.id, update.report)
      }
      this.callbacks.put(id, { signature, result: 'accepted' })
      return 'accepted'
    })
  }

  // One synthetic PR per ticket in M0. Only the host can forward a close to Core.
  bind(owner: Identity, thread: ThreadRef) {
    this.store.atomic(() => {
      const t = this.current(owner)
      if (!t || t.follows?.length || this.store.threads.get(threadKey(thread))?.subscriptions.length) {
        throw new Error('Invalid or shared PR binding')
      }
      this.engine.bindThread(t.id, thread, true)
    })
  }
  closed(owner: Identity, thread: ThreadRef, outcome: Close['outcome']) {
    return this.store.atomic(() => {
      const t = this.current(owner)
      if (!t || t.follows?.[0]?.thread !== threadKey(thread)) return 'stale'
      const existing = this.closures.get(owner.runId)
      if (existing && existing.outcome !== outcome) throw new Error('Conflicting PR outcome')
      if (!existing) this.closures.put(owner.runId, { owner, thread, outcome, at: new Date().toISOString() })
      return this.releaseClosure(owner) ? 'released' : 'held'
    })
  }
  private releaseClosure(owner: Identity) {
    const t = this.current(owner)
    const close = this.closures.get(owner.runId)
    if (
      !t ||
      !close ||
      latestAssignment(t)?.report?.state !== 'ready' ||
      this.callbacks.get(key('verified', owner.runId))?.inputVersion !== versionOf(t)
    )
      return false
    this.engine.threadClosed(close.thread, close.outcome, close.at)
    return true
  }
}
