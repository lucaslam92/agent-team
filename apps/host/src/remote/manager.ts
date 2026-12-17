import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import type { Store } from '@auto-dev/storage'
import type { Request as Command } from '../commands/protocol.ts'
import type { Delivery } from '../delivery/manager.ts'
import type { Candidate } from '../delivery/verify.ts'
import type { State } from '../team/contracts.ts'
import { sha } from '../execution/candidate.ts'
import { authorize, digest, requireThat, type Binding, type Config } from '../intake/registry.ts'
import { mutation, resolveTarget, type Action, type Target } from './policy.ts'
import { result } from './result.ts'
import { ssh, type Transport, type Request } from './ssh.ts'

type Run = {
  ticketId: string
  executionId: string
  projectId: string
  targetId: string
  endpoint: string
  taskId: string
  attemptId: string
  action: Action
  policy: string
  actor: string
  timeoutMs: number
  subject?: string
  artifact?: string
  commit?: string
  previous?: string
  state: 'queued' | 'running' | 'unknown' | 'failed' | 'succeeded'
  stopRequested?: string
  queuedAt: string
  startedAt?: string
  finishedAt?: string
  error?: string
  result?: ReturnType<typeof result>
}
const now = () => new Date().toISOString()
const active = (r: Run) => r.state !== 'succeeded' && r.state !== 'failed'

export class Remote {
  private runs
  private live = new Map<string, AbortController>()
  private pending = new Set<Promise<void>>()
  async shutdown() {
    for (const controller of this.live.values()) controller.abort()
    await Promise.allSettled(this.pending)
  }
  constructor(
    private store: Store,
    private root: string,
    private delivery: Delivery,
    private config: () => Config,
    private audit: (id: string, type: string, ref: string) => void,
    private transport: Transport = ssh(root),
  ) {
    this.runs = store.records<Run>('remote_run')
    // Only this host owns the database. An interrupted write may still be executing remotely.
    for (const r of this.runs.list()) if (r.state === 'running') this.lost(r)
  }
  history(id: string) {
    return this.runs.list().filter((r) => r.ticketId === id)
  }
  diagnostics() {
    return this.runs
      .list()
      .filter(active)
      .map(({ targetId, state, executionId }) => ({ targetId, state, executionId }))
  }
  private save(r: Run, event: string = r.state) {
    this.store.atomic(() => {
      this.runs.put(r.executionId, r)
      this.audit(r.ticketId, 'remote.' + event, r.executionId)
    })
  }
  private artifact(ticketId: string, subject: string, target: Target) {
    const a = this.delivery.status(ticketId)
    requireThat(
      a?.phase === 'delivered' && a.receipt && !a.warning && a.receipt.subjectDigest === subject,
      'NOT_APPROVED',
    )
    requireThat(a.integrity === 'confirmed', 'BUNDLE_CHANGED')
    const bytes = readFileSync(join(this.root, 'deliveries', a.receipt.key, 'input.json'), 'utf8')
    requireThat(sha(bytes) === a.receipt.artifacts['input.json'], 'BUNDLE_CHANGED')
    const c: Candidate = JSON.parse(bytes)
    const patch = c.subject.patches.find((p) => p.repo === target.repo && p.path === target.file)
    const file = c.files.find((f) => f.repo === target.repo)
    requireThat(
      patch && file && sha(file.text) === patch.fileDigest && digest(c.subject) === subject,
      'INVALID_ARTIFACT',
    )
    return { artifact: patch.fileDigest, commit: patch.base, text: file.text }
  }
  queue(c: Config, b: Binding, { args: a, requestId }: Command) {
    const ticketId = a.ticketId!,
      action = a.action!,
      targetId = a.target!
    const t = resolveTarget(c, b, targetId, action)
    const endpoint = digest([t.host, t.port, t.user])
    requireThat(
      !this.runs.list().some((r) => active(r) && (r.targetId === targetId || r.endpoint === endpoint)),
      'TARGET_LOCKED',
    )
    const team = this.store.records<State>('team_state').get(ticketId)
    const node = team?.nodes.find((n) => n.task.repo === t.repo && n.task.writeSet.length)
    requireThat(node?.attempt && node.artifact, 'NO_ARTIFACT')
    const r: Run = {
      ticketId,
      executionId: digest([ticketId, requestId]),
      action,
      targetId,
      endpoint,
      actor: 'uid-' + process.getuid!(),
      projectId: b.projectId,
      taskId: node.task.taskId,
      attemptId: node.attempt.manifest.attemptId,
      policy: digest(b.remote),
      timeoutMs: t.timeout_ms,
      state: 'queued',
      queuedAt: now(),
      subject: a.subject,
      previous: a.previous,
    }
    if (action === 'rollback') {
      const original = this.runs.get(a.deployment!)
      requireThat(
        original?.ticketId === ticketId &&
          original.targetId === targetId &&
          original.action === 'deploy' &&
          original.result?.applied &&
          original.result.before,
        'ROLLBACK_DENIED',
      )
      r.artifact = original.result.before
      r.previous = original.executionId
      r.subject = original.subject
    } else if (a.subject) {
      const { artifact, commit } = this.artifact(ticketId, a.subject, t)
      r.artifact = artifact
      r.commit = commit
      if (action === 'deploy')
        requireThat(
          this.history(ticketId).some(
            (x) =>
              x.targetId === targetId &&
              x.action === 'transfer' &&
              x.state === 'succeeded' &&
              x.artifact === artifact &&
              x.subject === a.subject,
          ),
          'TRANSFER_REQUIRED',
        )
    }
    this.save(r)
    return { ticketId, executionId: r.executionId }
  }
  stop(ticketId: string, executionId: string) {
    const r = this.runs.get(executionId)
    requireThat(
      r?.ticketId === ticketId && r.state === 'running' && this.live.has(executionId),
      'NOT_RUNNING',
    )
    this.save({ ...r, stopRequested: now() }, 'stop_requested')
    return { ticketId, executionId }
  }
  private lost(r: Run) {
    if (mutation(r.action)) this.save({ ...r, state: 'unknown', error: 'RECONCILIATION_REQUIRED' })
    else this.save({ ...r, state: 'failed', error: 'REMOTE_UNAVAILABLE', finishedAt: now() })
  }
  drain(reconcile = false) {
    for (const r of this.runs.list()) {
      const controller = this.live.get(r.executionId)
      if (controller) {
        if (r.stopRequested) controller.abort()
        continue
      }
      const lookup = r.state === 'unknown'
      if (lookup ? !reconcile : r.state !== 'queued') continue
      let target: Target
      const request: Request = {
        executionId: r.executionId,
        projectId: r.projectId,
        targetId: r.targetId,
        action: r.action,
        previous: r.previous,
        artifact: r.artifact,
        lookup,
      }
      try {
        const c = this.config()
        const b = this.store.records<Binding>('binding').get(r.ticketId)!
        authorize(c, b)
        target = resolveTarget(c, b, r.targetId, r.action)
        if (!lookup && (r.action === 'deploy' || r.action === 'transfer')) {
          requireThat(
            c.engine_enabled && c.team_enabled && !this.store.records('control').get('paused'),
            'PAUSED',
          )
          const file = this.artifact(r.ticketId, r.subject!, target)
          requireThat(file.artifact === r.artifact, 'INVALID_ARTIFACT')
          if (r.action === 'transfer') request.upload = Buffer.from(file.text).toString('base64')
        }
      } catch {
        if (!lookup) this.save({ ...r, state: 'failed', error: 'PREFLIGHT_FAILED', finishedAt: now() })
        else this.audit(r.ticketId, 'remote.reconcile_denied', r.executionId)
        continue
      }
      const run: Run = { ...r, state: 'running', stopRequested: undefined, startedAt: r.startedAt ?? now() }
      this.save(run, lookup ? 'reconciling' : 'running')
      const nextController = new AbortController()
      this.live.set(r.executionId, nextController)
      const work = this.execute(run, target, request, nextController)
      this.pending.add(work)
      work.then(
        () => this.pending.delete(work),
        () => {
          this.pending.delete(work)
          console.error('REMOTE_STORAGE_ERROR')
        },
      )
    }
  }
  private async execute(r: Run, target: Target, q: Request, controller: AbortController) {
    let next: Run
    try {
      const reply = await this.transport(target, q, controller.signal)
      const evidence = result(reply, q)
      next = {
        ...r,
        result: evidence,
        state: evidence.error ? 'failed' : 'succeeded',
        error: evidence.error,
        finishedAt: now(),
      }
    } catch {
      this.lost(this.runs.get(r.executionId)!)
      return
    } finally {
      this.live.delete(r.executionId)
    }
    this.save(next)
  }
}
