import type { WordIllustration } from './wordImages'

// 跟读清单来自网站数据目录，也可能是本地生成/手工维护的资料。渲染前把每个
// 会进入 React 子节点的字段收敛成字符串，坏掉的 section / unit 直接丢弃，
// 否则对象或 null 会让整页跟读渲染崩溃，而不是显示一条可读的格式错误。
export type FollowAlongEntry = { id: string; phonetic: string; illustration?: WordIllustration }
export type FollowAlongUnit = { unitId: string; title: string; words?: FollowAlongEntry[] }
export type FollowAlongSection = { id: string; title: string; units: FollowAlongUnit[] }
export type FollowAlongManifest = {
  schemaVersion: number
  bookId: string
  bookTitle: string
  phoneticSource: string
  sections: FollowAlongSection[]
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown) => typeof value === 'string' ? value : ''

function illustration(value: unknown): WordIllustration | undefined {
  if (!isObject(value) || typeof value.path !== 'string' || !value.path || typeof value.alt !== 'string') return undefined
  return {
    path: value.path,
    alt: value.alt,
    provenance: text(value.provenance),
    license: text(value.license),
  }
}

function entry(value: unknown): FollowAlongEntry | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id) return undefined
  const row: FollowAlongEntry = { id: value.id, phonetic: text(value.phonetic) }
  const art = illustration(value.illustration)
  if (art) row.illustration = art
  return row
}

function unit(value: unknown): FollowAlongUnit | undefined {
  if (!isObject(value) || typeof value.unitId !== 'string' || !value.unitId) return undefined
  const row: FollowAlongUnit = { unitId: value.unitId, title: text(value.title) }
  if (Array.isArray(value.words)) row.words = value.words.flatMap(item => { const parsed = entry(item); return parsed ? [parsed] : [] })
  return row
}

function section(value: unknown): FollowAlongSection | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id) return undefined
  const units = Array.isArray(value.units) ? value.units.flatMap(item => { const parsed = unit(item); return parsed ? [parsed] : [] }) : []
  return { id: value.id, title: text(value.title), units }
}

export function normalizeFollowAlongManifest(value: unknown): FollowAlongManifest {
  if (!isObject(value) || value.schemaVersion !== 3 || typeof value.bookId !== 'string' || !value.bookId) {
    throw new Error('跟读资料格式无效。')
  }
  const sections = Array.isArray(value.sections) ? value.sections.flatMap(item => { const parsed = section(item); return parsed ? [parsed] : [] }) : []
  if (!sections.length) throw new Error('跟读资料格式无效。')
  return {
    schemaVersion: 3,
    bookId: value.bookId,
    bookTitle: text(value.bookTitle),
    phoneticSource: text(value.phoneticSource),
    sections,
  }
}
