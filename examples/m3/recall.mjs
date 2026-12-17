// Fixture v1. A deterministic offline adapter, installed only by the demo.
// Generate data, never executable code. The demo checks the resulting state transitions.
import { readFileSync } from 'node:fs'
const { manifest: m, inputs } = JSON.parse(readFileSync(0, 'utf8'))
const emit = (e) => console.log(JSON.stringify(e))
emit({ type: 'turn.started' })
let summary = m.objective
let replacement = ''
if (m.taskId === 'rules') {
  summary = JSON.stringify({
    authority: 'server',
    equalVersion: m.objective.includes('同版本撤回优先') ? 'withdrawn' : 'keep',
  })
}
if (m.repo) {
  const rules = JSON.parse(inputs[0].summary)
  // The original Web proposal intentionally trusts its stale cache.
  const offline = m.repo === 'web' && !m.objective.includes('重连刷新缓存') ? 'cache' : rules.authority
  replacement = JSON.stringify({ offline, equalVersion: rules.equalVersion }) + '\n'
  summary = m.repo + ' ' + replacement.trim()
}
if (m.taskId === 'integration') summary = inputs.map((x) => x.summary).join('\n')
setTimeout(
  () => {
    emit({
      type: 'item.completed',
      item: { type: 'agent_message', text: JSON.stringify({ summary, replacement }) },
    })
    emit({ type: 'turn.completed' })
  },
  m.repo ? 600 : 30,
)
