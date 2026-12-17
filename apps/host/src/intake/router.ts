import { grant } from '../remote/policy.ts'
import { key } from '@auto-dev/core'
import {
  digest,
  canAutoVerify,
  requireThat,
  rights,
  knowledgeAccess,
  type Binding,
  type Config,
} from './registry.ts'
import type { Args } from '../commands/protocol.ts'
import { inspect } from '../execution/workspace.ts'

export type Intake = {
  intakeId: string
  signature: string
  args: Args
  state: 'needs_clarification' | 'bound' | 'routed' | 'refused'
  candidates: string[]
  binding?: Binding
  ticketId?: string
  thread?: string
  reason?: string
}
export function resolveScope(c: Config, a: Args) {
  if (a.personal) return { candidates: [] as string[], personal: true }
  const visible = c.projects.filter((p) => {
    try {
      rights(c, p, a.permissions, a.engine, a.write)
      return true
    } catch {
      return false
    }
  })
  if (a.project && c.projects.some((p) => p.id === a.project))
    requireThat(
      visible.some((p) => p.id === a.project),
      'SCOPE_DENIED',
    )
  const choices = visible.filter(
    (p) =>
      (!a.project || p.id === a.project) &&
      (!a.alias || p.aliases.includes(a.alias)) &&
      (!a.source || p.repositories.some((r) => r.source_ref === a.source)),
  )
  const candidates = choices.map((p) => p.id)
  if (choices.length !== 1 || !(a.project || a.alias || a.source)) return { candidates }
  const p = choices[0]!
  const repos = p.repositories.filter(
    (r) => (!a.repo || a.repo === r.id) && (!a.source || a.source === r.source_ref),
  )
  if (repos.length !== 1) return { candidates }
  return { candidates, project: p, repo: repos[0] }
}
export function bind(state: string, c: Config, id: string, a: Args, known: Binding[]): Binding | undefined {
  if (a.workflow) {
    requireThat(c.team_enabled, 'TEAM_DISABLED')
    const p = a.project ? c.projects.find((p) => p.id === a.project) : undefined
    requireThat(p || a.personal, 'SCOPE_DENIED')
    const permissions = [...rights(c, p, a.permissions, a.engine, a.write)]
    const ids = a.repos?.split(',') ?? (p?.repositories.length === 1 ? [p.repositories[0]!.id] : [])
    requireThat(
      !p || (ids.length > 0 && ids.length <= 6 && new Set(ids).size === ids.length),
      'INVALID_REPOSITORIES',
    )
    const repositories = ids.map((rid) => {
      const repo = p?.repositories.find((r) => r.id === rid)
      requireThat(repo && (!a.file || repo.read_files.includes(a.file)), 'SCOPE_DENIED')
      return { repo, ...inspect(state, repo) }
    })
    requireThat(!a.write || a.workflow !== 'summary', 'INVALID_REQUEST')
    requireThat(a.workflow !== 'direct' || ids.length <= 1, 'INVALID_REPOSITORIES')
    const projectId = p?.id ?? 'personal'
    const autoVerify = a.autoVerify ? { allowDelivery: c.auto_delivery } : undefined
    if (autoVerify) {
      requireThat(canAutoVerify(c, projectId, a.permissions), 'SCOPE_DENIED')
      requireThat(p?.acceptance, 'NO_CRITERIA')
      permissions.push('verification.auto')
    }
    if (a.knowledge || a.learn) {
      knowledgeAccess(c, projectId, a.learn, a.permissions)
      requireThat(!a.learn || p?.acceptance, 'NO_CRITERIA')
      permissions.push('knowledge.read')
      if (a.learn) permissions.push('knowledge.write')
    }
    const remote = a.target ? grant(c, projectId, a.target, a.permissions) : undefined
    if (remote)
      requireThat(
        a.write && p?.acceptance && ids.includes(remote.target.repo) && a.file === remote.target.file,
        'REMOTE_DENIED',
      )
    const thread = projectId + '/request/' + id
    return {
      autoVerify,
      remote: remote?.policy,
      acceptance: p?.acceptance,
      team: { workflow: a.workflow, repositories },
      ...repositories[0],
      engine: a.engine ?? 'fake',
      target: a.file,
      writable: !!a.write,
      projectId,
      permissions,
      thread,
      bindingId: key('binding', id, thread),
      configRevision: digest(p ?? 'personal'),
      policyDigest: digest([
        c.permissions,
        p?.permissions,
        permissions,
        a.workflow,
        ids,
        a.file,
        a.write,
        p?.acceptance,
        ...(remote ? [remote.policy] : []),
        ...(autoVerify ? [autoVerify] : []),
      ]),
      deliveryMode: 'local',
      requiredChecks: p?.required_checks ?? [],
      tools: p?.required_tools ?? [],
    }
  }
  const { project: p, repo, personal } = resolveScope(c, a)
  if (!personal && (!p || !repo)) return
  requireThat(!personal || (!a.issue && !a.file && !a.source && !a.repo), 'SCOPE_DENIED')
  const permissions = rights(c, p, a.permissions, a.engine, a.write)
  const projectId = p?.id ?? 'personal'
  const thread = a.issue ? issueThread(projectId, repo!.id, a.issue) : projectId + '/request/' + id
  const previous = known.find((b) => b.thread === thread)
  if (previous) {
    requireThat(
      (previous.engine ?? 'fake') === (a.engine ?? 'fake') &&
        (!previous.engine ||
          previous.engine === 'fake' ||
          (previous.target === a.file && previous.writable === !!a.write)),
      'THREAD_CONFLICT',
    )
    return previous
  }
  const policyDigest = digest([c.permissions, p?.permissions, permissions])
  return {
    engine: a.engine ?? 'fake',
    target: a.file,
    writable: !!a.write,
    bindingId: key('binding', id, thread),
    projectId,
    configRevision: digest(p ?? 'personal'),
    thread,
    permissions,
    policyDigest,
    deliveryMode: 'local',
    requiredChecks: p?.required_checks ?? [],
    tools: p?.required_tools ?? [],
    ...(repo ? { repo, ...inspect(state, repo) } : {}),
  }
}
export const issueThread = (project: string, repo: string, issue: string) =>
  project + '/' + repo + '/issue/' + issue
