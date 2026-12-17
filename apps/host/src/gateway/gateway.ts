import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Store } from '@auto-dev/storage'
import { digest, requireThat, type Provider } from '../intake/registry.ts'
import { cli, versions, type Adapter, type Frame, type Usage } from './adapters.ts'
import type { Launch, Receipt } from './supervisor.ts'

import { fakeCommand } from '../team/fake.ts'

type Owner =
  | {
      kind: 'team'
      ticketId: string
      bindingId: string
      assignmentId: string
      attemptId: string
      planVersion: number
      taskId: string
      revision: number
      engine: Provider | 'fake'
      manifest: string
    }
  | { kind: 'router'; evalId: string; policyVersion: string; engine: Provider }
  | {
      kind: 'worker'
      ticketId: string
      assignmentId: string
      bindingId: string
      effectId: string
      triggerId: string
      engine: Provider
      inputId?: string
      manifest: string
      before: string
    }
export type Run = Owner & {
  runId: string
  token: string
  version: string
  started: number
  deadline: number
  inputDigest: string
  state: 'launching' | 'running' | 'cancelling' | 'unknown' | 'failed' | 'succeeded' | 'cancelled'
  usage: Usage
  error?: string
  code?: number | null
  signal?: string | null
  elapsedMs?: number
  pid?: number
  supervisor?: number
  turnStarted?: boolean
  stopped?: boolean
}
export type Limits = { concurrency: number; turns: number; timeoutMs: number; strictCost?: number }
export const limits: Limits = { concurrency: 2, turns: 8, timeoutMs: 120000 }
export const active = (r: Run) => !['failed', 'succeeded', 'cancelled'].includes(r.state)
type Event = Frame & { schemaVersion: 1; runId: string }
export class Gateway {
  readonly runs
  readonly events
  constructor(
    private store: Store,
    private state: string,
    private adapter: Adapter = cli,
    private budget = limits,
    private offline = fakeCommand,
  ) {
    this.runs = store.records<Run>('execution_run')
    this.events = store.records<Event>('run_event')
  }
  history(ticketId: string) {
    return this.runs
      .list()
      .filter((r): r is Run & { kind: 'worker' } => r.kind === 'worker' && r.ticketId === ticketId)
  }
  teamHistory(ticketId: string) {
    return this.runs
      .list()
      .filter((r): r is Run & { kind: 'team' } => r.kind === 'team' && r.ticketId === ticketId)
  }
  capacity(ticketId: string, taskId?: string) {
    const busy = this.runs.list().filter(active)
    const current = busy.filter((r) => (r.kind === 'router' ? r.evalId : r.ticketId) === ticketId)
    return (
      busy.length < this.budget.concurrency &&
      (taskId === undefined
        ? current.length === 0
        : current.length < 2 && current.every((r) => r.kind === 'team' && r.taskId !== taskId))
    )
  }
  private dir(r: Run) {
    return join(this.state, 'run-' + r.runId)
  }
  launch(owner: Owner, prompt: string, commit: (runId: string) => void) {
    requireThat(
      this.capacity(
        owner.kind === 'router' ? owner.evalId : owner.ticketId,
        owner.kind === 'team' ? owner.taskId : undefined,
      ),
      'RESOURCE_BUSY',
    )
    requireThat(this.budget.strictCost === undefined, 'UNSUPPORTED')
    requireThat(
      owner.kind !== 'worker' || this.history(owner.ticketId).length < this.budget.turns,
      'BUDGET_EXCEEDED',
    )
    requireThat(Buffer.byteLength(prompt) <= 200000, 'INPUT_LIMIT')
    const started = Date.now()
    const r: Run = {
      ...owner,
      runId: randomUUID(),
      token: randomUUID(),
      version: owner.engine === 'fake' ? 'offline-1' : versions[owner.engine],
      state: 'launching',
      usage: 'unknown',
      inputDigest: digest(prompt),
      started,
      deadline: started + this.budget.timeoutMs,
    }
    const cwd = this.dir(r),
      client = join(cwd, 'client')
    mkdirSync(cwd, { mode: 0o700 })
    mkdirSync(client, { mode: 0o700 })
    let request: Launch
    try {
      const command = r.engine === 'fake' ? this.offline() : this.adapter(r.engine, client)
      request = {
        runId: r.runId,
        token: r.token,
        deadline: r.deadline,
        engine: r.engine === 'fake' ? 'codex' : r.engine,
        command,
        prompt,
      }
      this.store.atomic(() => {
        this.runs.put(r.runId, r)
        commit(r.runId)
      })
    } catch (e) {
      rmSync(cwd, { recursive: true, force: true })
      throw e
    }
    // From this commit on, a missing supervisor receipt is ambiguous. Never respawn.
    try {
      const path = fileURLToPath(
        new URL('./supervisor.' + (import.meta.filename.endsWith('.ts') ? 'ts' : 'js'), import.meta.url),
      )
      const child = spawn(process.execPath, [path], {
        cwd,
        env: {},
        stdio: ['pipe', 'ignore', 'ignore'],
        detached: true,
      })
      child.on('error', () => {})
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify(request))
      child.unref()
    } catch {
      this.runs.put(r.runId, { ...r, state: 'unknown' })
    }
  }
  cancel(id: string) {
    for (const r of this.runs.list()) {
      if (
        (r.kind === 'team' ? r.attemptId : r.kind === 'worker' ? r.assignmentId : r.evalId) !== id ||
        !active(r)
      )
        continue
      const file = join(this.dir(r), 'cancel')
      if (existsSync(this.dir(r)) && !existsSync(file)) writeFileSync(file, '', { flag: 'wx' })
      if (r.state !== 'unknown') this.runs.put(r.runId, { ...r, state: 'cancelling' })
      return false
    }
    return true
  }
  poll(complete: (r: Run, receipt: Receipt) => 'failed' | 'succeeded' | 'cancelled') {
    for (const row of this.runs.list().filter(active)) {
      const read = (name: string) => {
        const file = join(this.dir(row), name)
        if (!existsSync(file)) return
        const data = JSON.parse(readFileSync(file, 'utf8'))
        requireThat(data.runId === row.runId && data.token === row.token, 'IDENTITY_CONFLICT')
        return data
      }
      try {
        const handle = read('handle')
        const receipt: Receipt | undefined = read('receipt')
        const run = {
          ...row,
          pid: handle?.pid,
          supervisor: handle?.supervisor,
          turnStarted: !!read('started'),
        }
        if (!receipt) {
          if (Date.now() > run.deadline + 5000 || (!handle && Date.now() > run.started + 5000))
            run.state = 'unknown'
          else if (handle && run.state === 'launching') run.state = 'running'
          if (digest(run) !== digest(row)) this.runs.put(run.runId, run)
          continue
        }
        requireThat(receipt.stopped === true, 'CLEANUP_UNKNOWN')
        this.store.atomic(() => {
          const current = this.runs.get(run.runId)!
          requireThat(active(current) && current.token === row.token, 'STALE_RUN')
          for (const [i, e] of receipt.events.entries()) {
            requireThat(e.sequence === i + 1 && e.eventId === String(i + 1), 'EVENT_CONFLICT')
            this.events.put(run.runId + '/' + e.eventId, {
              ...e,
              runId: run.runId,
              schemaVersion: 1,
            })
          }
          const state = complete(run, receipt)
          this.runs.put(run.runId, {
            ...run,
            state,
            stopped: true,
            error: receipt.error,
            usage: receipt.usage,
            elapsedMs: receipt.ended - run.started,
            code: receipt.code,
            signal: receipt.signal,
          })
        })
      } catch (e) {
        const error = (e as Error).message
        this.runs.put(row.runId, {
          ...row,
          state: 'unknown',
          error: /^[A-Z_]+$/.test(error) ? error : 'RECONCILIATION_REQUIRED',
        })
      }
    }
  }
}
