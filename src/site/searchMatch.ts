/** 搜索词按空白切分；首尾和连续空格都不会产生空词。 */
export function searchTerms(needle: string): string[] {
  return needle.toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * 多个搜索词必须全部命中才算匹配，顺序不限。
 * 每个词单独在拼接后的搜索文本里查找，因此“三年级 冒险”这类组合能匹配到
 * 标题含“三年级”、主题含“冒险”的条目。
 */
export function matchesAllTerms(needle: string, values: (string | undefined)[]): boolean {
  const terms = searchTerms(needle)
  if (!terms.length) return false
  const haystack = values.filter(Boolean).join(' ').toLowerCase()
  return terms.every(term => haystack.includes(term))
}
