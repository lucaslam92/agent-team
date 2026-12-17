import { renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Store } from '@auto-dev/storage'
import { digest, requireThat } from '../intake/registry.ts'
import { directory } from '../execution/workspace.ts'
import type { Event, Node, Payload, State } from './contracts.ts'

function apply(previous: State | undefined, event: Event): State {
  const { payload: p, ticketId, seq } = event
  requireThat(
    event.schemaVersion === 1 &&
      p.type === event.type &&
      event.payloadRef === digest(p) &&
      seq === (previous?.lastSeq ?? 0) + 1 &&
      (!previous || previous.ticketId === ticketId),
    'INVALID_TEAM_EVENT',
  )
  if (p.type === 'planned') {
    requireThat(!previous && p.plan.schemaVersion === 1, 'INVALID_TEAM_EVENT')
    return {
      ticketId,
      assignmentId: p.assignmentId,
      triggerId: p.triggerId,
      planVersion: 1,
      lastSeq: seq,
      plan: p.plan,
      nodes: p.plan.tasks.map((task) => ({ task, status: 'pending' })),
      remaining: p.plan.budget,
      phase: 'working',
      locks: {},
    }
  }
  requireThat(previous, 'EVENT_GAP')
  const s = structuredClone(previous)
  s.lastSeq = seq
  if (p.type === 'replanned') {
    requireThat(s.phase !== 'cancelled' && p.plan.schemaVersion === 1, 'INVALID_TEAM_EVENT')
    s.plan = p.plan
    s.planVersion++
    s.triggerId = p.triggerId ?? s.triggerId
    s.nodes = p.plan.tasks.map((task): Node => {
      if (p.affected.includes(task.taskId)) return { task, status: 'pending' }
      const node = s.nodes.find((n) => n.task.taskId === task.taskId)
      requireThat(node && digest(node.task) === digest(task), 'INVALID_REUSE')
      return node
    })
    s.phase = 'working'
    delete s.reason
  } else if (p.type === 'cancelled') {
    s.phase = 'cancelled'
    for (const node of s.nodes) if (['pending', 'running'].includes(node.status)) node.status = 'cancelled'
  } else if (p.type === 'released') {
    delete s.locks[p.attemptId]
  } else {
    const node = s.nodes.find((n) => n.task.taskId === p.taskId)
    requireThat(node && s.phase !== 'cancelled', 'INVALID_TEAM_EVENT')
    if (p.type === 'started') {
      const m = p.attempt.manifest
      requireThat(
        node.status === 'pending' &&
          s.remaining > 0 &&
          m.taskId === p.taskId &&
          m.planVersion === s.planVersion &&
          m.revision === node.task.revision,
        'STALE_ATTEMPT',
      )
      node.attempt = p.attempt
      node.status = 'running'
      s.remaining -= node.task.budget
      s.locks[m.attemptId] = p.attempt.resources
    } else {
      requireThat(p.runId === node.attempt?.runId, 'STALE_ATTEMPT')
      if (node.attempt) delete s.locks[node.attempt.manifest.attemptId]
      if (p.type === 'failed') {
        node.status = 'failed'
        node.error = p.error
      } else {
        const { artifactId, digest: hash, ...data } = p.artifact
        requireThat(
          node.status === 'running' &&
            p.artifact.producerRun === p.runId &&
            p.artifact.owner === node.attempt?.manifest.attemptId &&
            hash === digest(data) &&
            artifactId === digest([ticketId, hash]) &&
            p.checks.length === node.task.requiredChecks.length &&
            p.checks.every(
              (c, i) =>
                c.checkId === node.task.requiredChecks[i] &&
                c.subjectDigest === hash &&
                c.criteriaVersion === digest(node.task.requiredChecks) &&
                c.verdict === 'pending' &&
                c.verifierRun === null &&
                c.evidenceRefs.includes(artifactId),
            ),
          'INVALID_ARTIFACT',
        )
        node.artifact = p.artifact
        node.checks = p.checks
        node.status = 'review'
      }
    }
    if (s.nodes.every((n) => n.status === 'review')) s.phase = 'review'
    const failed = s.nodes.find((n) => n.status === 'failed')
    if (failed) {
      s.phase = 'blocked'
      s.reason = failed.error
    }
  }
  return s
}

export function replay(events: Event[]) {
  let state: State | undefined
  for (const e of events) state = apply(state, e)
  requireThat(state, 'NO_PLAN')
  return state
}

function write(dir: string, name: string, value: unknown) {
  const tmp = join(dir, randomUUID())
  writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', {
    mode: 0o400,
    flag: 'wx',
  })
  renameSync(tmp, join(dir, name))
}

// The only authoritative history is in SQLite. Rebuilding never calls the Gateway or Core.
export class TeamJournal {
  private events
  readonly states
  private projected = new Map<string, number>()
  constructor(
    private store: Store,
    private root: string,
  ) {
    this.events = store.records<Event>('team_event')
    this.states = store.records<State>('team_state')
    const grouped = new Map<string, Event[]>()
    for (const e of this.events.list()) {
      if (!grouped.has(e.ticketId)) grouped.set(e.ticketId, [])
      grouped.get(e.ticketId)!.push(e)
    }
    for (const [id, events] of grouped) {
      const state = replay(events)
      if (digest(this.states.get(id) ?? null) !== digest(state)) this.states.put(id, state)
    }
  }
  history(id: string) {
    return this.events.list().filter((e) => e.ticketId === id)
  }
  record(id: string, actor: string, cause: string, payload: Payload) {
    requireThat(this.store.inTransaction(), 'TRANSACTION_REQUIRED')
    const before = this.states.get(id)
    const seq = (before?.lastSeq ?? 0) + 1
    const event: Event = {
      ticketId: id,
      schemaVersion: 1,
      seq,
      type: payload.type,
      payload,
      actor,
      causationId: cause,
      payloadRef: digest(payload),
      time: new Date().toISOString(),
    }
    const state = apply(before, event)
    this.events.put(id + '/' + seq, event)
    this.states.put(id, state)
    return state
  }
  project() {
    for (const state of this.states.list()) {
      const { ticketId: id, lastSeq } = state
      if (this.projected.get(id) === lastSeq) continue
      const root = directory(directory(this.root, 'tickets'), id)
      const events = this.history(id)
      const manifests = directory(root, 'manifests'),
        artifacts = directory(root, 'artifacts'),
        handoffs = directory(root, 'handoffs')
      for (const e of events) {
        const p = e.payload
        if (e.seq <= (this.projected.get(id) ?? 0)) continue
        if (p.type === 'started') {
          const m = p.attempt.manifest
          write(manifests, m.attemptId + '.json', { lastSeq: e.seq, ...m })
          write(handoffs, m.attemptId + '.json', { lastSeq: e.seq, inputs: m.handoffs })
        } else if (p.type === 'produced') {
          write(artifacts, p.artifact.artifactId + '.json', {
            lastSeq: e.seq,
            artifact: p.artifact,
            verification: p.checks,
          })
        }
      }
      write(root, 'events.jsonl', events.map((e) => JSON.stringify(e)).join('\n') + '\n')
      write(root, 'workflow.json', { lastSeq, planVersion: state.planVersion, ...state.plan })
      write(root, 'state.json', state)
      this.projected.set(id, lastSeq)
    }
  }
}
