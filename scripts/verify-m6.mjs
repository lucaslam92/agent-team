// Validate archived citations independently of the running host or an index.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const sha = (text) => createHash('sha256').update(text).digest('hex')
const progress = process.argv.includes('--progress')
function records(file) {
  if (progress) file = 'progress/' + file
  return readFileSync(new URL('../reports/m6/' + file, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
}
const seen = new Set()
for (const file of ['cli.log', 'clean-check.log']) {
  const stages = records(file).filter((r) => r.stage)
  // The clean run also exercises the original M6 demo before the progress demo.
  const rows = progress ? stages.slice(-7) : stages
  const expected = ['source', 'initial', 'delivery', 'reuse', 'recovery']
  if (progress) {
    expected.splice(2, 0, 'next')
    expected.splice(5, 0, 'next-readonly')
  }
  assert.deepEqual(
    rows.map((r) => r.stage),
    expected,
  )
  const [source, initial, { receipt, lesson }, reuse, recovery] = rows.filter(
    (r) => !r.stage.startsWith('next'),
  )
  if (progress) {
    const next = rows[2]
    assert.equal(next.checks, 1)
    assert.equal(next.manualVerify, false)
    assert.deepEqual(next.step, {
      ticketId: initial.ticketId,
      version: 1,
      action: 'deliver',
      subject: receipt.subjectDigest,
      autoVerify: true,
    })
    assert.deepEqual(rows[5].step, {
      ticketId: reuse.ticketId,
      version: 1,
      action: 'review',
      reason: 'READ_ONLY',
      autoVerify: false,
    })
    console.log(
      JSON.stringify({
        file,
        verified: initial.ticketId,
        subject: next.step.subject,
        readOnly: reuse.ticketId,
      }),
    )
  }
  assert.equal(source.foreignHits, 0)
  assert.equal(source.hits.length, 1)
  const original = source.hits[0]
  assert.notEqual(original.entryId, source.otherEntry)
  assert.equal(original.contentDigest, sha('Guide\n' + original.excerpt + '\n'))
  assert.equal(original.line, 2)
  assert.equal(source.queryDigest, sha('离线重连 刷新缓存 RECALL_TOKEN'))
  assert.equal(initial.knowledge.queryDigest, source.queryDigest)
  assert.equal(initial.knowledge.hits.length, 1)
  assert.equal(initial.knowledge.hits[0].entryId, original.entryId)
  assert.equal(initial.ticketId, receipt.ticketId)
  assert.equal(lesson.ticketId, receipt.ticketId)
  assert.equal(lesson.deliveryKey, receipt.key)
  assert.equal(lesson.fingerprint, receipt.fingerprint)
  assert.equal(lesson.patchDigest, receipt.artifacts['app.patch'])
  assert.equal(lesson.subject, receipt.subjectDigest)
  assert.notEqual(initial.ticketId, reuse.ticketId)
  assert.equal(reuse.knowledge.hits.length, 2)
  for (const { excerpt, ...citation } of [original, lesson]) {
    assert.equal(citation.excerptDigest, sha(excerpt))
    assert.equal(citation.commit, recovery.first)
    assert.equal(citation.projectId, 'A')
    assert.equal(citation.repo, 'app')
    assert.deepEqual(
      reuse.knowledge.hits.find((h) => h.entryId === citation.entryId),
      citation,
    )
  }
  for (const task of [initial, reuse]) {
    assert.ok(!seen.has(task.runId))
    seen.add(task.runId)
  }
  assert.equal(recovery.restart, 'SIGKILL')
  assert.equal(recovery.sameHits, true)
  assert.notEqual(recovery.first, recovery.second)
  assert.equal(recovery.stale.stale, 2)
  assert.deepEqual(recovery.stale.hits, [])
  assert.deepEqual(
    recovery.entries.map((x) => x.status),
    ['HEAD_CHANGED', 'HEAD_CHANGED', 'retired'],
  )
  console.log(
    JSON.stringify({
      file,
      source: original.entryId,
      lesson: lesson.entryId,
      run: reuse.runId,
      foreignHits: 0,
      reused: 2,
      stale: 2,
      retired: 1,
    }),
  )
}
const matrix = records('matrix.log')
if (progress) {
  assert.equal(matrix.length, 9)
  const published = matrix.filter((r) => r.receipts || r.lessons)
  assert.equal(published.length, 1)
  const [{ gates, checks, automatic, receipts, lessons }] = published
  assert.deepEqual([receipts, lessons], [1, 3])
  assert.deepEqual(
    gates.map((g) => [g.phase, g.version, g.reworks, g.proactive]),
    [['delivered', 2, 1, true]],
  )
  const [{ ticketId, fingerprint }] = gates
  assert.deepEqual(
    checks.map((c) => [c.id, c.version, c.exit]),
    [
      [ticketId, 1, 1],
      [ticketId, 2, 0],
    ],
  )
  assert.notEqual(checks[0].fingerprint, fingerprint)
  assert.equal(checks[1].fingerprint, fingerprint)
  assert.deepEqual(
    automatic.map((e) => [e.ticketId, e.type, e.ref]),
    ['1', '2'].map((ref) => [ticketId, 'verification.automatic', ref]),
  )
  console.log(JSON.stringify({ ticketId, fingerprint, exits: checks.map((c) => c.exit), receipts, lessons }))
} else {
  const crash = matrix.find((r) => r.signal === 'SIGKILL')
  assert.deepEqual(crash.afterCrash, { receipts: 0, lessons: 0 })
  assert.deepEqual(crash.afterRecovery, { receipts: 1, lessons: 1 })
  const rework = matrix.find((r) => r.test?.includes('learns only'))
  const transitions = rework.entries.filter((x) => x.source.failedFingerprint)
  assert.deepEqual(transitions.map((x) => x.source.ruleId).sort(), ['consistency', 'refresh'])
  for (const { entryId, source } of transitions) {
    assert.notEqual(source.failedFingerprint, source.fingerprint)
    assert.ok(rework.events.some((e) => e.type === 'knowledge.learned' && e.ref === entryId))
  }
  console.log(JSON.stringify({ crash, failedThenPassed: transitions.map((x) => x.source.ruleId) }))
}
