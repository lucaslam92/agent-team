import { Engine, key, latestAssignment, type Ticket } from '@auto-dev/core'
import { Journal, type Effect, type Store } from '@auto-dev/storage'
import { authorize, digest, requireThat, type Binding, type Config } from '../intake/registry.ts'
import { TeamRuntime } from '../team/runtime.ts'
import { AdvisoryRouter } from '../intake/advisory.ts'
import { Gateway, active, type Run } from '../gateway/gateway.ts'
import { proposal } from '../gateway/adapters.ts'
import type { Receipt } from '../gateway/supervisor.ts'
import type { EngineName, Provider } from '../intake/registry.ts'
import { replace, sha, snapshot } from './candidate.ts'
import { checkTools, prepare, simulate, type Workspace } from './workspace.ts'

export type Artifact = {
  id: string
  ticketId: string
  assignmentId: string
  triggerId: string
  bindingId: string
  baseCommit?: string
  runId?: string
  result: ReturnType<typeof simulate>
}
type Lease = { resource: string; owner: string | null }
export class Resources {
  private rows
  constructor(private store: Store) {
    this.rows = store.records<Lease>('resource_lock')
  }
  acquire(owner: string, resources: string[]) {
    this.store.atomic(() => {
      for (const resource of [...resources].sort()) {
        const holder = this.rows.get(resource)?.owner
        requireThat(!holder || holder === owner, 'RESOURCE_BUSY')
        this.rows.put(resource, { resource, owner })
      }
    })
  }
  release(owner: string) {
    for (const row of this.rows.list()) {
      if (row.owner === owner) this.rows.put(row.resource, { ...row, owner: null })
    }
  }
}

type Job = Extract<Effect['op'], { kind: 'start' | 'deliver' }>
type Audit = (ticketId: string, type: string, ref?: string) => void
export class Dispatcher {
  readonly team
  readonly router
  readonly attempts
  readonly resources
  readonly workspaces
  readonly artifacts
  constructor(
    private store: Store,
    private state: string,
    private engine: Engine,
    private journal: Journal,
    private config: () => Config,
    private audit: Audit,
    readonly gateway = new Gateway(store, state),
  ) {
    this.router = new AdvisoryRouter(store, gateway, config)
    this.attempts = store.records<{ engine: Provider; artifact?: string }>('attempt')
    this.resources = new Resources(store)
    this.team = new TeamRuntime(store, state, engine, gateway, this.resources, config, audit)
    this.workspaces = store.records<Workspace>('workspace')
    this.artifacts = store.records<Artifact>('artifact')
  }
  private finish(row: Effect, state: Effect['state'] = 'done') {
    this.journal.effects.put(row.id, { ...row, state })
  }
  private dispatch(row: Effect, paused: boolean) {
    const op = row.op
    if (op.kind === 'assess') return // synchronous local router owns these
    if (op.kind === 'stop') {
      if (!this.team.stop(op.ticketId, op.assignmentId)) return
      if (!this.gateway.cancel(op.assignmentId)) return
      this.resources.release(op.assignmentId)
      this.audit(op.ticketId, 'resources.released', op.assignmentId)
      return this.finish(row)
    }
    const id = op.kind === 'send' ? op.message.ticketId! : op.ticketId
    const ticket = this.store.tickets.get(id)!
    const b = this.store.records<Binding>('binding').get(id)!
    if (ticket.ended) return this.finish(row, 'cancelled')
    const config = this.config()
    const provider = this.selected(ticket, b)
    const p = authorize(config, b, provider)
    if (op.kind === 'send') {
      const m = op.message
      requireThat(
        m.channel.address.binding === b.bindingId &&
          m.channel.source === 'local' &&
          this.store.threads.get('local:' + m.channel.thread)?.subscriptions.includes(id),
        'SCOPE_DENIED',
      )
      // The local mailbox and receipt commit together. No remote side effects.
      this.journal.receipts.put(m.id, { id: m.id, status: 'sent', externalId: m.id })
      this.audit(id, 'outbox.sent', m.id)
      return this.finish(row)
    }
    if (paused || !config.engine_enabled) return
    const a = latestAssignment(ticket)!
    if (b.team && !config.team_enabled) return
    if (provider !== 'fake' && row.state === 'claimed') return
    if (
      a.id !== op.assignmentId ||
      a.state !== (op.kind === 'start' ? 'pending' : 'running') ||
      (op.kind === 'deliver' && !ticket.undelivered.includes(op.inputId))
    )
      return this.finish(row, 'cancelled')
    if (op.kind === 'deliver' && ticket.undelivered[0] !== op.inputId) return
    if (b.team) {
      try {
        this.store.atomic(() => {
          if (op.kind === 'start') this.team.start(ticket, b, a.id)
          else if (!this.team.follow(ticket, op.inputId)) return
          this.finish(row)
        })
      } catch (error) {
        const reason = (error as Error).message
        const summary = /^[A-Z_]+$/.test(reason) ? reason : 'TEAM_SETUP_FAILED'
        this.store.atomic(() => {
          this.engine.report(id, { state: 'blocked', summary })
          if (op.kind === 'deliver') this.engine.deliveryFailed(id, a.id, summary)
          this.audit(id, 'team.blocked', summary)
          this.finish(row, 'cancelled')
        })
      }
      return
    }
    if (
      provider !== 'fake' &&
      (!this.gateway.capacity(id) ||
        (op.kind === 'deliver' && ticket.delivery) ||
        a.report?.state === 'failed')
    )
      return
    if (provider === 'fake') this.finish(row, 'claimed')
    try {
      if (p) checkTools([...b.tools, ...p.required_tools])
      if (provider !== 'fake') return this.launch(ticket, b, op, row, provider)
      this.run(ticket, b, op)
      this.finish(row)
    } catch (error) {
      const reason = error instanceof Error ? error.message.split(':')[0]! : 'FAILED'
      const safe = /^[A-Z_]+(?: [\w.,+-]+)?$/.test(reason) ? reason : 'WORKSPACE_FAILED'
      if (provider !== 'fake' || op.kind === 'start')
        this.engine.report(id, { state: 'failed', summary: safe })
      if (op.kind === 'deliver') this.engine.deliveryFailed(id, a.id, safe)
      this.audit(id, 'execution.failed', safe)
      this.finish(row, 'cancelled')
    }
  }

  private run(t: Ticket, b: Binding, op: Job) {
    const owner = op.assignmentId
    const first = op.kind === 'start'
    let workspace = this.workspaces.get(owner)
    if (first) {
      this.resources.acquire(owner, [key(t.id, b.identity ?? 'personal')])
      workspace = prepare(this.state, b, t.id, owner)
      this.workspaces.put(owner, workspace)
    }
    requireThat(workspace, 'RECONCILIATION_REQUIRED')
    const input = !first && t.inputs.find((i) => i.id === op.inputId)
    const triggerId = input && input.kind === 'trigger' ? input.triggerId : t.origin.triggerId
    const trigger = this.store.triggers.get(triggerId)!
    requireThat(trigger.meta.binding === b.bindingId, 'SCOPE_DENIED')
    authorize(this.config(), b)
    const result = simulate(workspace, trigger.text, trigger.meta.file as string | undefined)
    authorize(this.config(), b)
    const content = {
      ticketId: t.id,
      assignmentId: owner,
      triggerId,
      bindingId: b.bindingId,
      baseCommit: b.baseCommit,
      result,
    }
    const id = digest(content)
    this.store.atomic(() => {
      if (!this.artifacts.get(id)) this.artifacts.put(id, { id, ...content })
      if (first) this.engine.assignmentStarted(t.id, owner)
      else {
        this.engine.inputsDelivered(t.id, owner, [op.inputId])
        this.engine.inputsRead(t.id, [op.inputId])
      }
      this.engine.report(t.id, { state: 'waiting', summary: result.summary, answers: triggerId })
      this.engine.reply({ purpose: 'answer', ticketId: t.id, triggerId, text: 'fake · ' + result.summary })
      this.audit(t.id, 'artifact.archived', id)
    })
  }

  selected(t: Ticket, b: Binding): EngineName {
    return this.attempts.get(latestAssignment(t)!.id)?.engine ?? b.engine ?? 'fake'
  }

  retry(t: Ticket, b: Binding, target?: EngineName) {
    requireThat(!this.gateway.history(t.id).some(active), 'RECONCILIATION_REQUIRED')
    const previous = this.selected(t, b)
    const engine = target ?? previous
    if (target) {
      requireThat(previous !== 'fake' && target !== 'fake' && target !== previous, 'UNSUPPORTED')
      const error = t.delivery?.error ?? latestAssignment(t)?.report?.summary
      requireThat(
        !['AUTH_DENIED', 'SCOPE_DENIED', 'QUOTA_EXCEEDED', 'AUTH_REQUIRED'].includes(error ?? ''),
        'TAKEOVER_DENIED',
      )
      authorize(this.config(), b, target)
    }
    const last = this.artifacts
      .list()
      .filter((a) => a.ticketId === t.id)
      .at(-1)
    if (last && engine !== 'fake') this.verified(b, last)
    const next = this.engine.retryTicket(t.id)
    if (engine !== 'fake') {
      this.attempts.put(latestAssignment(next)!.id, { engine, artifact: last?.id })
      if (target) this.audit(t.id, 'handoff.created', last?.id)
    }
  }

  private verified(b: Binding, artifact: Artifact) {
    const { id, ...data } = artifact
    requireThat(
      digest(data) === id && data.bindingId === b.bindingId && data.baseCommit === b.baseCommit,
      'RECONCILIATION_REQUIRED',
    )
    const content = snapshot(this.workspaces.get(data.assignmentId)!, b)
    requireThat(sha(content) === data.result.sha256, 'RECONCILIATION_REQUIRED')
    return content
  }

  private launch(t: Ticket, b: Binding, op: Job, row: Effect, engine: Provider) {
    const owner = op.assignmentId
    this.resources.acquire(owner, [key(t.id, b.identity!)])
    const ws = prepare(this.state, b, t.id, owner)
    this.workspaces.put(owner, ws)
    const prior = this.artifacts.list().filter((x) => x.ticketId === t.id && x.bindingId === b.bindingId)
    const last = prior.at(-1)
    let file = snapshot(ws, b)
    if (last) {
      const content = this.verified(b, last)
      if (op.kind === 'start') {
        requireThat(this.attempts.get(owner)?.artifact === last.id, 'RECONCILIATION_REQUIRED')
        if (file !== content) {
          // Seed only a clean new checkout or recognize an already seeded one.
          requireThat(
            sha(file) === this.gateway.history(t.id).find((r) => r.runId === prior[0]!.runId)?.before,
            'RECONCILIATION_REQUIRED',
          )
          replace(ws, b, sha(file), content)
          file = content
        }
      }
    }
    const inputId = op.kind === 'deliver' ? op.inputId : last ? t.undelivered[0] : undefined
    const input = t.inputs.find((i) => i.id === inputId)
    requireThat(!inputId || input?.kind === 'trigger', 'INVALID_INPUT')
    const triggerId = input?.kind === 'trigger' ? input.triggerId : t.origin.triggerId
    const trigger = this.store.triggers.get(triggerId)!
    requireThat(trigger.meta.binding === b.bindingId, 'SCOPE_DENIED')
    const prompt = JSON.stringify({
      instruction:
        'No tools. Return summary and replacement. ' +
        (b.writable
          ? 'For a change return the entire new file, otherwise an empty replacement.'
          : 'Read only. Return empty replacement.'),
      previousRequests: prior.map((a) => this.store.triggers.get(a.triggerId)!.text),
      completed: last && {
        artifact: last.id,
        sha256: last.result.sha256,
        effects: 'local file only; do not repeat',
      },
      request: trigger.text,
      path: b.target,
      file,
    })
    authorize(this.config(), b, engine)
    this.gateway.launch(
      {
        kind: 'worker',
        ticketId: t.id,
        assignmentId: owner,
        bindingId: b.bindingId,
        effectId: row.id,
        triggerId,
        inputId,
        engine,
        manifest: ws.manifest,
        before: sha(file),
      },
      prompt,
      (runId) => {
        const current = this.config()
        requireThat(current.engine_enabled, 'ENGINE_DISABLED')
        authorize(current, b, engine)
        this.finish(row, 'claimed')
        if (op.kind === 'start') this.engine.assignmentStarted(t.id, owner)
        this.audit(t.id, 'run.launching', runId)
      },
    )
  }

  private complete(r: Run, receipt: Receipt) {
    if (r.kind === 'team') return this.team.complete(r, receipt)
    if (r.kind === 'router') return this.router.complete(r, receipt)
    const id = r.ticketId
    const ticket = this.store.tickets.get(id)!
    const a = latestAssignment(ticket)!
    const b = this.store.records<Binding>('binding').get(id)!
    const row = this.journal.effects.get(r.effectId)!
    const op = row.op
    if (ticket.ended || a.id !== r.assignmentId || a.state !== 'running' || r.state === 'cancelling') {
      this.audit(id, 'run.stale', r.runId)
      if (row.state === 'claimed') this.finish(row, 'cancelled')
      return 'cancelled' as const
    }
    requireThat(
      (op.kind === 'start' || op.kind === 'deliver') &&
        op.assignmentId === a.id &&
        op.ticketId === id &&
        row.state === 'claimed' &&
        r.bindingId === b.bindingId &&
        this.selected(ticket, b) === r.engine &&
        (!r.inputId ||
          (ticket.undelivered[0] === r.inputId &&
            ticket.inputs.some(
              (i) => i.id === r.inputId && i.kind === 'trigger' && i.triggerId === r.triggerId,
            ))),
      'IDENTITY_CONFLICT',
    )
    authorize(this.config(), b, r.engine)
    if (!receipt.error && !b.writable && receipt.result?.replacement) receipt.error = 'SCOPE_DENIED'
    if (receipt.error) {
      this.engine.report(id, { state: 'failed', summary: receipt.error })
      if (r.inputId) this.engine.deliveryFailed(id, a.id, receipt.error)
      this.finish(row, 'cancelled')
      this.audit(id, 'run.failed', receipt.error)
      return 'failed' as const
    }
    requireThat(receipt.code === 0 && receipt.events.at(-1)?.kind === 'run.finished', 'INVALID_RESULT')
    const { summary, replacement } = proposal(receipt.result)
    const ws = prepare(this.state, b, id, a.id)
    requireThat(ws.manifest === r.manifest, 'IDENTITY_CONFLICT')
    if (replacement) replace(ws, b, r.before, replacement)
    const content = snapshot(ws, b)
    requireThat(sha(content) === (replacement ? sha(replacement) : r.before), 'RECONCILIATION_REQUIRED')
    const data = {
      ticketId: id,
      assignmentId: a.id,
      bindingId: b.bindingId,
      runId: r.runId,
      triggerId: r.triggerId,
      baseCommit: b.baseCommit,
      result: { summary, sha256: sha(content), bytes: Buffer.byteLength(content) },
    }
    const hash = digest(data)
    this.artifacts.put(hash, { id: hash, ...data })
    if (r.inputId) {
      this.engine.inputsDelivered(id, a.id, [r.inputId])
      this.engine.inputsRead(id, [r.inputId])
    }
    this.engine.report(id, { state: 'waiting', summary, answers: r.triggerId })
    this.engine.reply({
      purpose: 'answer',
      ticketId: id,
      triggerId: r.triggerId,
      text: r.engine + ' · ' + summary,
    })
    this.engine.turnEnded(id, a.id)
    this.finish(row)
    this.audit(id, 'artifact.archived', hash)
    return 'succeeded' as const
  }

  drain(paused: boolean) {
    this.router.drain(paused)
    this.gateway.poll((r, receipt) => this.complete(r, receipt))
    // The fake child only writes a fresh scratch file. A claimed job without a
    // committed artifact can be repeated using the verified workspace manifest.
    const visited = new Set<string>()
    // A start can enqueue deliveries, and each delivery can enqueue a reply.
    // Examine each operation at most once even if it has to wait for a resume.
    for (;;) {
      const rows = this.journal.effects
        .list()
        .filter((e) => !visited.has(e.id) && (e.state === 'queued' || e.state === 'claimed'))
      if (!rows.length) return this.team.drain(paused)
      for (const row of rows) {
        visited.add(row.id)
        if (row.op.kind === 'start' || row.op.kind === 'deliver') this.dispatch(row, paused)
        else this.store.atomic(() => this.dispatch(row, paused))
      }
    }
  }
}
