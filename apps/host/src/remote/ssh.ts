import { execFile } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { requireThat } from '../intake/registry.ts'
import type { Target, Action } from './policy.ts'

export type Request = {
  executionId: string
  projectId: string
  targetId: string
  action: Action
  lookup: boolean
  previous?: string
  artifact?: string
  upload?: string
}
export type Transport = (target: Target, request: Request, signal: AbortSignal) => Promise<string>

export function ssh(state: string): Transport {
  return (target, request, signal) => {
    const ref = join(state, 'credentials', target.credential_ref)
    for (const path of [ref + '.key', ref + '.hosts']) {
      const s = lstatSync(path)
      requireThat(
        s.isFile() &&
          s.nlink === 1 &&
          s.uid === process.getuid!() &&
          !(s.mode & 0o077) &&
          realpathSync.native(path) === path,
        'INVALID_CREDENTIAL',
      )
    }
    // Relative to the private state directory. No shell expansion, SSH config, agent or ambient auth.
    const base = 'credentials/' + target.credential_ref
    const args = [
      '-F',
      '/dev/null',
      '-T',
      '-oBatchMode=yes',
      '-oIdentitiesOnly=yes',
      '-oIdentityAgent=none',
      '-oStrictHostKeyChecking=yes',
      '-oGlobalKnownHostsFile=/dev/null',
      '-oUpdateHostKeys=no',
      '-oUserKnownHostsFile=' + base + '.hosts',
      '-oClearAllForwardings=yes',
      '-oForwardAgent=no',
      '-oPreferredAuthentications=publickey',
      '-i',
      base + '.key',
      '-p',
      String(target.port),
      '-l',
      target.user,
      target.host,
      'auto-dev-m5',
    ]
    return new Promise((resolve, reject) => {
      const child = execFile(
        '/usr/bin/ssh',
        args,
        {
          cwd: state,
          env: { LANG: 'C' },
          signal,
          timeout: target.timeout_ms,
          killSignal: 'SIGKILL',
          maxBuffer: 160 * 1024,
          encoding: 'utf8',
        },
        (error, stdout) => {
          if (error) reject(Error('SSH_FAILED'))
          else resolve(stdout)
        },
      )
      child.stdin!.on('error', () => {}).end(JSON.stringify(request))
    })
  }
}
