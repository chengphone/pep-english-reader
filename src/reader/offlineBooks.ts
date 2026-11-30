import { fetchWithTimeout } from '../fetchTimeout.ts'
import type { LocalBook } from './types'

// 在线教材的离线缓存。SW 会优先从 pep-reader-books-v1 返回 /book-data/ 下的
// 清单、页面、音频和视频；这里只负责把 URL 抓下来并记录状态。
export const BOOK_CACHE = 'pep-reader-books-v1'
const META_KEY = 'pep:offline-books:v1'

export type OfflineMeta = {
  bookId: string
  title: string
  cachedAt: number
  bytes: number
  urls: string[]
}

export type OfflineProgress = {
  done: number
  total: number
  bytes: number
  current: string
}

// localStorage 里的离线记录来自旧版本或被手工改动时可能是任意 JSON。
// 逐条校验，坏记录直接忽略，不能让 OfflineDialog 读 .urls.length 时崩溃。
function normalizeMeta(bookId: string, value: unknown): OfflineMeta | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Partial<OfflineMeta>
  if (!Array.isArray(row.urls)) return undefined
  const urls = [...new Set(row.urls.filter((url): url is string => typeof url === 'string' && url.length > 0))]
  return {
    bookId,
    title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : bookId,
    cachedAt: Number.isFinite(Number(row.cachedAt)) ? Number(row.cachedAt) : 0,
    bytes: Number.isFinite(Number(row.bytes)) ? Math.max(0, Number(row.bytes)) : 0,
    urls,
  }
}

function readAll(): Record<string, OfflineMeta> {
  try {
    const value = JSON.parse(localStorage.getItem(META_KEY) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, OfflineMeta> = Object.create(null)
    for (const [bookId, row] of Object.entries(value)) {
      const meta = normalizeMeta(bookId, row)
      if (meta) out[bookId] = meta
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(value: Record<string, OfflineMeta>) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function offlineStatus(bookId: string): OfflineMeta | undefined {
  return readAll()[bookId]
}

export function listOfflineBooks() {
  return Object.values(readAll()).sort((left, right) => right.cachedAt - left.cachedAt)
}

export function collectBookUrls(book: LocalBook) {
  const urls = new Set<string>()
  if (book.manifestUrl) urls.add(book.manifestUrl)
  for (const page of book.manifest.pages) {
    if (page.image) urls.add(page.image)
    for (const item of page.items) if (item.audio) urls.add(item.audio)
    for (const resource of page.resources ?? []) {
      urls.add(resource.src)
      if (resource.poster) urls.add(resource.poster)
    }
  }
  return [...urls].filter(url => /^https?:\/\//i.test(url))
}

const CACHE_REQUEST_TIMEOUT_MS = 20_000

async function fetchForCache(cache: Cache, url: string, signal?: AbortSignal) {
  // 正文在超时仍生效时写入缓存。如果只等响应头就返回，服务器发完响应头后
  // 中断正文时 cache.put 会一直挂起，20 秒超时形同虚设。
  let storeError: unknown
  const store = async (response: Response) => {
    if (!response.ok && response.type !== 'opaque') return response
    try {
      await cache.put(url, response.clone())
    } catch (error) {
      storeError = error
      throw error
    }
    return response
  }
  try {
    return await fetchWithTimeout(url, { mode: 'cors', cache: 'reload', signal }, store, CACHE_REQUEST_TIMEOUT_MS)
  } catch (error) {
    const aborted = signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')
    const timedOut = error instanceof Error && error.message.includes('网络请求超时')
    // 响应已经拿到了，只是写缓存失败（例如配额不足）；换成 no-cors 重下
    // 同一个文件没有意义，只会浪费一次完整请求。
    if (aborted || timedOut || storeError) throw error
    // 跨域媒体如果没有 CORS 头，仍然可以用 no-cors 存成 opaque 响应，
    // <img>/<audio> 读取时不需要应用层访问响应正文。
    return fetchWithTimeout(url, { mode: 'no-cors', cache: 'reload', signal }, store, CACHE_REQUEST_TIMEOUT_MS)
  }
}

export async function cacheBook(
  book: LocalBook,
  onProgress: (progress: OfflineProgress) => void,
  signal?: AbortSignal,
  options: { refreshExisting?: boolean } = {},
): Promise<{ meta: OfflineMeta; failures: string[] }> {
  if (!book.remote) throw new Error('本机教材已经保存在浏览器中，不需要重复下载。')
  if (!('caches' in window)) throw new Error('当前浏览器不支持离线缓存，请使用 HTTPS 或 localhost 打开。')
  const urls = collectBookUrls(book)
  if (!urls.length) throw new Error('这本教材没有可缓存的资源。')
  // Service Worker 只接管同源请求，跨域目录的媒体缓存无法在断网时回放。
  const crossOrigin = urls.find(url => new URL(url).origin !== location.origin)
  if (crossOrigin) throw new Error('跨域教材暂不支持离线保存；请把教材和页面放在同一域名下再重试。')
  const cache = await caches.open(BOOK_CACHE)
  let done = 0
  let bytes = 0
  const failures: string[] = []
  const cachedUrls: string[] = []
  const total = urls.length
  const worker = async () => {
    while (true) {
      if (signal?.aborted) throw new DOMException('已取消下载', 'AbortError')
      const url = urls.shift()
      if (!url) return
      let cached: Response | undefined
      try {
        cached = await cache.match(url, { ignoreVary: true })
      } catch {
        cached = undefined
      }
      const refresh = Boolean(cached && options.refreshExisting)
      if (cached && !refresh) {
        cachedUrls.push(url)
        bytes += Number(cached.headers.get('content-length')) || 0
      } else {
        try {
          // 缓存写入在 fetchForCache 内完成，正文读取同样受请求超时约束。
          const response = await fetchForCache(cache, url, signal)
          if (!response.ok && response.type !== 'opaque') throw new Error(String(response.status))
          bytes += Number(response.headers.get('content-length')) || 0
          cachedUrls.push(url)
        } catch (error) {
          if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error
          failures.push(url)
          // 刷新失败时保留已缓存副本，并仍然将该资源计为可离线使用。
          if (cached) {
            cachedUrls.push(url)
            bytes += Number(cached.headers.get('content-length')) || 0
          }
        }
      }
      done++
      onProgress({ done, total, bytes, current: url })
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  if (!cachedUrls.length) throw new Error('资源下载失败，请检查网络或跨域设置后重试。')
  const previous = readAll()
  const meta: OfflineMeta = {
    bookId: book.id,
    title: book.manifest.title,
    cachedAt: Date.now(),
    bytes,
    urls: [...new Set([...(previous[book.id]?.urls ?? []), ...cachedUrls])],
  }
  if (!writeAll({ ...previous, [book.id]: meta })) throw new Error('离线记录无法保存，请检查浏览器存储权限后重试。')
  return { meta, failures }
}

export async function removeBookCache(bookId: string) {
  if (!('caches' in window)) return
  const all = readAll()
  const meta = all[bookId]
  if (!meta) return
  const cache = await caches.open(BOOK_CACHE)
  const referencedByOtherBooks = new Set(Object.entries(all)
    .filter(([id]) => id !== bookId)
    .flatMap(([, other]) => other.urls))
  // 删除失败时保留元数据，用户可以重试；部分 URL 已删也没关系，重试删除不存在的项是安全的。
  await Promise.all(meta.urls
    .filter(url => !referencedByOtherBooks.has(url))
    .map(url => cache.delete(url)))
  delete all[bookId]
  if (!writeAll(all)) throw new Error('离线记录无法更新，请稍后重试。')
}

export async function estimateStorage() {
  if (!navigator.storage?.estimate) return { usage: 0, quota: 0 }
  try {
    const estimate = await navigator.storage.estimate()
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 }
  } catch {
    // 估算失败不影响已经完成的下载/删除操作。
    return { usage: 0, quota: 0 }
  }
}
