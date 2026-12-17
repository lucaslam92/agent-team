// Recheck the archived loopback runs without contacting a target.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const sha = (text) => createHash('sha256').update(text).digest('hex')
const prior = sha('stable')
const expected = sha('A\nanswer 1 \n')
const ids = new Set()
for (const file of ['ssh.log', 'clean-check.log']) {
  const log = readFileSync(new URL('../reports/m5/' + file, import.meta.url), 'utf8')
  assert.doesNotMatch(log, /PRIVATE KEY|SECRET-DO-NOT-LOG|"upload"|"download"/)
  const rows = log
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
  const pin = rows.findIndex((row) => row.incorrectHostKey === 'rejected')
  assert.ok(pin >= 0 && rows[pin].requests === 0)
  const [probe, transfer, crash, deploy, status, health, verify, logs, rollback, summary] = rows.slice(
    pin + 1,
  )
  assert.equal(crash.restart, 'SIGKILL')
  assert.equal(crash.state, 'unknown')
  assert.equal(crash.executionId, deploy.executionId)
  assert.equal(summary.restored, true)
  assert.equal(summary.locked, 0)
  const runs = [probe, transfer, deploy, status, health, verify, logs, rollback]
  assert.deepEqual(
    runs.map((r) => r.action),
    ['probe', 'transfer', 'deploy', 'service_status', 'health', 'verify', 'logs', 'rollback'],
  )
  const requests = runs.map(({ executionId, action }) => ({ executionId, action, lookup: false }))
  requests.splice(3, 0, { ...requests[2], lookup: true })
  assert.deepEqual(summary.calls, requests)
  for (const run of runs) {
    assert.equal(run.state, 'succeeded')
    assert.equal(run.ticketId, probe.ticketId)
    assert.equal(run.targetId, 'api-test')
    assert.equal(run.policy, probe.policy)
    assert.ok(!ids.has(run.executionId))
    ids.add(run.executionId)
    assert.ok(run.result.healthy && run.result.verified)
  }
  assert.equal(transfer.artifact, expected)
  assert.equal(deploy.subject, transfer.subject)
  assert.equal(deploy.artifact, expected)
  assert.equal(deploy.previous, probe.result.revision)
  assert.equal(deploy.result.before, prior)
  for (const run of [deploy, status, health, verify, logs]) {
    assert.equal(run.result.current, expected)
    assert.equal(run.result.revision, deploy.executionId)
  }
  assert.equal(rollback.previous, deploy.executionId)
  assert.equal(rollback.result.before, expected)
  assert.equal(rollback.result.current, prior)
  assert.equal(rollback.result.revision, rollback.executionId)
  assert.ok(rollback.result.applied && deploy.result.applied)
  console.log(
    JSON.stringify({
      file,
      deployment: deploy.executionId,
      writes: 1,
      lookups: 1,
      deployed: expected,
      restored: prior,
      verified: true,
    }),
  )
}
