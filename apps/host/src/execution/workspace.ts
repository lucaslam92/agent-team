import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { digest, requireThat, type Binding, type Repo } from '../intake/registry.ts'

const bins = ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin']
const env = {
  PATH: bins.join(':'),
  LANG: 'C',
  HOME: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
}

function tool(name: string) {
  if (name === 'node') return process.execPath
  return bins
    .map((dir) => join(dir, name))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK)
        return statSync(file).isFile()
      } catch {
        return false
      }
    })
}
export function checkTools(names: string[]) {
  const missing = [...new Set(['git', ...names])].filter((t) => !tool(t))
  requireThat(!missing.length, 'MISSING_TOOLS ' + missing.join(','))
}
function rawGit(cwd: string, ...args: string[]) {
  const result = spawnSync(
    tool('git')!,
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    { cwd, env, encoding: 'utf8', timeout: 30000 },
  )
  requireThat(result.status === 0, 'GIT_FAILED ' + args[0])
  return result.stdout
}
function git(cwd: string, ...args: string[]) {
  return rawGit(cwd, ...args).trim()
}
export function candidatePatch(tree: string, base: string, target: string, text: string) {
  identity(tree)
  requireThat(git(tree, 'rev-parse', 'HEAD') === base, 'HEAD_CHANGED')
  requireThat(git(tree, 'diff', '--name-only', base, '--') === target, 'PATCH_SCOPE')
  requireThat(!git(tree, 'ls-files', '--others', '--exclude-standard'), 'PATCH_SCOPE')
  const patch = rawGit(
    tree,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--full-index',
    '--binary',
    base,
    '--',
    target,
  )
  // Prove the patch recreates exactly the bytes sent to the verifier, even with Git attributes.
  const tmp = mkdtempSync(join(tmpdir(), 'apply-'))
  try {
    const index = (args: string[], input?: string) => {
      const result = spawnSync(
        tool('git')!,
        ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
        { cwd: tree, env: { ...env, GIT_INDEX_FILE: join(tmp, 'index') }, timeout: 10000, input },
      )
      requireThat(result.status === 0, 'PATCH_APPLY_FAILED')
      return result.stdout
    }
    index(['read-tree', base])
    index(['apply', '--cached', '--whitespace=nowarn', '-'], patch)
    requireThat(index(['cat-file', 'blob', ':' + target]).equals(Buffer.from(text)), 'PATCH_CONTENT_MISMATCH')
    return patch
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
function identity(path: string) {
  const s = lstatSync(path, { bigint: true })
  requireThat(s.isDirectory() && realpathSync.native(path) === path, 'UNSAFE_PATH')
  return [s.dev, s.ino, s.birthtimeNs].join('-')
}
function repoIdentity(state: string, r: Repo) {
  requireThat(
    !(state + sep).startsWith(r.path + sep) && !(r.path + sep).startsWith(state + sep),
    'UNSAFE_PATH',
  )
  const id = identity(r.path) + ':' + identity(join(r.path, '.git'))
  requireThat(git(r.path, 'rev-parse', '--show-toplevel') === r.path, 'NOT_REPO_ROOT')
  return id
}
export function inspect(state: string, r: Repo) {
  checkTools([])
  const id = repoIdentity(state, r)
  git(r.path, 'check-ref-format', 'refs/heads/' + r.default_branch)
  const baseCommit = git(r.path, 'rev-parse', '--verify', 'refs/heads/' + r.default_branch + '^{commit}')
  requireThat(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baseCommit), 'INVALID_BASE')
  return { identity: id, baseCommit }
}

export function directory(parent: string, name: string) {
  const path = join(parent, name)
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  identity(path)
  return path
}
export function regular(root: string, relative: string) {
  requireThat(
    relative.split('/').every((s) => /^[\w.-]+$/.test(s) && !['.', '..', '.git'].includes(s.toLowerCase())),
    'UNSAFE_PATH',
  )
  const file = resolve(root, relative)
  requireThat(
    file.startsWith(root + sep) && !lstatSync(file).isSymbolicLink() && realpathSync.native(file) === file,
    'UNSAFE_PATH',
  )
  const s = lstatSync(file)
  requireThat(s.isFile() && s.nlink === 1 && s.size <= 1024 * 1024, 'UNSAFE_PATH')
  return file
}

export type Workspace = { root: string; worktree?: string; manifest: string }
export function prepare(state: string, b: Binding, ticket: string, assignment: string): Workspace {
  if (b.repo) requireThat(repoIdentity(state, b.repo) === b.identity, 'BINDING_CHANGED')
  const parent = directory(directory(directory(state, 'work'), b.projectId), ticket)
  const root = join(parent, assignment)
  const manifest = digest([1, b.bindingId, b.baseCommit, ticket, assignment])
  const worktree = b.repo ? join(root, 'tree') : undefined
  if (lstatSync(root, { throwIfNoEntry: false })) {
    // A crash may leave a partial clone. Never reset or delete it.
    identity(root)
    try {
      requireThat(readFileSync(regular(root, 'ready'), 'utf8') === manifest)
      if (worktree) {
        identity(worktree)
        requireThat(git(worktree, 'rev-parse', 'HEAD') === b.baseCommit)
      }
    } catch {
      throw new Error('RECONCILIATION_REQUIRED')
    }
  } else {
    mkdirSync(root, { mode: 0o700 })
    if (b.repo) {
      // Private bare copy keeps Git metadata, filters and worktree registration off the user's checkout.
      git(root, 'clone', '--bare', '--local', '--no-hardlinks', '--template=', '--', b.repo.path, 'mirror')
      git(join(root, 'mirror'), 'worktree', 'add', '--detach', worktree!, b.baseCommit!)
      requireThat(git(worktree!, 'rev-parse', 'HEAD') === b.baseCommit, 'INVALID_BASE')
    }
    writeFileSync(join(root, 'ready'), manifest, { flag: 'wx', mode: 0o400 })
  }
  return { root, worktree, manifest }
}

// This fixed program executes no repository code. Paths and text are data on stdin.
// Node permissions are a second guard for trusted fake code, not a sandbox for an arbitrary engine.
const worker = `
const fs = require('node:fs')
const crypto = require('node:crypto')
const {file, output, text} = JSON.parse(fs.readFileSync(0, 'utf8'))
if (Object.keys(process.env).some(k => k !== 'LANG' && k !== '__CF_USER_TEXT_ENCODING')) process.exit(2)
if (!process.permission || process.permission.has('child') || process.permission.has('fs.read','/')) process.exit(2)
const data = file ? fs.readFileSync(file) : Buffer.alloc(0)
fs.writeFileSync(output, JSON.stringify({
  summary: text.trim().split(/[。！？\\n]/)[0].slice(0, 120),
  sha256: crypto.createHash('sha256').update(data).digest('hex'),
  bytes: data.length
}), {flag:'wx',mode:0o400})
`
export function isolated(cwd: string, file: string | undefined, output: string, input: unknown) {
  requireThat(![cwd, file ?? '', output].some((x) => /[*,]/.test(x)), 'UNSAFE_PATH')
  return spawnSync(
    process.execPath,
    [
      '--permission',
      ...(file ? ['--allow-fs-read=' + file] : []),
      '--allow-fs-write=' + output,
      '-e',
      worker,
    ],
    {
      cwd,
      env: { LANG: 'C' },
      input: JSON.stringify(input),
      timeout: 5000,
      encoding: 'utf8',
    },
  )
}
export function simulate(ws: Workspace, text: string, relative?: string) {
  identity(ws.root)
  const file = relative && ws.worktree ? regular(ws.worktree, relative) : undefined
  const name = 'result-' + randomUUID()
  const output = join(ws.root, name)
  const result = isolated(ws.root, file, output, { file, output, text })
  requireThat(result.status === 0, 'ISOLATION_UNAVAILABLE')
  return JSON.parse(readFileSync(regular(ws.root, name), 'utf8')) as {
    summary: string
    sha256: string
    bytes: number
  }
}

// Index committed regular blobs only. Never follow a worktree link, filter or Git replacement.
export function committedFile(repo: Repo, commit: string, file: string) {
  requireThat(
    repo.read_files.includes(file) && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit),
    'SCOPE_DENIED',
  )
  const entry = rawGit(repo.path, '--literal-pathspecs', 'ls-tree', '-z', commit, '--', file)
  const match = /^100(?:644|755) blob ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t([^\0]+)\0$/.exec(entry)
  requireThat(match && match[2] === file, 'INVALID_KNOWLEDGE_SOURCE')
  const blob = match[1]!
  const result = spawnSync(tool('git')!, ['cat-file', 'blob', blob], {
    env,
    cwd: repo.path,
    timeout: 5000,
    maxBuffer: 65536,
  })
  const bytes = result.stdout
  requireThat(
    result.status === 0 &&
      bytes.length <= 65536 &&
      !bytes.includes(0) &&
      bytes.equals(Buffer.from(bytes.toString())),
    'INVALID_KNOWLEDGE_SOURCE',
  )
  return { blob, text: bytes.toString() }
}
