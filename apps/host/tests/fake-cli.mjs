// Trusted fixture for transport and process-group tests only. Cannot be selected by the CLI.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
const [engine, mode, trace] = process.argv.slice(2)
const data = JSON.parse(readFileSync(0, 'utf8'))
writeFileSync(trace, JSON.stringify(data))
const send = (obj) => console.log(JSON.stringify(obj))
const codex = engine === 'codex'
if (mode === 'child') {
  const sub = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 500)'], { stdio: 'ignore' })
  writeFileSync(trace + '.pid', String(sub.pid))
  process.on('SIGTERM', () => {})
}
send(codex ? { type: 'turn.started' } : { type: 'system', subtype: 'init', session_id: 'private-session' })
if (['hang', 'child'].includes(mode)) setInterval(() => {}, 1000)
else if (mode === 'bad') console.log('not json')
else if (mode === 'lost' || mode === 'denied')
  send({ type: 'turn.failed', message: mode === 'lost' ? 'session not found' : 'permission denied' })
else {
  const result = {
    summary: mode === 'router' ? 'clarify' : 'candidate',
    replacement: mode === 'write' ? 'fixed' : '',
  }
  const usage = { input_tokens: 2, output_tokens: 3 }
  if (codex) {
    send({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) } })
    send({ type: 'turn.completed', usage })
  } else send({ type: 'result', subtype: 'success', structured_output: result, usage })
}
