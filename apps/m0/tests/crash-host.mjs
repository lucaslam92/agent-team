import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SqliteStore } from '@auto-dev/storage'
import { TestHost, message } from '../dist/host.js'

const phase = process.argv[2]
const interrupt = () => process.kill(process.pid, 'SIGKILL')
const store = new SqliteStore('host.sqlite')
const host = new TestHost(store, {
  lookup(id) {
    if (existsSync(id + '.result'))
      return { state: 'confirmed', externalId: readFileSync(id + '.result', 'utf8') }
    return { state: existsSync(id + '.started') ? 'unknown' : 'absent' }
  },
  execute(id, op) {
    if (store.inTransaction()) throw new Error('uncommitted effect')
    if (phase === 'after-claim' && op.kind === 'start') interrupt()
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('fake-worker.mjs', import.meta.url)), id, op.kind, phase],
      { timeout: 5000 },
    )
    if (phase === 'after-launch' && child.signal === 'SIGKILL') interrupt()
    if (child.status !== 0) throw new Error(String(child.stderr))
    if (
      (phase === 'before-result' && op.kind === 'start') ||
      (phase === 'before-receipt' && op.kind === 'send')
    )
      interrupt()
    return id
  },
})
if (phase !== 'recover') {
  host.submit(message('one'))
  if (phase === 'before-commit') {
    store.atomic(() => {
      const op = host.journal.effects.list()[0].op
      if (!host.decide(op.triggerId, op.evalId)) throw new Error('expected active eval')
      if (store.tickets.list().length !== 1) throw new Error('expected a ticket')
      interrupt()
    })
  }
  host.step() // Commit approval, ticket, launch and acknowledgement.
  if (phase === 'after-commit') interrupt()
}
const state = host.drain()
console.log(JSON.stringify({ state, tickets: store.tickets.list(), receipts: host.journal.receipts.list() }))
store.close()
