import {
  key,
  type Assessor,
  type Assignment,
  type Candidate,
  type Executor,
  type OutboundMessage,
  type Outbox,
  type ReplyStatus,
  type Ticket,
} from '@auto-dev/core'
import type { Store } from './index.ts'

// The local simulator has one logical run per assignment. Multi-turn engines must allocate their own run IDs in M2.
export interface Identity {
  ticketId: string
  assignmentId: string
  runId: string
}
export function identity(ticket: Ticket, assignment: Assignment): Identity {
  return { ticketId: ticket.id, assignmentId: assignment.id, runId: key('run', assignment.id) }
}

export type Operation =
  | { kind: 'assess'; evalId: string; triggerId: string }
  | { kind: 'send'; message: OutboundMessage }
  | ({ kind: 'start' } & Identity)
  | ({ kind: 'deliver'; inputId: string } & Identity)
  | ({ kind: 'stop'; reason: string } & Identity)
export type External = Exclude<Operation, { kind: 'assess' }>
export type Effect = {
  id: string
  op: Operation
  state: 'queued' | 'claimed' | 'unknown' | 'done' | 'cancelled'
}
export type Receipt = { id: string; status: ReplyStatus; externalId?: string }

export class Journal {
  readonly effects
  readonly receipts
  constructor(readonly store: Store) {
    this.effects = store.records<Effect>('effect')
    this.receipts = store.records<Receipt>('receipt')
  }
  enqueue(id: string, op: Operation) {
    if (!this.store.inTransaction()) throw new Error('Port invoked outside transaction')
    if (!this.effects.get(id)) this.effects.put(id, { id, op, state: 'queued' })
  }
  cancel(id: string) {
    const row = this.effects.get(id)
    if (row?.state === 'queued') this.effects.put(id, { ...row, state: 'cancelled' })
  }
}

export class FakeAssessor implements Assessor {
  constructor(private journal: Journal) {}
  request(c: Candidate) {
    this.journal.enqueue(key('assess', c.evalId), {
      kind: 'assess',
      evalId: c.evalId,
      triggerId: c.triggers[0]!.id,
    })
  }
  release(id: string) {
    this.journal.cancel(key('assess', id))
  }
}
export class FakeExecutor implements Executor {
  constructor(private journal: Journal) {}
  start(t: Ticket, a: Assignment) {
    this.journal.enqueue(key('start', a.id), { kind: 'start', ...identity(t, a) })
  }
  deliver(t: Ticket, a: Assignment) {
    for (const inputId of t.undelivered) {
      this.journal.enqueue(key('deliver', a.id, inputId), { kind: 'deliver', ...identity(t, a), inputId })
    }
  }
  stop(t: Ticket, a: Assignment, reason: string) {
    for (const { id, op } of this.journal.effects.list()) {
      if ('assignmentId' in op && op.assignmentId === a.id && op.kind !== 'stop') this.journal.cancel(id)
    }
    this.journal.enqueue(key('stop', a.id), { kind: 'stop', ...identity(t, a), reason })
  }
}
export class FakeOutbox implements Outbox {
  constructor(private journal: Journal) {}
  status(id: string) {
    return this.journal.receipts.get(id)?.status
  }
  send(message: OutboundMessage) {
    if (this.status(message.id)) return
    this.journal.receipts.put(message.id, { id: message.id, status: 'pending' })
    this.journal.enqueue(key('send', message.id), { kind: 'send', message })
  }
  withdraw(id: string) {
    const effectId = key('send', id)
    if (this.journal.effects.get(effectId)?.state !== 'queued') return
    this.journal.cancel(effectId)
    this.journal.receipts.put(id, { id, status: 'dropped' })
  }
}

// An absent receipt after a crash does not by itself prove an operation was never executed.
export type Lookup = { state: 'confirmed'; externalId: string } | { state: 'unknown' } | { state: 'absent' }
export interface Adapter {
  lookup(id: string): Lookup
  execute(id: string, op: External): string
}

