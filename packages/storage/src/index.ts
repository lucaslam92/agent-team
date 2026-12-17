import { DatabaseSync } from 'node:sqlite'
import {
  MemoryRepositories,
  latestAssignment,
  type Repositories,
  type Trigger,
  type TriggerDisposition,
  type Thread,
  type Decision,
  type Ticket,
} from '@auto-dev/core'

export * from './ports.ts'

const executionTables = ['execution_run', 'run_event', 'attempt', 'router_eval'] as const
const teamTables = ['team_event', 'team_state'] as const
const deliveryTables = ['verification', 'delivery_state', 'delivery_receipt', 'pr_fact'] as const
const knowledgeTables = ['knowledge_entry', 'knowledge_retired'] as const
const hostTables = [
  ...knowledgeTables,
  'remote_run',
  ...deliveryTables,
  ...teamTables,
  ...executionTables,
  'revision',
  'inbox',
  'binding',
  'command_receipt',
  'control',
  'audit',
  'workspace',
  'artifact',
  'resource_lock',
] as const

// Host-owned records share the exact transaction that mutates Core aggregates.
export type Auxiliary = (typeof hostTables)[number] | 'effect' | 'receipt' | 'callback' | 'closure'
export interface RecordSet<T> {
  get(id: string): T | undefined
  put(id: string, value: T): void
  list(): T[]
}
export interface Store extends Repositories {
  records<T>(name: Auxiliary): RecordSet<T>
  knowledge<T>(projectId: string, repo: string): T[]
  inTransaction(): boolean
  close(): void
}

function synchronous<T>(value: T): T {
  if (value && typeof (value as { then?: unknown }).then === 'function') {
    throw new TypeError('Transactions must be synchronous')
  }
  return value
}

export class MemoryStore extends MemoryRepositories implements Store {
  private rows = new Map<string, Map<string, unknown>>()
  private depth = 0
  inTransaction() {
    return this.depth > 0
  }
  close() {}
  override atomic<T>(work: () => T): T {
    const snapshot = structuredClone(this.rows)
    this.depth++
    try {
      return super.atomic(() => synchronous(work()))
    } catch (e) {
      this.rows = snapshot
      throw e
    } finally {
      this.depth--
    }
  }
  knowledge<T>(projectId: string, repo: string) {
    return this.records<T & { projectId: string; repo: string }>('knowledge_entry')
      .list()
      .filter((x) => x.projectId === projectId && x.repo === repo)
  }
  records<T>(name: Auxiliary): RecordSet<T> {
    const current = () => {
      if (!this.rows.has(name)) this.rows.set(name, new Map())
      return this.rows.get(name)!
    }
    return {
      get: (id) => structuredClone(current().get(id)) as T | undefined,
      put: (id, value) => {
        current().set(id, structuredClone(value))
      },
      list: () => structuredClone([...current().values()]) as T[],
    }
  }
}

const tables = [
  'triggers',
  'dispositions',
  'threads',
  'tickets',
  'decisions',
  'effect',
  'receipt',
  'callback',
  'closure',
] as const
type Table = (typeof tables)[number] | Auxiliary

export class SqliteStore implements Store {
  private readonly db: DatabaseSync
  private depth = 0
  readonly triggers: Repositories['triggers']
  readonly threads: Repositories['threads']
  readonly tickets: Repositories['tickets']
  readonly decisions: Repositories['decisions']

  constructor(
    path: string,
    private readonly schema: 'm0' | 'host' = 'm0',
  ) {
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA busy_timeout=3000')
      const version = this.db.prepare('PRAGMA user_version').get()!.user_version
      const expected = schema === 'host' ? 7 : 1
      if (schema === 'host' && typeof version === 'number' && version >= 2 && version < expected) {
        this.atomic(() => {
          const missing = [
            ...(version < 3 ? executionTables : []),
            ...(version < 4 ? teamTables : []),
            ...(version < 5 ? deliveryTables : []),
            ...(version < 6 ? ['remote_run'] : []),
            ...knowledgeTables,
          ]
          for (const table of missing) {
            this.db.exec(
              'CREATE TABLE ' +
                table +
                ' (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)))',
            )
          }
          if (version < 3) this.executionConstraints()
          if (version < 4) this.teamConstraints()
          if (version < 5) this.deliveryConstraints()
          if (version < 6) this.remoteConstraints()
          this.knowledgeConstraints()
          this.db.exec('PRAGMA user_version=' + expected)
        })
      } else if (version !== 0 && version !== expected)
        throw new Error('Unsupported ' + schema + ' schema ' + version)
      if (version === 0)
        this.atomic(() => {
          for (const table of schema === 'host' ? [...tables, ...hostTables] : tables) {
            this.db.exec(
              'CREATE TABLE ' +
                table +
                ' (id TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)))',
            )
          }
          if (schema === 'host') {
            this.executionConstraints()
            this.teamConstraints()
            this.deliveryConstraints()
            this.remoteConstraints()
            this.knowledgeConstraints()
            for (const table of ['artifact', 'revision', 'binding', 'audit', 'command_receipt']) {
              for (const action of ['UPDATE', 'DELETE']) {
                this.db.exec(`CREATE TRIGGER immutable_${table}_${action} BEFORE ${action} ON ${table}
                  BEGIN SELECT RAISE(ABORT, 'Immutable record'); END`)
              }
            }
          }
          this.db.exec(`
          CREATE INDEX decision_thread ON decisions(json_extract(value,'$.threadKey'));
          PRAGMA user_version=${expected};
        `)
        })
    } catch (e) {
      this.db.close()
      throw e
    }

    const triggers = this.table<Trigger>('triggers')
    const dispositions = this.table<TriggerDisposition>('dispositions')
    const threads = this.table<Thread>('threads')
    const tickets = this.table<Ticket>('tickets')
    const decisions = this.table<Decision>('decisions')
    this.triggers = {
      get: triggers.get,
      save: (t) => triggers.put(t.id, t),
      disposition: dispositions.get,
      saveDisposition: dispositions.put,
    }
    this.threads = {
      get: threads.get,
      save: (t) => threads.put(t.key, t),
      list: threads.list,
      active: () => threads.list().filter((t) => t.pending.length || t.evaluating !== undefined),
    }
    const list = () => tickets.list().reverse()
    this.tickets = {
      get: tickets.get,
      save: (t) => tickets.put(t.id, t),
      list,
      open: () => list().filter((t) => !t.ended),
      active: () =>
        list().filter(
          (t) => t.undelivered.length || ['pending', 'running'].includes(latestAssignment(t)?.state ?? ''),
        ),
    }
    const query = this.db.prepare(
      "SELECT value FROM decisions WHERE json_extract(value,'$.threadKey')=? ORDER BY rowid",
    )
    this.decisions = {
      get: decisions.get,
      save: (d) => decisions.put(d.id, d),
      byThread: (key) => query.all(key).map((row) => JSON.parse(String(row.value)) as Decision),
    }
  }

  private knowledgeConstraints() {
    this.db.exec(`CREATE INDEX knowledge_scope ON knowledge_entry(
      json_extract(value,'$.projectId'), json_extract(value,'$.repo'))`)
    for (const table of knowledgeTables) {
      for (const action of ['UPDATE', 'DELETE']) {
        this.db.exec(`CREATE TRIGGER immutable_${table}_${action} BEFORE ${action} ON ${table}
          BEGIN SELECT RAISE(ABORT, 'Immutable record'); END`)
      }
    }
  }
  knowledge<T>(projectId: string, repo: string): T[] {
    return this.db
      .prepare(
        `SELECT value FROM knowledge_entry WHERE
      json_extract(value,'$.projectId')=? AND json_extract(value,'$.repo')=? ORDER BY rowid`,
      )
      .all(projectId, repo)
      .map((row) => JSON.parse(String(row.value)) as T)
  }

  private remoteConstraints() {
    this.db.exec(`
      CREATE UNIQUE INDEX remote_target_lock ON remote_run(json_extract(value,'$.targetId'))
        WHERE json_extract(value,'$.state') IN ('queued','running','unknown');
      CREATE TRIGGER retain_remote_run BEFORE DELETE ON remote_run
        BEGIN SELECT RAISE(ABORT, 'Immutable record'); END;
      CREATE TRIGGER immutable_remote_result BEFORE UPDATE ON remote_run
        WHEN json_extract(old.value,'$.state') IN ('failed','succeeded')
        BEGIN SELECT RAISE(ABORT, 'Immutable record'); END;
    `)
  }

  private deliveryConstraints() {
    for (const table of ['verification', 'delivery_receipt', 'pr_fact']) {
      for (const action of ['UPDATE', 'DELETE']) {
        this.db.exec(`CREATE TRIGGER immutable_${table}_${action} BEFORE ${action} ON ${table}
          BEGIN SELECT RAISE(ABORT, 'Immutable record'); END`)
      }
    }
    this.db.exec("CREATE UNIQUE INDEX delivered_once ON delivery_receipt(json_extract(value,'$.ticketId'))")
  }

  private teamConstraints() {
    this.db.exec(`
      DROP INDEX active_run;
      CREATE UNIQUE INDEX active_run ON execution_run(
        CASE WHEN json_extract(value,'$.kind') = 'team'
          THEN json_extract(value,'$.ticketId') || '/' || json_extract(value,'$.taskId')
          ELSE coalesce(json_extract(value,'$.ticketId'), json_extract(value,'$.evalId')) END
      ) WHERE json_extract(value,'$.state') IN ('launching','running','cancelling','unknown');
      CREATE UNIQUE INDEX team_sequence ON team_event(json_extract(value,'$.ticketId'), json_extract(value,'$.seq'));
      CREATE TRIGGER immutable_team_event BEFORE UPDATE ON team_event
        BEGIN SELECT RAISE(ABORT, 'Immutable record'); END;
      CREATE TRIGGER retain_team_event BEFORE DELETE ON team_event
        BEGIN SELECT RAISE(ABORT, 'Immutable record'); END;
    `)
  }
  private executionConstraints() {
    this.db.exec(`
      CREATE UNIQUE INDEX active_run ON execution_run(
        coalesce(json_extract(value,'$.ticketId'), json_extract(value,'$.evalId'))
      ) WHERE json_extract(value,'$.state') IN ('launching','running','cancelling','unknown');
      CREATE UNIQUE INDEX run_sequence ON run_event(
        json_extract(value,'$.runId'),json_extract(value,'$.sequence')
      );
      CREATE TRIGGER immutable_run_event BEFORE UPDATE ON run_event
        BEGIN SELECT RAISE(ABORT, 'Immutable record'); END;
    `)
  }
  inTransaction() {
    return this.depth > 0
  }
  close() {
    this.db.close()
  }
  atomic<T>(work: () => T): T {
    const savepoint = 'tx_' + this.depth
    this.db.exec('SAVEPOINT ' + savepoint)
    this.depth++
    try {
      const value = synchronous(work())
      this.db.exec('RELEASE ' + savepoint)
      return value
    } catch (e) {
      this.db.exec('ROLLBACK TO ' + savepoint + '; RELEASE ' + savepoint)
      throw e
    } finally {
      this.depth--
    }
  }

  records<T>(name: Auxiliary) {
    return this.table<T>(name)
  }
  private table<T>(name: Table): RecordSet<T> {
    if (
      !(tables as readonly string[]).includes(name) &&
      !(this.schema === 'host' && (hostTables as readonly string[]).includes(name))
    )
      throw new Error('Unknown table')
    const get = this.db.prepare('SELECT value FROM ' + name + ' WHERE id=?')
    const list = this.db.prepare('SELECT value FROM ' + name + ' ORDER BY rowid')
    const put = this.db.prepare(
      'INSERT INTO ' + name + ' (id,value) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
    )
    return {
      get(id) {
        const row = get.get(id)
        return row ? (JSON.parse(String(row.value)) as T) : undefined
      },
      list: () => list.all().map((row) => JSON.parse(String(row.value)) as T),
      put: (id, value) => {
        put.run(id, JSON.stringify(value))
      },
    }
  }
}
