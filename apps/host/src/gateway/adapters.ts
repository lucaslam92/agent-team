import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { digest, object, requireThat, type Provider } from '../intake/registry.ts'
import { isolatedCommand, verifyIsolation, type Command } from './sandbox.ts'

export const versions = { codex: 'codex-cli 0.160.1', claude: '2.1.348 (Claude Code)' }
export const capabilities = Object.entries(versions).map(([engine, version]) => ({
  engine,
  version,
  verification: engine === 'codex' ? 'live' : 'replay-only',
  auth: engine === 'codex' ? 'ChatGPT' : 'ANTHROPIC_API_KEY',
  structuredResult: true,
  stream: 'jsonl',
  liveInput: false,
  send: 'queued',
  resume: 'artifact-only',
  cancel: 'process-group',
  status: 'local',
  usage: 'tokens-or-unknown',
  sandbox: 'macOS sandbox-exec',
  strictCost: false,
  writes: 'single-file proposal',
}))
export const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'replacement'],
  properties: { summary: { type: 'string' }, replacement: { type: 'string' } },
}
export type Proposal = { summary: string; replacement: string }
export type Usage = 'unknown' | { input: number; output: number }
export type Frame = {
  occurredAt: string
  sequence: number
  eventId: string
  kind: string
  payloadRef: string
}

export function proposal(value: unknown): Proposal {
  object(value, schema.required, 'INVALID_RESULT')
  requireThat(
    typeof value.summary === 'string' &&
      value.summary.trim() &&
      value.summary.length <= 2048 &&
      typeof value.replacement === 'string' &&
      Buffer.byteLength(value.replacement) <= 65536 &&
      !value.replacement.includes('\0'),
    'INVALID_RESULT',
  )
  return value as Proposal
}

function executable(engine: Provider) {
  const path = process.env.PATH?.split(':')
    .filter(isAbsolute)
    .map((d) => join(d, engine))
    .find((p) => existsSync(p))
  requireThat(path, 'MISSING_TOOLS')
  return realpathSync.native(path)
}

export type Adapter = (engine: Provider, cwd: string) => Command
export const cli: Adapter = (engine, cwd) => {
  const bin = executable(engine)
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd, LANG: 'en_US.UTF-8' }
  const version = spawnSync(bin, ['--version'], { cwd, env, timeout: 5000, encoding: 'utf8' })
  requireThat(version.status === 0 && version.stdout.trim() === versions[engine], 'VERSION_MISMATCH')
  verifyIsolation(cwd)
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) if (process.env[k]) env[k] = process.env[k]
  if (engine === 'codex') {
    const home = process.env.CODEX_HOME ?? join(homedir(), '.codex')
    const auth = join(home, 'auth.json')
    const status = spawnSync(bin, ['login', 'status'], {
      cwd,
      env: { ...env, HOME: homedir(), CODEX_HOME: home },
      timeout: 5000,
      encoding: 'utf8',
    })
    requireThat(
      status.status === 0 &&
        /Logged in using ChatGPT/.test(status.stdout + status.stderr) &&
        existsSync(auth),
      'AUTH_REQUIRED',
    )
    env.CODEX_HOME = cwd
    writeFileSync(join(cwd, 'schema.json'), JSON.stringify(schema), { flag: 'wx' })
    // Read-only reference in the private, disposable CLI directory. Never copy the credential.
    symlinkSync(auth, join(cwd, 'auth.json'))
    return isolatedCommand(
      {
        bin,
        env,
        args: [
          'exec',
          '--ignore-user-config',
          '--ignore-rules',
          '--skip-git-repo-check',
          '--ephemeral',
          '--disable',
          'shell_tool',
          '--disable',
          'unified_exec',
          '--disable',
          'apps',
          '--disable',
          'plugins',
          '--sandbox',
          'read-only',
          '--json',
          '--output-schema',
          'schema.json',
          '-',
        ],
      },
      cwd,
      engine,
    )
  }
  requireThat(process.env.ANTHROPIC_API_KEY, 'AUTH_REQUIRED')
  env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY
  return isolatedCommand(
    {
      bin,
      env,
      args: [
        '-p',
        '--bare',
        '--tools',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--permission-mode',
        'dontAsk',
        '--output-format',
        'stream-json',
        '--verbose',
        '--json-schema',
        JSON.stringify(schema),
      ],
    },
    cwd,
    engine,
  )
}

export function classify(message: string) {
  if (/quota|rate.limit|429|credit balance/i.test(message)) return 'QUOTA_EXCEEDED'
  if (/401|authenticat|login required|not logged in|invalid api key/i.test(message)) return 'AUTH_REQUIRED'
  if (/forbidden|permission denied|403|not authorized/i.test(message)) return 'AUTH_DENIED'
  if (/session not found|no conversation found/i.test(message)) return 'SESSION_LOST'
  return 'ENGINE_FAILED'
}

// Local numbering for CLI streams. Ordered replay transports may supply their own
// sequence. A gap stays pending until filled and conflicts never become results.
export class Stream {
  private pending = new Map<number, { id: string; data: unknown }>()
  private ids = new Map<string, string>()
  readonly events: Frame[] = []
  private started = false
  private completed = false
  private result?: Proposal
  private usage: Usage = 'unknown'
  private readonly engine: Provider
  constructor(engine: Provider) {
    this.engine = engine
  }
  push(data: unknown, sequence = this.events.length + 1, id = String(sequence)) {
    requireThat(Number.isSafeInteger(sequence) && sequence >= 1 && sequence <= 4096, 'INVALID_EVENT')
    const signature = digest([sequence, data])
    const previous = this.ids.get(id)
    if (previous) return requireThat(previous === signature, 'EVENT_CONFLICT')
    requireThat(sequence > this.events.length && !this.pending.has(sequence), 'EVENT_CONFLICT')
    this.ids.set(id, signature)
    this.pending.set(sequence, { id, data })
    for (;;) {
      const n = this.events.length + 1
      const next = this.pending.get(n)
      if (!next) return
      this.pending.delete(n)
      const kind = this.consume(next.data)
      this.events.push({
        occurredAt: new Date().toISOString(),
        sequence: n,
        eventId: next.id,
        kind,
        payloadRef: digest(next.data),
      })
    }
  }
  private consume(data: unknown) {
    requireThat(!this.completed && data && typeof data === 'object', 'INVALID_EVENT')
    const e = data as Record<string, any>
    requireThat(typeof e.type === 'string', 'INVALID_EVENT')
    const codex = this.engine === 'codex'
    if (e.type === 'turn.failed' || e.is_error || (e.type === 'result' && e.subtype !== 'success'))
      throw Error(classify(JSON.stringify(e)))
    if (codex ? e.type === 'turn.started' : e.type === 'system' && e.subtype === 'init') {
      requireThat(!this.started, 'INVALID_EVENT')
      this.started = true
      return 'run.started'
    }
    if (codex && e.type === 'item.completed' && e.item?.type === 'agent_message') {
      requireThat(this.started && !this.result, 'INVALID_RESULT')
      this.result = proposal(JSON.parse(e.item.text))
      return 'proposal.submitted'
    }
    if (codex ? e.type === 'turn.completed' : e.type === 'result') {
      requireThat(this.started, 'INVALID_EVENT')
      if (!codex) {
        requireThat(!e.permission_denials?.length, 'AUTH_DENIED')
        this.result = proposal(e.structured_output)
      }
      this.completed = true
      const input = e.usage?.input_tokens,
        output = e.usage?.output_tokens
      if ([input, output].every((x) => Number.isSafeInteger(x) && x >= 0)) this.usage = { input, output }
      return 'run.finished'
    }
    return 'run.progress'
  }
  finish() {
    requireThat(!this.pending.size, 'EVENT_GAP')
    requireThat(this.completed && this.result, 'INVALID_RESULT')
    return { result: this.result, usage: this.usage }
  }
}
