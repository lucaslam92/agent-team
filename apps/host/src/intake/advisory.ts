import { randomUUID } from 'node:crypto'
import type { Store } from '@auto-dev/storage'
import type { Gateway, Run } from '../gateway/gateway.ts'
import type { Receipt } from '../gateway/supervisor.ts'
import { digest, project, requireThat, rights, type Config, type Provider } from './registry.ts'

type Evaluation = {
  evalId: string
  policyVersion: string
  engine: Provider
  projectId: string
  objective: string
  state: 'queued' | 'running' | 'cancelled' | 'failed' | 'done'
  suggestion?: 'submit' | 'clarify'
  error?: string
}

// Observe-only: no Core assignment, checkout, thread history or automatic routing decision.
export class AdvisoryRouter {
  private evaluations
  constructor(
    store: Store,
    private gateway: Gateway,
    private config: () => Config,
  ) {
    this.evaluations = store.records<Evaluation>('router_eval')
  }
  private policy(projectId: string, engine: Provider) {
    const c = this.config()
    const p = project(c, projectId)
    rights(c, p, undefined, engine)
    return digest([p, c.permissions])
  }
  request(projectId: string, engine: Provider, objective: string) {
    const evalId = randomUUID()
    const policyVersion = this.policy(projectId, engine)
    this.evaluations.put(evalId, { evalId, policyVersion, projectId, engine, objective, state: 'queued' })
    return { evalId }
  }
  status(evalId: string) {
    const e = this.evaluations.get(evalId)
    requireThat(e && this.policy(e.projectId, e.engine) === e.policyVersion, 'SCOPE_DENIED')
    const run = this.gateway.runs.list().find((r) => r.kind === 'router' && r.evalId === evalId)
    return {
      evalId,
      state: e.state,
      suggestion: e.suggestion,
      error: e.error,
      run: run?.state,
      usage: run?.usage,
    }
  }
  withdraw(evalId: string) {
    const e = this.evaluations.get(evalId)
    requireThat(e, 'SCOPE_DENIED')
    if (['queued', 'running'].includes(e.state)) this.evaluations.put(evalId, { ...e, state: 'cancelled' })
    return { evalId }
  }
  drain(paused: boolean) {
    for (const e of this.evaluations.list()) {
      const { evalId, engine, policyVersion } = e
      if (e.state === 'cancelled') {
        this.gateway.cancel(evalId)
        continue
      }
      if (e.state === 'done' || e.state === 'failed') continue
      try {
        requireThat(this.policy(e.projectId, engine) === policyVersion, 'SCOPE_DENIED')
      } catch {
        this.withdraw(evalId)
        this.gateway.cancel(evalId)
        continue
      }
      if (e.state !== 'queued' || paused || !this.config().engine_enabled || !this.gateway.capacity(evalId))
        continue
      const prompt = JSON.stringify({
        instruction:
          'Classify the request. summary must be submit for a clear task or clarify for ambiguous input. Empty replacement. No tools.',
        request: e.objective,
      })
      try {
        this.gateway.launch({ kind: 'router', evalId, engine, policyVersion }, prompt, () => {
          requireThat(
            this.config().engine_enabled && this.policy(e.projectId, engine) === policyVersion,
            'SCOPE_DENIED',
          )
          this.evaluations.put(evalId, { ...e, state: 'running' })
        })
      } catch (error) {
        const message = (error as Error).message
        this.evaluations.put(evalId, {
          ...e,
          state: 'failed',
          error: /^[A-Z_]+$/.test(message) ? message : 'LAUNCH_FAILED',
        })
      }
    }
  }
  complete(run: Run & { kind: 'router' }, receipt: Receipt) {
    const e = this.evaluations.get(run.evalId)!
    if (
      e.state !== 'running' ||
      run.policyVersion !== e.policyVersion ||
      run.engine !== e.engine ||
      this.policy(e.projectId, e.engine) !== run.policyVersion
    )
      return 'cancelled' as const
    const suggestion = receipt.result?.summary
    if (
      receipt.error ||
      receipt.code !== 0 ||
      receipt.result?.replacement !== '' ||
      (suggestion !== 'submit' && suggestion !== 'clarify')
    ) {
      receipt.error ??= 'INVALID_RESULT'
      this.evaluations.put(e.evalId, { ...e, state: 'failed', error: receipt.error })
      return 'failed' as const
    }
    this.evaluations.put(e.evalId, { ...e, state: 'done', suggestion })
    return 'succeeded' as const
  }
}
