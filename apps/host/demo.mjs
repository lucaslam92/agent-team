import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './tests/fixture.mts'

const { root, state, file, config, save } = fixture()
const server = [join(import.meta.dirname, 'dist/bootstrap/main.js'), '--state', state, '--config', file]
let child
async function start() {
  child = spawn(process.execPath, server, { stdio: ['ignore', 'pipe', 'inherit'] })
  const ready = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')])
  assert.equal(String(ready[0]).trim(), 'ready')
}
async function stop(signal) {
  if (child?.exitCode === null && !child.signalCode) {
    const done = once(child, 'exit')
    child.kill(signal)
    await done
  }
}
let index = 0
const cli = (...args) => invoke(null, ...args)
function invoke(expectedError, ...args) {
  const cmd = [
    join(import.meta.dirname, '../cli/agentctl.mjs'),
    '--state',
    state,
    ...args,
    '--request-id',
    'demo-' + ++index,
  ]
  const r = spawnSync(process.execPath, cmd, { encoding: 'utf8', timeout: 10000 })
  assert.equal(r.status, expectedError ? 1 : 0, r.stderr + r.stdout)
  if (expectedError) return assert.equal(JSON.parse(r.stdout).error.code, expectedError)
  return JSON.parse(r.stdout).result
}
try {
  await start()
  assert.equal(statSync(join(state, 'agent.sock')).mode & 0o777, 0o600)
  const rival = spawnSync(process.execPath, server, { encoding: 'utf8', timeout: 5000 })
  assert.equal(rival.status, 1)
  assert.match(rival.stderr, /HOST_LOCKED/)
  assert.equal(cli('doctor').realWrites, false)
  console.log('fixture=v1 socket=0600 competing-host=HOST_LOCKED realWrites=false')
  const tickets = {}
  for (const p of ['A', 'B']) {
    cli('project', 'validate', p)
    const { ticketId } = cli(
      'submit',
      '--project',
      p,
      '--issue',
      '42',
      '--file',
      'same.txt',
      '--engine',
      'fake',
      p,
    )
    tickets[p] = ticketId
    cli('send', ticketId, p + ' 追问')
    const { outbox, artifacts } = cli('status', ticketId)
    assert.equal(outbox.length, 3)
    assert.ok(outbox.every((m) => m.channel.thread === p + '/app/issue/42'))
    assert.equal(outbox.at(-1).text, 'fake · ' + p + ' 追问')
    console.log(
      p,
      'thread=' + outbox[0].channel.thread,
      'sent=' + outbox.length,
      'same.txt=' + artifacts[0].result.sha256,
    )
  }
  invoke('SCOPE_DENIED', 'cancel', tickets.A, '--project', 'B')
  invoke('SCOPE_DENIED', 'attach', tickets.B, '--project', 'A', '--issue', '43', 'conflict')
  cli('cancel', tickets.A)
  invoke('NOT_RETRYABLE', 'retry', tickets.A)
  console.log('cross-attach=SCOPE_DENIED cross-cancel=SCOPE_DENIED stopped-retry=NOT_RETRYABLE')
  cli('pause')
  cli('send', tickets.B, '第二条')
  cli('send', tickets.B, '第三条')
  const before = cli('export', tickets.B)
  await stop('SIGKILL')
  await start()
  assert.equal(cli('doctor').pending, 2)
  assert.equal(cli('status', tickets.A).ended.outcome, 'stopped')
  cli('resume')
  const b = cli('export', tickets.B)
  assert.deepEqual(
    b.outbox.slice(-2).map((m) => m.text),
    ['fake · 第二条', 'fake · 第三条'],
  )
  assert.equal(b.assignment.id, before.assignment.id)
  assert.equal(b.outbox.length, 5)
  assert.equal(cli('events', tickets.B).filter((e) => e.type === 'assignment.started').length, 1)
  console.log('SIGKILL/restart A=stopped B=running starts=1 pending=2 resumed=第二条,第三条 sent=5')
  const personal = cli('submit', '--personal', '汇总随附文本。第二句')
  const result = cli('status', personal.ticketId)
  assert.equal(result.assignment.report.summary, '汇总随附文本')
  assert.ok(
    !result.binding.repo && !result.workspace.worktree && !existsSync(join(result.workspace.root, 'tree')),
  )
  console.log('personal=waiting repositories=0 worktrees=0 summary=' + result.assignment.report.summary)
  const unclear = cli('submit', '--alias', '样例', '待澄清')
  assert.equal(unclear.state, 'needs_clarification')
  assert.deepEqual(unclear.candidates, ['A', 'B'])
  const resolved = cli('clarify', unclear.intakeId, '--project', 'B')
  assert.equal(cli('status', resolved.ticketId).binding.projectId, 'B')
  config.projects[1].required_tools.push('missing-m1-tool')
  save()
  cli('send', resolved.ticketId, '投递重试')
  assert.match(cli('status', resolved.ticketId).delivery.error, /MISSING_TOOLS/)
  config.projects[1].required_tools.pop()
  save()
  cli('retry', resolved.ticketId)
  const retried = cli('export', resolved.ticketId)
  assert.equal(retried.ticket.assignments.length, 2)
  assert.equal(retried.outbox.at(-1).text, 'fake · 投递重试')
  console.log('alias=needs_clarification clarified=B failure=MISSING_TOOLS retry=running assignments=2')
} finally {
  await stop('SIGTERM')
  rmSync(root, { recursive: true, force: true })
}
