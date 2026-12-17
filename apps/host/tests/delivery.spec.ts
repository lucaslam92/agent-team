import { afterEach, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { teamFixture } from './team-fixture.mts'
import { deliveryFixture } from './delivery-fixture.mts'
import { assertEvidence, candidate } from '../src/delivery/verify.ts'
import { digest } from '../src/intake/registry.ts'

let f: ReturnType<typeof teamFixture>
afterEach(({ task }) => {
  try {
    if (!process.env.M4_EVIDENCE) return
    const events = f.db().records<{ type: string }>('audit').list()
    const checks = f
      .db()
      .records<{ subjectDigest: string; fingerprint: string; exitCode: number }>('verification')
      .list()
    console.log(
      JSON.stringify({
        fixture: 'm4-v1',
        test: task.name,
        events: events.map((x) => x.type),
        checks: checks.map(({ subjectDigest, fingerprint, exitCode }) => ({
          subjectDigest,
          fingerprint,
          exitCode,
        })),
        states: f.db().records('delivery_state').list(),
        receipts: f.db().records('delivery_receipt').list().map(digest),
      }),
    )
  } finally {
    f.close()
  }
})
function direct(equals = 'A\nanswer 1 \n', extra: string[] = []) {
  f = teamFixture()
  const p = f.config.projects[0]!
  p.acceptance = {
    version: 'single-v1',
    maxRework: 2,
    rules: [
      {
        id: 'exact',
        requirement: 'exact file',
        repo: 'api',
        path: [],
        equals,
        hint: 'produce expected text',
      },
    ],
  }
  p.required_checks = ['exact', ...extra]
  f.save()
  return f.call('submit', {
    project: 'A',
    repos: 'api',
    workflow: 'direct',
    file: 'same.txt',
    write: true,
    objective: 'fixture',
  }).ticketId as string
}
const verify = (ticketId: string) => f.call('verify', { ticketId, expectedVersion: 1 }, 'verify-1')
async function passed() {
  const ticketId = direct()
  await f.until(ticketId)
  verify(ticketId)
  const a = f.status(ticketId).acceptance
  expect(a.phase).toBe('passed')
  return { ticketId, expectedVersion: 1, subject: a.subjectDigest }
}
const exported = (ticketId: string) => f.call('export', { ticketId })
it('A16 rejects producer, missing result, forged result and obsolete digest before ready', async () => {
  const args = await passed()
  const { ticketId } = args
  const s = exported(ticketId)
  const c = candidate(f.db(), f.state, s.binding, s.team)
  const e = s.acceptance.history[0]
  expect(() => assertEvidence(c, { ...e, verifierRun: c.subject.inputs[0]!.runId })).toThrow(
    'SELF_VERIFICATION',
  )
  expect(() => assertEvidence(c, { ...e, results: e.results.slice(1) })).toThrow('MISSING_CHECK')
  expect(() => assertEvidence(c, { ...e, exitCode: 1 })).toThrow('INVALID_EVIDENCE')
  expect(() => assertEvidence(c, { ...e, subjectDigest: 'old' })).toThrow('STALE_EVIDENCE')
  expect(() => f.call('verify', { ticketId, expectedVersion: 1, evidence: e })).toThrow('INVALID_REQUEST')
  expect(() => f.db().records('verification').put(e.fingerprint, e)).toThrow('Immutable')
  expect(() => f.call('deliver', { ...args, subject: 'a'.repeat(64) })).toThrow('NOT_APPROVED')
  expect(f.status(ticketId).ended).toBeUndefined()
})
it('A16 mandatory checks cannot disappear or be invented by a worker', async () => {
  const id = direct(undefined, ['absent'])
  await f.until(id)
  expect(() => verify(id)).toThrow('MISSING_CHECK absent')
  expect(f.status(id).ended).toBeUndefined()
})
it('A16 invalidates on changed rules, candidate and repository commit', async () => {
  const a = await passed(),
    id = a.ticketId
  const p = f.config.projects[0]!
  p.acceptance!.version = 'next'
  f.save()
  expect(() => f.call('deliver', a)).toThrow('CRITERIA_CHANGED')
  p.acceptance!.version = 'single-v1'
  f.save()
  const target = join(exported(id).teamWorkspaces[0].workspace.worktree, 'same.txt')
  const original = readFileSync(target)
  writeFileSync(target, 'tampered')
  expect(() => f.call('deliver', a)).toThrow('CANDIDATE_CHANGED')
  writeFileSync(target, original)
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'next',
    ],
    { cwd: p.repositories[0]!.path },
  )
  expect(f.status(id).acceptance).toMatchObject({ phase: 'stale', error: 'HEAD_CHANGED' })
  expect(() => f.call('deliver', a)).toThrow('HEAD_CHANGED')
  expect(f.status(id).ended).toBeUndefined()
})
it('A16 pause, unread messages and new plan prevent old delivery', async () => {
  const a = await passed()
  f.call('pause')
  f.call('send', { ticketId: a.ticketId, objective: 'another requirement' })
  expect(() => f.call('deliver', a)).toThrow('PAUSED')
  f.call('resume')
  await f.until(a.ticketId, (s) => s.team.planVersion === 2 && s.team.phase === 'review')
  expect(() => f.call('deliver', a)).toThrow('STALE_PLAN')
  expect(f.db().records('delivery_receipt').list()).toHaveLength(0)
})
it('A17 rechecks only Web and integration after restart, then auto-delivers once', async () => {
  const t = deliveryFixture()
  f = t
  t.config.auto_delivery = true
  t.save()
  const id = t.submit()
  await f.until(id)
  verify(id)
  expect(f.status(id).acceptance).toMatchObject({ phase: 'reworking', error: 'INTEGRATION_FAILED' })
  f.reopen()
  const s = await f.until(id, (s) => s.acceptance?.phase === 'delivered')
  expect(s.acceptance.history.map((e: any) => e.exitCode)).toEqual([1, 0])
  expect(s.runs.filter((r: any) => r.planVersion === 2).map((r: any) => r.taskId)).toEqual([
    'client-web',
    'integration',
  ])
  expect(s.ended.outcome).toBe('completed')
  verify(id)
  expect(f.db().records('delivery_receipt').list()).toHaveLength(1)
}, 30000)
it('A17 repeated unchanged failures escalate early', async () => {
  const t = deliveryFixture()
  f = t
  t.p.acceptance!.rules = t.p.acceptance!.rules.slice(0, 2)
  t.p.acceptance!.rules[1]!.equals = 'other'
  t.p.acceptance!.rules[1]!.hint = 'noop'
  t.p.required_checks = ['refresh']
  t.save()
  const id = t.submit()
  await f.until(id)
  verify(id)
  const s = await f.until(id, (s) => s.acceptance?.phase === 'manual')
  expect(s.acceptance).toMatchObject({ reworks: 1, error: 'REPEATED_FAILURE' })
  expect(s.assignment.report.state).toBe('failed')
  expect(s.ended).toBeUndefined()
}, 30000)
it('A17 changed failed patches exhaust two rounds and stay failed on restart', async () => {
  const id = direct('unreachable')
  await f.until(id)
  verify(id)
  const s = await f.until(id, (s) => s.acceptance?.phase === 'manual')
  expect(s.acceptance).toMatchObject({ reworks: 2, error: 'REWORK_LIMIT' })
  expect(s.acceptance.history).toHaveLength(3)
  expect(s.assignment.report.state).toBe('failed')
  f.reopen()
  f.call('reconcile')
  expect(f.status(id).runs).toHaveLength(3)
  expect(f.call('doctor').delivery.manual).toBe(1)
}, 20000)
it('A18 early merged and mixed revisions are facts only, mismatched heads block publication', async () => {
  const ticketId = direct()
  const first = { ticketId, repo: 'api', pr: '1', revision: 1, outcome: 'merged', head: 'a'.repeat(40) }
  f.call('pr-fact', first)
  f.call('pr-fact', first)
  expect(f.status(ticketId).acceptance.warning).toBe('MERGED_UNVERIFIED')
  expect(f.status(ticketId).ended).toBeUndefined()
  f.call('pr-fact', { ...first, pr: '2', outcome: 'closed' })
  await f.until(ticketId)
  verify(ticketId)
  const s = f.status(ticketId)
  const args = { ticketId, expectedVersion: 1, subject: s.acceptance.subjectDigest }
  expect(() => f.call('deliver', args)).toThrow('PR_MANUAL')
  expect(() => f.call('pr-fact', { ...first, outcome: 'open' })).toThrow('PR_CONFLICT')
  f.call('pr-fact', { ...first, pr: '2', outcome: 'open', revision: 2 })
  f.call('pr-fact', { ...first, pr: '2', revision: 3 })
  expect(() => f.call('pr-fact', { ...first, pr: '2' })).toThrow('STALE_PR')
  expect(() => f.call('deliver', args)).toThrow('PR_HEAD_MISMATCH')
  expect(f.db().records('pr_fact').list()).toHaveLength(4)
  expect(f.status(ticketId).ended).toBeUndefined()
})
for (const corrupt of [false, true])
  it(
    'A19 SIGKILL before receipt insert, corrupt=' + corrupt,
    async () => {
      const args = await passed()
      f.db().close()
      const child = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL('./crash-publish.mjs', import.meta.url)),
          f.state,
          f.file,
          JSON.stringify(args),
        ],
        { timeout: 10000 },
      )
      const root = join(f.state, 'deliveries')
      const names = readdirSync(root)
      const path = join(root, names[0]!, 'api.patch')
      const inode = statSync(path).ino
      const original = readFileSync(path)
      if (corrupt) writeFileSync(path, 'changed')
      f.open()
      expect(child.signal, child.stderr.toString()).toBe('SIGKILL')
      expect(names).toHaveLength(1)
      if (corrupt) {
        expect(f.status(args.ticketId).acceptance.phase).toBe('unknown')
        expect(f.call('doctor').delivery.unknown).toBe(1)
        expect(() => f.call('deliver', args)).toThrow('RECONCILIATION_REQUIRED')
        expect(f.status(args.ticketId).ended).toBeUndefined()
        expect(f.db().records('delivery_receipt').list()).toHaveLength(0)
        writeFileSync(path, original)
        f.call('reconcile')
      }
      f.reopen()
      f.call('deliver', args, 'publisher')
      expect(f.status(args.ticketId).ended.outcome).toBe('completed')
      expect(f.db().records('delivery_receipt').list()).toHaveLength(1)
      expect(readdirSync(root)).toEqual(names)
      expect(statSync(path).ino).toBe(inode)
    },
    20000,
  )
it('A20 restore offline backup and rebuild deleted projection without new effects', async () => {
  const a = await passed()
  f.call('deliver', a, 'publish')
  f.call('reconcile')
  const before = exported(a.ticketId)
  const backup = join(f.root, 'backup')
  f.db().close()
  const copy = { recursive: true, verbatimSymlinks: true }
  cpSync(f.state, backup, copy)
  renameSync(f.state, join(f.root, 'old'))
  cpSync(backup, f.state, copy)
  const db = new DatabaseSync(join(f.state, 'agent.sqlite'))
  db.exec('DELETE FROM team_state')
  db.close()
  f.open()
  f.call('deliver', a, 'publish')
  const after = exported(a.ticketId)
  expect(after.projectionMatches).toBe(true)
  expect(after.acceptance.integrity).toBe('confirmed')
  for (const key of ['team', 'runs', 'events', 'outbox', 'acceptance', 'teamEvents', 'runEvents'])
    expect(digest(after[key]), key).toEqual(digest(before[key]))
})

it('A16 rejects malformed, unbounded or self-referential acceptance criteria', () => {
  f = teamFixture()
  const project = f.config.projects[0]!
  const rule = { id: 'exact', requirement: 'truth', repo: 'api', path: [], equals: 'ok', hint: 'fix' }
  for (const a of [
    { maxRework: 3, rules: [rule] },
    { maxRework: 1, rules: [rule, rule] },
    { maxRework: 1, rules: [{ ...rule, id: 'structure' }] },
    { maxRework: 1, rules: [{ ...rule, equals: undefined, matchesRepo: 'api' }] },
    { maxRework: 1, rules: [{ ...rule, command: 'forbidden' }] },
  ]) {
    project.acceptance = { version: 'v1', ...a }
    f.save()
    expect(() => f.call('doctor')).toThrow('INVALID_CONFIG')
  }
})
it('A16 post-delivery tampering raises an integrity alarm without reissuing', async () => {
  const a = await passed()
  f.call('deliver', a)
  const { receipt } = f.status(a.ticketId).acceptance
  const path = join(f.state, 'deliveries', receipt.key, 'report.json')
  writeFileSync(path, '{}')
  f.reopen()
  const s = f.status(a.ticketId)
  expect(s.acceptance.integrity).toBe('BUNDLE_CHANGED')
  expect(s.ended.outcome).toBe('completed')
  expect(readFileSync(path, 'utf8')).toBe('{}')
  expect(f.db().records('delivery_receipt').list()).toHaveLength(1)
})
