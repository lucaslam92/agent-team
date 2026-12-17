export * from '@auto-dev/storage'
import type { Adapter, External, Lookup } from '@auto-dev/storage'

export class FakeAdapter implements Adapter {
  readonly calls: External[] = []
  private readonly completed = new Map<string, string>()
  lookup(id: string): Lookup {
    const externalId = this.completed.get(id)
    return externalId ? { state: 'confirmed', externalId } : { state: 'absent' }
  }
  execute(id: string, op: External) {
    this.calls.push(op)
    this.completed.set(id, id)
    return id
  }
}
