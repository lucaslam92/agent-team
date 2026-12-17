import { Engine, canRetry, key, latestAssignment, ticketStage, type Trigger } from '@auto-dev/core'
import { FakeAssessor, FakeExecutor, FakeOutbox, Journal, type Store } from '@auto-dev/storage'
import {
  authorize,
  digest,
  load,
  project,
  requireThat,
  rights,
  type Binding,
  type Config,
} from '../intake/registry.ts'
import { bind, issueThread, resolveScope, type Intake } from '../intake/router.ts'
import { checkTools, inspect } from '../execution/workspace.ts'
import { capabilities } from '../gateway/adapters.ts'
import { active, type Gateway } from '../gateway/gateway.ts'
import { discover } from '../team/worker.ts'
import { replay } from '../team/journal.ts'
import { Dispatcher } from '../execution/dispatcher.ts'
import { Remote } from '../remote/manager.ts'
import type { Transport } from '../remote/ssh.ts'
import { Delivery } from '../delivery/manager.ts'
import { parse, readOnly, type Args, type Request } from './protocol.ts'

type Receipt = { signature: string; result: ChangeResult }
type ChangeResult =
  | { entryId: string; commit?: string }
  | { evalId: string }
  | { ticketId: string; executionId?: string }
  | { paused: boolean }
  | { reconciled: true }
  | {
      intakeId: string
      state: Intake['state']
      ticketId: string | null
      candidates: string[]
      reason?: string
    }
type Event = { ticketId: string; seq: number; type: string; at: string; ref?: string }
const now = () => new Date().toISOString()
const actor = 'uid-' + process.getuid!()

export class Host {
  private readonly remote
  private readonly delivery
  private readonly engine
  private readonly journal
  private readonly dispatcher
  private readonly bindings
  private readonly inbox
  private readonly commands
  private readonly control
  private readonly audit
  private routing?: { binding: Binding; triggerId: string }
  constructor(
    private store: Store,
    private state: string,
    private file: string,
    gateway?: Gateway,
    transport?: Transport,
  ) {
    this.bindings = store.records<Binding>('binding')
    this.inbox = store.records<Intake>('inbox')
    this.commands = store.records<Receipt>('command_receipt')
    this.control = store.records<boolean>('control')
    this.audit = store.records<Event>('audit')
    const journal = (this.journal = new Journal(store))
    this.engine = new Engine({
      repo: store,
      assessor: new FakeAssessor(journal),
      executor: new FakeExecutor(journal),
      outbox: new FakeOutbox(journal),
      scope: { scope: () => ({ listened: true, observed: false }) },
      policy: () => ({
        version: this.routing?.binding.policyDigest ?? 'inactive',
        paused: this.paused(),
        evalTimeoutMs: 60000,
        gate: (t) =>
          this.routing?.triggerId === t.id && t.actor.id === actor && t.human
            ? { admissible: true, strength: 'explicit', basis: { via: 'addressed', addressed: 'direct' } }
            : { admissible: false, reason: 'notAllowed' },
        admitsInferred: () => false,
        revalidate: () => false,
      }),
      prepareTicket: (t) => {
        const r = this.routing
        requireThat(
          r && t.origin.triggerIds.length === 1 && t.origin.triggerId === r.triggerId,
          'SCOPE_DENIED',
        )
        this.bindings.put(t.id, r.binding)
        return t
      },
      emit: (e) => {
        if ('ticketId' in e.data) this.log(e.data.ticketId, e.type)
      },
    })
    this.dispatcher = new Dispatcher(
      store,
      state,
      this.engine,
      journal,
      () => load(file),
      this.log.bind(this),
      gateway,
    )
    this.delivery = new Delivery(
      store,
      state,
      this.engine,
      this.dispatcher,
      () => load(file),
      this.log.bind(this),
    )
    this.remote = new Remote(store, state, this.delivery, () => load(file), this.log.bind(this), transport)
    this.recover()
  }
  async shutdown() {
    await this.remote.shutdown()
  }
  private log(ticketId: string, type: string, ref?: string) {
    const seq = this.audit.list().length + 1
    this.audit.put(String(seq), { ticketId, seq, type, at: now(), ref })
  }
  private paused() {
    return !!this.control.get('paused')
  }

  private scope(c: Config, ticketId: string, a: Args) {
    const b = this.bindings.get(ticketId)
    requireThat(
      b &&
        (!a.project || b.projectId === a.project) &&
        (!a.personal || !b.repo) &&
        (!a.repo || a.repo === b.repo?.id || b.team?.repositories.some((r) => r.repo.id === a.repo)),
      'SCOPE_DENIED',
    )
    authorize(c, b, this.dispatcher.selected(this.store.tickets.get(ticketId)!, b))
    return b
  }
  private reconcile(c: Config) {
    for (const t of this.store.tickets.open()) {
      try {
        this.scope(c, t.id, {})
      } catch (e) {
        if (!(e instanceof Error) || !['SCOPE_DENIED', 'BINDING_CHANGED'].includes(e.message)) throw e
        this.store.atomic(() => {
          this.engine.stopTicket(t.id, 'authorization revoked')
          this.log(t.id, 'binding.revoked', e.message)
        })
      }
    }
  }
  recover(reconcileRemote = false) {
    const c = load(this.file)
    this.reconcile(c)
    this.remote.drain(reconcileRemote)
    this.dispatcher.drain(this.paused())
    if (this.paused() || !c.engine_enabled) return
    for (const item of this.inbox.list()) {
      if (item.state !== 'bound') continue
      try {
        this.store.atomic(() => this.route(load(this.file), item))
      } catch (e) {
        const code = (e as Error).message
        if (
          ![
            'SCOPE_DENIED',
            'BINDING_CHANGED',
            'TICKET_STOPPED',
            'THREAD_CONFLICT',
            'RETRY_REQUIRED',
          ].includes(code)
        )
          throw e
        this.inbox.put(item.intakeId, { ...item, state: 'refused', reason: code })
      }
      this.dispatcher.drain(false)
    }
    this.delivery.drain()
  }

  private route(c: Config, item: Intake) {
    const b = item.binding!,
      thread = item.thread ?? b.thread
    if (item.ticketId) this.scope(c, item.ticketId, item.args)
    else authorize(c, b)
    const subscribers = this.store.threads.get('local:' + thread)?.subscriptions ?? []
    let ticketId = item.ticketId
    for (const id of subscribers) {
      const other = this.scope(c, id, {})
      requireThat(other.bindingId === b.bindingId && (!ticketId || id === ticketId), 'THREAD_CONFLICT')
      ticketId = id
    }
    if (ticketId) {
      const ticket = this.store.tickets.get(ticketId)!
      requireThat(!ticket.ended, 'TICKET_STOPPED')
      if (item.args.engine)
        requireThat(this.dispatcher.selected(ticket, b) === item.args.engine, 'THREAD_CONFLICT')
      requireThat(!canRetry(ticket), 'RETRY_REQUIRED')
      requireThat(this.scope(c, ticketId, item.args).bindingId === b.bindingId, 'SCOPE_DENIED')
    }
    const trigger: Trigger = {
      source: 'local',
      actor: { source: 'local', id: actor },
      human: true,
      addressed: 'direct',
      at: now(),
      text: item.args.objective!,
      id: key('trigger', b.bindingId, item.intakeId),
      threads: [{ source: 'local', id: thread }],
      meta: { binding: b.bindingId, file: item.args.file },
      channel: { source: 'local', thread, address: { binding: b.bindingId, thread, actor } },
    }
    this.routing = { binding: b, triggerId: trigger.id }
    try {
      this.engine.receive(trigger)
      if (ticketId && !subscribers.length) this.engine.attach(ticketId, trigger.id)
      if (!ticketId) {
        this.engine.evaluateDue()
        const candidate = this.engine.candidate(trigger.id)
        requireThat(
          candidate &&
            candidate.policyVersion === b.policyDigest &&
            candidate.strength === 'explicit' &&
            candidate.triggers.length === 1 &&
            candidate.triggers[0]!.id === trigger.id,
          'ROUTING_CONFLICT',
        )
        const { evalId } = candidate
        this.engine.candidateDelivered(evalId)
        const decision = this.engine.decide(trigger.id, {
          evalId,
          kind: 'accept',
          scope: b.bindingId,
          title: trigger.text.slice(0, 80),
          reason: 'authorized local command',
          acknowledgement: 'accepted',
        })
        ticketId = decision.ticketId
      }
      requireThat(ticketId, 'ROUTING_CONFLICT')
      this.log(ticketId, 'intake.routed', item.intakeId)
      this.inbox.put(item.intakeId, { ...item, state: 'routed', ticketId })
    } finally {
      this.routing = undefined
    }
  }

  private accept(c: Config, req: Request) {
    const { op, requestId, args: a } = req
    const origin = a.ticketId ?? a.source ?? a.project ?? 'local'
    const intakeId =
      op === 'clarify'
        ? a.intakeId!
        : key(actor, op, origin, a.repo ?? '', a.issue ?? '', a.eventId ?? requestId)
    const old = this.inbox.get(intakeId)
    const signature = digest([op, a])
    if (old && op !== 'clarify') {
      requireThat(old.signature === signature, 'EVENT_CONFLICT')
      if (old.ticketId) this.scope(c, old.ticketId, old.args)
      else if (old.binding) authorize(c, old.binding)
      return () => this.summary(old, c)
    }
    if (op === 'clarify') {
      requireThat(old?.state === 'needs_clarification', 'ALREADY_RESOLVED')
      requireThat(!old.args.source || !a.source || a.source === old.args.source, 'SCOPE_DENIED')
    }
    const args = old ? { ...old.args, alias: undefined, project: undefined, repo: undefined, ...a } : a
    let b: Binding | undefined, thread: string | undefined
    if (args.ticketId) {
      b = this.scope(c, args.ticketId, args)
      this.delivery.unlocked(args.ticketId)
      requireThat(!this.store.tickets.get(args.ticketId)!.ended, 'TICKET_STOPPED')
      if (args.issue) {
        requireThat(b.repo, 'SCOPE_DENIED')
        thread = issueThread(b.projectId, b.repo.id, args.issue)
      }
    } else {
      requireThat(c.accept_new, 'ACCEPT_DISABLED')
      const known = this.inbox
        .list()
        .flatMap((i) =>
          i.binding && i.state !== 'refused' ? [{ ...i.binding, thread: i.thread ?? i.binding.thread }] : [],
        )
      b = bind(this.state, c, intakeId, args, known)
      if (b) {
        authorize(c, b)
        requireThat(!args.file || b.repo?.read_files.includes(args.file), 'SCOPE_DENIED')
      }
    }
    if (op === 'clarify') requireThat(b, 'NEEDS_CLARIFICATION')
    const item: Intake = {
      intakeId,
      signature: old?.signature ?? signature,
      args,
      binding: b,
      thread,
      ticketId: args.ticketId,
      candidates: b ? [] : resolveScope(c, args).candidates,
      state: b ? 'bound' : 'needs_clarification',
    }
    return () => {
      if (b?.repo) {
        const revisions = this.store.records('revision')
        if (!revisions.get(b.configRevision)) revisions.put(b.configRevision, project(c, b.projectId))
      }
      this.inbox.put(intakeId, item)
      if (b && !this.paused() && c.engine_enabled) this.route(c, item)
      return this.summary(this.inbox.get(intakeId)!, c)
    }
  }
  private summary(i: Intake, c: Config) {
    return {
      intakeId: i.intakeId,
      state: i.state,
      ticketId: i.ticketId ?? null,
      reason: i.reason,
      candidates: i.candidates.filter((id) => resolveScope(c, {}).candidates.includes(id)),
    }
  }
  private change(c: Config, req: Request): () => ChangeResult {
    const { op, args: a } = req
    if (['submit', 'send', 'attach', 'clarify'].includes(op)) return this.accept(c, req)
    return () => {
      if (op === 'knowledge-index') return this.dispatcher.team.knowledge.index(c, a, actor)
      if (op === 'knowledge-retire') return this.dispatcher.team.knowledge.retire(c, a, actor)
      if (op === 'pause' || op === 'resume') {
        this.control.put('paused', op === 'pause')
        return { paused: this.paused() }
      }
      if (op === 'suggest') {
        requireThat(c.accept_new, 'ACCEPT_DISABLED')
        requireThat(a.engine && a.engine !== 'fake', 'UNSUPPORTED')
        return this.dispatcher.router.request(a.project!, a.engine, a.objective!)
      }
      if (op === 'withdraw') return this.dispatcher.router.withdraw(a.evalId!)
      if (op === 'reconcile') return { reconciled: true }
      const id = a.ticketId!
      const binding = this.scope(c, id, a)
      if (op !== 'pr-fact') this.delivery.unlocked(id)
      if (op === 'remote-stop') return this.remote.stop(id, a.executionId!)
      if (op === 'remote') {
        if (a.action === 'deploy' || a.action === 'transfer')
          requireThat(!this.paused() && c.engine_enabled && c.team_enabled, 'PAUSED')
        return this.remote.queue(c, binding, req)
      }
      if (op === 'verify') this.delivery.check(id, a.expectedVersion!)
      else if (op === 'deliver') this.delivery.queue(id, a.expectedVersion!, a.subject!)
      else if (op === 'pr-fact') {
        requireThat(binding.team, 'NO_PLAN')
        this.delivery.fact(a)
      } else if (op === 'replan')
        this.dispatcher.team.replan(id, a.expectedVersion!, a.reason!, a.changes!, req.requestId)
      else if (op === 'cancel') this.engine.stopTicket(id)
      else {
        requireThat(!binding.team, 'REPLAN_REQUIRED')
        requireThat(canRetry(this.store.tickets.get(id)!), 'NOT_RETRYABLE')
        this.dispatcher.retry(this.store.tickets.get(id)!, binding, a.engine)
      }
      return { ticketId: id }
    }
  }
  private query(c: Config, { op, args: a }: Request) {
    if (op === 'next') {
      project(c, a.project!)
      const steps = []
      for (const ticket of this.store.tickets.open()) {
        const b = this.bindings.get(ticket.id)
        if (!b?.team || b.projectId !== a.project) continue
        try {
          this.scope(c, ticket.id, a)
        } catch (err) {
          if (err instanceof Error && ['SCOPE_DENIED', 'BINDING_CHANGED'].includes(err.message)) continue
          throw err
        }
        steps.push(this.delivery.next(ticket, b, c))
      }
      return steps
    }
    if (op === 'knowledge-search') return this.dispatcher.team.knowledge.search(c, a)
    if (op === 'knowledge-list') return this.dispatcher.team.knowledge.list(c, a)
    if (op === 'suggestion') return this.dispatcher.router.status(a.evalId!)
    if (op === 'capabilities') return capabilities
    if (op === 'doctor')
      return {
        actor,
        paused: this.paused(),
        accept_new: c.accept_new,
        engine_enabled: c.engine_enabled,
        engine: 'fake',
        team_enabled: c.team_enabled,
        delivery: this.delivery.diagnostics(),
        remote: this.remote.diagnostics(),
        skills: c.team_enabled ? discover() : [],
        realWrites:
          c.permissions.allow.includes('model.write') && !c.permissions.deny.includes('model.write'),
        unresolved: this.dispatcher.gateway.runs.list().filter((r) => r.state === 'unknown').length,
        pending: this.inbox.list().filter((i) => i.state === 'bound').length,
      }
    if (op === 'validate') {
      const p = project(c, a.project!)
      rights(c, p)
      checkTools(p.required_tools)
      return {
        project: p.id,
        revision: digest(p),
        repositories: p.repositories.map((r) => ({ id: r.id, ...inspect(this.state, r) })),
      }
    }
    if (op === 'inbox')
      return this.inbox.list().flatMap((i) => {
        if (i.binding) {
          try {
            if (i.ticketId) this.scope(c, i.ticketId, i.args)
            else authorize(c, i.binding)
          } catch {
            return []
          }
        }
        return [this.summary(i, c)]
      })
    const id = a.ticketId!
    const binding = this.scope(c, id, a)
    const ticket = this.store.tickets.get(id)!
    const assignment = latestAssignment(ticket)!
    const events = this.audit.list().filter((e) => e.ticketId === id && e.seq > (a.afterSeq ?? 0))
    if (op === 'events') return events
    const outbox = this.journal.effects
      .list()
      .flatMap(({ op, state }) =>
        op.kind === 'send' && op.message.ticketId === id && state === 'done' ? [op.message] : [],
      )
    const artifacts = this.dispatcher.artifacts.list().filter((x) => x.ticketId === id)
    const history = binding.team
      ? this.dispatcher.gateway.teamHistory(id)
      : this.dispatcher.gateway.history(id)
    const team = this.dispatcher.team.journal.states.get(id)
    const runs = history.map(({ token, ...run }) => run)
    const current = runs.at(-1)
    const status = {
      ticketId: id,
      binding,
      assignment,
      stage: ticketStage(ticket),
      ended: ticket.ended,
      delivery: ticket.delivery,
      acceptance: this.delivery.status(id),
      remote: this.remote.history(id),
      paused: this.paused(),
      engine: this.dispatcher.selected(ticket, binding),
      runs,
      usage: current?.usage ?? 'unknown',
      pendingInputs: ticket.undelivered.length,
      team,
      cleanup: runs.some((r) => r.state === 'unknown')
        ? 'unknown'
        : ticket.ended
          ? history.some(active)
            ? 'pending'
            : 'released'
          : 'retained',
      workspace: this.dispatcher.workspaces.get(assignment.id),
      outbox,
      artifacts,
    }
    return op === 'export'
      ? {
          ...status,
          ticket,
          events,
          ...(team
            ? {
                teamWorkspaces: this.dispatcher.gateway.teamHistory(id).map((r) => ({
                  runId: r.runId,
                  taskId: r.taskId,
                  revision: r.revision,
                  workspace: this.dispatcher.workspaces.get(r.attemptId),
                })),
                teamEvents: this.dispatcher.team.journal.history(id),
                projectionMatches: digest(replay(this.dispatcher.team.journal.history(id))) === digest(team),
              }
            : {}),
          runEvents: this.dispatcher.gateway.events
            .list()
            .filter((e) => runs.some((r) => r.runId === e.runId)),
        }
      : status
  }

  handle(value: unknown): unknown {
    const req = parse(value)
    const c = load(this.file)
    this.reconcile(c)
    if (readOnly.has(req.op)) return this.query(c, req)
    const id = key(actor, req.requestId)
    const signature = digest([req.op, req.args])
    const old = this.commands.get(id)
    if (old) {
      requireThat(old.signature === signature, 'REQUEST_CONFLICT')
      if ('entryId' in old.result) this.dispatcher.team.knowledge.access(c, req.args, true)
      if ('evalId' in old.result) this.dispatcher.router.status(old.result.evalId)
      if ('intakeId' in old.result) {
        const item = this.inbox.get(old.result.intakeId)!
        if (item.ticketId) this.scope(c, item.ticketId, item.args)
        else if (item.binding) authorize(c, item.binding)
        return { ...old.result, candidates: this.summary(item, c).candidates }
      }
      if ('ticketId' in old.result && old.result.ticketId) this.scope(c, old.result.ticketId, req.args)
      return old.result
    }
    const change = this.change(c, req)
    const result = this.store.atomic(() => {
      const result = change()
      this.commands.put(id, { signature, result })
      return result
    })
    this.recover(req.op === 'reconcile')
    return result
  }
}
