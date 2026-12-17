// No user prompts, repository files or CLI transcripts are included in the report.
// --live-codex sends synthetic tokens and persists one session for the resume check.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

const cwd = mkdtempSync(join(tmpdir(), 'm0-probe-'))
const inspect = (name, ...args) => {
  const r = spawnSync(name, args, { cwd, encoding: 'utf8', timeout: 10000 })
  return { status: r.status, text: (r.stdout || '') + (r.stderr || '') }
}
const results = {}
for (const [name, auth, help, flags] of [
  ['codex', ['login', 'status'], ['exec', '--help'], ['--json', '--output-schema', 'resume', '--sandbox']],
  [
    'claude',
    ['auth', 'status', '--text'],
    ['--help'],
    ['--json-schema', '--resume', '--tools', '--permission-mode', 'stream-json'],
  ],
]) {
  const version = inspect(name, '--version')
  const status = inspect(name, ...auth)
  const usage = inspect(name, ...help)
  results[name] = {
    version: version.status === 0 ? version.text.trim().split('\n')[0] : null,
    auth:
      status.status === 0
        ? 'authenticated'
        : /not logged in/i.test(status.text)
          ? 'not logged in'
          : 'unknown',
    helpOnly: flags.filter((f) => usage.text.includes(f)),
  }
}

async function probe({ session, cancel = false } = {}) {
  const prompt = session
    ? 'Return only the marker from my previous message in the required JSON. No tools.'
    : 'Echo this marker in the required JSON. Do not use tools. Marker ' + marker
  const args = [
    'exec',
    '--sandbox',
    'read-only',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--json',
    '--output-schema',
    'schema.json',
    ...(cancel ? ['--ephemeral'] : []),
    ...(session ? ['resume', session] : []),
    prompt,
  ]
  const child = spawn('codex', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
  const outcome = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  let id,
    matched = false,
    usage = false,
    timedOut = false,
    interrupted = false,
    force
  const events = []
  const stop = () => {
    child.kill('SIGINT')
    force = setTimeout(() => child.kill('SIGKILL'), 3000)
  }
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, 60000)
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      let e
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      events.push(e.type)
      if (e.type === 'thread.started') id = e.thread_id
      if (e.type === 'turn.started' && cancel && !interrupted) {
        interrupted = true
        stop()
      }
      if (e.type === 'turn.completed' && e.usage) usage = true
      if (e.item?.type === 'agent_message') {
        try {
          matched = JSON.parse(e.item.text).marker === marker
        } catch {
          matched = false
        }
      }
    }
    const exit = await outcome
    return { id, summary: { ...exit, events, matched, usage, timedOut, interrupted } }
  } finally {
    clearTimeout(timer)
    clearTimeout(force)
  }
}
const marker = randomUUID()
try {
  if (process.argv.includes('--live-codex') && results.codex.auth === 'authenticated') {
    writeFileSync(
      join(cwd, 'schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { marker: { type: 'string' } },
        required: ['marker'],
        additionalProperties: false,
      }),
    )
    const first = await probe()
    results.codex.first = first.summary
    if (first.id && first.summary.matched) {
      const next = await probe({ session: first.id })
      results.codex.resume = { ...next.summary, sameSession: next.id === first.id }
    }
    results.codex.cancel = (await probe({ cancel: true })).summary
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
