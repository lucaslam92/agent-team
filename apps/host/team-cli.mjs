import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { software, teamProject } from './tests/team-fixture.mts'

const f = teamProject()
let host,
  seq = 0
async function start() {
  host = spawn(
    process.execPath,
    [join(import.meta.dirname, 'dist/bootstrap/main.js'), '--config', f.file, '--state', f.state],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const ready = await Promise.race([once(host.stdout, 'data'), once(host, 'exit')])
  assert.equal(String(ready[0]).trim(), 'ready')
}
async function stop(signal) {
  if (!host || host.exitCode !== null || host.signalCode) return
  const exit = once(host, 'exit')
  host.kill(signal)
  await exit
}
function send(...args) {
  const reply = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, '../cli/agentctl.mjs'),
      '--state',
      f.state,
      '--request-id',
      'm3-' + ++seq,
      ...args,
    ],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 4000000 },
  )
  assert.ok(reply.stdout, reply.stderr)
  const value = JSON.parse(reply.stdout)
  if (!value.ok) throw Error(value.error.code)
  return value.result
}
try {
  await start()
  const { ticketId } = send(
    'submit',
    '--project',
    'A',
    '--workflow',
    'auto',
    '--repos',
    'api,web',
    '--write',
    '--file',
    'same.txt',
    software.objective,
  )
  const read = () => send('export', ticketId)
  async function wait() {
    for (let i = 0; i < 80; i++) {
      send('reconcile')
      const result = read()
      if (result.team.phase === 'review') return result
      assert.equal(result.team.phase, 'working')
      await sleep(80)
    }
    throw Error('TIMEOUT')
  }
  const first = await wait()
  const base = first.team.nodes[3].artifact.digest
  assert.equal(first.runs.length, 6)
  const invalid = [
    [1, { taskId: 'requirements', dependsOn: ['integration'], inputRefs: ['integration'] }, 'PLAN_CYCLE'],
    [1, { taskId: 'client-web', writeSet: ['../x'] }, 'SCOPE_DENIED'],
    [1, { taskId: 'rules', requiredChecks: [] }, 'CHECK_DOWNGRADE'],
    [
      1,
      { taskId: 'integration', dependsOn: ['requirements', 'client-api', 'client-web', 'missing'] },
      'INVALID_REFERENCE',
    ],
    [2, { taskId: 'rules', objective: 'stale' }, 'STALE_PLAN'],
  ]
  function revise(version, change) {
    send(
      'replan',
      ticketId,
      '--expected-version',
      String(version),
      '--reason',
      'Web cache',
      '--changes',
      JSON.stringify([change]),
    )
  }
  for (const [version, change, error] of invalid) {
    assert.throws(() => revise(version, change), { message: error })
    assert.deepEqual(read().team, first.team)
    console.log(
      JSON.stringify({
        fixture: 'cli-v1',
        change,
        error,
        unchanged: true,
        version: first.team.planVersion,
        remaining: first.team.remaining,
      }),
    )
  }
  revise(1, { taskId: 'client-web', objective: '刷新缓存' })
  const before = read().runs.at(-1).runId
  await stop('SIGKILL')
  await start()
  const second = await wait()
  assert.equal(second.runs.length, 8)
  assert.equal(second.runs[6].runId, before)
  assert.ok(second.projectionMatches)
  assert.equal(second.team.nodes[3].artifact.digest, base)
  assert.equal(second.team.phase, 'review')
  assert.equal(second.ended, undefined)
  console.log(
    JSON.stringify({
      fixture: 'cli-v1',
      restart: 'SIGKILL',
      sameRun: true,
      apiReused: true,
      runs: second.runs.length,
      phase: second.team.phase,
      projectionMatches: second.projectionMatches,
    }),
  )
  if (process.argv.includes('--delivery')) {
    const project = f.config.projects[0]
    project.required_checks = ['exact']
    project.acceptance = {
      version: 'cli-v1',
      maxRework: 0,
      rules: [
        {
          id: 'exact',
          repo: 'api',
          requirement: 'single file',
          path: [],
          equals: 'A\nanswer 1 \n',
          hint: 'exact',
        },
      ],
    }
    f.save()
    const id = send(
      'submit',
      '--project',
      'A',
      '--workflow',
      'direct',
      '--repos',
      'api',
      '--write',
      '--file',
      'same.txt',
      'fixture',
    ).ticketId
    const status = () => send('status', id)
    for (let i = 0; i < 60 && status().team?.phase !== 'review'; i++) {
      send('reconcile')
      await sleep(80)
    }
    const fact = (revision) =>
      send(
        'pr-fact',
        id,
        '--repo',
        'api',
        '--pr',
        '1',
        '--revision',
        String(revision),
        '--head',
        revision === 1 ? 'a'.repeat(40) : passed.history[0].subject.patches[0].patchDigest,
        '--outcome',
        'merged',
      )
    fact(1)
    assert.equal(status().acceptance.warning, 'MERGED_UNVERIFIED')
    send('verify', id, '--expected-version', '1')
    const passed = status().acceptance
    assert.equal(passed.phase, 'passed')
    const deliver = () => send('deliver', id, '--subject', passed.subjectDigest, '--expected-version', '1')
    assert.throws(deliver, { message: 'PR_HEAD_MISMATCH' })
    fact(2)
    assert.equal(status().ended, undefined)
    deliver()
    await stop('SIGTERM')
    await start()
    const result = status()
    assert.equal(result.ended.outcome, 'completed')
    assert.equal(result.acceptance.integrity, 'confirmed')
    console.log(
      JSON.stringify({
        fixture: 'cli-delivery-v1',
        ticketId: id,
        receipt: result.acceptance.receipt,
        outcome: result.ended.outcome,
        events: send('events', id).map((x) => x.type),
      }),
    )
  }
} finally {
  await stop('SIGTERM')
  rmSync(f.root, { recursive: true, force: true })
}
