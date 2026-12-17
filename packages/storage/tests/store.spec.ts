import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { MemoryStore, SqliteStore } from '../src/index.ts'

for (const backend of ['memory', 'sqlite'])
  describe(backend, () => {
    const create = () => (backend === 'memory' ? new MemoryStore() : new SqliteStore(':memory:'))
    it('isolates inner rollback while preserving committed outer changes', () => {
      const db = create()
      const records = db.records<{ id: string }>('receipt')
      try {
        db.atomic(() => {
          records.put('a', { id: 'a' })
          db.triggers.saveDisposition('a', { fanout: [], at: 'a' })
          expect(() =>
            db.atomic(() => {
              db.triggers.saveDisposition('a', { fanout: ['z'], at: 'b' })
              records.put('b', { id: 'b' })
              throw new Error('inner')
            }),
          ).toThrow('inner')
          expect(db.inTransaction()).toBe(true)
          records.put('c', { id: 'c' })
        })
        expect(db.inTransaction()).toBe(false)
        expect(records.list()).toEqual([{ id: 'a' }, { id: 'c' }])
        expect(db.triggers.disposition('a')).toEqual({ fanout: [], at: 'a' })
        const read = records.get('c')!
        read.id = 'mutated'
        expect(records.get('c')?.id).toBe('c')
      } finally {
        db.close()
      }
    })
    it('rejects promise-returning transactions and rolls back their synchronous writes', () => {
      const db = create()
      try {
        expect(() =>
          db.atomic(() => {
            db.triggers.saveDisposition('a', { fanout: [], at: 'a' })
            return Promise.resolve(1)
          }),
        ).toThrow('synchronous')
        expect(db.triggers.disposition('a')).toBeUndefined()
      } finally {
        db.close()
      }
    })
  })
it('fails closed on a newer schema without changing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-schema-'))
  const file = join(dir, 'db')
  try {
    const db = new DatabaseSync(file)
    db.exec('PRAGMA user_version=2')
    db.close()
    expect(() => new SqliteStore(file)).toThrow('Unsupported')
    const after = new DatabaseSync(file, { readOnly: true })
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(2)
    after.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('upgrades host v2 atomically, preserving old records and rolling back on schema conflicts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-v2-'))
  const file = join(dir, 'host.sqlite')
  try {
    const store = new SqliteStore(file, 'host')
    store.records('command_receipt').put('cmd', { signature: 'original' })
    store.close()
    const setup = new DatabaseSync(file)
    setup.exec(
      'DROP TABLE knowledge_entry; DROP TABLE knowledge_retired; DROP TABLE remote_run; DROP TABLE verification; DROP TABLE delivery_state; DROP TABLE delivery_receipt; DROP TABLE pr_fact; DROP TABLE team_event; DROP TABLE team_state; DROP TABLE execution_run; DROP TABLE run_event; DROP TABLE attempt; PRAGMA user_version=2',
    )
    setup.close()
    expect(() => new SqliteStore(file, 'host')).toThrow()
    const after = new DatabaseSync(file)
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(2)
    expect(after.prepare("SELECT name FROM sqlite_schema WHERE name='execution_run'").get()).toBeUndefined()
    after.exec('DROP TABLE router_eval')
    after.close()
    const upgraded = new SqliteStore(file, 'host')
    expect(upgraded.records('command_receipt').get('cmd')).toEqual({ signature: 'original' })
    expect(upgraded.records('execution_run').list()).toEqual([])
    upgraded.close()
    const check = new DatabaseSync(file, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(7)
    check.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('upgrades a v3 host without losing active runs and enforces one writer per task generation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-v3-'))
  const file = join(dir, 'host.sqlite')
  try {
    const store = new SqliteStore(file, 'host')
    const worker = { kind: 'worker', ticketId: 'old', state: 'running' }
    store.records('execution_run').put('run', worker)
    store.close()
    const setup = new DatabaseSync(file)
    setup.exec(`DROP TABLE knowledge_entry; DROP TABLE knowledge_retired; DROP TABLE remote_run; DROP TABLE verification; DROP TABLE delivery_state; DROP TABLE delivery_receipt; DROP TABLE pr_fact; DROP TABLE team_event; DROP TABLE team_state; DROP INDEX active_run;
      CREATE UNIQUE INDEX active_run ON execution_run(coalesce(json_extract(value,'$.ticketId'),json_extract(value,'$.evalId')))
        WHERE json_extract(value,'$.state') IN ('launching','running','cancelling','unknown');
      PRAGMA user_version=3;`)
    setup.close()
    const next = new SqliteStore(file, 'host')
    const runs = next.records('execution_run')
    expect(runs.get('run')).toEqual(worker)
    expect(() => runs.put('dup', worker)).toThrow()
    const client = { kind: 'team', ticketId: 'ticket', taskId: 'web', state: 'unknown' }
    runs.put('web', client)
    runs.put('api', { ...client, taskId: 'api' })
    expect(() => runs.put('web2', { ...client, state: 'launching', revision: 2 })).toThrow()
    next.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('A20 migrates v4, retains evidence and refuses a v8 host database without writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-v4-'))
  const file = join(dir, 'host.sqlite')
  try {
    const first = new SqliteStore(file, 'host')
    first.records('team_state').put('id', { planVersion: 7 })
    first.close()
    const setup = new DatabaseSync(file)
    setup.exec(
      'DROP TABLE knowledge_entry; DROP TABLE knowledge_retired; DROP TABLE remote_run; DROP TABLE verification; DROP TABLE delivery_state; DROP TABLE delivery_receipt; DROP TABLE pr_fact; PRAGMA user_version=4',
    )
    setup.close()
    const next = new SqliteStore(file, 'host')
    expect(next.records('team_state').get('id')).toEqual({ planVersion: 7 })
    const receipts = next.records('delivery_receipt')
    receipts.put('first', { ticketId: 'T' })
    expect(() => receipts.put('second', { ticketId: 'T' })).toThrow('UNIQUE')
    expect(() => receipts.put('first', { ticketId: 'other' })).toThrow('Immutable')
    next.close()
    const upgraded = new DatabaseSync(file)
    expect(upgraded.prepare('PRAGMA user_version').get()?.user_version).toBe(7)
    upgraded.exec('PRAGMA user_version=8')
    upgraded.close()
    const bytes = readFileSync(file)
    expect(() => new SqliteStore(file, 'host')).toThrow('Unsupported host schema 8')
    expect(readFileSync(file).equals(bytes)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('upgrades v5 with receipts intact and locks uncertain remote operations across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-v5-'))
  const file = join(dir, 'host.sqlite')
  try {
    const first = new SqliteStore(file, 'host')
    first.records('delivery_receipt').put('r', { ticketId: 'original' })
    first.close()
    const setup = new DatabaseSync(file)
    setup.exec(
      'DROP TABLE knowledge_entry; DROP TABLE knowledge_retired; DROP TABLE remote_run; PRAGMA user_version=5',
    )
    setup.close()
    const next = new SqliteStore(file, 'host')
    expect(next.records('delivery_receipt').get('r')).toEqual({ ticketId: 'original' })
    next.records('remote_run').put('x', { targetId: 'api', state: 'unknown' })
    next.close()
    const reopened = new SqliteStore(file, 'host')
    const runs = reopened.records('remote_run')
    const other = { targetId: 'api', state: 'queued' }
    expect(() => runs.put('y', other)).toThrow('UNIQUE')
    runs.put('x', { targetId: 'api', state: 'failed' })
    expect(() => runs.put('x', other)).toThrow('Immutable')
    runs.put('y', other)
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('migrates v6 atomically, retaining remote locks and isolating immutable knowledge by project and repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-v6-'))
  const file = join(dir, 'host.sqlite')
  try {
    const old = new SqliteStore(file, 'host')
    old.records('remote_run').put('unresolved', { targetId: 'test', state: 'unknown' })
    old.close()
    const setup = new DatabaseSync(file)
    setup.exec('DROP TABLE knowledge_entry; PRAGMA user_version=6')
    setup.close()
    expect(() => new SqliteStore(file, 'host')).toThrow()
    const conflict = new DatabaseSync(file)
    expect(conflict.prepare('PRAGMA user_version').get()?.user_version).toBe(6)
    expect(
      conflict.prepare("SELECT name FROM sqlite_schema WHERE name='knowledge_entry'").get(),
    ).toBeUndefined()
    conflict.exec('DROP TABLE knowledge_retired')
    conflict.close()
    const next = new SqliteStore(file, 'host')
    expect(() => next.records('remote_run').put('duplicate', { targetId: 'test', state: 'queued' })).toThrow(
      'UNIQUE',
    )
    for (const table of ['knowledge_entry', 'knowledge_retired'] as const) {
      const rows = next.records(table)
      rows.put('1', { projectId: 'A', repo: 'api' })
      expect(() => rows.put('1', { projectId: 'B' })).toThrow('Immutable')
    }
    expect(next.knowledge('B', 'api')).toEqual([])
    expect(next.knowledge('A', 'web')).toEqual([])
    expect(next.knowledge('A', 'api')).toHaveLength(1)
    next.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
