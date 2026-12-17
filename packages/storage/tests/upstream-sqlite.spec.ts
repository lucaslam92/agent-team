// Run the upstream Engine suite again with only the test repository constructor substituted.
// Vitest isolates this module from the untouched MemoryRepositories baseline.
import { afterEach, afterAll, expect, vi } from 'vitest'
import type { SqliteStore } from '../src/index.ts'

const stores = vi.hoisted(() => new Set<SqliteStore>())
let used = 0
vi.mock('../../core/src/core/index.ts', async (importOriginal) => {
  const core = await importOriginal<typeof import('../../core/src/core/index.ts')>()
  const { SqliteStore } = await import('../src/index.ts')
  return {
    ...core,
    MemoryRepositories: class extends SqliteStore {
      constructor() {
        super(':memory:')
        stores.add(this)
      }
    },
  }
})
afterEach(() => {
  used += stores.size
  for (const store of stores) store.close()
  stores.clear()
})
afterAll(() => expect(used).toBeGreaterThan(0))
await import('../../core/tests/core-engine.spec.ts')
