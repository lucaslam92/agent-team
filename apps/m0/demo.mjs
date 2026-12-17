import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { latestAssignment } from '@auto-dev/core'
import { SqliteStore } from '@auto-dev/storage'
import { TestHost, message, versionOf } from './dist/host.js'
import { FakeAdapter, identity } from './dist/ports.js'

const dir = mkdtempSync(join(tmpdir(), 'm0-demo-'))
const file = join(dir, 'demo.sqlite')
let db = new SqliteStore(file)
try {
  const adapter = new FakeAdapter()
  const initial = new TestHost(db, adapter)
  for (let i = 0; i < 10; i++) initial.submit(message('demo-01'))
  initial.step()
  const [ticket] = db.tickets.list()
  console.log(
    'submitted=10 tickets=' + db.tickets.list().length,
    'assignment=' + latestAssignment(ticket).state,
  )
  db.close()
  db = new SqliteStore(file)
  const host = new TestHost(db, adapter)
  host.drain()
  const current = () => db.tickets.get(ticket.id)
  const owner = identity(current(), latestAssignment(current()))
  console.log('reopened assignment=' + latestAssignment(current()).state)
  host.submit(message('demo-02', 'follow up'))
  const ids = current().undelivered
  host.drain()
  assert.equal(host.read(owner, 'read', ids), 'accepted')
  host.verified(owner, 'checked', 'fixture passed', versionOf(current()))
  host.drain()
  assert.equal(current().ended.outcome, 'completed')
  assert.equal(adapter.calls.filter((c) => c.kind === 'start').length, 1)
  console.log('effects=' + adapter.calls.map((c) => c.kind).join(','), 'outcome=' + current().ended.outcome)
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}
