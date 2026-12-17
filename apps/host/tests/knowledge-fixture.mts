import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../src/intake/registry.ts'

export function enable(f: { config: Config; save: () => void }) {
  for (const policy of [f.config.permissions, ...f.config.projects.map((p) => p.permissions)])
    policy.allow.push('knowledge.read', 'knowledge.write')
  f.save()
}

export function commit(cwd: string, text: string | Buffer, file = 'same.txt') {
  writeFileSync(join(cwd, file), text)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_DATE: '2026-12-17T00:00:00Z',
        GIT_COMMITTER_DATE: '2026-12-17T00:00:00Z',
      },
    })
      .toString()
      .trim()
  git('add', '--', file)
  git('-c', 'user.name=M6', '-c', 'user.email=m6@example.invalid', 'commit', '-qm', 'source revision')
  return git('rev-parse', 'HEAD')
}
