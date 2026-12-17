import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fixture } from './tests/fixture.mts'
import { enable, commit } from './tests/knowledge-fixture.mts'
import { digest } from './dist/intake/registry.js'
import { sha } from './dist/execution/candidate.js'

const progress = process.argv.includes('--progress')
const f = fixture()
const [a, b] = f.config.projects
const repo = a.repositories[0]
const guide = '离线重连必须刷新缓存，检查 RECALL_TOKEN'
const nextGuide = '离线重连后核对最新版本 NEW_VERSION'
const query = '离线重连 刷新缓存 RECALL_TOKEN'
const scope = ['--project', 'A', '--repo', 'app']
const index = ['knowledge-index', ...scope, '--file', 'guide.txt']
const search = () => cli('knowledge-search', ...scope, query)
const print = (value) => console.log(JSON.stringify(value))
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
  if (!host || host.signalCode || host.exitCode !== null) return
  const done = once(host, 'exit')
  host.kill(signal)
  await done
}
function cli(...args) {
  const out = execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, '../cli/agentctl.mjs'),
      '--state',
      f.state,
      '--request-id',
      'm6-' + ++seq,
      ...args,
    ],
    { timeout: 10000, maxBuffer: 4000000 },
  )
  return JSON.parse(out).result
}
async function task(learn) {
  const { ticketId } = cli(
    'submit',
    '--project',
    'A',
    '--workflow',
    'direct',
    '--repos',
    'app',
    ...(learn && progress ? ['--auto-verify'] : []),
    ...(learn ? ['--learn', '--write', '--file', 'same.txt'] : ['--knowledge']),
    query,
  )
  for (let i = 0; i < 80; i++) {
    if (!progress) cli('reconcile')
    const s = cli('export', ticketId)
    if (s.team.phase === 'review') {
      const { runId, manifest } = s.team.nodes[0].attempt
      assert.ok(s.projectionMatches)
      assert.equal(digest(manifest), s.runs[0].manifest)
      assert.ok(s.events.some((e) => e.type === 'knowledge.hit' && e.ref === runId))
      print({
        stage: learn ? 'initial' : 'reuse',
        ticketId,
        runId,
        attemptId: manifest.attemptId,
        manifestDigest: digest(manifest),
        inputDigest: s.runs[0].inputDigest,
        knowledge: manifest.knowledge,
      })
      return s
    }
    assert.equal(s.team.phase, 'working')
    await sleep(50)
  }
  throw Error('TIMEOUT')
}
try {
  f.config.team_enabled = true
  for (const p of [a, b]) p.repositories[0].read_files.push('guide.txt')
  a.required_checks = ['refresh']
  a.acceptance = {
    version: 'guide-v1',
    maxRework: 0,
    rules: [
      {
        id: 'refresh',
        repo: 'app',
        path: [],
        requirement: '离线重连需要刷新缓存',
        hint: '刷新缓存并核对服务端版本',
        equals: 'A\nanswer 1 \n',
      },
    ],
  }
  if (progress)
    for (const layer of [a.permissions, f.config.permissions]) layer.allow.push('verification.auto')
  enable(f)
  const first = commit(repo.path, 'Guide\n' + guide + '\n', 'guide.txt')
  commit(b.repositories[0].path, 'RECALL_TOKEN OTHER_PROJECT', 'guide.txt')
  await start()
  const entry = cli(...index)
  assert.equal(entry.commit, first)
  const other = cli('knowledge-index', '--project', 'B', '--repo', 'app', '--file', 'guide.txt')
  const result = search()
  assert.deepEqual(
    result.hits.map((x) => x.entryId),
    [entry.entryId],
  )
  assert.equal(result.hits[0].excerptDigest, sha(guide))
  assert.equal(cli('knowledge-search', ...scope, 'OTHER_PROJECT').hits.length, 0)
  print({ stage: 'source', otherEntry: other.entryId, foreignHits: 0, ...result })
  const s = await task(true)
  assert.equal(s.team.nodes[0].attempt.manifest.knowledge.hits[0].entryId, entry.entryId)
  const id = s.ticketId
  if (!progress) cli('verify', id, '--expected-version', '1')
  else {
    const steps = cli('next', '--project', 'A')
    assert.equal(steps.length, 1)
    const [step] = steps
    assert.equal(step.ticketId, id)
    assert.equal(step.action, 'deliver')
    assert.equal(step.subject, s.acceptance.subjectDigest)
    assert.equal(s.acceptance.proactive, true)
    assert.equal(s.events.filter((e) => e.type === 'verification.automatic').length, 1)
    print({ stage: 'next', step, checks: s.acceptance.history.length, manualVerify: false })
  }
  const passed = cli('status', id).acceptance
  assert.equal(passed.phase, 'passed')
  assert.equal(search().hits.length, 1)
  cli('deliver', id, '--expected-version', '1', '--subject', passed.subjectDigest)
  const receipt = cli('status', id).acceptance.receipt
  if (progress) assert.deepEqual(cli('next', '--project', 'A'), [])
  const learned = search()
  const lesson = learned.hits.find((h) => h.kind === 'lesson')
  assert.equal(lesson.ticketId, id)
  assert.equal(lesson.fingerprint, receipt.fingerprint)
  print({ stage: 'delivery', receipt, lesson })
  await stop('SIGKILL')
  await start()
  assert.deepEqual(search(), learned)
  const reuse = await task(false)
  assert.ok(reuse.team.nodes[0].attempt.manifest.knowledge.hits.some((h) => h.entryId === lesson.entryId))
  assert.equal(reuse.acceptance, undefined)
  if (progress) {
    const [step] = cli('next', '--project', 'A')
    assert.equal(step.action, 'review')
    assert.equal(step.autoVerify, false)
    print({ stage: 'next-readonly', step })
  }
  const second = commit(repo.path, nextGuide, 'guide.txt')
  const stale = search()
  assert.deepEqual(stale.hits, [])
  assert.equal(stale.stale, 2)
  const updated = cli(...index)
  assert.equal(updated.commit, second)
  assert.equal(cli('knowledge-search', ...scope, 'NEW_VERSION').hits[0].entryId, updated.entryId)
  cli('knowledge-retire', ...scope, updated.entryId)
  assert.deepEqual(search().hits, [])
  const entries = cli('knowledge-list', ...scope)
  assert.deepEqual(
    entries.map((e) => e.status),
    ['HEAD_CHANGED', 'HEAD_CHANGED', 'retired'],
  )
  print({ stage: 'recovery', restart: 'SIGKILL', sameHits: true, first, second, stale, entries })
} finally {
  await stop('SIGTERM')
  rmSync(f.root, { recursive: true, force: true })
}
