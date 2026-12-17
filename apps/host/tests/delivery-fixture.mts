import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { teamFixture, software } from './team-fixture.mts'
export function deliveryFixture(live = false, adapter = 'm3/recall.mjs') {
  const script = fileURLToPath(new URL('../../../examples/' + adapter, import.meta.url))
  const f = teamFixture(
    live ? undefined : () => ({ bin: process.execPath, args: ['--permission', script], env: {} }),
  )
  const p = f.config.projects[0]!
  p.acceptance = JSON.parse(
    readFileSync(new URL('../../../examples/m4/acceptance.json', import.meta.url), 'utf8'),
  )
  p.required_checks = p.acceptance!.rules.map((r) => r.id)
  if (live)
    for (const policy of [p.permissions, f.config.permissions]) policy.allow.push('codex.run', 'model.write')
  f.save()
  const request = {
    ...software,
    objective:
      '消息撤回后，离线设备重连时必须以服务端为准。API 和 Web 两个仓库的 same.txt 都是 JSON 配置。仅有 writeSet 的实现任务把整个文件替换为 {"offline":"server"} 加换行，其余任务仅总结，replacement 为空字符串。',
    engine: live ? 'codex' : 'fake',
  }
  const submit = () => f.call('submit', request).ticketId as string
  return { ...f, p, request, submit }
}
