import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Config } from '../src/intake/registry.ts'
import { sha } from '../dist/execution/candidate.js'
import type { Request } from '../dist/remote/ssh.js'

export const targetScript = fileURLToPath(new URL('../../../scripts/m5_target.py', import.meta.url))
export const content = 'A\nanswer 1 \n'
export const baseline = sha('stable')
export const submit = {
  project: 'A',
  repos: 'api',
  workflow: 'direct',
  write: true,
  file: 'same.txt',
  objective: 'fixture',
  target: 'api-test',
}

export function configure(f: { config: Config; save: () => void }, port = 22) {
  const p = f.config.projects[0]!
  p.required_checks = ['exact']
  p.acceptance = {
    version: '1',
    maxRework: 0,
    rules: [
      { id: 'exact', repo: 'api', path: [], equals: content, requirement: 'single file', hint: 'exact' },
    ],
  }
  const target = JSON.parse(
    readFileSync(new URL('../../../examples/m5/target.json', import.meta.url), 'utf8'),
  )
  target.host = '127.0.0.1'
  target.port = port
  f.config.remote_targets = [target]
  for (const layer of [f.config.permissions, p.permissions])
    layer.allow.push('remote.read', 'remote.transfer', 'remote.deploy', 'remote.rollback')
  f.save()
  return target
}

export async function service(root: string) {
  const dir = join(root, 'service')
  mkdirSync(dir, { mode: 0o700 })
  const snapshot = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
  const fault = { health: false, verify: false, wrongVersion: false }
  const server = createServer((req, res) => {
    const key = snapshot().current
    const text = readFileSync(join(dir, 'releases', key), 'utf8')
    const ok =
      text === 'stable' || (text === content && !(req.url === '/health' ? fault.health : fault.verify))
    res.writeHead(ok ? 200 : 503)
    res.end(
      JSON.stringify({
        ok,
        digest: fault.wrongVersion ? sha('other') : sha(text),
        debug: 'SECRET-DO-NOT-LOG',
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('NO_PORT')
  const { id, project, operations, environment } = JSON.parse(
    readFileSync(new URL('../../../examples/m5/target.json', import.meta.url), 'utf8'),
  )
  writeFileSync(
    join(dir, 'target.json'),
    JSON.stringify({ port: address.port, id, project, operations, environment }),
  )
  execFileSync('python3', ['-I', targetScript, 'init', dir], { input: 'stable' })
  function send(q: Request): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile('python3', ['-I', targetScript, 'serve', dir], { timeout: 6000 }, (err, out) =>
        err ? reject(err) : resolve(out),
      )
      child.stdin!.on('error', () => {}).end(JSON.stringify(q))
    })
  }
  return { dir, fault, snapshot, send, close: () => server.close() }
}
