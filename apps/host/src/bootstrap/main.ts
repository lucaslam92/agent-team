import { chmodSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from '../commands/host.ts'
import { requireThat } from '../intake/registry.ts'

const socket = 'agent.sock'
function errorCode(e: unknown) {
  const message = e instanceof Error ? e.message : ''
  if (message.startsWith('Unsupported host schema')) return 'UNSUPPORTED_SCHEMA'
  if (e instanceof SyntaxError) return 'INVALID_JSON'
  return /^[A-Z_]+(?: [\w.,+-]+)?$/.test(message) ? message : 'HOST_ERROR'
}
function main() {
  const { values } = parseArgs({ options: { state: { type: 'string' }, config: { type: 'string' } } })
  const file = resolve(values.config ?? 'projects.json')
  const state = resolve(values.state ?? process.env.AGENT_STATE ?? '.agent')
  process.umask(0o077)
  mkdirSync(state, { recursive: true, mode: 0o700 })
  const s = lstatSync(state)
  requireThat(
    s.isDirectory() && s.uid === process.getuid!() && !(s.mode & 0o077),
    'PRIVATE_DIRECTORY_REQUIRED',
  )
  process.chdir(state) // relative Unix socket avoids the platform sun_path limit
  const lock = new DatabaseSync('owner.sqlite')
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch {
    throw new Error('HOST_LOCKED')
  }
  const store = new SqliteStore('agent.sqlite', 'host')
  const host = new Host(store, realpathSync.native('.'), file)
  const stale = lstatSync(socket, { throwIfNoEntry: false })
  if (stale) {
    requireThat(stale.isSocket() && stale.uid === s.uid, 'INVALID_SOCKET')
    unlinkSync(socket)
  }
  // Directory traversal and socket access are both owner-only. No caller-provided principal.
  const server = createServer((client) => {
    let buffer = ''
    client.setEncoding('utf8')
    client.setTimeout(10000, () => client.destroy())
    client.on('error', () => client.destroy())
    client.on('data', (chunk) => {
      if (client.writableEnded) return
      buffer += chunk
      if (buffer.length > 65536) return client.destroy()
      if (!buffer.includes('\n')) return
      let requestId
      try {
        const req = JSON.parse(buffer)
        requestId = typeof req?.requestId === 'string' ? req.requestId : undefined
        client.end(JSON.stringify({ v: 1, requestId, ok: true, result: host.handle(req) }) + '\n')
      } catch (error) {
        const message = errorCode(error)
        client.end(
          JSON.stringify({
            v: 1,
            requestId,
            ok: false,
            error: { code: message.split(' ')[0], message, retryable: false, ref: requestId },
          }) + '\n',
        )
      }
    })
  })
  server.listen(socket, () => {
    chmodSync(socket, 0o600)
    console.log('ready')
  })
  const timer = setInterval(() => {
    try {
      host.recover()
    } catch (e) {
      console.error(errorCode(e))
    }
  }, 1000)
  const close = () => {
    clearInterval(timer)
    server.close(async () => {
      await host.shutdown()
      store.close()
      lock.close()
    })
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}
try {
  main()
} catch (error) {
  console.error(errorCode(error))
  process.exitCode = 1
}
