import { validateTargets, type Target, type Action } from '../remote/policy.ts'
import { object, requireThat } from './validation.ts'
export { digest, object, requireThat } from './validation.ts'
import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

export type Provider = 'codex' | 'claude'
export type EngineName = 'fake' | Provider
const defaults = ['repo.read', 'worktree.write', 'artifact.publish_local', 'fake.run']
const caps = [
  ...defaults,
  'verification.auto',
  'knowledge.read',
  'knowledge.write',
  'remote.read',
  'remote.transfer',
  'remote.deploy',
  'remote.rollback',
  'codex.run',
  'claude.run',
  'model.write',
]
type Permissions = { allow: string[]; deny: string[] }
export type Repo = {
  id: string
  path: string
  default_branch: string
  source_ref: string
  read_files: string[]
}
export type Rule = {
  id: string
  requirement: string
  repo: string
  path: string[]
  equals?: string | number | boolean
  matchesRepo?: string
  hint: string
}
export type Criteria = { version: string; maxRework: number; rules: Rule[] }
export type Project = {
  acceptance?: Criteria
  id: string
  aliases: string[]
  repositories: Repo[]
  permissions: Permissions
  required_tools: string[]
  required_checks: string[]
  enabled: boolean
}
export type Config = {
  remote_targets?: Target[]
  schema_version: 1
  projects: Project[]
  permissions: Permissions
  accept_new: boolean
  engine_enabled: boolean
  team_enabled: boolean
  auto_delivery: boolean
}
export type FrozenRepo = { repo: Repo; identity: string; baseCommit: string }
export type Workflow = 'auto' | 'direct' | 'software' | 'summary'
export type Binding = {
  autoVerify?: { allowDelivery: boolean }
  remote?: { targetId: string; revision: string; operations: Action[] }
  acceptance?: Criteria
  team?: { workflow: Workflow; repositories: FrozenRepo[] }
  engine?: EngineName
  target?: string
  writable?: boolean
  bindingId: string
  projectId: string
  configRevision: string
  policyDigest: string
  permissions: string[]
  requiredChecks: string[]
  deliveryMode: 'local'
  thread: string
  repo?: Repo
  baseCommit?: string
  identity?: string
  tools: string[]
}
const name = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const strings = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string' && s.trim()) && new Set(x).size === x.length
function permissions(value: unknown): asserts value is Permissions {
  object(value, ['allow', 'deny'])
  requireThat(strings(value.allow) && strings(value.deny) && value.allow.every((x) => caps.includes(x)))
}
export function load(file: string): Config {
  const c = JSON.parse(readFileSync(file, 'utf8'))
  object(c, [
    'schema_version',
    'remote_targets',
    'projects',
    'permissions',
    'accept_new',
    'engine_enabled',
    'team_enabled',
    'auto_delivery',
  ])
  requireThat(
    c.schema_version === 1 &&
      Array.isArray(c.projects) &&
      typeof c.accept_new === 'boolean' &&
      typeof c.engine_enabled === 'boolean' &&
      typeof c.team_enabled === 'boolean' &&
      typeof c.auto_delivery === 'boolean',
  )
  permissions(c.permissions)
  const ids = new Set(['personal']),
    sources = new Set(),
    paths = new Set()
  for (const p of c.projects) {
    object(p, [
      'id',
      'acceptance',
      'aliases',
      'repositories',
      'permissions',
      'required_tools',
      'required_checks',
      'enabled',
    ])
    requireThat(
      typeof p.id === 'string' &&
        name.test(p.id) &&
        !ids.has(p.id) &&
        typeof p.enabled === 'boolean' &&
        strings(p.aliases) &&
        strings(p.required_checks) &&
        strings(p.required_tools) &&
        p.required_tools.every((t) => /^[\w][\w.+-]*$/.test(t)) &&
        Array.isArray(p.repositories) &&
        p.repositories.length,
    )
    permissions(p.permissions)
    ids.add(p.id)
    const repos = new Set()
    for (const r of p.repositories) {
      object(r, ['id', 'path', 'source_ref', 'default_branch', 'read_files'])
      requireThat(
        typeof r.id === 'string' &&
          name.test(r.id) &&
          !repos.has(r.id) &&
          typeof r.source_ref === 'string' &&
          r.source_ref.trim() &&
          !sources.has(r.source_ref) &&
          typeof r.path === 'string' &&
          isAbsolute(r.path) &&
          resolve(r.path) === r.path &&
          !paths.has(r.path) &&
          strings(r.read_files) &&
          r.read_files.every((f) => f.split('/').every((x) => /^[a-zA-Z0-9_-][\w.-]*$/.test(x))) &&
          typeof r.default_branch === 'string' &&
          /^[\w][\w./-]*$/.test(r.default_branch),
      )
      repos.add(r.id)
      paths.add(r.path)
      sources.add(r.source_ref)
    }
    if (p.acceptance !== undefined) {
      const a = p.acceptance
      object(a, ['version', 'maxRework', 'rules'])
      requireThat(
        typeof a.version === 'string' &&
          a.version.trim() &&
          Number.isInteger(a.maxRework) &&
          Number(a.maxRework) >= 0 &&
          Number(a.maxRework) <= 2 &&
          Array.isArray(a.rules) &&
          a.rules.length &&
          a.rules.length <= 48,
      )
      const checks = new Set(['structure'])
      for (const r of a.rules) {
        object(r, ['id', 'requirement', 'repo', 'path', 'equals', 'matchesRepo', 'hint'])
        requireThat(
          typeof r.id === 'string' &&
            name.test(r.id) &&
            !checks.has(r.id) &&
            typeof r.requirement === 'string' &&
            r.requirement.trim() &&
            repos.has(r.repo) &&
            Array.isArray(r.path) &&
            r.path.length <= 12 &&
            r.path.every((x) => typeof x === 'string' && x.length > 0) &&
            typeof r.hint === 'string' &&
            r.hint.trim() &&
            r.hint.length <= 512 &&
            (r.matchesRepo === undefined
              ? ['string', 'boolean', 'number'].includes(typeof r.equals)
              : repos.has(r.matchesRepo) && r.repo !== r.matchesRepo && r.equals === undefined),
        )
        checks.add(r.id)
      }
    }
  }
  validateTargets(c.remote_targets, c.projects as Project[])
  return c as Config
}

export function rights(c: Config, p?: Project, requested = caps, engine: EngineName = 'fake', write = false) {
  const layers = p ? [c.permissions, p.permissions] : [c.permissions]
  requireThat(p || engine === 'fake', 'CAPABILITY_UNAVAILABLE')
  const needed =
    engine === 'fake'
      ? p
        ? defaults
        : ['fake.run', 'artifact.publish_local']
      : [
          'repo.read',
          'artifact.publish_local',
          engine + '.run',
          ...(write ? ['worktree.write', 'model.write'] : []),
        ]
  requireThat(
    (!p || p.enabled) &&
      needed.every(
        (x) => requested.includes(x) && layers.every((l) => l.allow.includes(x) && !l.deny.includes(x)),
      ),
    'SCOPE_DENIED',
  )
  if (engine === 'fake') return needed
  // Freeze eligible takeover engines too. A later permission expansion cannot add one.
  return [
    ...new Set([
      ...needed,
      ...['codex.run', 'claude.run'].filter(
        (x) => requested.includes(x) && layers.every((l) => l.allow.includes(x) && !l.deny.includes(x)),
      ),
    ]),
  ]
}
export function project(c: Config, id: string) {
  const p = c.projects.find((p) => p.id === id)
  requireThat(p?.enabled, 'SCOPE_DENIED')
  return p
}
export function canAutoVerify(c: Config, id: string, requested?: string[]) {
  const p = c.projects.find((p) => p.id === id)
  const cap = 'verification.auto'
  return (
    !!p?.enabled &&
    (!requested || requested.includes(cap)) &&
    [c.permissions, p.permissions].every((l) => l.allow.includes(cap) && !l.deny.includes(cap))
  )
}

export function knowledgeAccess(c: Config, id: string, write = false, requested?: string[]) {
  const p = project(c, id)
  for (const cap of ['repo.read', 'knowledge.read', ...(write ? ['knowledge.write'] : [])])
    requireThat(
      (!requested || requested.includes(cap)) &&
        [c.permissions, p.permissions].every((l) => l.allow.includes(cap) && !l.deny.includes(cap)),
      'SCOPE_DENIED',
    )
  return p
}

export function authorize(c: Config, b: Binding, engine = b.engine) {
  const p = b.repo ? project(c, b.projectId) : undefined
  rights(c, p, b.permissions, engine, b.writable)
  if (b.permissions.includes('knowledge.read'))
    knowledgeAccess(c, b.projectId, b.permissions.includes('knowledge.write'), b.permissions)
  if (p) {
    for (const frozen of b.team?.repositories ?? [{ repo: b.repo! }]) {
      const repo = frozen.repo
      const r = p.repositories.find((r) => r.id === repo.id)
      requireThat(
        r &&
          r.path === repo.path &&
          r.source_ref === repo.source_ref &&
          r.default_branch === repo.default_branch &&
          repo.read_files.every((f) => r.read_files.includes(f)) &&
          p.required_checks.every((x) => b.requiredChecks.includes(x)),
        'BINDING_CHANGED',
      )
    }
  }
  return p
}
