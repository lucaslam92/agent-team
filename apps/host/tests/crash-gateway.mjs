import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from '../dist/commands/host.js'
import { Gateway } from '../dist/gateway/gateway.js'

const [state, file, trace] = process.argv.slice(2)
const db = new SqliteStore(join(state, 'agent.sqlite'), 'host')
const gateway = new Gateway(db, state, (engine) => ({
  bin: process.execPath,
  args: [join(import.meta.dirname, 'fake-cli.mjs'), engine, 'write', trace],
  env: {},
}))
const host = new Host(db, state, file, gateway)
host.handle({
  v: 1,
  op: 'submit',
  requestId: 'crash',
  args: {
    engine: 'codex',
    project: 'A',
    file: 'same.txt',
    objective: 'fix',
    write: true,
  },
})
// Child actually started, but no poll has imported the handle into SQLite.
while (!existsSync(trace)) await sleep(5)
process.kill(process.pid, 'SIGKILL')
