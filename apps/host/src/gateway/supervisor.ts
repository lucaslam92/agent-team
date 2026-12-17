import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Provider } from '../intake/registry.ts'
import { classify, Stream, type Frame, type Proposal, type Usage } from './adapters.ts'
import type { Command } from './sandbox.ts'

export type Launch = {
  runId: string
  token: string
  engine: Provider
  deadline: number
  prompt: string
  command: Command
}
export type Receipt = {
  runId: string
  token: string
  stopped: boolean
  code: number | null
  signal: string | null
  events: Frame[]
  usage: Usage
  error?: string
  result?: Proposal
  ended: number
}

function publish(file: string, value: unknown) {
  writeFileSync(file + '.part', JSON.stringify(value), { mode: 0o600 })
  renameSync(file + '.part', file)
}
function gone(pid: number) {
  try {
    process.kill(-pid, 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function supervise(req: Launch): Promise<Receipt> {
  const { runId, token, engine, deadline, command } = req
  const stream = new Stream(engine)
  const receipt: Receipt = {
    runId,
    token,
    stopped: true,
    code: null,
    signal: null,
    events: stream.events,
    usage: 'unknown',
    ended: 0,
  }
  if (existsSync('cancel') || Date.now() >= deadline)
    return { ...receipt, error: existsSync('cancel') ? 'CANCELLED' : 'TIMEOUT' }
  const child = spawn(command.bin, command.args, {
    cwd: join(process.cwd(), 'client'),
    env: command.env,
    detached: true,
    stdio: 'pipe',
  })
  const pid = child.pid
  const exit = new Promise<void>((resolve) => {
    child.on('error', () => {
      receipt.error = 'LAUNCH_FAILED'
      if (!pid) resolve()
    })
    child.once('exit', (code, signal) => {
      receipt.code = code
      receipt.signal = signal
      resolve()
    })
  })
  if (!pid) {
    await exit
    return receipt
  }
  publish('handle', { runId, token, pid, supervisor: process.pid })
  let stoppedAt = 0,
    bytes = 0,
    buffer = '',
    diagnostic = ''
  function stop(reason: string) {
    if (stoppedAt) return
    receipt.error = reason
    if (child.exitCode !== null || child.signalCode !== null) return
    stoppedAt = Date.now()
    try {
      process.kill(-pid!, 'SIGTERM')
    } catch {
      /* verify below */
    }
  }
  const timer = setInterval(() => {
    if (existsSync('cancel')) stop('CANCELLED')
    if (Date.now() >= deadline) stop('TIMEOUT')
    if (stoppedAt && Date.now() - stoppedAt > 500) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        /* verify below */
      }
    }
  }, 50)
  child.stdin.on('error', () => {})
  child.stdin.end(req.prompt)
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-4096)
  })
  function parse(line: string) {
    if (!line.trim() || receipt.error) return
    try {
      stream.push(JSON.parse(line))
      if (stream.events.at(-1)?.kind === 'run.started') publish('started', { runId, token })
    } catch (e) {
      const reason = (e as Error).message
      stop(/^[A-Z_]+$/.test(reason) ? reason : 'INVALID_RESULT')
    }
  }
  const drained = new Promise<void>((resolve) => {
    child.stdout
      .setEncoding('utf8')
      .on('data', (chunk: string) => {
        if ((bytes += Buffer.byteLength(chunk)) > 1048576) return stop('OUTPUT_LIMIT')
        const lines = (buffer + chunk).split('\n')
        buffer = lines.pop()!
        for (const line of lines) parse(line)
      })
      .on('end', () => {
        parse(buffer)
        resolve()
      })
  })
  await exit
  clearInterval(timer)
  // Only signal a group while its original leader is ours. No PID signalling on replay.
  for (let i = 0; i < 20 && !gone(pid); i++) await sleep(50)
  receipt.stopped = gone(pid)
  if (!receipt.stopped) {
    child.stdout.destroy()
    child.stderr.destroy()
    return { ...receipt, error: 'CLEANUP_UNKNOWN' }
  }
  await drained
  if (!receipt.error && receipt.code !== 0) receipt.error = classify(diagnostic)
  if (!receipt.error) {
    try {
      Object.assign(receipt, stream.finish())
    } catch (e) {
      receipt.error = (e as Error).message
    }
  }
  return receipt
}

// The launch envelope is passed only on stdin. The private receipt contains the candidate.
const request: Launch = JSON.parse(readFileSync(0, 'utf8'))
const receipt = await supervise(request)
if (receipt.stopped) rmSync('client', { recursive: true, force: true })
publish('receipt', { ...receipt, ended: Date.now() })
