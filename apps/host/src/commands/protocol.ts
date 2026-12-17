import { actions, type Action } from '../remote/policy.ts'
import { object, requireThat } from '../intake/registry.ts'

const scopes = ['project', 'personal', 'repo']
const select = [...scopes, 'alias', 'source']
const fields = {
  doctor: [],
  next: ['project'],
  'knowledge-index': ['project', 'repo', 'file'],
  'knowledge-search': ['project', 'repo', 'objective'],
  'knowledge-list': ['project', 'repo'],
  'knowledge-retire': ['project', 'repo', 'entryId'],
  'remote-stop': ['ticketId', 'executionId'],
  remote: ['ticketId', 'target', 'action', 'subject', 'previous', 'deployment'],
  capabilities: [],
  suggest: ['project', 'objective', 'engine'],
  suggestion: ['evalId'],
  withdraw: ['evalId'],
  verify: ['ticketId', 'expectedVersion'],
  deliver: ['ticketId', 'expectedVersion', 'subject'],
  'pr-fact': ['ticketId', 'repo', 'pr', 'head', 'revision', 'outcome'],
  replan: [...scopes, 'ticketId', 'expectedVersion', 'reason', 'changes'],
  takeover: [...scopes, 'ticketId', 'engine'],
  validate: ['project'],
  inbox: [],
  pause: [],
  resume: [],
  reconcile: [],
  submit: [
    ...select,
    'objective',
    'engine',
    'issue',
    'eventId',
    'file',
    'permissions',
    'knowledge',
    'learn',
    'autoVerify',
    'write',
    'workflow',
    'repos',
    'target',
  ],
  clarify: [...select, 'intakeId'],
  send: [...scopes, 'ticketId', 'objective', 'eventId'],
  attach: [...scopes, 'ticketId', 'objective', 'issue', 'eventId'],
  status: [...scopes, 'ticketId'],
  events: [...scopes, 'ticketId', 'afterSeq'],
  cancel: [...scopes, 'ticketId'],
  retry: [...scopes, 'ticketId'],
  export: [...scopes, 'ticketId'],
}
type Op = keyof typeof fields
export type Args = {
  knowledge?: true
  learn?: true
  autoVerify?: true
  entryId?: string
  executionId?: string
  target?: string
  action?: Action
  previous?: string
  deployment?: string
  workflow?: import('../intake/registry.ts').Workflow
  repos?: string
  subject?: string
  pr?: string
  head?: string
  revision?: number
  outcome?: 'merged' | 'closed' | 'open'
  expectedVersion?: number
  reason?: string
  changes?: unknown[]
  evalId?: string
  project?: string
  personal?: true
  repo?: string
  alias?: string
  source?: string
  objective?: string
  engine?: 'fake' | 'codex' | 'claude'
  write?: true
  issue?: string
  eventId?: string
  file?: string
  ticketId?: string
  intakeId?: string
  afterSeq?: number
  permissions?: string[]
}
export type Request = { v: 1; op: Op; requestId: string; args: Args }
export const readOnly = new Set([
  'next',
  'knowledge-list',
  'knowledge-search',
  'suggestion',
  'capabilities',
  'doctor',
  'validate',
  'inbox',
  'status',
  'events',
  'export',
])
export function parse(value: unknown): Request {
  const invalid = 'INVALID_REQUEST'
  object(value, ['v', 'op', 'requestId', 'args'], invalid)
  requireThat(value.v === 1 && typeof value.op === 'string' && Object.hasOwn(fields, value.op), invalid)
  const op = value.op as Op
  requireThat(
    typeof value.requestId === 'string' && value.requestId.trim() && value.requestId.length <= 256,
    invalid,
  )
  object(value.args, fields[op], invalid)
  const a = value.args
  for (const [k, v] of Object.entries(a)) {
    if (['personal', 'write', 'knowledge', 'learn', 'autoVerify'].includes(k))
      requireThat(v === true, invalid)
    else if (k === 'changes') requireThat(Array.isArray(v) && v.length && v.length <= 24, invalid)
    else if (k === 'afterSeq' || k === 'expectedVersion' || k === 'revision')
      requireThat(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0, invalid)
    else if (k === 'permissions')
      requireThat(Array.isArray(v) && v.every((x) => typeof x === 'string'), invalid)
    else
      requireThat(typeof v === 'string' && v.trim() && v.length <= (k === 'objective' ? 16384 : 512), invalid)
  }
  if (op === 'next') requireThat(a.project, invalid)
  if (a.autoVerify) requireThat(a.project && a.workflow && a.workflow !== 'summary' && a.write, invalid)
  if (op.startsWith('knowledge-')) requireThat(a.project && a.repo, invalid)
  if (op === 'knowledge-index') requireThat(a.file, invalid)
  if (op === 'knowledge-retire') requireThat(/^[a-f0-9]{64}$/.test(String(a.entryId)), invalid)
  if (a.knowledge || a.learn)
    requireThat(a.project && a.workflow && a.workflow !== 'summary' && (!a.learn || a.write), invalid)
  if (a.engine) requireThat(['fake', 'codex', 'claude'].includes(String(a.engine)), 'CAPABILITY_UNAVAILABLE')
  if (op === 'verify' || op === 'deliver') requireThat(a.expectedVersion, invalid)
  if (op === 'deliver')
    requireThat(typeof a.subject === 'string' && /^[a-f0-9]{64}$/.test(a.subject), invalid)
  if (op === 'remote-stop') requireThat(/^[a-f0-9]{64}$/.test(String(a.executionId)), invalid)
  if (op === 'remote') {
    requireThat(a.target && actions.some((x) => x === a.action), invalid)
    for (const k of ['subject', 'previous', 'deployment']) {
      const required =
        k === 'subject'
          ? a.action === 'transfer' || a.action === 'deploy'
          : k === 'previous'
            ? a.action === 'deploy'
            : a.action === 'rollback'
      requireThat(required ? /^[a-f0-9]{64}$/.test(String(a[k])) : a[k] === undefined, invalid)
    }
  } else if (a.target) requireThat(a.workflow && a.project && a.write, invalid)
  if (op === 'pr-fact')
    requireThat(
      a.repo &&
        a.revision &&
        /^[1-9][0-9]*$/.test(String(a.pr)) &&
        /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(String(a.head)) &&
        ['merged', 'closed', 'open'].includes(String(a.outcome)),
      invalid,
    )
  if (op === 'replan') requireThat(a.expectedVersion && a.reason && a.changes, invalid)
  if (a.workflow) {
    requireThat(
      ['auto', 'direct', 'software', 'summary'].includes(String(a.workflow)) &&
        (a.personal || a.project) &&
        !a.issue &&
        !a.source &&
        !a.alias &&
        !a.repo,
      invalid,
    )
    requireThat(!a.personal || (!a.repos && !a.write && a.workflow !== 'software'), invalid)
  } else requireThat(!a.repos, invalid)
  if (op === 'takeover' || op === 'suggest' || (a.write && !a.workflow))
    requireThat(a.engine && a.engine !== 'fake', invalid)
  if (a.write) requireThat(a.file, invalid)
  if (a.issue) requireThat(typeof a.issue === 'string' && /^[1-9]\d*$/.test(a.issue), invalid)
  if (a.personal)
    requireThat(!a.project && !a.alias && !a.source && !a.repo && !a.issue && !a.file, 'SCOPE_DENIED')
  for (const field of ['ticketId', 'objective', 'intakeId', 'evalId']) {
    if ((fields[op] as string[]).includes(field)) requireThat(a[field], invalid)
  }
  if (op === 'validate' || op === 'suggest') requireThat(a.project, invalid)
  if (op === 'attach') requireThat(a.issue && a.project, invalid)
  return { v: 1, op, requestId: value.requestId, args: Object.fromEntries(Object.entries(a).sort()) }
}
