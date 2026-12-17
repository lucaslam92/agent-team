import type { Transport } from '../dist/remote/ssh.js'
import { fixture } from './fixture.mts'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { SqliteStore } from '@auto-dev/storage'
import { Gateway } from '../dist/gateway/gateway.js'
import type { Command } from '../dist/gateway/sandbox.js'
import { Host } from '../dist/commands/host.js'
import { rmSync } from 'node:fs'

export const software = {
  workflow: 'auto',
  project: 'A',
  repos: 'api,web',
  file: 'same.txt',
  write: true,
  objective: '允许撤回消息，离线设备重连时恢复撤回状态，重复事件幂等，失败时反馈。',
}
export function teamProject() {
  const f = fixture()
  const [app, other] = f.config.projects
  app!.repositories[0]!.id = 'api'
  app!.repositories.push({ ...other!.repositories[0]!, id: 'web' })
  f.config.projects = [app!]
  f.config.team_enabled = true
  f.save()
  return f
}
export function teamFixture(offline?: () => Command, transport?: Transport) {
  const f = teamProject()
  let db: SqliteStore, host: Host
  const open = () => {
    db = new SqliteStore(join(f.state, 'agent.sqlite'), 'host')
    host = new Host(db, f.state, f.file, new Gateway(db, f.state, undefined, undefined, offline), transport)
  }
  open()
  function call(op: string, args: object = {}, requestId: string = randomUUID()): any {
    return host.handle({ v: 1, op, args, requestId })
  }
  function status(ticketId: string) {
    return call('status', { ticketId })
  }
  async function until(
    ticketId: string,
    predicate: (s: any) => boolean = (s) => s.team?.phase === 'review',
    timeout = 15000,
  ) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      host.recover()
      const s = status(ticketId)
      if (predicate(s)) return s
      if (s.cleanup === 'unknown' || s.team?.phase === 'blocked')
        throw Error(JSON.stringify({ team: s.team?.reason, runs: s.runs }))
      await sleep(timeout > 15000 ? 250 : 25)
    }
    throw Error(JSON.stringify(status(ticketId).runs))
  }
  const replan = (ticketId: string, expectedVersion: number, changes: unknown[], reason = 'revise') =>
    call('replan', { ticketId, expectedVersion, changes, reason })
  return {
    ...f,
    call,
    status,
    until,
    replan,
    db: () => db,
    open,
    reopen() {
      db.close()
      open()
    },
    close() {
      db.close()
      rmSync(f.root, { recursive: true, force: true })
    },
  }
}
