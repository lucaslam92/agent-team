#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { createConnection } from 'node:net'
import { parseArgs } from 'node:util'

const help = `agentctl [--state DIR] COMMAND [--request-id ID]
  doctor | capabilities | project validate PROJECT | inbox | next --project ID
  submit [--project ID | --personal | --alias NAME | --source REF] [--repo ID] [--issue N] [--engine fake|codex|claude] [--file PATH] [--write] TEXT
  submit --workflow auto|direct|software|summary [--repos ID,ID] [--target ID] [--knowledge] [--learn] [--auto-verify] [--file PATH] [--write] TEXT
  knowledge-index --project ID --repo ID --file PATH
  knowledge-search --project ID --repo ID TEXT
  knowledge-list --project ID --repo ID
  knowledge-retire --project ID --repo ID ENTRY_ID
  remote-stop TICKET EXECUTION_ID
  remote TICKET probe|service_status|logs|health|verify|transfer|deploy|rollback --target ID
    transfer/deploy require --subject SHA256, deploy also --previous REVISION, rollback --deployment EXECUTION_ID
  verify TICKET --expected-version N | deliver TICKET --expected-version N --subject SHA256
  pr-fact TICKET --repo ID --pr N --revision N --head SHA --outcome open|merged|closed
  replan TICKET --expected-version N --reason TEXT --changes JSON
  suggest --project ID --engine codex|claude TEXT | suggestion EVAL | withdraw EVAL
  clarify INTAKE --project ID [--repo ID]
  send TICKET TEXT | attach TICKET --project ID --issue N TEXT
  status TICKET | events TICKET [--after-seq N] | export TICKET
  takeover TICKET --engine codex|claude | cancel TICKET | retry TICKET | pause | resume | reconcile
Changes require --request-id. Use --event-id for independent source deduplication.`

async function run() {
  const names = [
    'state',
    'request-id',
    'event-id',
    'project',
    'repo',
    'source',
    'alias',
    'issue',
    'engine',
    'file',
    'after-seq',
    'workflow',
    'repos',
    'expected-version',
    'reason',
    'changes',
    'subject',
    'target',
    'previous',
    'deployment',
    'pr',
    'revision',
    'head',
    'outcome',
  ]
  const { values, positionals: p } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(names.map((k) => [k, { type: 'string' }])),
      write: { type: 'boolean' },
      knowledge: { type: 'boolean' },
      learn: { type: 'boolean' },
      'auto-verify': { type: 'boolean' },
      personal: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help || !p.length) return console.log(help)
  let op = p.shift()
  const { state, 'request-id': id, 'event-id': eventId, 'after-seq': after, ...args } = values
  if (args['auto-verify']) {
    args.autoVerify = true
    delete args['auto-verify']
  }
  if (args['expected-version'] !== undefined) {
    args.expectedVersion = Number(args['expected-version'])
    delete args['expected-version']
  }
  if (args.revision !== undefined) args.revision = Number(args.revision)
  if (args.changes !== undefined) args.changes = JSON.parse(args.changes)
  if (eventId !== undefined) args.eventId = eventId
  if (after !== undefined) args.afterSeq = Number(after)
  if (op === 'project' && p.shift() === 'validate') {
    op = 'validate'
    args.project = p.shift()
  }
  if (
    [
      'remote',
      'remote-stop',
      'verify',
      'deliver',
      'pr-fact',
      'replan',
      'takeover',
      'send',
      'attach',
      'cancel',
      'retry',
      'status',
      'events',
      'export',
    ].includes(op)
  )
    args.ticketId = p.shift()
  if (op === 'knowledge-retire') args.entryId = p.shift()
  if (op === 'remote-stop') args.executionId = p.shift()
  if (op === 'remote') args.action = p.shift()
  if (op === 'suggestion' || op === 'withdraw') args.evalId = p.shift()
  if (op === 'clarify') args.intakeId = p.shift()
  if (['submit', 'send', 'attach', 'suggest', 'knowledge-search'].includes(op)) args.objective = p.shift()
  if (p.length) throw Error('Unexpected arguments. Run agentctl --help')
  if (
    !id &&
    ![
      'next',
      'knowledge-list',
      'knowledge-search',
      'suggestion',
      'capabilities',
      'doctor',
      'validate',
      'inbox',
      'status',
      'events',
      'export',
    ].includes(op)
  )
    throw Error('--request-id required')
  const requestId = id ?? randomUUID()
  const dir = state ?? process.env.AGENT_STATE ?? '.agent'
  const s = lstatSync(dir)
  if (!s.isDirectory() || s.uid !== process.getuid() || s.mode & 0o077)
    throw Error('PRIVATE_DIRECTORY_REQUIRED')
  process.chdir(dir)
  const socket = lstatSync('agent.sock')
  if (!socket.isSocket() || socket.uid !== process.getuid() || socket.mode & 0o077)
    throw Error('INVALID_SOCKET')
  const client = createConnection('agent.sock')
  client.setTimeout(90000, () => client.destroy(Error('TIMEOUT')))
  client.setEncoding('utf8')
  client.write(JSON.stringify({ v: 1, op, requestId, args }) + '\n')
  let data = ''
  for await (const chunk of client) data += chunk
  const reply = JSON.parse(data)
  if (reply.requestId !== requestId) throw Error('INVALID_RESPONSE')
  console.log(JSON.stringify(reply))
  if (!reply.ok) process.exitCode = 1
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
