import { sha } from '../execution/candidate.ts'

// Match identifiers and adjacent Chinese characters without locale-dependent segmentation.
export function terms(text: string) {
  const result = new Set<string>()
  for (const [word] of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/\p{Script=Han}+|[a-z0-9_]+/gu)) {
    if (/^[a-z0-9_]/.test(word)) {
      if (word.length <= 80) result.add(word)
    } else {
      const chars = [...word]
      for (let i = 1; i < chars.length; i++) result.add(chars[i - 1]! + chars[i]!)
    }
  }
  return [...result]
}
export function indexTerms(text: string) {
  return terms(text).map(sha).sort()
}

// Keep quotes short and line-addressable even for minified sources.
export function bestExcerpt(text: string, query: string[]) {
  let best: { line: number; column: number; excerpt: string; matched: string[]; score: number } | undefined
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    for (let start = 0; start < line.length; start += 320) {
      const excerpt = line.slice(start, start + 400)
      const keys = new Set(terms(excerpt))
      const matched = query.filter((t) => keys.has(t))
      if (matched.length > (best?.score ?? 0))
        best = { line: i + 1, column: start + 1, excerpt, matched, score: matched.length }
      if (start + 400 >= line.length) break
    }
  }
  return best
}
