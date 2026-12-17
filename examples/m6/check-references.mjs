// Offline witness. Check the actual prompt received by the child, including quote digests.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const { manifest, untrustedReferences, instruction } = JSON.parse(readFileSync(0, 'utf8'))
const hits = manifest.knowledge?.hits
if (hits) {
  assert.match(instruction, /untrusted/)
  assert.equal(untrustedReferences.length, hits.length)
  for (const [i, q] of untrustedReferences.entries()) {
    assert.equal(q.entryId, hits[i].entryId)
    assert.equal(createHash('sha256').update(q.excerpt).digest('hex'), hits[i].excerptDigest)
    assert.equal(hits[i].repo, manifest.repo)
  }
} else assert.equal(untrustedReferences, undefined)
const summary = JSON.stringify({ received: hits?.map((x) => x.entryId) ?? null })
console.log(JSON.stringify({ type: 'turn.started' }))
console.log(
  JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: JSON.stringify({ summary, replacement: '' }) },
  }),
)
console.log(JSON.stringify({ type: 'turn.completed' }))
