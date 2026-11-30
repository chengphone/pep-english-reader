import { fetchWithTimeout } from './fetchTimeout.ts'
import type { ProfileId } from './reader/learningCore'

// 绘本馆目录和教材目录分开：教材继续使用 remote-books.json，
// 绘本使用 /picture-data/picture-books.json。目录只包含元数据，
// 原始插画、整集音频和文字清单由本地服务器按清单地址提供。
const PICTURE_ROOT = new URL('../picture-data/', (typeof location === 'undefined' ? 'http://localhost' : location.origin) + (import.meta.env?.BASE_URL ?? '/pep-english-reader/'))
const PROGRESS_KEY = 'pep:picture-progress:v1'

export type PictureLevel = 'starter' | 'beginner' | 'elementary' | 'intermediate'
export type PictureMode = 'listen' | 'self' | 'practice'
export type PictureSide = 'left' | 'right' | 'both'

export type PictureSentence = {
  id: string
  text: string
  side?: PictureSide
  rects: [number, number, number, number][]
  continuedFrom?: string
  translation?: string
  start?: number
  end?: number
}
export type PicturePage = { pageIndex: number; displayPage: string; image: string; sentences: PictureSentence[] }
export type PictureWord = { word: string; definition: string; example?: string }
export type PictureQuestion = { id: string; prompt: string; options: string[]; answer: number; explanation?: string }
export type PictureBookManifest = {
  schemaVersion: number
  bookId: string
  title: string
  series?: string
  episode?: number
  level: PictureLevel
  levelLabel: string
  themes?: string[]
  audio: string
  audioDuration?: number
  cover: string
  art?: string
  wordCount?: number
  audioSync?: { source?: string; aligned?: number; total?: number; generatedAt?: string }
  pages: PicturePage[]
  vocabulary?: PictureWord[]
  comprehension?: PictureQuestion[]
}
export type PictureCatalogEntry = {
  id: string
  title: string
  episode?: number
  series: string
  level: PictureLevel
  levelLabel: string
  themes: string[]
  cover: string
  art?: string
  manifest: string
  pages?: number
  vocabulary?: number
  quiz?: number
  wordCount?: number
  minutes?: number
  audioDuration?: number
}
export type PictureBook = { id: string; manifest: PictureBookManifest; manifestUrl: string }
export type PictureProgress = { pageIndex: number; mode: PictureMode; updatedAt: number; completedPages: number[] }

// 横版卡片优先使用完整跨页图；书架和搜索的竖版位置使用裁好的封面。
export function pictureArt(entry: { art?: string; cover: string }) {
  return entry.art || entry.cover
}

const LEVELS: PictureLevel[] = ['starter', 'beginner', 'elementary', 'intermediate']
const MODES: PictureMode[] = ['listen', 'self', 'practice']

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function isRect(value: unknown): value is [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(number => typeof number === 'number' && Number.isFinite(number))) return false
  const [x, y, width, height] = value
  // 绘本热区是 [x, y, 宽, 高]，与教材热区的 [left, top, right, bottom] 不同；
  // 渲染和放大滚动都按宽高使用。宽度/高度必须为正，整块区域落在跨页内。
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1.000001 && y + height <= 1.000001
}
function cleanText(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}
function optionalSeconds(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const seconds = Number(value)
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined
}
// 只接受数字或非空数字字符串；null、空串和布尔值会被 Number() 变成 0，
// 不能拿来当集数，否则自定义绘本会显示成“第 0 集”。
function optionalNumber(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}
// 没有集数的绘本不显示集数标签，避免界面出现“第 undefined 集”。
// 集数是 1 起的正整数；0、负数和小数都按无效值隐藏。
export function episodeLabel(episode?: number) {
  return typeof episode === 'number' && Number.isInteger(episode) && episode > 0 ? `第 ${episode} 集` : ''
}
function normalizeLevel(value: unknown): PictureLevel {
  return LEVELS.includes(value as PictureLevel) ? value as PictureLevel : 'starter'
}
// 可选数量字段同样只接受真正的数字或非空数字字符串；null / '' / false
// 不能被 Number() 解释成 0，否则目录会显示“0 个跨页”“1 分钟”这类假数据。
function optionalCount(value: unknown) {
  const number = optionalNumber(value)
  return number === undefined ? undefined : Math.max(0, Math.trunc(number))
}
function optionalMinutes(value: unknown) {
  const number = optionalNumber(value)
  return number === undefined ? undefined : Math.max(1, Math.trunc(number))
}
// 集数只接受 1 起的整数；0、负数和小数不能进入目录，否则会显示成
// “第 0 集”或让篇章区间和排序拿到无效值。
function optionalEpisode(value: unknown) {
  const number = optionalNumber(value)
  return number !== undefined && Number.isInteger(number) && number > 0 ? number : undefined
}

export function pictureCatalogUrl(): URL {
  const requested = new URL(location.href).searchParams.get('picture-catalog')
  return requested ? new URL(requested, location.href) : new URL('picture-books.json', PICTURE_ROOT)
}

// 只接受 http(s) 地址；单条数据里的坏 URL 不能拖垮整个目录。
function safeUrl(value: unknown, base: URL): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  try {
    const url = new URL(value, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function catalogRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (isObject(value) && Array.isArray(value.books)) return value.books
  throw new Error('绘本目录格式无效。')
}

export function normalizePictureCatalog(value: unknown, base: URL): PictureCatalogEntry[] {
  const rows = catalogRows(value)
  const entries: PictureCatalogEntry[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (!isObject(row)) continue
    // 先去掉 id 两端空白再查重，否则 “ demo ” 和 “demo” 会变成两张指向同一本书的卡片。
    const id = cleanText(row.id)
    if (!id || seen.has(id)) continue
    const manifest = safeUrl(row.manifest, base)
    if (!manifest) continue
    seen.add(id)
    const themes = Array.isArray(row.themes) ? row.themes.map(cleanText).filter(Boolean) : []
    entries.push({
      id,
      title: cleanText(row.title) || id,
      episode: optionalEpisode(row.episode),
      series: cleanText(row.series) || '绘本',
      level: normalizeLevel(row.level),
      levelLabel: cleanText(row.levelLabel) || '启蒙',
      themes,
      cover: safeUrl(row.cover, base) ?? new URL('cover.jpg', base).href,
      art: safeUrl(row.art, base),
      manifest,
      pages: optionalCount(row.pages),
      // 新目录只带生词数量；旧缓存或自定义目录仍是完整数组，两种都接受。
      vocabulary: Array.isArray(row.vocabulary) ? row.vocabulary.length : optionalCount(row.vocabulary),
      quiz: optionalCount(row.quiz),
      wordCount: optionalCount(row.wordCount),
      minutes: optionalMinutes(row.minutes),
      audioDuration: optionalNumber(row.audioDuration),
    })
  }
  return entries
}

const CATALOG_CACHE_KEY = 'pep:picture-catalog:v1'

export type PictureCatalogLoad = {
  entries: PictureCatalogEntry[]
  error?: string
  cached?: boolean
}

function readCachedCatalog(url: URL): unknown {
  try {
    const value = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) ?? 'null')
    if (!isObject(value) || !('data' in value)) return undefined
    // 缓存来自另一个目录地址（例如自定义 ?picture-catalog）时不要复用，
    // 否则相对 manifest 路径会按错误的位置解析。
    if (typeof value.url === 'string' && value.url !== url.href) return undefined
    return value.data
  } catch {
    return undefined
  }
}

function catalogRowCount(value: unknown) {
  return Array.isArray(value) ? value.length : isObject(value) && Array.isArray(value.books) ? value.books.length : 0
}

function writeCachedCatalog(data: unknown, url: URL) {
  try {
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), url: url.href, data }))
  } catch {
    // 隐私模式或配额不足时仍可正常联网使用。
  }
}

async function fetchPictureCatalogData(url: URL): Promise<unknown> {
  return fetchWithTimeout(url, { cache: 'no-cache' }, async response => {
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`绘本目录加载失败（HTTP ${response.status}）。`)
    try {
      return await response.json()
    } catch {
      throw new Error('绘本目录格式无效。')
    }
  })
}

// 失败时区分“没有目录”（404 或合法的空目录）和“目录加载失败”。
// 网络失败会优先使用上次成功读取的目录，避免绘本馆突然变成空馆。
export async function loadPictureCatalogDetailed(): Promise<PictureCatalogLoad> {
  const url = pictureCatalogUrl()
  const explicit = new URL(location.href).searchParams.has('picture-catalog')
  try {
    const data = await fetchPictureCatalogData(url)
    if (data === null) {
      // 404 在目录加载语义中等同于合法空馆；清掉旧的非空快照，
      // 否则之后断网会回退到服务器已移除的绘本列表。
      writeCachedCatalog({ books: [] }, url)
      return { entries: [] }
    }
    const entries = normalizePictureCatalog(data, url)
    // 有名录但每一条都缺 id / manifest 时，是坏数据而不是空馆。
    if (catalogRowCount(data) > 0 && !entries.length) throw new Error('绘本目录格式无效。')
    // 合法的空目录也是“上次成功读取的目录”，必须覆盖旧缓存；
    // 否则之后断网会复活已经删除的绘本。
    writeCachedCatalog(data, url)
    return { entries }
  } catch (error) {
    if (explicit) throw error
    const message = error instanceof Error ? error.message : '绘本目录加载失败，请检查网络后重试。'
    const cached = readCachedCatalog(url)
    if (cached !== undefined) {
      try {
        const entries = normalizePictureCatalog(cached, url)
        // 合法空目录同样来自一次成功读取；此时离线应显示空馆，
        // 而不是报错或回退到更旧的缓存。有名录却无有效条目仍是损坏缓存。
        if (entries.length || catalogRowCount(cached) === 0) {
          console.warn('Picture book catalog unavailable; using cached copy', error)
          return { entries, cached: true }
        }
      } catch {
        // 缓存损坏时按无缓存处理。
      }
    }
    console.warn('Picture book catalog unavailable', error)
    return { entries: [], error: message }
  }
}

export async function loadPictureCatalog(): Promise<PictureCatalogEntry[]> {
  return (await loadPictureCatalogDetailed()).entries
}

// 冲突时生成消歧 id。生成结果要同时避开已经用掉的 id 和清单里本来就有的
// id，否则“a、a、a-2”会把后面合法的 a-2 改成 a-2-2。显式 id 的首次出现
// 保留原名，自动补的 id 则完全不能占用清单中的 id。
function uniqueSentenceId(base: string, used: Set<string>, reserved: Set<string>, keepBase: boolean) {
  if (!used.has(base) && (keepBase || !reserved.has(base))) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`) || reserved.has(`${base}-${suffix}`)) suffix++
  return `${base}-${suffix}`
}

export function normalizePictureManifest(value: unknown, base: URL): PictureBookManifest | undefined {
  if (!isObject(value) || !Array.isArray(value.pages) || !value.pages.length) return undefined
  const pages: PicturePage[] = []
  // 句子的录音按 bookId + 句子 id 保存，整本书必须唯一；同一页重复会让第二个
  // 句子永远选不中、React key 冲突，跨页重复会让两页共用同一份录音。
  // 先收集清单里所有显式 id，补后缀时避开它们，避免把合法 id 误改名。
  const reservedSentenceIds = new Set<string>()
  for (const row of value.pages) {
    if (!isObject(row) || !safeUrl(row.image, base)) continue
    for (const sentence of Array.isArray(row.sentences) ? row.sentences : []) {
      if (!isObject(sentence) || typeof sentence.text !== 'string' || !sentence.text.trim()) continue
      const id = cleanText(sentence.id)
      if (id) reservedSentenceIds.add(id)
    }
  }
  const seenSentenceIds = new Set<string>()
  for (const [index, row] of value.pages.entries()) {
    if (!isObject(row)) continue
    const image = safeUrl(row.image, base)
    if (!image) continue
    const sentences: PictureSentence[] = []
    for (const sentence of Array.isArray(row.sentences) ? row.sentences : []) {
      if (!isObject(sentence) || typeof sentence.text !== 'string' || !sentence.text.trim()) continue
      const rects = Array.isArray(sentence.rects) ? sentence.rects.filter(isRect) : []
      const explicitId = cleanText(sentence.id)
      const id = uniqueSentenceId(explicitId || `p${index}-s${sentences.length + 1}`, seenSentenceIds, reservedSentenceIds, Boolean(explicitId))
      seenSentenceIds.add(id)
      sentences.push({
        id,
        text: sentence.text.trim(),
        side: sentence.side === 'right' || sentence.side === 'both' ? sentence.side : 'left',
        rects,
        continuedFrom: cleanText(sentence.continuedFrom) || undefined,
        translation: cleanText(sentence.translation) || undefined,
        start: optionalSeconds(sentence.start),
        end: optionalSeconds(sentence.end),
      })
    }
    pages.push({
      pageIndex: Number.isFinite(Number(row.pageIndex)) ? Number(row.pageIndex) : index,
      displayPage: cleanText(row.displayPage) || String(index + 1),
      image,
      sentences,
    })
  }
  if (!pages.length) return undefined
  const vocabulary = (Array.isArray(value.vocabulary) ? value.vocabulary : [])
    .filter(isObject)
    .map(row => ({ word: cleanText(row.word), definition: cleanText(row.definition), example: cleanText(row.example) || undefined }))
    .filter(row => row.word && row.definition)
  const comprehension: PictureQuestion[] = []
  const seenQuestions = new Set<string>()
  for (const [index, row] of (Array.isArray(value.comprehension) ? value.comprehension : []).entries()) {
    if (!isObject(row) || !Number.isInteger(row.answer)) continue
    const prompt = cleanText(row.prompt)
    const options: string[] = []
    let answer = -1
    if (Array.isArray(row.options)) {
      for (const [optionIndex, option] of row.options.entries()) {
        const text = cleanText(option)
        if (!text) continue
        if (optionIndex === row.answer) answer = options.length
        options.push(text)
      }
    }
    const id = cleanText(row.id) || `q${index + 1}`
    if (!prompt || options.length < 2 || answer < 0 || answer >= options.length || seenQuestions.has(id)) continue
    seenQuestions.add(id)
    comprehension.push({ id, prompt, options, answer, explanation: cleanText(row.explanation) || undefined })
  }
  return {
    schemaVersion: Number(value.schemaVersion) || 1,
    bookId: cleanText(value.bookId),
    title: cleanText(value.title) || '绘本',
    series: cleanText(value.series) || '绘本',
    episode: optionalEpisode(value.episode),
    level: normalizeLevel(value.level),
    levelLabel: cleanText(value.levelLabel) || '启蒙',
    themes: Array.isArray(value.themes) ? value.themes.map(cleanText).filter(Boolean) : [],
    audio: safeUrl(value.audio, base) ?? new URL('audio/episode.mp3', base).href,
    audioDuration: Number.isFinite(Number(value.audioDuration)) ? Number(value.audioDuration) : undefined,
    cover: safeUrl(value.cover, base) ?? new URL('cover.jpg', base).href,
    art: safeUrl(value.art, base),
    wordCount: Number.isFinite(Number(value.wordCount)) ? Number(value.wordCount) : undefined,
    audioSync: isObject(value.audioSync) ? {
      source: cleanText(value.audioSync.source) || undefined,
      aligned: Number.isFinite(Number(value.audioSync.aligned)) ? Number(value.audioSync.aligned) : undefined,
      total: Number.isFinite(Number(value.audioSync.total)) ? Number(value.audioSync.total) : undefined,
      generatedAt: cleanText(value.audioSync.generatedAt) || undefined,
    } : undefined,
    pages,
    vocabulary,
    comprehension: comprehension.length ? comprehension : undefined,
  }
}

export async function loadPictureBook(entry: PictureCatalogEntry): Promise<PictureBook> {
  const manifestUrl = new URL(entry.manifest, location.href)
  const manifest = await fetchWithTimeout(manifestUrl, { cache: 'no-cache' }, async response => {
    if (!response.ok) throw new Error(`绘本清单无法加载（HTTP ${response.status}）。`)
    let data: unknown
    try { data = await response.json() } catch { throw new Error('绘本清单格式无效。') }
    const normalized = normalizePictureManifest(data, manifestUrl)
    if (!normalized) throw new Error('绘本清单缺少页面，无法打开。')
    return normalized
  })
  return { id: entry.id, manifest: { ...manifest, bookId: entry.id, title: manifest.title || entry.title }, manifestUrl: manifestUrl.href }
}

type ProgressStore = Partial<Record<ProfileId, Record<string, PictureProgress>>>
let volatileProgress: ProgressStore = {}

function normalizeProgress(value: unknown): PictureProgress | undefined {
  if (!isObject(value) || !Number.isFinite(value.pageIndex)) return undefined
  return {
    pageIndex: Math.max(0, Math.trunc(value.pageIndex)),
    mode: MODES.includes(value.mode) ? value.mode : 'listen',
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    completedPages: Array.isArray(value.completedPages)
      ? value.completedPages.filter((page): page is number => Number.isInteger(page) && page >= 0)
      : [],
  }
}

function normalizeProgressStore(value: unknown): ProgressStore {
  if (!isObject(value)) return {}
  const store: ProgressStore = {}
  for (const [profile, rows] of Object.entries(value)) {
    if ((profile !== 'a' && profile !== 'b') || !isObject(rows)) continue
    // 书 id 来自存档；普通对象上的 `normalized['__proto__'] = ...` 会改写原型，
    // 让这本绘本的进度消失，并让后续读取拿到伪造的原型属性。
    const normalized: Record<string, PictureProgress> = Object.create(null)
    for (const [bookId, raw] of Object.entries(rows)) {
      const progress = normalizeProgress(raw)
      if (progress) normalized[bookId] = progress
    }
    store[profile] = normalized
  }
  return store
}

function readStore(): ProgressStore {
  let store: ProgressStore = {}
  try {
    store = normalizeProgressStore(JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}'))
  } catch {
    // Indexed progress remains available from the in-memory copy when storage is blocked.
  }
  for (const profile of ['a', 'b'] as const) {
    for (const [bookId, progress] of Object.entries(volatileProgress[profile] ?? {})) {
      const persisted = store[profile]?.[bookId]
      if (!persisted || progress.updatedAt >= persisted.updatedAt) {
        store[profile] = { ...(store[profile] ?? {}), [bookId]: progress }
      }
    }
  }
  return store
}

function writeStore(store: ProgressStore) {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(store))
    volatileProgress = {}
  } catch {
    volatileProgress = normalizeProgressStore(store)
  }
}

export function readPictureProgress(bookId: string, profile: ProfileId): PictureProgress | undefined {
  return normalizeProgress(readStore()[profile]?.[bookId])
}

export function writePictureProgress(bookId: string, profile: ProfileId, patch: Partial<PictureProgress>) {
  const store = readStore()
  const previous = normalizeProgress(store[profile]?.[bookId])
  const requestedPage = Number.isFinite(patch.pageIndex) ? patch.pageIndex! : previous?.pageIndex ?? 0
  const completed = Array.isArray(patch.completedPages) ? patch.completedPages : previous?.completedPages ?? []
  const next: PictureProgress = {
    pageIndex: Math.max(0, Math.trunc(requestedPage)),
    mode: patch.mode && MODES.includes(patch.mode) ? patch.mode : previous?.mode ?? 'listen',
    updatedAt: Date.now(),
    completedPages: completed.filter((page): page is number => Number.isInteger(page) && page >= 0),
  }
  store[profile] = { ...(store[profile] ?? {}), [bookId]: next }
  writeStore(store)
  return next
}

export function markPicturePageComplete(bookId: string, profile: ProfileId, pageIndex: number) {
  const previous = readPictureProgress(bookId, profile)
  const completed = [...new Set([...(previous?.completedPages ?? []), pageIndex])].sort((left, right) => left - right)
  return writePictureProgress(bookId, profile, { pageIndex, completedPages: completed })
}

export function latestPictureProgress(profile: ProfileId): { bookId: string; progress: PictureProgress } | undefined {
  const rows: { bookId: string; progress: PictureProgress }[] = []
  for (const [bookId, value] of Object.entries(readStore()[profile] ?? {})) {
    const progress = normalizeProgress(value)
    if (progress) rows.push({ bookId, progress })
  }
  rows.sort((left, right) => right.progress.updatedAt - left.progress.updatedAt)
  return rows[0]
}

export function pictureProgressPosition(progress: PictureProgress | undefined, pageCount: number) {
  if (!progress || !Number.isFinite(progress.pageIndex) || pageCount <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(((progress.pageIndex + 1) / pageCount) * 100)))
}

function hash(text: string) {
  let value = 2166136261
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 16777619)
  }
  return value >>> 0
}
function shortDefinition(definition: string) {
  const text = definition.replace(/^\d+[.、]\s*/, '').replace(/[（(]\s*\d+[.、]?\s*/g, '').trim()
  return text.length > 34 ? `${text.slice(0, 33)}…` : text
}
function deterministicShuffle<T>(items: T[], seed: string) {
  const rows = [...items]
  let state = hash(seed)
  for (let index = rows.length - 1; index > 0; index--) {
    state = Math.imul(state ^ (state >>> 15), 2246822507) >>> 0
    const target = state % (index + 1)
    ;[rows[index], rows[target]] = [rows[target], rows[index]]
  }
  return rows
}

// 生词表来自随书附带的生词 PDF。题目只考词义，不冒充故事理解题。
export function buildVocabularyQuiz(manifest: PictureBookManifest, count = 5): PictureQuestion[] {
  const vocabulary: PictureWord[] = []
  const seenWords = new Set<string>()
  for (const row of manifest.vocabulary ?? []) {
    const word = row.word.trim()
    const definition = row.definition.trim()
    // “1.” 之类只剩序号的释义清洗后为空，不能拿来当正确选项。
    if (!word || !shortDefinition(definition)) continue
    const key = word.toLowerCase()
    if (seenWords.has(key)) continue
    seenWords.add(key)
    vocabulary.push({ ...row, word, definition })
  }
  if (vocabulary.length < 2) return []
  const picks = deterministicShuffle(vocabulary, `${manifest.bookId}:words`).slice(0, Math.min(count, vocabulary.length))
  return picks.flatMap((word) => {
    const correct = shortDefinition(word.definition)
    const wordKey = word.word.trim().toLowerCase()
    // 同一集里不同单词可能给出相同释义，先按释义去重，避免选项里出现两个一样的答案。
    const candidates = [...new Set(
      vocabulary
        .filter(row => row.word.trim().toLowerCase() !== wordKey)
        .map(row => shortDefinition(row.definition))
        .filter(definition => definition && definition !== correct),
    )]
    const distractors = deterministicShuffle(
      candidates,
      `${manifest.bookId}:${word.word}:options`,
    ).slice(0, 3)
    const options = deterministicShuffle([correct, ...distractors], `${manifest.bookId}:${word.word}:order`)
    // 所有释义都相同时只剩一个选项；这种题没有作答意义，直接不生成。
    if (options.length < 2) return []
    return [{
      id: `vocab-${word.word}`,
      prompt: `“${word.word}” 在本集故事里最接近哪个意思？`,
      options,
      answer: options.indexOf(correct),
      explanation: word.example ? `例句：${word.example}` : undefined,
    }]
  })
}

export function questionsFor(manifest: PictureBookManifest, mode: 'comprehension' | 'vocabulary') {
  if (mode === 'comprehension' && manifest.comprehension?.length) return manifest.comprehension
  return buildVocabularyQuiz(manifest)
}

export function hasComprehension(manifest: PictureBookManifest) {
  return Boolean(manifest.comprehension?.length)
}
