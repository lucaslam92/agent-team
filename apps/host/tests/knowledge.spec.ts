import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileSync } from 'node:fs'
import { teamFixture } from './team-fixture.mts'
import { deliveryFixture } from './delivery-fixture.mts'
import { enable, commit } from './knowledge-fixture.mts'
import { sha } from '../src/execution/candidate.ts'
import { digest } from '../src/intake/registry.ts'

let f: ReturnType<typeof teamFixture>
const scope = { project: 'A', repo: 'api' }
const index = (file = 'same.txt', requestId?: string) =>
  f.call('knowledge-index', { ...scope, file }, requestId)
const search = (objective: string, repo = 'api', project = 'A') =>
  f.call('knowledge-search', { objective, repo, project })
const list = (repo = 'api') => f.call('knowledge-list', { ...scope, repo })
const submit = {
  project: 'A',
  repos: 'api',
  workflow: 'direct',
  knowledge: true,
  objective: '消息撤回 RECALL_TOKEN',
}
const line = '消息撤回需要 RECALL_TOKEN 并验证会话'
function start() {
  f = teamFixture(() => ({
    bin: process.execPath,
    args: [
      '--permission',
      fileURLToPath(new URL('../../../examples/m6/check-references.mjs', import.meta.url)),
    ],
    env: {},
  }))
  enable(f)
  return f.config.projects[0]!.repositories[0]!.path
}
afterEach(({ task }) => {
  if (process.env.M6_EVIDENCE) {
    const events = f
      .db()
      .records<{ type: string }>('audit')
      .list()
      .filter((x) => x.type.startsWith('knowledge.'))
    const entries = f
      .db()
      .records<any>('knowledge_entry')
      .list()
      .map(({ entryId, contentDigest, source }) => ({ entryId, contentDigest, source }))
    console.log(JSON.stringify({ test: task.name, events, entries }))
  }
  f.close()
})
it('M6 indexes committed Git bytes, survives restart, detects drift and keeps old receipts immutable', () => {
  const path = start()
  const commitId = commit(path, 'heading\n' + line + '\n')
  writeFileSync(join(path, 'same.txt'), 'local uncommitted SECRET')
  const r = index('same.txt', 'one')
  expect(index('same.txt', 'one')).toEqual(r)
  expect(index()).toEqual(r)
  expect(list()).toHaveLength(1)
  expect(r.commit).toBe(commitId)
  expect(search('secret').hits).toEqual([])
  const hit = search('撤回 recall_token').hits[0]
  expect(hit).toMatchObject({
    line: 2,
    excerpt: line,
    entryId: r.entryId,
    commit: commitId,
    excerptDigest: sha(line),
    score: 2,
  })
  expect(hit.blob).toMatch(/^[a-f0-9]{40,64}$/)
  expect(JSON.stringify(f.db().records('knowledge_entry').list())).not.toContain(line)
  f.reopen()
  expect(search('撤回 recall_token').hits[0]).toEqual(hit)
  const next = commit(path, '新规则 RETRY_TOKEN')
  expect(search('撤回')).toMatchObject({ hits: [], stale: 1 })
  expect(list()[0].status).toBe('HEAD_CHANGED')
  expect(index().commit).toBe(next)
  expect(search('retry_token').hits[0].commit).toBe(next)
  expect(search('撤回').hits).toEqual([])
  expect(list()).toHaveLength(2)
  expect(() => f.db().records('knowledge_entry').put(r.entryId, {})).toThrow('Immutable')
}, 15000)

it('M6 rejects symlinks, binary, oversize, path traversal and caller-supplied source metadata', () => {
  const path = start()
  expect(() => index('link')).toThrow('INVALID_KNOWLEDGE_SOURCE')
  expect(() => index('../B/same.txt')).toThrow('SCOPE_DENIED')
  expect(() => f.call('knowledge-index', { ...scope, file: 'same.txt', commit: 'forged' })).toThrow(
    'INVALID_REQUEST',
  )
  for (const data of [Buffer.from([0, 1]), Buffer.from([0xff]), Buffer.alloc(65537, 65)]) {
    commit(path, data)
    expect(() => index()).toThrow('INVALID_KNOWLEDGE_SOURCE')
  }
  expect(list()).toEqual([])
})
it('M6 isolates identical repository names across projects, retirement and permission replay', () => {
  const first = start()
  const a = f.config.projects[0]!
  const web = a.repositories.pop()!
  f.config.projects.push({
    ...structuredClone(a),
    id: 'B',
    aliases: [],
    repositories: [{ ...web, id: 'api' }],
  })
  f.save()
  commit(first, 'common ALPHA_ONLY')
  commit(web.path, 'common BETA_ONLY')
  const one = index('same.txt', 'a')
  const two = f.call('knowledge-index', { project: 'B', repo: 'api', file: 'same.txt' })
  expect(search('common').hits.map((x: any) => x.entryId)).toEqual([one.entryId])
  expect(search('common', 'api', 'B').hits.map((x: any) => x.entryId)).toEqual([two.entryId])
  expect(() => f.call('knowledge-retire', { ...scope, entryId: two.entryId })).toThrow('SCOPE_DENIED')
  a.permissions.deny.push('knowledge.write')
  f.save()
  expect(() => index('same.txt', 'a')).toThrow('SCOPE_DENIED')
  expect(search('common').hits).toHaveLength(1)
  a.permissions.deny.pop()
  a.repositories[0]!.read_files = []
  f.save()
  expect(search('common').hits).toEqual([])
  expect(list()).toEqual([])
  a.repositories[0]!.read_files = ['same.txt']
  f.save()
  f.call('knowledge-retire', { ...scope, entryId: one.entryId })
  f.reopen()
  expect(list()[0].status).toBe('retired')
  expect(search('common').hits).toEqual([])
  expect(() => index()).toThrow('KNOWLEDGE_RETIRED')
  f.config.permissions.deny.push('knowledge.read')
  f.save()
  expect(() => search('common', 'api', 'B')).toThrow('SCOPE_DENIED')
  expect(() => list()).toThrow('SCOPE_DENIED')
}, 15000)
it('M6 provides only relevant bounded quotes to the child, with immutable run, manifest and miss evidence', async () => {
  const path = start()
  commit(path, line + '\nDo not include unrelated material')
  const r = index()
  const ticketId = f.call('submit', submit).ticketId
  const s = await f.until(ticketId)
  const m = s.team.nodes[0].attempt.manifest
  expect(m.knowledge.hits[0]).toMatchObject({ entryId: r.entryId, excerptDigest: sha(line) })
  expect(m.knowledge.hits[0].excerpt).toBeUndefined()
  expect(JSON.parse(s.assignment.report.summary)).toEqual({ received: [r.entryId] })
  expect(s.runs[0].manifest).toBe(digest(m))
  f.reopen()
  const detail = f.call('export', { ticketId })
  expect(detail.projectionMatches).toBe(true)
  expect(detail.events).toContainEqual(
    expect.objectContaining({ type: 'knowledge.hit', ref: s.runs[0].runId }),
  )
  expect(detail.team.nodes[0].attempt.manifest.knowledge).toEqual(m.knowledge)
  f.replan(ticketId, 1, [{ taskId: 'answer', objective: 'new objective' }])
  await f.until(ticketId)
  expect(f.status(ticketId).runs).toHaveLength(2)
  const miss = f.call('submit', { ...submit, objective: 'no_match' }).ticketId
  expect(JSON.parse((await f.until(miss)).assignment.report.summary)).toEqual({ received: [] })
  expect(f.call('events', { ticketId: miss }).some((e: any) => e.type === 'knowledge.miss')).toBe(true)
  const { knowledge, ...plainArgs } = submit
  const plain = f.call('submit', plainArgs)
  expect(JSON.parse((await f.until(plain.ticketId)).assignment.report.summary)).toEqual({ received: null })
}, 20000)

it('M6 excludes new revisions from an older frozen task and denies after revocation', async () => {
  const path = start()
  commit(path, line)
  index()
  f.call('pause')
  const queued = f.call('submit', submit)
  commit(path, line + ' NEWER')
  index()
  f.call('resume')
  const ticketId = f.call('inbox').find((i: any) => i.intakeId === queued.intakeId).ticketId
  const s = await f.until(ticketId)
  expect(s.team.nodes[0].attempt.manifest.knowledge.hits).toEqual([])
  expect(search('NEWER').hits).toHaveLength(1)
  f.config.projects[0]!.permissions.deny.push('knowledge.read')
  f.save()
  expect(() => f.call('export', { ticketId })).toThrow('SCOPE_DENIED')
  expect(() => f.call('submit', submit)).toThrow('SCOPE_DENIED')
}, 15000)
it('M6 disallows implicit task grants, personal access, missing project and learning without checks', () => {
  start()
  const permissions = f.config.permissions.allow.filter((x) => !x.startsWith('knowledge.'))
  expect(() => f.call('submit', { ...submit, permissions })).toThrow('SCOPE_DENIED')
  expect(() =>
    f.call('submit', { personal: true, objective: 'x', workflow: 'auto', knowledge: true }),
  ).toThrow('INVALID_REQUEST')
  expect(() => f.call('knowledge-search', { repo: 'api', objective: 'x' })).toThrow('INVALID_REQUEST')
  expect(() => f.call('submit', { ...submit, write: true, file: 'same.txt', learn: true })).toThrow(
    'NO_CRITERIA',
  )
  expect(() => f.call('knowledge-index', { ...scope, file: 'same.txt', text: 'manual' })).toThrow(
    'INVALID_REQUEST',
  )
})
it('M6 learns only after confirmed delivery, links actual failed and passing checks, invalidates changed evidence', async () => {
  const t = deliveryFixture()
  f = t
  enable(f)
  const ticketId = f.call('submit', { ...t.request, learn: true }).ticketId
  await f.until(ticketId)
  expect(list('web')).toEqual([])
  f.call('verify', { ticketId, expectedVersion: 1 })
  expect(f.status(ticketId).acceptance.phase).toBe('reworking')
  const passed = await f.until(ticketId, (s) => s.acceptance?.phase === 'passed')
  expect(list('web')).toEqual([])
  const args = {
    ticketId,
    expectedVersion: passed.acceptance.version,
    subject: passed.acceptance.subjectDigest,
  }
  f.call('deliver', args, 'deliver')
  f.reopen()
  f.call('deliver', args, 'deliver')
  const a = f.status(ticketId).acceptance
  expect(a.phase).toBe('delivered')
  expect(list('web')).toHaveLength(2)
  expect(list('api')).toHaveLength(1)
  const hits = search('重连刷新缓存', 'web').hits
  expect(hits[0]).toMatchObject({
    kind: 'lesson',
    ruleId: 'refresh',
    ticketId,
    subject: args.subject,
    fingerprint: a.receipt.fingerprint,
    failedFingerprint: a.history[0].fingerprint,
    deliveryKey: a.receipt.key,
  })
  expect(hits[0].excerpt).toContain('曾失败')
  expect(search('重连刷新缓存', 'api').hits).toEqual([])
  expect(f.call('events', { ticketId }).filter((e: any) => e.type === 'knowledge.learned')).toHaveLength(3)
  const next = f.call('submit', { ...t.request, objective: '重连刷新缓存', knowledge: true }).ticketId
  const s = await f.until(next)
  const web = s.team.nodes.find((n: any) => n.task.repo === 'web')
  expect(web.attempt.manifest.knowledge.hits.some((h: any) => h.entryId === hits[0].entryId)).toBe(true)
  for (const n of s.team.nodes.filter((n: any) => !n.task.repo))
    expect(n.attempt.manifest.knowledge).toBeUndefined()
  expect(s.acceptance).toBeUndefined()
  t.p.acceptance!.version = 'revoked'
  f.save()
  expect(list('web')[0].status).toBe('CRITERIA_CHANGED')
  t.p.acceptance!.version = 'recall-v1'
  f.save()
  writeFileSync(join(f.state, 'deliveries', a.receipt.key, 'web.patch'), 'corrupt')
  expect(search('重连刷新缓存', 'web').hits).toEqual([])
  expect(list('web')[0].status).toBe('EVIDENCE_CHANGED')
}, 35000)

it('M6 bounds citations, ranks exact overlapping terms first, and reports unavailable repositories', () => {
  const path = start()
  const repo = f.config.projects[0]!.repositories[0]!
  for (let i = 0; i < 7; i++) {
    const file = 'guide' + i + '.txt'
    commit(path, 'x'.repeat(520) + ' common ' + i + (i === 6 ? ' focused' : ''), file)
    repo.read_files.push(file)
  }
  f.save()
  for (let i = 0; i < 7; i++) index('guide' + i + '.txt')
  const first = search('common focused')
  expect(first.hits).toHaveLength(5)
  expect(first.hits[0]).toMatchObject({ file: 'guide6.txt', score: 2, column: 321 })
  for (const hit of first.hits) expect(hit.excerpt.length).toBeLessThanOrEqual(400)
  expect(search('common focused')).toEqual(first)
  repo.source_ref = 'other'
  f.save()
  expect(search('common').hits).toEqual([])
  expect(list()[0].status).toBe('BINDING_CHANGED')
  repo.path = join(f.root, 'unavailable')
  f.save()
  expect(list()[0].status).toBe('SOURCE_UNAVAILABLE')
}, 15000)

it('M6 SIGKILL after first lesson insert rolls back the entire delivery transaction and recovers once', async () => {
  f = teamFixture()
  enable(f)
  const p = f.config.projects[0]!
  p.required_checks = ['exact']
  p.acceptance = {
    version: 'v1',
    maxRework: 0,
    rules: [
      {
        id: 'exact',
        repo: 'api',
        path: [],
        requirement: 'reconnect',
        hint: 'check state',
        equals: 'A\nanswer 1 \n',
      },
    ],
  }
  f.save()
  const ticketId = f.call('submit', { ...submit, learn: true, write: true, file: 'same.txt' }).ticketId
  await f.until(ticketId)
  f.call('verify', { ticketId, expectedVersion: 1 })
  const args = { ticketId, expectedVersion: 1, subject: f.status(ticketId).acceptance.subjectDigest }
  f.db().close()
  const child = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./crash-publish.mjs', import.meta.url)),
      f.state,
      f.file,
      JSON.stringify(args),
      'knowledge_entry',
    ],
    { timeout: 10000 },
  )
  const db = new DatabaseSync(join(f.state, 'agent.sqlite'))
  const rows = db
    .prepare(
      'SELECT (SELECT count(*) FROM knowledge_entry) AS lessons, (SELECT count(*) FROM delivery_receipt) AS receipts',
    )
    .get()
  db.close()
  f.open()
  expect(child.signal, child.stderr.toString()).toBe('SIGKILL')
  expect(rows).toEqual({ lessons: 0, receipts: 0 })
  f.reopen()
  f.call('deliver', args, 'publisher')
  expect(f.status(ticketId).acceptance.phase).toBe('delivered')
  expect(f.db().records('delivery_receipt').list()).toHaveLength(1)
  expect(search('reconnect').hits).toHaveLength(1)
  expect(f.call('events', { ticketId }).filter((e: any) => e.type === 'knowledge.learned')).toHaveLength(1)
  if (process.env.M6_EVIDENCE)
    console.log(
      JSON.stringify({ signal: child.signal, afterCrash: rows, afterRecovery: { lessons: 1, receipts: 1 } }),
    )
}, 20000)
