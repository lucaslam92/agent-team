// A separate process is the witness of actual external invocations, independent of SQLite.
import { appendFileSync, writeFileSync } from 'node:fs'
const [id, kind, phase] = process.argv.slice(2)
appendFileSync('calls.jsonl', JSON.stringify({ id, kind }) + '\n', { flush: true })
writeFileSync(id + '.started', kind, { flag: 'wx', flush: true })
if (phase === 'after-launch' && kind === 'start') process.kill(process.pid, 'SIGKILL')
writeFileSync(id + '.result', id, { flag: 'wx', flush: true })
