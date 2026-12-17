import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deliveryFixture } from './tests/delivery-fixture.mts'
import { sha } from './dist/execution/candidate.js'

const live = process.argv.includes('--live-codex')
const f = deliveryFixture(live)
const print = (x) => console.log(JSON.stringify(x))
try {
  const ticketId = f.submit()
  print({ fixture: 'recall-v1', ticketId, request: f.request })
  await f.until(ticketId, undefined, live ? 360000 : 20000)
  f.call('verify', { ticketId, expectedVersion: 1 })
  const s = await f.until(ticketId, (s) => s.acceptance?.phase !== 'reworking', live ? 360000 : 20000)
  const { phase, history, subjectDigest, version, error } = s.acceptance
  for (const e of history)
    print({
      fingerprint: e.fingerprint,
      subject: e.subjectDigest,
      verifier: e.verifierRun,
      exit: e.exitCode,
      checks: e.results,
    })
  assert.equal(phase, 'passed', error)
  if (!live) {
    assert.deepEqual(
      history.map((e) => e.exitCode),
      [1, 0],
    )
    assert.deepEqual(
      s.runs.filter((r) => r.planVersion === 2).map((r) => r.taskId),
      ['client-web', 'integration'],
    )
  }
  print({
    runs: s.runs.map(({ taskId, revision, engine, version, state, runId, usage, inputDigest, started }) => ({
      taskId,
      revision,
      engine,
      version,
      state,
      runId,
      usage,
      inputDigest,
      started,
    })),
  })
  assert.ok(s.runs.every((r) => r.engine === f.request.engine && r.state === 'succeeded'))
  f.call('deliver', { ticketId, subject: subjectDigest, expectedVersion: version })
  f.reopen()
  const result = f.call('export', { ticketId })
  assert.equal(result.ended?.outcome, 'completed')
  assert.equal(result.acceptance.integrity, 'confirmed')
  assert.ok(result.projectionMatches)
  const { receipt } = result.acceptance
  const folder = join(f.state, 'deliveries', receipt.key)
  const read = (name) => readFileSync(join(folder, name), 'utf8')
  for (const [name, hash] of Object.entries(receipt.artifacts)) assert.equal(sha(read(name)), hash)
  for (const repo of f.p.repositories) {
    const patch = join(folder, repo.id + '.patch')
    const git = (...args) => execFileSync('git', args, { cwd: repo.path })
    git('apply', '--check', patch)
    git('apply', patch)
    assert.equal(JSON.parse(readFileSync(join(repo.path, 'same.txt'), 'utf8')).offline, 'server')
    git('apply', '--reverse', patch)
    assert.equal(git('status', '--porcelain').length, 0)
  }
  assert.deepEqual(
    JSON.parse(
      execFileSync(process.execPath, ['--permission', '-e', read('verify.cjs')], {
        input: read('input.json'),
        env: {},
        encoding: 'utf8',
      }),
    ),
    history.at(-1).results,
  )
  print({
    events: result.events.map((e) => e.type),
    outcome: result.ended.outcome,
    receipt,
    applyAndReverse: true,
    reproduced: true,
  })
  if (process.env.M4_SAMPLE)
    cpSync(folder, process.env.M4_SAMPLE, { recursive: true, errorOnExist: true, force: false })
} finally {
  f.close()
}
