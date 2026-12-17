import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { teamFixture, software } from './tests/team-fixture.mts'
import { sha } from './dist/execution/candidate.js'

const fixture = fileURLToPath(new URL('../../examples/m3/recall.mjs', import.meta.url))
const f = teamFixture(() => ({ bin: process.execPath, args: ['--permission', fixture], env: {} }))
const print = (data) => console.log(JSON.stringify(data))
function apply(rule, local, remote) {
  if (rule.offline === 'cache' || remote.version < local.version) return local
  if (remote.version > local.version) return remote
  if (rule.equalVersion === 'withdrawn' && remote.withdrawn) return remote
  return local
}
const old = { version: 1, withdrawn: false }
const recalled = { version: 2, withdrawn: true }
try {
  const { ticketId } = f.call('submit', software)
  print({ fixture: 'recall-v1', adapter: 'fake', source: sha(readFileSync(fixture)), request: software })
  function verify(v, expected) {
    const { team, teamEvents, runs, projectionMatches, runEvents, assignment } = f.call('export', {
      ticketId,
    })
    assert.ok(projectionMatches)
    assert.equal(team.phase, 'review')
    assert.equal(assignment.report.state, 'waiting')
    const batch = runs.filter((r) => r.planVersion === v)
    assert.deepEqual(
      batch.map((r) => r.taskId),
      expected,
    )
    const summary = batch.map((r) => {
      const events = runEvents.filter((e) => e.runId === r.runId)
      return {
        task: r.taskId,
        revision: r.revision,
        start: events[0].occurredAt,
        end: events.at(-1).occurredAt,
      }
    })
    const api = summary.find((r) => r.task === 'client-api')
    const web = summary.find((r) => r.task === 'client-web')
    if (api) {
      const overlap =
        Math.min(Date.parse(api.end), Date.parse(web.end)) -
        Math.max(Date.parse(api.start), Date.parse(web.start))
      assert.ok(overlap > 0)
      print({ version: v, overlapMs: overlap })
    }
    const artifacts = team.nodes.map((n) => ({
      task: n.task.taskId,
      revision: n.task.revision,
      digest: n.artifact.digest,
      inputs: n.attempt.manifest.handoffs.map((h) => h.completed),
    }))
    print({
      version: v,
      events: teamEvents
        .filter((e) => e.payload.type === 'started' && e.payload.attempt.manifest.planVersion === v)
        .map((e) => e.seq),
      runs: summary,
      artifacts,
      phase: team.phase,
      lastSeq: team.lastSeq,
      remaining: team.remaining,
      projectionMatches,
    })
    return ['api', 'web'].map((repo) => {
      const n = team.nodes.find((n) => n.task.repo === repo)
      const ws = f.db().records('workspace').get(n.artifact.owner)
      const bytes = readFileSync(join(ws.worktree, 'same.txt'))
      assert.equal(sha(bytes), n.artifact.fileDigest)
      return JSON.parse(bytes)
    })
  }
  const first = await f.until(ticketId)
  const all = ['requirements', 'rules', 'assessment', 'client-api', 'client-web', 'integration']
  const [api, web] = verify(1, all)
  assert.equal(apply(api, old, recalled).withdrawn, true)
  assert.equal(apply(web, old, recalled).withdrawn, false)
  print({ fault: 'stale Web cache', api: 'withdrawn', web: 'visible' })
  const unchanged = first.team.nodes.find((n) => n.task.repo === 'api').artifact.digest
  f.replan(
    ticketId,
    1,
    [{ taskId: 'client-web', objective: '重连刷新缓存，优先使用服务端结果' }],
    'Web 缓存过期',
  )
  const active = f.status(ticketId).runs.at(-1).runId
  f.reopen()
  const second = await f.until(ticketId)
  assert.equal(second.runs[6].runId, active)
  assert.equal(second.team.nodes.find((n) => n.task.repo === 'api').artifact.digest, unchanged)
  const both = verify(2, ['client-web', 'integration'])
  for (const rule of both) assert.equal(apply(rule, old, recalled).withdrawn, true)
  print({ reopened: true, apiReused: true, reconnect: 'passed' })
  f.replan(
    ticketId,
    2,
    [{ taskId: 'rules', objective: '服务端权威，同版本撤回优先，重复事件幂等' }],
    '共享同版本冲突规则变更',
  )
  await f.until(ticketId)
  for (const rule of verify(3, all.slice(1))) {
    const changed = apply(rule, { ...old, version: 2 }, recalled)
    assert.equal(changed.withdrawn, true)
    assert.deepEqual(apply(rule, changed, recalled), changed)
    assert.deepEqual(apply(rule, changed, old), changed)
  }
  print({ tie: 'passed', duplicate: 'passed', staleEvent: 'passed', automaticDelivery: false })
} finally {
  f.close()
}

const personal = teamFixture()
try {
  for (const objective of ['2 + 3？', '汇总资料。甲组完成接口。乙组完成联调。']) {
    const { ticketId } = personal.call('submit', { workflow: 'auto', personal: true, objective })
    const s = await personal.until(ticketId)
    assert.equal(s.binding.team.repositories.length, 0)
    if (s.team.plan.mode === 'direct') assert.equal(s.assignment.report.summary, '5')
    assert.equal(s.runs.length, objective.includes('汇总') ? 2 : 1)
    print({
      fixture: 'personal-v1',
      objective,
      mode: s.team.plan.mode,
      phase: s.team.phase,
      repositories: 0,
      tasks: s.team.nodes.map((n) => n.task.taskId),
      result: s.assignment.report.summary,
      artifacts: s.team.nodes.map((n) => n.artifact.digest),
    })
  }
} finally {
  personal.close()
}
