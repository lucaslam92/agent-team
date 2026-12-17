// A temporary loopback SSH endpoint. No daemon, user account or system key is configured.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { teamProject } from './tests/team-fixture.mts'
import { baseline, configure, content, service } from './tests/remote-fixture.mts'
import { sha } from './dist/execution/candidate.js'
const require = createRequire(new URL('../../examples/m5/package.json', import.meta.url))
const { Server, utils } = require('ssh2')
const hostKey = utils.generateKeyPairSync('ed25519')
const userKey = utils.generateKeyPairSync('ed25519')
const user = utils.parseKey(userKey.public)
const f = teamProject()
let host,
  app,
  seq = 0
const calls = []
const connections = new Set()
const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
  connections.add(client)
  client.on('close', () => connections.delete(client))
  client.on('error', () => client.end())
  client
    .on('authentication', (ctx) => {
      if (
        ctx.username === 'm5test' &&
        ctx.method === 'publickey' &&
        ctx.key.algo === user.type &&
        ctx.key.data.equals(user.getPublicSSH()) &&
        (!ctx.signature || user.verify(ctx.blob, ctx.signature) === true)
      )
        ctx.accept()
      else ctx.reject(['publickey'])
    })
    .on('ready', () =>
      client.on('session', (accept) => {
        accept().on('exec', (accept, reject, info) => {
          if (info.command !== 'auto-dev-m5') return reject()
          const stream = accept()
          stream.on('error', () => client.end())
          let input = ''
          stream.on('data', (chunk) => {
            input += chunk
            if (input.length > 131072) client.end()
          })
          stream.on('end', async () => {
            try {
              const q = JSON.parse(input)
              const result = await app.send(q)
              calls.push({ action: q.action, lookup: q.lookup, executionId: q.executionId })
              // Drop the connection after activation and before the host can persist the receipt.
              if (q.action === 'deploy' && !q.lookup) {
                host.kill('SIGKILL')
                client.end()
                return
              }
              stream.write(result)
              stream.exit(0)
              stream.end()
            } catch {
              client.end()
            }
          })
        })
      }),
    )
})
async function start() {
  host = spawn(
    process.execPath,
    [join(import.meta.dirname, 'dist/bootstrap/main.js'), '--state', f.state, '--config', f.file],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const ready = await Promise.race([once(host.stdout, 'data'), once(host, 'exit')])
  assert.equal(String(ready[0]).trim(), 'ready')
}
async function cli(...args) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      join(import.meta.dirname, '../cli/agentctl.mjs'),
      '--state',
      f.state,
      '--request-id',
      'm5-' + ++seq,
      ...args,
    ],
    { timeout: 10000 },
  )
  const reply = JSON.parse(stdout)
  assert.equal(reply.ok, true)
  return reply.result
}
async function wait(check) {
  for (let i = 0; i < 120; i++) {
    const answer = await check()
    if (answer) return answer
    await sleep(80)
  }
  throw Error('TIMEOUT')
}
try {
  app = await service(f.root)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const target = configure(f, server.address().port)
  const credentials = join(f.state, 'credentials')
  mkdirSync(credentials, { mode: 0o700 })
  const ref = join(credentials, target.credential_ref)
  writeFileSync(ref + '.key', userKey.private, { mode: 0o600 })
  const pin = (key) =>
    writeFileSync(ref + '.hosts', '[127.0.0.1]:' + target.port + ' ' + key.public.trim() + '\n', {
      mode: 0o600,
    })
  pin(userKey)
  await start()
  const { ticketId } = await cli(
    'submit',
    '--project',
    'A',
    '--repos',
    'api',
    '--workflow',
    'direct',
    '--file',
    'same.txt',
    '--target',
    target.id,
    '--write',
    'fixture',
  )
  const status = () => cli('status', ticketId)
  await wait(async () => {
    await cli('reconcile')
    return (await status()).team.phase === 'review'
  })
  await cli('verify', ticketId, '--expected-version', '1')
  const subject = (await status()).acceptance.subjectDigest
  await cli('deliver', ticketId, '--expected-version', '1', '--subject', subject)
  const remote = (action, ...args) => cli('remote', ticketId, action, '--target', target.id, ...args)
  const finish = () =>
    wait(async () => {
      const r = (await status()).remote.at(-1)
      return !['running', 'queued'].includes(r.state) && r
    })
  async function run(action, ...args) {
    await remote(action, ...args)
    const r = await finish()
    console.log(JSON.stringify(r))
    assert.equal(r.state, 'succeeded')
    return r
  }
  await remote('probe')
  assert.equal((await finish()).state, 'failed')
  assert.equal(calls.length, 0)
  console.log(JSON.stringify({ incorrectHostKey: 'rejected', requests: 0 }))
  pin(hostKey)
  const probe = await run('probe')
  assert.equal(probe.result.current, baseline)
  await run('transfer', '--subject', subject)
  const exit = once(host, 'exit')
  const { executionId } = await remote('deploy', '--subject', subject, '--previous', probe.result.revision)
  await wait(() => host.signalCode)
  assert.equal((await exit)[1], 'SIGKILL')
  assert.equal(app.snapshot().current, sha(content))
  await start()
  assert.equal((await status()).remote.at(-1).state, 'unknown')
  assert.equal((await cli('doctor')).remote[0].executionId, executionId)
  console.log(JSON.stringify({ restart: 'SIGKILL', state: 'unknown', executionId }))
  await cli('reconcile')
  const applied = await finish()
  assert.equal(applied.state, 'succeeded')
  assert.equal(applied.executionId, executionId)
  console.log(JSON.stringify(applied))
  await run('service_status')
  await run('health')
  await run('verify')
  await run('logs')
  const rollback = await run('rollback', '--deployment', executionId)
  assert.equal(rollback.result.current, baseline)
  assert.equal(app.snapshot().current, baseline)
  assert.equal(calls.filter((q) => q.action === 'deploy' && !q.lookup).length, 1)
  assert.equal(calls.filter((q) => q.action === 'deploy' && q.lookup).length, 1)
  assert.deepEqual((await cli('doctor')).remote, [])
  console.log(
    JSON.stringify({
      transport: 'OpenSSH loopback',
      ssh2: require('ssh2/package.json').version,
      calls,
      restored: true,
      locked: 0,
    }),
  )
} finally {
  if (host && host.exitCode === null && !host.signalCode) {
    const stopped = once(host, 'exit')
    host.kill('SIGTERM')
    await stopped
  }
  for (const conn of connections) conn.end()
  server.close()
  app?.close()
  rmSync(f.root, { recursive: true, force: true })
}
