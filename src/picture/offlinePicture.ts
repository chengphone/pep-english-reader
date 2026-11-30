import { fetchWithTimeout } from '../fetchTimeout.ts'
import type { PictureBook } from '../pictureBooks'

// 与 Service Worker 共用同一个教材/绘本缓存。这里只有同源 URL 能由本站的
// Service Worker 在断网时重放；跨域文件不能仅凭 Cache Storage 条目承诺离线可读。
const CACHE = 'pep-reader-books-v1'
const REQUEST_TIMEOUT_MS = 15_000

export type PictureOfflineState = {
  supported: boolean
  total: number
  saved: number
  complete: boolean
  reason?: 'unavailable' | 'cross-origin'
}

function assetUrls(book: PictureBook) {
  const urls = new Set<string>([book.manifestUrl, book.manifest.audio, book.manifest.cover])
  if (book.manifest.art) urls.add(book.manifest.art)
  for (const page of book.manifest.pages) urls.add(page.image)
  return [...urls]
}

function hasCrossOriginResource(urls: string[]) {
  if (typeof location === 'undefined' || !location.origin) return false
  return urls.some(url => {
    try { return new URL(url, location.href).origin !== location.origin }
    catch { return true }
  })
}

function unsupported(urls: string[], reason: PictureOfflineState['reason']): PictureOfflineState {
  return { supported: false, total: urls.length, saved: 0, complete: false, reason }
}

function assertSupported(urls: string[]) {
  if (typeof caches === 'undefined') return 'unavailable' as const
  if (hasCrossOriginResource(urls)) return 'cross-origin' as const
  return undefined
}

export async function checkPictureOffline(book: PictureBook): Promise<PictureOfflineState> {
  const urls = assetUrls(book)
  const reason = assertSupported(urls)
  if (reason) return unsupported(urls, reason)
  try {
    const cache = await caches.open(CACHE)
    let saved = 0
    for (const url of urls) {
      if (await cache.match(url, { ignoreVary: true })) saved += 1
    }
    return { supported: true, total: urls.length, saved, complete: saved === urls.length }
  } catch {
    return unsupported(urls, 'unavailable')
  }
}

export async function savePictureOffline(
  book: PictureBook,
  onProgress: (state: PictureOfflineState) => void,
  signal?: AbortSignal,
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
): Promise<PictureOfflineState> {
  const urls = assetUrls(book)
  const reason = assertSupported(urls)
  if (reason) return unsupported(urls, reason)
  const cache = await caches.open(CACHE)
  let saved = 0
  for (const url of urls) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError')
    let stored = false
    try {
      // A bounded request keeps one unavailable resource from pinning the whole queue.
      // 正文也要在超时内写完缓存：只等响应头就返回时，服务器中断正文会让 cache.put 一直挂起。
      stored = await fetchWithTimeout(url, { cache: 'reload', signal }, async incoming => {
        if (!incoming.ok || incoming.type === 'opaque') return false
        await cache.put(url, incoming.clone())
        return true
      }, requestTimeoutMs)
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error
      // Single-resource network/timeout failure is reported through saved / total.
    }
    if (!stored) {
      try {
        // 上次已经保存过、这次只是刷新失败的文件仍然可以离线打开；
        // 进度按缓存里实际有的文件计数，不能因为服务器暂时不可用就退回 0。
        stored = Boolean(await cache.match(url, { ignoreVary: true }))
      } catch {
        stored = false
      }
    }
    if (stored) saved += 1
    onProgress({ supported: true, total: urls.length, saved, complete: saved === urls.length })
  }
  return { supported: true, total: urls.length, saved, complete: saved === urls.length }
}
