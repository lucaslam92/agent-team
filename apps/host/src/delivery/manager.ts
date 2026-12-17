import { latestAssignment, type Engine, type Ticket } from '@auto-dev/core'
import type { Store } from '@auto-dev/storage'
import type { Args } from '../commands/protocol.ts'
import type { Dispatcher } from '../execution/dispatcher.ts'
import { active } from '../gateway/gateway.ts'
import {
  authorize,
  canAutoVerify,
  digest,
  requireThat,
  type Binding,
  type Config,
} from '../intake/registry.ts'
import type { Intake } from '../intake/router.ts'
import { candidate, verify, assertEvidence, type Evidence } from './verify.ts'
import { bundle, confirm, publish, type Receipt } from './bundle.ts'

type Gate = {
  ticketId: string
  version: number
  reworks: number
  auto: boolean
  proactive?: boolean
  phase: 'passed' | 'reworking' | 'manual' | 'queued' | 'publishing' | 'unknown' | 'delivered' | 'stale'
  fingerprint?: string
  subjectDigest?: string
  failure?: string
  error?: string
  key?: string
  manifest?: string
}
type Fact = Required<Pick<Args, 'ticketId' | 'repo' | 'pr' | 'revision' | 'head' | 'outcome'>>
function code(e: unknown) {
  return e instanceof Error && /^(?:[A-Z_]+|MISSING_CHECK [\w.-]+)$/.test(e.message)
    ? e.message
    : 'VERIFICATION_BLOCKED'
}
export class Delivery {
  private gates
  private evidence
  private receipts
  private facts
  constructor(
    private store: Store,
    private root: string,
    private engine: Engine,
    private dispatcher: Dispatcher,
    private config: () => Config,
    private audit: (id: string, type: string, ref?: string) => void,
  ) {
    this.gates = store.records<Gate>('delivery_state')
    this.evidence = store.records<Evidence>('verification')
    this.receipts = store.records<Receipt>('delivery_receipt')
    this.facts = store.records<Fact>('pr_fact')
  }
  private save(g: Gate) {
    this.gates.put(g.ticketId, g)
    this.audit(g.ticketId, 'delivery.' + g.phase, g.error ?? g.key ?? g.fingerprint)
  }
  unlocked(id: string) {
    const phase = this.gates.get(id)?.phase
    requireThat(phase !== 'publishing' && phase !== 'unknown', 'RECONCILIATION_REQUIRED')
  }
  private latest(id: string) {
    const facts = new Map<string, Fact>()
    for (const f of this.facts.list()) {
      if (f.ticketId !== id) continue
      const k = f.repo + '/' + f.pr
      if ((facts.get(k)?.revision ?? 0) < f.revision) facts.set(k, f)
    }
    return [...facts.values()]
  }
  fact(a: Args) {
    const f = a as Fact
    const old = this.latest(f.ticketId).find((x) => x.repo === f.repo && x.pr === f.pr)
    if (old && old.revision === f.revision) {
      requireThat(digest(old) === digest(f), 'PR_CONFLICT')
      return
    }
    requireThat(!old || old.revision < f.revision, 'STALE_PR')
    const key = digest([f.ticketId, f.repo, f.pr, f.revision])
    this.facts.put(key, f)
    this.audit(f.ticketId, 'pr.' + f.outcome, key)
  }
  private warning(id: string, e?: Evidence) {
    const facts = this.latest(id)
    if (!facts.length) return
    if (facts.some((f) => f.outcome === 'closed') || new Set(facts.map((f) => f.outcome)).size > 1)
      return 'PR_MANUAL'
    if (!e || e.exitCode) return facts.some((f) => f.outcome === 'merged') ? 'MERGED_UNVERIFIED' : 'PR_OPEN'
    if (facts.some((f) => !e.subject.patches.some((p) => p.repo === f.repo && p.patchDigest === f.head)))
      return 'PR_HEAD_MISMATCH'
    if (
      facts.some((f) => f.outcome !== 'merged') ||
      e.subject.patches.some((p) => !facts.some((f) => f.repo === p.repo))
    )
      return 'PR_INCOMPLETE'
  }
  private pending(t: Ticket) {
    return (
      t.undelivered.length > 0 ||
      t.inputs.some((i) => i.kind === 'trigger' && i.readAt === null) ||
      this.store
        .records<Intake>('inbox')
        .list()
        .some((i) => i.state === 'bound' && i.ticketId === t.id)
    )
  }

  // A read-only projection. Commands still check the live version and evidence at execution.
  next(t: Ticket, b: Binding, c: Config) {
    const id = t.id
    const s = this.dispatcher.team.journal.states.get(id)
    const g = this.gates.get(id)
    const automatic = !!b.autoVerify && canAutoVerify(c, b.projectId, b.permissions)
    const step = (
      action: 'wait' | 'review' | 'replan' | 'verify' | 'inspect' | 'reconcile' | 'deliver',
      reason?: string,
      subject?: string,
    ) => ({
      ticketId: id,
      version: s?.planVersion,
      action,
      reason,
      subject,
      autoVerify: automatic,
    })
    const runs = this.dispatcher.gateway.teamHistory(id)
    if (g?.phase === 'unknown' || g?.phase === 'publishing' || runs.some((r) => r.state === 'unknown'))
      return step('reconcile', 'RECONCILIATION_REQUIRED')
    if (this.store.records('control').get('paused')) return step('wait', 'PAUSED')
    if (!c.engine_enabled || !c.team_enabled)
      return step('wait', !c.engine_enabled ? 'ENGINE_DISABLED' : 'TEAM_DISABLED')
    if (!s) return step('wait', 'PENDING_PLAN')
    if (s.phase === 'blocked') return step('replan', s.reason)
    if (this.pending(t)) return step('wait', 'PENDING_INPUT')
    if (s.phase !== 'review' || runs.some(active)) return step('wait', 'WORKING')
    if (!b.writable) return step('review', 'READ_ONLY')
    if (!b.acceptance) return step('review', 'NO_CRITERIA')
    const project = c.projects.find((p) => p.id === b.projectId)
    if (!project?.acceptance || digest(project.acceptance) !== digest(b.acceptance))
      return step('inspect', 'CRITERIA_CHANGED')
    if (g?.phase === 'queued') return step('wait', 'DELIVERY_QUEUED')
    if (g?.version === s.planVersion) {
      if (g.phase === 'passed') {
        const status = this.status(id)!
        if (status.phase === 'stale') return step('inspect', status.error)
        if (status.warning) return step('inspect', status.warning)
        return step('deliver', undefined, g.subjectDigest)
      }
      if (g.phase === 'manual' || g.phase === 'stale') return step('inspect', g.error)
      if (g.phase === 'reworking' && (!g.proactive || automatic)) return step('wait', 'RECHECK_PENDING')
    }
    return step('verify', b.autoVerify && !automatic ? 'AUTO_VERIFY_DISABLED' : undefined)
  }

  private current(id: string, version: number, observing = false) {
    const c = this.config()
    const b = this.store.records<Binding>('binding').get(id)!
    const s = this.dispatcher.team.journal.states.get(id)
    const t = this.store.tickets.get(id)!
    requireThat(
      observing || (c.team_enabled && c.engine_enabled && !this.store.records('control').get('paused')),
      'PAUSED',
    )
    requireThat(s && s.planVersion === version, 'STALE_PLAN')
    const a = latestAssignment(t)!
    requireThat(!t.ended && a.id === s.assignmentId && a.state === 'running', 'NOT_RUNNING')
    const p = authorize(c, b, this.dispatcher.selected(t, b))
    requireThat(b.acceptance && p?.acceptance, 'NO_CRITERIA')
    requireThat(digest(p.acceptance) === digest(b.acceptance), 'CRITERIA_CHANGED')
    requireThat(!this.pending(t), 'PENDING_INPUT')
    requireThat(!this.dispatcher.gateway.teamHistory(id).some(active), 'RECONCILIATION_REQUIRED')
    return { c, s, subject: candidate(this.store, this.root, b, s) }
  }
  private history(id: string) {
    return this.evidence.list().filter((e) => e.subject.ticketId === id)
  }
  check(id: string, version: number, origin: 'manual' | 'proactive' | 'rework' = 'manual') {
    const { s, c, subject } = this.current(id, version)
    const old = this.gates.get(id)
    const proactive = origin === 'proactive' || (origin === 'rework' && !!old?.proactive)
    const b = this.store.records<Binding>('binding').get(id)!
    if (proactive) {
      requireThat(b.autoVerify && canAutoVerify(c, b.projectId, b.permissions), 'AUTO_VERIFY_DISABLED')
      this.audit(id, 'verification.automatic', String(version))
    }
    const g: Gate = {
      ticketId: id,
      version,
      reworks: old?.reworks ?? 0,
      proactive,
      auto:
        c.auto_delivery &&
        (origin !== 'rework' || !!old?.auto) &&
        (!proactive || !!b.autoVerify?.allowDelivery),
      phase: 'passed',
      subjectDigest: subject.subjectDigest,
    }
    let e: Evidence
    try {
      e = verify(subject)
    } catch (err) {
      this.engine.report(id, { state: 'blocked', summary: code(err) })
      return this.save({ ...g, phase: 'manual', error: code(err) })
    }
    g.fingerprint = e.fingerprint
    this.evidence.put(e.fingerprint, e)
    this.audit(id, e.exitCode ? 'verification.failed' : 'verification.passed', e.fingerprint)
    if (!e.exitCode) {
      if (g.auto && !this.warning(id, e)) g.phase = 'queued'
      return this.save(g)
    }
    const failed = e.results.filter((r) => !r.passed)
    const { criteria, patches } = e.subject
    const rules = criteria.rules.filter((r) => failed.some((x) => x.id === r.id))
    g.failure = digest([failed, patches.map((p) => p.patchDigest)])
    g.error = rules.some((r) => r.matchesRepo) ? 'INTEGRATION_FAILED' : 'ASSERTION_FAILED'
    const changes = patches.flatMap((p) => {
      const hints = rules.filter((r) => r.repo === p.repo).map((r) => r.id + ' ' + r.hint)
      if (!hints.length) return []
      const task = s.nodes.find((n) => n.task.taskId === p.taskId)!.task
      return [{ taskId: p.taskId, objective: task.objective + '\n' + hints.join('\n') }]
    })
    let reason =
      g.reworks >= criteria.maxRework
        ? 'REWORK_LIMIT'
        : old?.failure === g.failure
          ? 'REPEATED_FAILURE'
          : undefined
    if (!reason) {
      try {
        this.dispatcher.team.replan(id, version, g.error, changes, e.fingerprint)
      } catch (err) {
        if (!['BUDGET_EXCEEDED', 'INVALID_TASK'].includes(code(err))) throw err
        reason = code(err)
      }
    }
    if (reason) {
      this.engine.report(id, { state: 'failed', summary: reason + ' ' + failed.map((x) => x.id).join(',') })
      return this.save({ ...g, phase: 'manual', error: reason })
    }
    this.save({ ...g, phase: 'reworking', version: version + 1, reworks: g.reworks + 1 })
  }
  private validated(g: Gate, observing = false) {
    const { subject, c } = this.current(g.ticketId, g.version, observing)
    const e = this.evidence.get(g.fingerprint!)
    requireThat(e && subject.subjectDigest === g.subjectDigest, 'STALE_EVIDENCE')
    assertEvidence(subject, e)
    return { subject, e, c }
  }
  queue(id: string, version: number, subjectDigest: string) {
    const g = this.gates.get(id)
    requireThat(g?.phase === 'passed' && g.subjectDigest === subjectDigest, 'NOT_APPROVED')
    requireThat(g.version === version, 'STALE_PLAN')
    const { e } = this.validated(g)
    const warning = this.warning(id, e)
    requireThat(!warning, warning)
    this.save({ ...g, phase: 'queued', auto: false })
  }
  // Commit intent first. Recovery may confirm the exact bytes, never repeat the rename.
  private deliver(g: Gate) {
    const id = g.ticketId
    if (g.phase === 'queued') {
      const { subject, e, c } = this.validated(g)
      const warning = this.warning(id, e)
      const binding = this.store.records<Binding>('binding').get(id)!
      if (
        warning ||
        (g.auto &&
          (!c.auto_delivery || (g.proactive && !canAutoVerify(c, binding.projectId, binding.permissions))))
      )
        return this.store.atomic(() => this.save({ ...g, phase: 'passed' }))
      const b = bundle(subject, e, this.history(id))
      g = { ...g, phase: 'publishing', key: b.key, manifest: b.manifest }
      this.store.atomic(() => this.save(g))
      publish(this.root, b)
    }
    const receipt = confirm(this.root, g.key!, g.manifest!)
    this.store.atomic(() => {
      const { e } = this.validated(g)
      requireThat(
        !this.warning(id, e) && receipt.ticketId === id && receipt.fingerprint === e.fingerprint,
        'RECONCILIATION_REQUIRED',
      )
      this.receipts.put(g.key!, receipt)
      const binding = this.store.records<Binding>('binding').get(id)!
      if (binding.permissions.includes('knowledge.write')) {
        const ids = this.dispatcher.team.knowledge.learn(binding, e, this.history(id), receipt, g.manifest!)
        for (const entryId of ids) this.audit(id, 'knowledge.learned', entryId)
      }
      this.engine.report(id, { state: 'ready', summary: 'deliveries/' + g.key + '/receipt.json' })
      this.save({ ...g, phase: 'delivered', error: undefined })
    })
  }
  private advance(c: Config) {
    for (const t of this.store.tickets.open()) {
      const b = this.store.records<Binding>('binding').get(t.id)
      if (!b?.autoVerify) continue
      const s = this.dispatcher.team.journal.states.get(t.id)
      const gate = this.gates.get(t.id)
      // A persisted gate consumes this version, including failed or stale checks.
      if (s?.phase !== 'review' || gate?.version === s.planVersion) continue
      const step = this.next(t, b, c)
      if (step.action !== 'verify' || !step.autoVerify) continue
      try {
        this.store.atomic(() => this.check(t.id, s.planVersion, 'proactive'))
      } catch (err) {
        const error = code(err)
        if (
          [
            'PAUSED',
            'SCOPE_DENIED',
            'AUTO_VERIFY_DISABLED',
            'PENDING_INPUT',
            'RECONCILIATION_REQUIRED',
          ].includes(error)
        )
          continue
        this.store.atomic(() =>
          this.save({
            ticketId: t.id,
            version: s.planVersion,
            reworks: gate?.reworks ?? 0,
            phase: 'stale',
            auto: false,
            proactive: true,
            error,
          }),
        )
      }
    }
  }
  drain() {
    const config = this.config()
    if (config.team_enabled && config.engine_enabled) this.advance(config)
    for (let g of this.gates.list()) {
      const id = g.ticketId
      if (this.store.tickets.get(id)?.ended) continue
      try {
        if (g.phase === 'reworking') {
          if (!config.team_enabled) continue
          const b = this.store.records<Binding>('binding').get(id)!
          if (g.proactive && !canAutoVerify(config, b.projectId, b.permissions)) continue
          const s = this.dispatcher.team.journal.states.get(id)!
          requireThat(s.planVersion === g.version, 'STALE_PLAN')
          if (s.phase === 'blocked') {
            this.store.atomic(() => this.save({ ...g, phase: 'manual', error: 'REWORK_BLOCKED' }))
            continue
          }
          if (s.phase !== 'review') continue
          this.store.atomic(() => this.check(id, g.version, 'rework'))
          g = this.gates.get(id)!
        }
        if (['queued', 'publishing', 'unknown'].includes(g.phase)) this.deliver(g)
      } catch (err) {
        const last = this.gates.get(id)!
        if (last.phase === 'unknown') continue
        const uncertain = last.phase === 'publishing'
        const error = uncertain ? 'RECONCILIATION_REQUIRED' : code(err)
        this.store.atomic(() => {
          this.save({ ...last, phase: uncertain ? 'unknown' : 'stale', error })
          if (error !== 'STALE_PLAN') this.engine.report(id, { state: 'blocked', summary: error })
        })
      }
    }
  }
  diagnostics() {
    const all = this.gates.list()
    return {
      manual: all.filter((x) => x.phase === 'manual').length,
      unknown: all.filter((x) => x.phase === 'unknown').length,
      delivered: this.receipts.list().length,
    }
  }
  status(id: string) {
    let g = this.gates.get(id)
    const prFacts = this.latest(id)
    if (!g && !prFacts.length) return
    if (g?.phase === 'passed') {
      try {
        this.validated(g, true)
      } catch (err) {
        g = { ...g, phase: 'stale', error: code(err) }
      }
    }
    const receipt = g?.key ? this.receipts.get(g.key) : undefined
    let integrity
    if (receipt) {
      try {
        confirm(this.root, receipt.key, g!.manifest!)
        integrity = 'confirmed'
      } catch {
        integrity = 'BUNDLE_CHANGED'
      }
    }
    const valid = g?.phase === 'passed' || g?.phase === 'delivered'
    return {
      ...g,
      receipt,
      integrity,
      history: this.history(id),
      prFacts,
      warning: this.warning(id, valid ? this.evidence.get(g!.fingerprint!) : undefined),
    }
  }
}
