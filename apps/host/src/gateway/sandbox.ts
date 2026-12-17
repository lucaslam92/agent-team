import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { requireThat } from '../intake/registry.ts'

export type Command = { bin: string; args: string[]; env: NodeJS.ProcessEnv }

// Each CLI sees a fresh scratch directory, never the checkout or the supervisor's receipts.
// Only the trusted inference client needs network. Offline checks cannot spawn or connect.
export function isolatedCommand(
  command: Command,
  cwd: string,
  mode: 'offline' | 'codex' | 'claude',
): Command {
  requireThat(process.platform === 'darwin', 'ISOLATION_UNAVAILABLE')
  const bin = realpathSync.native(command.bin)
  const dir = realpathSync.native(cwd)
  const auth =
    mode === 'codex' ? realpathSync.native(join(command.env.CODEX_HOME!, 'auth.json')) : '/dev/null'
  const profile = `(version 1)
    (deny default)
    (import "system.sb")
    (allow file-map-executable (literal (param "BIN")))
    (allow process-exec (literal (param "BIN")))
    (allow sysctl-read file-read-metadata)
    (allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")
      (subpath "/private/etc") (literal "/dev/random" "/dev/urandom")
      (literal (param "BIN")) (literal (param "AUTH")))
    (allow file-read* file-write* (subpath (param "DIR")) (literal "/dev/null"))
    ${
      mode === 'offline'
        ? ''
        : `(allow network-outbound (remote tcp "*:*") (remote unix-socket (literal "/private/var/run/mDNSResponder")))
      (allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")
        (global-name "com.apple.trustd.agent") (global-name "com.apple.SecurityServer")
        (global-name "com.apple.SystemConfiguration.configd")
        (global-name "com.apple.system.notification_center"))`
    }`
  return {
    bin: '/usr/bin/sandbox-exec',
    args: ['-D', 'BIN=' + bin, '-D', 'DIR=' + dir, '-D', 'AUTH=' + auth, '-p', profile, bin, ...command.args],
    env: command.env,
  }
}

export function offline(cwd: string, script: string, args: string[] = []) {
  const cmd = isolatedCommand(
    { bin: process.execPath, args: ['-e', script, ...args], env: { LANG: 'C' } },
    cwd,
    'offline',
  )
  return spawnSync(cmd.bin, cmd.args, {
    cwd,
    env: cmd.env,
    timeout: 5000,
    killSignal: 'SIGKILL',
    encoding: 'utf8',
  })
}

export function verifyIsolation(cwd: string) {
  const probe = offline(
    cwd,
    `
    const fs = require('node:fs')
    fs.writeFileSync('probe', 'ok')
    for (const f of [() => fs.readFileSync(process.argv[1]), () => fs.writeFileSync('../escape', '', {flag:'wx'}),
      () => require('node:child_process').execFileSync('/usr/bin/true')]) {
      try { f(); process.exit(1) } catch(e) { if (!['EPERM','EACCES'].includes(e.code)) throw e }
    }
    require('node:net').connect(1, '127.0.0.1').on('error', e => {
      if (!['EPERM','EACCES'].includes(e.code)) process.exit(2)
    }).on('connect', () => process.exit(3))
  `,
    [import.meta.filename],
  )
  requireThat(probe.status === 0, 'ISOLATION_UNAVAILABLE')
}
