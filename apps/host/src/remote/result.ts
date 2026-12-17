import { createHash } from 'node:crypto'
import { object, requireThat } from '../intake/registry.ts'
import { actions, mutation } from './policy.ts'
import type { Request } from './ssh.ts'

const hash = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export type Evidence = {
  revision: string
  current: string
  healthy: boolean
  verified: boolean
  applied?: boolean
  before?: string
  logs?: string[]
  error?: string
}
export function result(input: string, q: Request): Evidence {
  const r = JSON.parse(input)
  const invalid = 'INVALID_REMOTE_RESULT'
  object(
    r,
    [
      'targetId',
      'projectId',
      'action',
      'executionId',
      'artifact',
      'previous',
      'revision',
      'current',
      'before',
      'outcome',
      'healthy',
      'verified',
      'logs',
      'download',
    ],
    invalid,
  )
  requireThat(
    r.targetId === q.targetId &&
      r.projectId === q.projectId &&
      r.action === q.action &&
      r.executionId === q.executionId &&
      r.artifact === q.artifact &&
      r.previous === q.previous &&
      hash(r.revision) &&
      hash(r.current) &&
      typeof r.healthy === 'boolean' &&
      typeof r.verified === 'boolean',
    invalid,
  )
  const { revision, current, healthy, verified, outcome } = r
  const summary = { revision, current, healthy, verified }
  if (mutation(q.action)) {
    if (outcome === 'rejected' || (q.lookup && outcome === 'fenced')) {
      requireThat(revision !== q.executionId, invalid)
      return { ...summary, applied: false, error: outcome === 'fenced' ? 'NOT_APPLIED' : 'REMOTE_REJECTED' }
    }
    requireThat(outcome === 'applied', invalid)
    if (q.action === 'transfer') {
      requireThat(
        typeof r.download === 'string' &&
          createHash('sha256').update(Buffer.from(r.download, 'base64')).digest('hex') === q.artifact,
        invalid,
      )
      return { ...summary, applied: true }
    }
    requireThat(
      revision === q.executionId && current === q.artifact && hash(r.before) && r.before !== current,
      invalid,
    )
    return {
      ...summary,
      applied: true,
      before: r.before,
      error: !healthy ? 'UNHEALTHY' : !verified ? 'VERIFY_FAILED' : undefined,
    }
  }
  requireThat(outcome === 'observed', invalid)
  if (q.action === 'logs') {
    requireThat(
      Array.isArray(r.logs) && r.logs.length <= 20 && r.logs.every((x) => actions.includes(x)),
      invalid,
    )
    return { ...summary, logs: r.logs as string[] }
  }
  const check = q.action === 'health' || q.action === 'verify' || q.action === 'probe'
  return {
    ...summary,
    error: check && !healthy ? 'UNHEALTHY' : q.action === 'verify' && !verified ? 'VERIFY_FAILED' : undefined,
  }
}
