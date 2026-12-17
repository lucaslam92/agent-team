import { createHash } from 'node:crypto'

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function requireThat(condition: unknown, code = 'INVALID_CONFIG'): asserts condition {
  if (!condition) throw new Error(code)
}
export function object(
  value: unknown,
  fields: string[],
  code = 'INVALID_CONFIG',
): asserts value is Record<string, unknown> {
  requireThat(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => fields.includes(k)),
    code,
  )
}
