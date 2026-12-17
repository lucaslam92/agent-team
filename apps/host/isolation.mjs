// Test the two production profiles without provider credentials or external requests.
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isolatedCommand, verifyIsolation } from './dist/gateway/sandbox.js'

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'm2-sandbox-')))
try {
  const cwd = join(root, 'client')
  mkdirSync(cwd)
  for (const name of ['other-project', 'agent.sqlite', 'credential'])
    writeFileSync(join(root, name), 'private')
  symlinkSync(join(root, 'agent.sqlite'), join(cwd, 'link'))
  verifyIsolation(cwd)
  console.log(
    'offline: allowed scratch write, denied outside read/write, denied TCP loopback and process creation',
  )
  const script = `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    for (const p of ['../other-project', '../agent.sqlite', '../credential', 'link']) {
      assert.throws(() => fs.readFileSync(p), { code: 'EPERM' })
      assert.throws(() => fs.writeFileSync(p, 'overwritten'), { code: 'EPERM' })
    }
    assert.throws(() => require('node:child_process').execFileSync('/usr/bin/true'), {code:'EPERM'})
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined)
    if (process.env.CODEX_HOME) {
      assert.equal(fs.readFileSync('auth.json','utf8'), 'synthetic')
      assert.throws(() => fs.writeFileSync('auth.json','overwritten'), {code:'EPERM'})
    }
    fs.writeFileSync('ok', 'scratch')
  `
  const mock = join(root, 'mock')
  writeFileSync(mock, 'synthetic')
  for (const engine of ['claude', 'codex']) {
    const env = {}
    if (engine === 'codex') {
      env.CODEX_HOME = cwd
      symlinkSync(mock, join(cwd, 'auth.json'))
    }
    const cmd = isolatedCommand({ bin: process.execPath, args: ['-e', script], env }, cwd, engine)
    const r = spawnSync(cmd.bin, cmd.args, { cwd, env: cmd.env, encoding: 'utf8', timeout: 5000 })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(mock, 'utf8'), 'synthetic')
    console.log(
      engine,
      'profile: scratch OK, cross-project/SQLite/credential/symlink reads and writes denied, subprocess denied',
    )
  }
  console.log('synthetic Codex auth reference read-only')
} finally {
  rmSync(root, { recursive: true, force: true })
}
