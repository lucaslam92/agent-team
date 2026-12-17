import { expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { SqliteStore } from '@auto-dev/storage'
import type { Effect } from '../src/ports.ts'

const fixture = fileURLToPath(new URL('./crash-host.mjs', import.meta.url))
const phases = [
  'before-commit',
  'after-commit',
  'after-claim',
  'after-launch',
  'before-result',
  'before-receipt',
]

it.each(phases)(
  'A03 SIGKILL at %s, reconcile twice without duplicating external calls',
  (phase) => {
    const cwd = mkdtempSync(join(tmpdir(), 'agent-crash-'))
    const run = (point: string) =>
      spawnSync(process.execPath, [fixture, point], { cwd, encoding: 'utf8', timeout: 8000 })
    const recover = () => {
      const next = run('recover')
      expect(next.status, next.stderr).toBe(0)
      return JSON.parse(next.stdout)
    }
    const calls = () => {
      const file = join(cwd, 'calls.jsonl')
      return existsSync(file)
        ? readFileSync(file, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { id: string; kind: string })
        : []
    }
    try {
      const crashed = run(phase)
      expect(crashed.signal, crashed.stderr).toBe('SIGKILL')
      const db = new SqliteStore(join(cwd, 'host.sqlite'))
      const tickets = db.tickets.list()
      const effects = db.records<Effect>('effect').list()
      db.close()
      if (phase === 'before-commit') {
        expect(tickets).toHaveLength(0)
        expect(effects.map((e) => e.op.kind)).toEqual(['assess'])
      } else {
        expect(tickets).toHaveLength(1)
        expect(effects.filter((e) => e.op.kind === 'start')).toHaveLength(1)
      }
      if (phase === 'before-commit' || phase === 'after-commit') expect(calls()).toEqual([])
      if (phase === 'after-claim') expect(calls().some((c) => c.kind === 'start')).toBe(false)
      if (phase === 'after-launch') {
        const started = calls().find((c) => c.kind === 'start')!
        expect(recover().state).toBe('unknown')
        expect(recover().state).toBe('unknown')
        expect(calls().filter((c) => c.kind === 'start')).toHaveLength(1)
        // Simulate the external authority supplying a previously missing receipt.
        writeFileSync(join(cwd, started.id + '.result'), started.id, { flag: 'wx' })
      }
      const ok = recover()
      expect(ok.state).toBe('idle')
      expect(ok.tickets).toHaveLength(1)
      expect(ok.tickets[0].assignments).toMatchObject([{ state: 'running' }])
      if (tickets.length) expect(ok.tickets[0].id).toBe(tickets[0]!.id)
      expect(ok.receipts).toHaveLength(2)
      expect(recover()).toEqual(ok)
      expect(
        calls()
          .map((c) => c.kind)
          .sort(),
      ).toEqual(['send', 'start'])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  },
  20000,
)
