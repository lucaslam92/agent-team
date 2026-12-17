import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { requireThat, type Binding } from '../intake/registry.ts'
import { regular } from '../execution/workspace.ts'
import { sha } from '../execution/candidate.ts'
import { validate, type Plan, type Skill, type Task } from './contracts.ts'

const root = () => realpathSync.native(fileURLToPath(new URL('../../skills', import.meta.url)))
function body(id: string) {
  const text = readFileSync(regular(root(), id + '/SKILL.md'), 'utf8')
  requireThat(Buffer.byteLength(text) <= 8192, 'INVALID_SKILL')
  return text
}
export function discover(): Skill[] {
  return readdirSync(root(), { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((entry) => {
      const id = entry.name
      const content = body(id)
      const version = /^version: (\d+\.\d+\.\d+)$/m.exec(content)?.[1]
      requireThat(version && content.includes('\nname: ' + id + '\n'), 'INVALID_SKILL')
      return { id, version, sha256: sha(content) }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}
export function activate(skill: Skill) {
  const content = body(skill.id)
  requireThat(sha(content) === skill.sha256, 'SKILL_CHANGED')
  return content
}

export function propose(b: Binding, objective: string): Plan {
  const { workflow, repositories } = b.team!
  const choice =
    workflow !== 'auto'
      ? workflow
      : repositories.length > 1
        ? 'software'
        : !repositories.length && /汇总|整理|summarize/i.test(objective)
          ? 'summary'
          : 'direct'
  const plan: Plan = {
    schemaVersion: 1,
    mode: choice === 'direct' ? 'direct' : 'plan',
    roles: [],
    tasks: [],
    skills: discover(),
    budget: 32,
    rationale: '单一目标，直接执行',
  }
  function add(
    taskId: string,
    goal: string,
    dependsOn: string[],
    outputSpec: string,
    skill?: string,
    repo?: string,
  ) {
    const task: Task = {
      taskId,
      objective: goal,
      revision: 1,
      dependsOn,
      inputRefs: [...dependsOn],
      outputSpec,
      writeSet: repo && b.writable ? [b.target!] : [],
      requiredChecks: [...new Set(['structure', ...b.requiredChecks])],
      budget: 1,
    }
    if (skill) task.skill = skill
    if (repo) task.repo = repo
    plan.tasks.push(task)
    return task
  }
  if (choice === 'direct') {
    requireThat(repositories.length <= 1, 'INVALID_REPOSITORIES')
    add('answer', objective, [], '回答', undefined, repositories[0]?.repo.id)
  } else if (choice === 'summary') {
    plan.rationale = '先提取资料要点，再依据要点汇总'
    add('extract', objective, [], '资料要点', 'extract')
    add('summary', '汇总资料，保留不确定项', ['extract'], '摘要', 'summarize')
  } else {
    requireThat(repositories.length, 'INVALID_REPOSITORIES')
    plan.rationale = '按冻结仓库拆分端侧工作，共享契约评估后分别执行，再汇集证据'
    add('requirements', objective, [], '需求和边界', 'requirements')
    add('rules', '定义共享状态、重复事件、失败与重连规则', ['requirements'], '共享契约', 'contract')
    add('assessment', '核对端侧依赖与契约覆盖，记录风险', ['rules'], '拆分依据与风险', 'assessment')
    const endpoints = []
    for (const { repo } of repositories) {
      const roleId = 'owner-' + repo.id
      plan.roles.push({
        roleId,
        responsibility: '仅处理 ' + repo.id,
        engines: [b.engine!],
        tools: [],
        capabilities: ['repo.read', ...(b.writable ? ['worktree.write'] : [])],
        sources: [repo.id],
      })
      const name = 'client-' + repo.id
      add(
        name,
        '按契约处理 ' + repo.id + ' 的状态更新与恢复',
        ['rules', 'assessment'],
        '端侧候选',
        'implement',
        repo.id,
      ).roleId = roleId
      endpoints.push(name)
    }
    add(
      'integration',
      '对照需求和各端产物列出集成检查与未决项',
      ['requirements', ...endpoints],
      '待复核的集成清单',
      'integration',
    )
  }
  validate(plan, b)
  return plan
}
