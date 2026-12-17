import type { Config } from '../src/intake/registry.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'm1-')))
  const state = join(root, 'state')
  mkdirSync(state, { mode: 0o700 })
  const file = join(root, 'projects.json')
  const config: Config = JSON.parse(
    readFileSync(new URL('../../../examples/m1/projects.json', import.meta.url), 'utf8'),
  )
  const save = () => writeFileSync(file, JSON.stringify(config))
  for (const p of config.projects) {
    const cwd = (p.repositories[0]!.path = join(root, p.id))
    mkdirSync(cwd)
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_AUTHOR_DATE: '2026-12-16T00:00:00Z',
          GIT_COMMITTER_DATE: '2026-12-16T00:00:00Z',
        },
      })
    git('init', '-q', '-b', 'main', '--template=')
    writeFileSync(join(cwd, 'same.txt'), p.id)
    symlinkSync('../B/same.txt', join(cwd, 'link'))
    git('add', '.')
    git('-c', 'user.name=M1', '-c', 'user.email=m1@example.invalid', 'commit', '-qm', 'fixture v1')
  }
  save()
  return { root, state, file, config, save }
}
