import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPictureOffline, savePictureOffline } from '../src/picture/offlinePicture.ts'

function makeBook(overrides = {}) {
  return {
    id: 'demo',
    manifestUrl: 'https://example.test/picture-data/books/demo/manifest.json',
    manifest: {
      audio: 'https://example.test/picture-data/books/demo/audio.mp3',
      cover: 'https://example.test/picture-data/books/demo/cover.jpg',
      pages: [{ image: 'https://example.test/picture-data/books/demo/page.jpg' }],
      ...overrides,
    },
  }
}

function installEnvironment(fetchImpl = async () => new Response('asset'), { consumeBody = false } = {}) {
  const originalCaches = globalThis.caches
  const originalLocation = globalThis.location
  const originalFetch = globalThis.fetch
  const values = new Map()
  const cache = {
    match: async url => values.get(String(url))?.clone(),
    put: async (url, response) => {
      // 真实 Cache API 提交前会读完整正文；测试可选模拟这一行为。
      if (consumeBody) await response.clone().arrayBuffer()
      values.set(String(url), response.clone())
    },
  }
  globalThis.location = { origin: 'https://example.test', href: 'https://example.test/pep-english-reader/' }
  globalThis.caches = { open: async () => cache }
  globalThis.fetch = fetchImpl
  return {
    values,
    restore() {
      if (originalCaches === undefined) delete globalThis.caches
      else globalThis.caches = originalCaches
      if (originalLocation === undefined) delete globalThis.location
      else globalThis.location = originalLocation
      globalThis.fetch = originalFetch
    },
  }
}

test('same-origin picture files are saved and verified from the shared cache', async () => {
  const env = installEnvironment()
  try {
    const states = []
    const saved = await savePictureOffline(makeBook(), state => states.push(state))
    assert.equal(saved.complete, true)
    assert.equal(saved.saved, saved.total)
    assert.equal(states.at(-1).complete, true)
    assert.equal((await checkPictureOffline(makeBook())).complete, true)
  } finally {
    env.restore()
  }
})

test('cross-origin files are not advertised or marked as offline complete', async () => {
  let fetches = 0
  const env = installEnvironment(async () => { fetches++; return new Response('asset') })
  try {
    const book = makeBook({ pages: [{ image: 'https://cdn.example.net/page.jpg' }] })
    const state = await checkPictureOffline(book)
    assert.deepEqual(state, { supported: false, total: 4, saved: 0, complete: false, reason: 'cross-origin' })
    const saved = await savePictureOffline(book, () => {})
    assert.equal(saved.complete, false)
    assert.equal(saved.reason, 'cross-origin')
    assert.equal(fetches, 0)
    assert.equal(env.values.size, 0)
  } finally {
    env.restore()
  }
})

test('cancelling a pending picture request aborts it and stops the queue', async () => {
  const env = installEnvironment((_url, init) => new Promise((_, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (init.signal.aborted) abort()
    else init.signal.addEventListener('abort', abort, { once: true })
  }))
  try {
    const controller = new AbortController()
    const pending = savePictureOffline(makeBook(), () => {}, controller.signal, 500)
    const settled = pending.then(value => ({ value }), error => ({ error }))
    await new Promise(resolve => setImmediate(resolve))
    controller.abort()
    const result = await Promise.race([
      settled,
      new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 200)),
    ])
    assert.equal(result.timedOut, undefined)
    assert.equal(result.error?.name, 'AbortError')
    assert.equal(env.values.size, 0)
  } finally {
    env.restore()
  }
})

test('a stalled picture file times out and the rest of the queue completes as partial', async () => {
  const env = installEnvironment((_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
  }))
  try {
    const started = Date.now()
    const state = await savePictureOffline(makeBook(), () => {}, undefined, 20)
    assert.equal(state.supported, true)
    assert.equal(state.complete, false)
    assert.equal(state.saved, 0)
    assert(Date.now() - started < 500)
  } finally {
    env.restore()
  }
})

test('a picture response body that never finishes is bounded by the request timeout', async () => {
  const env = installEnvironment((_url, init) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial'))
        init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-length': '999999' } }))
  }, { consumeBody: true })
  try {
    const started = Date.now()
    const state = await Promise.race([
      savePictureOffline(makeBook(), () => {}, undefined, 20),
      new Promise((_, reject) => setTimeout(() => reject(new Error('savePictureOffline hung on a stalled response body')), 1500)),
    ])
    assert.equal(state.complete, false)
    assert.equal(state.saved, 0)
    assert(Date.now() - started < 500)
  } finally {
    env.restore()
  }
})

test('already-cached picture files still count when refreshing them fails', async () => {
  const env = installEnvironment(async () => { throw new TypeError('network down') })
  try {
    const book = makeBook()
    // 上次保存过一个文件后服务器掉线：它仍在缓存里，重试失败不能让进度退回 0。
    env.values.set(book.manifestUrl, new Response('cached'))
    const states = []
    const state = await savePictureOffline(book, next => states.push(next))
    assert.equal(state.saved, 1)
    assert.equal(state.total, 4)
    assert.equal(state.complete, false)
    assert.equal(states.at(-1).saved, 1)
    assert.equal((await checkPictureOffline(book)).saved, 1)
  } finally {
    env.restore()
  }
})

test('a failed refresh does not report an already complete cache as partial', async () => {
  const env = installEnvironment(async () => { throw new TypeError('network down') })
  try {
    const book = makeBook()
    for (const url of [book.manifestUrl, book.manifest.audio, book.manifest.cover, book.manifest.pages[0].image]) {
      env.values.set(url, new Response('cached'))
    }
    const state = await savePictureOffline(book, () => {})
    assert.equal(state.saved, state.total)
    assert.equal(state.complete, true)
  } finally {
    env.restore()
  }
})
