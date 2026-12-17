import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireThat, type Binding } from '../intake/registry.ts'
import { regular, type Workspace } from './workspace.ts'

export const sha = (data: string) => createHash('sha256').update(data).digest('hex')
export function snapshot(ws: Workspace, b: Binding) {
  if (!b.target) return ''
  requireThat(ws.worktree && b.repo?.read_files.includes(b.target), 'SCOPE_DENIED')
  const bytes = readFileSync(regular(ws.worktree, b.target))
  requireThat(
    bytes.length <= 65536 && !bytes.includes(0) && bytes.equals(Buffer.from(bytes.toString())),
    'INVALID_SOURCE',
  )
  return bytes.toString()
}

// An interruption after rename but before SQLite commit can replay the same receipt.
// Never overwrite a third version, even on retry or handoff.
export function replace(ws: Workspace, b: Binding, before: string, content: string) {
  requireThat(b.writable && b.target && ws.worktree, 'SCOPE_DENIED')
  const current = sha(snapshot(ws, b))
  if (current === sha(content)) return
  requireThat(current === before, 'RECONCILIATION_REQUIRED')
  const file = regular(ws.worktree, b.target)
  const tmp = join(ws.root, randomUUID())
  writeFileSync(tmp, content, { flag: 'wx', mode: statSync(file).mode & 0o700, flush: true })
  renameSync(tmp, file)
}
