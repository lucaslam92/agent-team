// Interrupt publication before the receipt or inside the transaction that also learns lessons.
import { join } from 'node:path'
import { SqliteStore } from '@auto-dev/storage'
import { Host } from '../dist/commands/host.js'
const [state, file, args, failpoint = 'delivery_receipt'] = process.argv.slice(2)
const db = new SqliteStore(join(state, 'agent.sqlite'), 'host')
const records = db.records.bind(db)
db.records = (name) =>
  name === failpoint
    ? {
        ...records(name),
        put(id, value) {
          if (name === 'knowledge_entry') records(name).put(id, value)
          process.kill(process.pid, 'SIGKILL')
        },
      }
    : records(name)
new Host(db, state, file).handle({ v: 1, op: 'deliver', requestId: 'publisher', args: JSON.parse(args) })
throw Error('missed failpoint')
