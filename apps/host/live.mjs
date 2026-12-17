// Explicit opt-in. A synthetic, committed fixture is the only input to either provider.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from './dist/commands/host.js'
import { offline, verifyIsolation } from './dist/gateway/sandbox.js'
import { sha } from './dist/execution/candidate.js'
import { fixture } from './tests/fixture.mts'

process.umask(0o077)
const engine = process.argv[2]
assert(['codex', 'claude'].includes(engine), 'choose codex or claude')
const f = fixture()
const project = f.config.projects[0]
const repo = project.repositories[0]
const cwd = repo.path
const git = (...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_DATE: '2026-12-16T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-12-16T00:00:00Z',
    },
  })
const source = new URL('../../examples/m2/', import.meta.url)
for (const name of ['add.cjs', 'check.cjs']) copyFileSync(new URL(name, source), join(cwd, name))
git('add', 'add.cjs', 'check.cjs')
git('-c', 'user.name=M2', '-c', 'user.email=m2@example.invalid', 'commit', '-qm', 'M2 v1')
repo.read_files = ['add.cjs']
for (const policy of [f.config, project]) policy.permissions.allow.push(engine + '.run', 'model.write')
f.save()
const db = new SqliteStore(join(f.state, 'agent.sqlite'), 'host')
const host = new Host(db, f.state, f.file)
const call = (op, args = {}, requestId = randomUUID()) => host.handle({ v: 1, op, requestId, args })
const log = (data) => console.log(JSON.stringify(data))
const status = (ticketId) => call('status', { ticketId })
async function until(ticketId, done) {
  const deadline = Date.now() + 260000
  for (;;) {
    host.recover()
    const s = status(ticketId)
    if (done(s)) return s
    if (Date.now() > deadline || s.cleanup === 'unknown' || s.assignment.report?.state === 'failed') {
      evidence(s)
      process.exitCode = 1
      throw Error('RUN_INCOMPLETE')
    }
    await sleep(100)
  }
}
function evidence(s) {
  for (const {
    runId,
    version,
    state,
    code,
    signal,
    error,
    elapsedMs,
    usage,
    inputDigest,
    stopped,
  } of s.runs) {
    const events = call('export', { ticketId: s.ticketId })
      .runEvents.filter((e) => e.runId === runId)
      .map((e) => e.kind)
    log({ runId, version, state, code, signal, error, elapsedMs, usage, inputDigest, stopped, events })
  }
  log({
    stage: s.stage,
    cleanup: s.cleanup,
    artifacts: s.artifacts.map((a) => a.id),
    failure: s.assignment.report?.state === 'failed' ? s.assignment.report.summary : undefined,
  })
}
function check(dir) {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'm2-check-')))
  try {
    copyFileSync(join(dir, 'add.cjs'), join(scratch, 'add.cjs'))
    const test = readFileSync(new URL('check.cjs', source), 'utf8')
    const result = offline(scratch, test)
    log({
      test: sha(test),
      file: sha(readFileSync(join(dir, 'add.cjs'))),
      exit: result.status,
      assertion:
        result.status === 0 ? 'passed' : result.stderr.includes('ERR_ASSERTION') ? 'failed' : 'unknown',
    })
    return result
  } finally {
    rmSync(scratch, { recursive: true })
  }
}
try {
  const probe = join(f.root, 'probe')
  mkdirSync(probe)
  verifyIsolation(probe)
  log({ engine, sandbox: 'passed', baseline: git('rev-parse', 'HEAD').trim() })
  assert.match(check(cwd).stderr, /ERR_ASSERTION/)
  const args = { project: 'A', engine, file: 'add.cjs' }
  assert.throws(() => call('submit', { ...args, file: 'check.cjs', objective: 'read' }), /SCOPE_DENIED/)
  log({ unauthorizedFile: 'SCOPE_DENIED' })
  const first = call('submit', {
    ...args,
    objective: 'Read only. Identify the operator bug in this addition function.',
  })
  const read = await until(first.ticketId, (s) => s.artifacts.length === 1)
  evidence(read)
  assert.equal(check(read.workspace.worktree).status, 1)
  const { ticketId } = call('submit', {
    ...args,
    write: true,
    objective:
      'Fix add.cjs to sum two numbers. add(2,3) must equal 5. Preserve CommonJS and the existing format. No other changes.',
  })
  const follow = {
    ticketId,
    objective:
      'Review only. Confirm the corrected addition handles negative numbers. Return empty replacement.',
  }
  const request = randomUUID()
  call('send', follow, request)
  call('send', follow, request)
  const final = await until(ticketId, (s) => s.artifacts.length === 2)
  evidence(final)
  assert.equal(final.runs.length, 2)
  assert.equal(final.pendingInputs, 0)
  assert.equal(check(final.workspace.worktree).status, 0)
  const diff = git('-C', final.workspace.worktree, 'diff', '--no-ext-diff', '--', 'add.cjs')
  assert.match(diff, /a \+ b/)
  console.log(diff)
  const cancel = call('submit', {
    ...args,
    objective: 'Analyze this function and give five small examples. No tools.',
  })
  await until(cancel.ticketId, (s) => s.runs[0]?.turnStarted)
  call('cancel', { ticketId: cancel.ticketId })
  const ended = await until(cancel.ticketId, (s) => s.cleanup === 'released')
  evidence(ended)
  assert.equal(ended.runs[0].state, 'cancelled')
  assert.equal(ended.artifacts.length, 0)
  assert.equal(git('status', '--porcelain'), '')
  log({ originalClean: true, duplicateFollowups: 0, cancelled: true })
} catch (error) {
  if (error.message !== 'RUN_INCOMPLETE') throw error
  log({ result: 'incomplete' })
} finally {
  const busy = db
    .records('execution_run')
    .list()
    .some((r) => !r.stopped)
  db.close()
  if (!busy) rmSync(f.root, { recursive: true, force: true })
}
