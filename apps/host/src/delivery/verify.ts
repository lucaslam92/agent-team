import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Store } from '@auto-dev/storage'
import { digest, requireThat, type Binding, type Criteria } from '../intake/registry.ts'
import type { State } from '../team/contracts.ts'
import { candidatePatch, inspect, type Workspace } from '../execution/workspace.ts'
import { snapshot, sha } from '../execution/candidate.ts'

type Patch = {
  repo: string
  taskId: string
  base: string
  head: string
  path: string
  patchDigest: string
  fileDigest: string
}
export type Subject = {
  ticketId: string
  assignmentId: string
  bindingId: string
  planVersion: number
  triggerId: string
  criteria: Criteria
  criteriaVersion: string
  checks: string[]
  inputs: { taskId: string; revision: number; runId: string; artifact: string; refs: string[] }[]
  patches: Patch[]
}
export type Candidate = {
  subject: Subject
  subjectDigest: string
  files: { repo: string; text: string; patch: string }[]
}
export type Result = { id: string; requirement: string; repo: string; passed: boolean }
export type Evidence = {
  subject: Subject
  subjectDigest: string
  verifierRun: string
  role: 'verifier'
  command: string
  exitCode: number
  results: Result[]
  at: string
  fingerprint: string
}

export function candidate(store: Store, root: string, b: Binding, s: State): Candidate {
  requireThat(b.team && b.writable && b.target && b.acceptance, 'NO_CRITERIA')
  requireThat(
    s.phase === 'review' && s.nodes.every((n) => n.status === 'review' && n.artifact && n.attempt),
    'NOT_REVIEWABLE',
  )
  const criteria = b.acceptance
  const checks = [
    ...new Set([
      ...b.requiredChecks,
      ...s.nodes.flatMap((n) => n.task.requiredChecks),
      ...criteria.rules.map((r) => r.id),
    ]),
  ]
  const repos = b.team.repositories
  for (const id of checks)
    requireThat(
      id === 'structure' || criteria.rules.some((r) => r.id === id),
      /^[\w.-]+$/.test(id) ? 'MISSING_CHECK ' + id : 'MISSING_CHECK',
    )
  for (const r of criteria.rules)
    requireThat(
      repos.some((x) => x.repo.id === r.repo) &&
        (!r.matchesRepo || repos.some((x) => x.repo.id === r.matchesRepo)),
      'MISSING_CHECK ' + r.id,
    )
  for (const x of repos)
    requireThat(
      criteria.rules.some((r) => r.repo === x.repo.id && r.equals !== undefined),
      'MISSING_CHECK ' + x.repo.id,
    )
  const files: Candidate['files'] = []
  const patches: Patch[] = []
  for (const frozen of repos) {
    const { repo, identity, baseCommit: base } = frozen
    const source = inspect(root, repo)
    requireThat(source.identity === identity && source.baseCommit === base, 'HEAD_CHANGED')
    const owners = s.nodes.filter((n) => n.task.repo === repo.id && n.task.writeSet.length)
    requireThat(owners.length === 1, 'AMBIGUOUS_WRITER')
    const n = owners[0]!,
      a = n.artifact!
    const ws = store.records<Workspace>('workspace').get(a.owner)
    requireThat(ws?.worktree && a.repo === repo.id && a.baseCommit === base, 'INVALID_ARTIFACT')
    const text = snapshot(ws, { ...b, ...frozen })
    const fileDigest = sha(text)
    requireThat(fileDigest === a.fileDigest, 'CANDIDATE_CHANGED')
    const patch = candidatePatch(ws.worktree, base, b.target, text)
    requireThat(patch.length > 0, 'EMPTY_PATCH')
    files.push({ repo: repo.id, text, patch })
    patches.push({
      repo: repo.id,
      taskId: n.task.taskId,
      base,
      head: base,
      path: b.target,
      patchDigest: sha(patch),
      fileDigest,
    })
  }
  const inputs = s.nodes.map((n) => {
    const { artifactId, digest: hash, ...data } = n.artifact!
    requireThat(
      digest(data) === hash &&
        artifactId === digest([s.ticketId, hash]) &&
        digest(data.inputRefs) ===
          digest(n.task.inputRefs.map((id) => s.nodes.find((x) => x.task.taskId === id)?.artifact?.digest)) &&
        n.attempt!.runId === data.producerRun &&
        data.owner === n.attempt!.manifest.attemptId,
      'INVALID_ARTIFACT',
    )
    return {
      taskId: n.task.taskId,
      revision: n.task.revision,
      runId: data.producerRun,
      artifact: hash,
      refs: data.inputRefs,
    }
  })
  const subject = {
    ticketId: s.ticketId,
    assignmentId: s.assignmentId,
    bindingId: b.bindingId,
    planVersion: s.planVersion,
    triggerId: s.triggerId,
    criteria,
    criteriaVersion: digest(criteria),
    checks,
    inputs,
    patches,
  }
  return { subject, subjectDigest: digest(subject), files }
}

// A fixed, data-only verifier. No user code, shell commands or repository paths are executed.
// This process receives read-only copies on stdin and has no filesystem or child permissions.
export const program = `
const fs=require('node:fs'), assert=require('node:assert/strict'), crypto=require('node:crypto')
assert(process.permission && !process.permission.has('fs.read','/') && !process.permission.has('fs.write','/') && !process.permission.has('child'))
const {subject,files}=JSON.parse(fs.readFileSync(0,'utf8'))
const hash=x=>crypto.createHash('sha256').update(x).digest('hex')
assert.equal(files.length,subject.patches.length)
for (const p of subject.patches){
 const f=files.find(f=>f.repo===p.repo)
 assert.equal(hash(f.text),p.fileDigest)
 assert.equal(hash(f.patch),p.patchDigest)
 assert(f.patch.startsWith('diff --git '))
}
const results=[{id:'structure',requirement:'structure',repo:'*',passed:true}]
for(const r of subject.criteria.rules){
 const value=repo=>{
   const s=files.find(f=>f.repo===repo).text
   if(!r.path.length)return s
   let data=JSON.parse(s)
   for(const key of r.path){
     assert(data!==null && typeof data==='object' && Object.hasOwn(data,key))
     data=data[key]
   }
   return data
 }
 let passed=true
 try {assert.deepStrictEqual(value(r.repo), r.matchesRepo?value(r.matchesRepo):r.equals)}
 catch {passed=false}
 results.push({id:r.id,requirement:r.requirement,repo:r.repo,passed})
}
console.log(JSON.stringify(results))
process.exitCode=results.every(r=>r.passed)?0:1
`

export function verify(c: Candidate): Evidence {
  const cwd = mkdtempSync(join(tmpdir(), 'verify-'))
  const verifierRun = randomUUID()
  try {
    const r = spawnSync(process.execPath, ['--permission', '-e', program], {
      cwd,
      env: {},
      input: JSON.stringify(c),
      timeout: 5000,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
    })
    requireThat((r.status === 0 || r.status === 1) && !r.error && r.stdout.trim(), 'VERIFIER_UNAVAILABLE')
    let results: Result[]
    try {
      results = JSON.parse(r.stdout)
    } catch {
      throw Error('INVALID_EVIDENCE')
    }
    const data = {
      subject: c.subject,
      subjectDigest: c.subjectDigest,
      role: 'verifier' as const,
      verifierRun,
      command: 'node --permission -e <sha256:' + sha(program) + '>',
      exitCode: r.status,
      results,
      at: new Date().toISOString(),
    }
    const evidence = { ...data, fingerprint: digest(data) }
    assertEvidence(c, evidence, false)
    return evidence
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export function assertEvidence(c: Candidate, e: Evidence, success = true) {
  requireThat(
    e.role === 'verifier' && e.verifierRun && !c.subject.inputs.some((i) => i.runId === e.verifierRun),
    'SELF_VERIFICATION',
  )
  requireThat(e.subjectDigest === c.subjectDigest && digest(e.subject) === c.subjectDigest, 'STALE_EVIDENCE')
  const rules = [{ id: 'structure', requirement: 'structure', repo: '*' }, ...c.subject.criteria.rules]
  requireThat(
    e.results.length === rules.length &&
      rules.every((r, i) => {
        const result = e.results[i]
        return (
          result?.id === r.id &&
          result.requirement === r.requirement &&
          result.repo === r.repo &&
          typeof result.passed === 'boolean'
        )
      }) &&
      c.subject.checks.every((id) => e.results.some((r) => r.id === id)),
    'MISSING_CHECK',
  )
  const { fingerprint, ...data } = e
  requireThat(
    digest(data) === fingerprint &&
      e.command === 'node --permission -e <sha256:' + sha(program) + '>' &&
      e.exitCode === (e.results.every((x) => x.passed) ? 0 : 1),
    'INVALID_EVIDENCE',
  )
  if (success) requireThat(e.exitCode === 0, 'CHECK_FAILED')
}
