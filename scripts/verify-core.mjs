import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '../packages/core')
const read = (path) => readFileSync(resolve(root, path))
const manifest = JSON.parse(read('upstream.json'))
const files = [
  'LICENSE',
  ...['src', 'tests'].flatMap((dir) =>
    readdirSync(resolve(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(root, resolve(entry.parentPath, entry.name))),
  ),
]
assert.deepEqual(files.sort(), Object.keys(manifest.sha256).sort(), 'snapshot file set changed')
for (const path of files) {
  const contents = read(path)
  assert.equal(createHash('sha256').update(contents).digest('hex'), manifest.sha256[path], path)
  if (path.endsWith('.ts')) {
    for (const { fileName } of ts.preProcessFile(contents.toString()).importedFiles) {
      if (fileName === 'node:crypto' || (path.startsWith('tests/') && fileName === 'vitest')) continue
      const dest = relative(root, resolve(root, path, '..', fileName))
      assert.ok(files.includes(dest) && dest.startsWith('src/core/'), path + ' imports ' + fileName)
    }
  }
}
console.log(
  manifest.commit,
  files.length,
  'hashes verified, imports confined to core, node:crypto and test-only vitest',
)
