import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { directory } from '../execution/workspace.ts'
import { sha } from '../execution/candidate.ts'
import { digest, requireThat } from '../intake/registry.ts'
import { program, type Candidate, type Evidence } from './verify.ts'

const json = (x: unknown) => JSON.stringify(x, null, 2) + '\n'
export function bundle(c: Candidate, e: Evidence, history: Evidence[]) {
  const { ticketId, bindingId } = c.subject
  const key = digest([ticketId, bindingId, c.subjectDigest])
  const files: Record<string, string> = { 'verify.cjs': program, 'input.json': json(c) }
  for (const f of c.files) files[f.repo + '.patch'] = f.patch
  files['report.json'] = json({
    ...c.subject,
    subjectDigest: c.subjectDigest,
    fingerprint: e.fingerprint,
    tests: history.map(({ subjectDigest, verifierRun, at, command, exitCode, results, fingerprint }) => ({
      subjectDigest,
      verifierRun,
      at,
      command,
      exitCode,
      results,
      fingerprint,
    })),
    reproduce: 'node --permission -e "$(cat verify.cjs)" < input.json',
    coverage: e.results,
    uncovered: e.results.filter((r) => !r.passed),
    scope: 'Only the declared rules were tested. No remote PR or deployment.',
    rollback:
      'Discard the unapplied patches. After applying, run git apply --reverse --check then git apply --reverse with the corresponding patch in each repository.',
  })
  const receipt = {
    ticketId,
    key,
    subjectDigest: c.subjectDigest,
    fingerprint: e.fingerprint,
    artifacts: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, sha(data)])),
  }
  files['receipt.json'] = json(receipt)
  return {
    key,
    files,
    receipt,
    manifest: digest(
      Object.keys(files)
        .sort()
        .map((name) => [name, sha(files[name]!)]),
    ),
  }
}
export type Receipt = ReturnType<typeof bundle>['receipt']

// Single host owns this private directory. A final name is never reused for another attempt.
export function publish(root: string, b: ReturnType<typeof bundle>) {
  const parent = directory(root, 'deliveries')
  const target = join(parent, b.key)
  requireThat(!lstatSync(target, { throwIfNoEntry: false }), 'DELIVERY_EXISTS')
  const tmp = mkdtempSync(join(parent, '.pending-'))
  try {
    for (const [file, data] of Object.entries(b.files))
      writeFileSync(join(tmp, file), data, { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, target)
  } finally {
    rmSync(tmp, { force: true, recursive: true })
  }
}
export function confirm(root: string, key: string, manifest: string): Receipt {
  const path = join(root, 'deliveries', key)
  requireThat(
    /^[a-f0-9]{64}$/.test(key) && lstatSync(path).isDirectory() && realpathSync.native(path) === path,
    'UNSAFE_PATH',
  )
  let receipt: Receipt | undefined
  const entries = readdirSync(path)
    .sort()
    .map((name) => {
      const file = join(path, name),
        s = lstatSync(file)
      requireThat(s.isFile() && s.nlink === 1 && s.size <= 16 * 1024 * 1024, 'UNSAFE_PATH')
      const bytes = readFileSync(file)
      if (name === 'receipt.json') receipt = JSON.parse(bytes.toString())
      return [name, createHash('sha256').update(bytes).digest('hex')]
    })
  requireThat(digest(entries) === manifest && receipt?.key === key, 'BUNDLE_CHANGED')
  return receipt
}
