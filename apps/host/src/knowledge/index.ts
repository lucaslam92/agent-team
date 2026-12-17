import type { Store } from '@auto-dev/storage'
import type { Args } from '../commands/protocol.ts'
import { confirm, type Receipt } from '../delivery/bundle.ts'
import type { Evidence } from '../delivery/verify.ts'
import { sha } from '../execution/candidate.ts'
import { committedFile, inspect } from '../execution/workspace.ts'
import {
  digest,
  knowledgeAccess,
  requireThat,
  type Binding,
  type Config,
  type FrozenRepo,
  type Repo,
} from '../intake/registry.ts'
import { bestExcerpt, indexTerms, terms } from './search.ts'

type Origin = {
  projectId: string
  repo: string
  branch: string
  commit: string
  file: string
  repository: string
}
type Lesson = {
  kind: 'lesson'
  ticketId: string
  deliveryKey: string
  subject: string
  fingerprint: string
  patchDigest: string
  ruleId: string
  failedFingerprint?: string
  criteriaVersion: string
  manifest: string
  facts: string
  bases: { repo: string; commit: string; repository: string }[]
}
type Source = Origin & ({ kind: 'source'; blob: string } | Lesson)
type Entry = {
  entryId: string
  source: Source
  projectId: string
  repo: string
  contentDigest: string
  tokens: string[]
  at: string
  actor: string
}
type Access = { projectId: string; repo: Repo }
type Status =
  | 'current'
  | 'retired'
  | 'HEAD_CHANGED'
  | 'BINDING_CHANGED'
  | 'CRITERIA_CHANGED'
  | 'EVIDENCE_CHANGED'
  | 'SOURCE_UNAVAILABLE'
  | 'INDEX_CHANGED'
const repository = (repo: Repo, identity: string) =>
  digest([repo.source_ref, repo.path, repo.default_branch, identity])
const base = ({ repo, identity, baseCommit }: FrozenRepo) => ({
  repo: repo.id,
  commit: baseCommit,
  repository: repository(repo, identity),
})
const origin = (projectId: string, r: FrozenRepo, file: string): Origin => ({
  projectId,
  ...base(r),
  branch: r.repo.default_branch,
  file,
})

function lessonText(e: Evidence, ruleId: string, failed: boolean) {
  const rule = e.subject.criteria.rules.find((x) => x.id === ruleId)!
  return [
    failed ? '曾失败，复验通过' : '独立验收通过',
    rule.id,
    rule.requirement.slice(0, 180),
    '检查建议',
    rule.hint.slice(0, 160),
  ]
    .join(' · ')
    .replace(/\s+/g, ' ')
}
function reference(entry: Entry) {
  const { source, entryId, contentDigest } = entry
  const { projectId, repo, file, branch, commit, kind } = source
  const evidence =
    source.kind === 'source'
      ? { blob: source.blob }
      : {
          ticketId: source.ticketId,
          subject: source.subject,
          deliveryKey: source.deliveryKey,
          ruleId: source.ruleId,
          patchDigest: source.patchDigest,
          fingerprint: source.fingerprint,
          failedFingerprint: source.failedFingerprint,
        }
  return { entryId, projectId, repo, file, branch, commit, kind, contentDigest, ...evidence }
}

export class Knowledge {
  private entries
  private retired
  constructor(
    private store: Store,
    private root: string,
  ) {
    this.entries = store.records<Entry>('knowledge_entry')
    this.retired = store.records<{ entryId: string; at: string; actor: string }>('knowledge_retired')
  }

  access(c: Config, a: Args, write = false): Access {
    const p = knowledgeAccess(c, a.project!, write)
    const repo = p.repositories.find((r) => r.id === a.repo)
    requireThat(repo && (!a.file || repo.read_files.includes(a.file)), 'SCOPE_DENIED')
    if (a.entryId) {
      const entry = this.entries.get(a.entryId)
      requireThat(
        entry?.projectId === p.id && entry.repo === repo.id && repo.read_files.includes(entry.source.file),
        'SCOPE_DENIED',
      )
    }
    return { projectId: p.id, repo }
  }

  private add(source: Source, text: string, actor: string) {
    const contentDigest = sha(text)
    const entryId = digest([source, contentDigest])
    const entry = this.entries.get(entryId)
    if (!entry)
      this.entries.put(entryId, {
        entryId,
        projectId: source.projectId,
        repo: source.repo,
        source,
        contentDigest,
        tokens: indexTerms(text),
        at: new Date().toISOString(),
        actor,
      })
    return entryId
  }
  index(c: Config, a: Args, actor: string) {
    const { projectId, repo } = this.access(c, a, true)
    const frozen = { repo, ...inspect(this.root, repo) }
    const { blob, text } = committedFile(repo, frozen.baseCommit, a.file!)
    const entryId = this.add({ ...origin(projectId, frozen, a.file!), kind: 'source', blob }, text, actor)
    requireThat(!this.retired.get(entryId), 'KNOWLEDGE_RETIRED')
    return { entryId, commit: frozen.baseCommit }
  }
  retire(c: Config, a: Args, actor: string) {
    this.access(c, a, true)
    const entryId = a.entryId!
    if (!this.retired.get(entryId))
      this.retired.put(entryId, { entryId, actor, at: new Date().toISOString() })
    return { entryId }
  }
  private facts(ticketId: string) {
    return digest(
      this.store
        .records<{ ticketId: string }>('pr_fact')
        .list()
        .filter((f) => f.ticketId === ticketId),
    )
  }

  // Called inside the confirmed delivery transaction. Never learn from model summaries or unsuccessful candidates.
  learn(b: Binding, e: Evidence, history: Evidence[], receipt: Receipt, manifest: string) {
    if (!b.permissions.includes('knowledge.write')) return []
    requireThat(
      this.store.inTransaction() &&
        e.exitCode === 0 &&
        e.fingerprint === receipt.fingerprint &&
        receipt.subjectDigest === e.subjectDigest &&
        b.bindingId === e.subject.bindingId,
      'INVALID_EVIDENCE',
    )
    const repos = b.team!.repositories
    const facts = this.facts(receipt.ticketId)
    return e.subject.criteria.rules.map((rule) => {
      const patch = e.subject.patches.find((p) => p.repo === rule.repo)!
      const r = repos.find((x) => x.repo.id === rule.repo)!
      const failed = history.find(
        (h) =>
          h.subject.criteriaVersion === e.subject.criteriaVersion &&
          h.results.some((x) => x.id === rule.id && !x.passed),
      )
      return this.add(
        {
          ...origin(b.projectId, r, patch.path),
          kind: 'lesson',
          ticketId: receipt.ticketId,
          deliveryKey: receipt.key,
          subject: e.subjectDigest,
          fingerprint: e.fingerprint,
          patchDigest: patch.patchDigest,
          ruleId: rule.id,
          failedFingerprint: failed?.fingerprint,
          criteriaVersion: e.subject.criteriaVersion,
          manifest,
          facts,
          bases: repos.map(base),
        },
        lessonText(e, rule.id, !!failed),
        'verifier',
      )
    })
  }

  private scan(c: Config, scope: Access, query?: string, binding?: Binding) {
    const { projectId, repo } = scope
    const p = knowledgeAccess(c, projectId)
    const frozen = binding?.team?.repositories.find((r) => r.repo.id === repo.id)
    requireThat(!binding || (frozen && binding.permissions.includes('knowledge.read')), 'SCOPE_DENIED')
    const words = terms(query ?? '').slice(0, 64)
    const hashes = new Set(words.map(sha))
    const heads = new Map<string, ReturnType<typeof inspect>>()
    const verified = new Set<string>()
    const head = (r: Repo) => {
      if (!heads.has(r.id)) heads.set(r.id, inspect(this.root, r))
      return heads.get(r.id)!
    }
    const read = (entry: Entry): { status: Status; text?: string } => {
      const s = entry.source
      if (this.retired.get(entry.entryId)) return { status: 'retired' }
      if (
        digest([s, entry.contentDigest]) !== entry.entryId ||
        s.projectId !== projectId ||
        s.repo !== repo.id
      )
        return { status: 'INDEX_CHANGED' }
      const now = head(repo)
      if (repository(repo, now.identity) !== s.repository || (frozen && frozen.identity !== now.identity))
        return { status: 'BINDING_CHANGED' }
      if (now.baseCommit !== s.commit || (frozen && frozen.baseCommit !== s.commit))
        return { status: 'HEAD_CHANGED' }
      if (s.kind === 'source') {
        const current = committedFile(repo, s.commit, s.file)
        if (current.blob !== s.blob || sha(current.text) !== entry.contentDigest)
          return { status: 'INDEX_CHANGED' }
        return { status: 'current', text: current.text }
      }
      if (
        !p.acceptance ||
        digest(p.acceptance) !== s.criteriaVersion ||
        (binding && (!binding.acceptance || digest(binding.acceptance) !== s.criteriaVersion))
      )
        return { status: 'CRITERIA_CHANGED' }
      for (const b of s.bases) {
        const r = p.repositories.find((x) => x.id === b.repo)
        const pinned = binding?.team?.repositories.find((x) => x.repo.id === b.repo)
        if (
          binding &&
          (!pinned || !pinned.repo.read_files.includes(s.file) || pinned.baseCommit !== b.commit)
        )
          return { status: 'BINDING_CHANGED' }
        if (!r || !r.read_files.includes(s.file) || repository(r, head(r).identity) !== b.repository)
          return { status: 'BINDING_CHANGED' }
        if (head(r).baseCommit !== b.commit) return { status: 'HEAD_CHANGED' }
      }
      if (!verified.has(s.deliveryKey)) {
        try {
          const receipt = confirm(this.root, s.deliveryKey, s.manifest)
          if (
            receipt.ticketId !== s.ticketId ||
            receipt.fingerprint !== s.fingerprint ||
            receipt.subjectDigest !== s.subject ||
            this.facts(s.ticketId) !== s.facts
          )
            return { status: 'EVIDENCE_CHANGED' }
          verified.add(s.deliveryKey)
        } catch {
          return { status: 'EVIDENCE_CHANGED' }
        }
      }
      const evidence = this.store.records<Evidence>('verification').get(s.fingerprint)
      if (!evidence || evidence.exitCode !== 0 || evidence.subjectDigest !== s.subject)
        return { status: 'EVIDENCE_CHANGED' }
      const text = lessonText(evidence, s.ruleId, !!s.failedFingerprint)
      return sha(text) === entry.contentDigest ? { status: 'current', text } : { status: 'EVIDENCE_CHANGED' }
    }

    const entries = []
    const matches = []
    for (const e of this.store.knowledge<Entry>(projectId, repo.id)) {
      if (
        !repo.read_files.includes(e.source.file) ||
        (frozen && !frozen.repo.read_files.includes(e.source.file))
      )
        continue
      if (query !== undefined && !e.tokens.some((t) => hashes.has(t))) continue
      let value: ReturnType<typeof read>
      try {
        value = read(e)
      } catch {
        value = { status: 'SOURCE_UNAVAILABLE' }
      }
      const ref = reference(e)
      entries.push({ ...ref, at: e.at, actor: e.actor, status: value.status })
      if (query === undefined || !value.text) continue
      const best = bestExcerpt(value.text, words)
      if (best) matches.push({ ...ref, ...best, excerptDigest: sha(best.excerpt) })
    }
    matches.sort((a, b) => b.score - a.score || a.entryId.localeCompare(b.entryId))
    const hits = matches.slice(0, 5)
    return {
      entries,
      trace: {
        queryDigest: sha(query ?? ''),
        stale: entries.filter((x) => x.status !== 'current' && x.status !== 'retired').length,
        hits: hits.map(({ excerpt, ...citation }) => citation),
      },
      hits,
    }
  }
  list(c: Config, a: Args) {
    return this.scan(c, this.access(c, a)).entries
  }
  search(c: Config, a: Args) {
    const { hits, trace } = this.scan(c, this.access(c, a), a.objective)
    return { ...trace, hits }
  }
  recall(c: Config, b: Binding, repoId: string, query: string) {
    const scope = this.access(c, { project: b.projectId, repo: repoId })
    const { hits, trace } = this.scan(c, scope, query, b)
    return { trace, quotes: hits.map(({ entryId, excerpt }) => ({ entryId, excerpt })) }
  }
}
export type KnowledgeTrace = ReturnType<Knowledge['recall']>['trace']
