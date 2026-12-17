import type { Binding, Config, Project } from '../intake/registry.ts'
import { digest, object, requireThat } from '../intake/validation.ts'

export const actions = [
  'probe',
  'service_status',
  'logs',
  'health',
  'verify',
  'transfer',
  'deploy',
  'rollback',
] as const
export type Action = (typeof actions)[number]
export type Target = {
  id: string
  project: string
  repo: string
  file: string
  environment: 'test'
  host: string
  port: number
  user: string
  credential_ref: string
  timeout_ms: number
  operations: Action[]
}
export const mutation = (op: Action) => op === 'transfer' || op === 'deploy' || op === 'rollback'

export function validateTargets(value: unknown, projects: Project[]) {
  if (value === undefined) return
  requireThat(Array.isArray(value))
  const ids = new Set(),
    endpoints = new Set()
  for (const t of value) {
    object(t, [
      'id',
      'project',
      'repo',
      'file',
      'environment',
      'host',
      'port',
      'user',
      'credential_ref',
      'timeout_ms',
      'operations',
    ])
    const repo = projects.find((p) => p.id === t.project)?.repositories.find((r) => r.id === t.repo)
    requireThat(
      typeof t.file === 'string' &&
        repo?.read_files.includes(t.file) &&
        t.environment === 'test' &&
        [t.id, t.credential_ref, t.user].every(
          (x) => typeof x === 'string' && /^[a-zA-Z0-9][\w-]{0,63}$/.test(x),
        ) &&
        t.user !== 'root' &&
        typeof t.host === 'string' &&
        /^[a-z0-9][a-z0-9.-]{0,252}$/.test(t.host) &&
        Number.isInteger(t.port) &&
        Number(t.port) > 0 &&
        Number(t.port) <= 65535 &&
        Number.isInteger(t.timeout_ms) &&
        Number(t.timeout_ms) >= 1000 &&
        Number(t.timeout_ms) <= 60000 &&
        Array.isArray(t.operations) &&
        t.operations.length &&
        t.operations.every((x) => actions.includes(x)) &&
        new Set(t.operations).size === t.operations.length,
    )
    const endpoint = digest([t.host, t.port, t.user])
    requireThat(!ids.has(t.id) && !endpoints.has(endpoint))
    ids.add(t.id)
    endpoints.add(endpoint)
  }
}

export function grant(c: Config, projectId: string, targetId: string, requested?: string[]) {
  const p = c.projects.find((p) => p.id === projectId && p.enabled)
  const target = c.remote_targets?.find((t) => t.id === targetId && t.project === projectId)
  requireThat(target && p, 'REMOTE_DENIED')
  const allowed = (cap: string) =>
    (!requested || requested.includes(cap)) &&
    [c.permissions, p.permissions].every((layer) => layer.allow.includes(cap) && !layer.deny.includes(cap))
  requireThat(allowed('remote.read'), 'REMOTE_DENIED')
  const operations = target.operations.filter((op) => !mutation(op) || allowed('remote.' + op))
  return { target, policy: { targetId, revision: digest(target), operations } }
}

export function resolveTarget(c: Config, b: Binding, targetId: string, op: Action) {
  const { target, policy } = grant(c, b.projectId, targetId)
  requireThat(
    b.remote?.targetId === targetId &&
      b.remote.revision === policy.revision &&
      b.remote.operations.includes(op) &&
      policy.operations.includes(op),
    'REMOTE_DENIED',
  )
  if (op === 'deploy' || op === 'transfer')
    requireThat(b.configRevision === digest(c.projects.find((p) => p.id === b.projectId)), 'BINDING_CHANGED')
  return target
}
