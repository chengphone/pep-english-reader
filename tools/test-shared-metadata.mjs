import assert from 'node:assert/strict'
import { after, test } from 'node:test'

const originalIndexedDB = globalThis.indexedDB

function installDb(metadata) {
  const state = { metadata, puts: [] }
  globalThis.indexedDB = {
    open() {
      const request = {}
      queueMicrotask(() => {
        request.result = {
          close() {},
          transaction() {
            const tx = {}
            tx.objectStore = () => ({
              get(key) {
                const getRequest = {}
                queueMicrotask(() => {
                  getRequest.result = state.metadata
                  getRequest.onsuccess?.()
                })
                return getRequest
              },
              put(value, key) {
                state.puts.push({ key, value })
                state.metadata = value
                queueMicrotask(() => tx.oncomplete?.())
              },
            })
            return tx
          },
        }
        request.onsuccess?.()
      })
      return request
    },
  }
  return state
}

const { readSharedMetadata, updateSharedMetadata } = await import('../src/sharedMetadata.ts')

test('audio receipt keys named __proto__ stay data instead of replacing the record prototype', async () => {
  const digest = 'a'.repeat(64)
  const receipt = { digest, updatedAt: 12, file: `audio/library/${digest}.mp3` }
  // JSON.parse 会创建真正的自有 "__proto__" 键；用普通对象赋值构造不出来。
  const raw = JSON.parse(`{"baseline":[],"pendingRevision":3,"audioReceipts":{"ok":${JSON.stringify(receipt)},"__proto__":${JSON.stringify(receipt)},"bad":{"digest":"x"}}}`)
  assert.equal(Object.prototype.hasOwnProperty.call(raw.audioReceipts, '__proto__'), true)
  installDb(raw)

  const result = await readSharedMetadata()
  assert.equal(result.pendingRevision, 3)
  // 收据只能作为普通键保留，不能改写 audioReceipts 的原型。
  assert.equal(Object.getPrototypeOf(result.audioReceipts), Object.prototype)
  assert.equal(Object.prototype.hasOwnProperty.call(result.audioReceipts, '__proto__'), true)
  assert.equal(result.audioReceipts.ok.digest, digest)
  assert.equal(result.audioReceipts['__proto__'].digest, digest)
  assert.deepEqual(Object.keys(result.audioReceipts).sort(), ['__proto__', 'ok'])
})

test('updating shared metadata normalizes receipt keys through a safe record', async () => {
  const digest = 'b'.repeat(64)
  const receipt = { digest, updatedAt: 8, file: `audio/library/${digest}.mp3` }
  const raw = JSON.parse(`{"baseline":[],"pendingRevision":1,"audioReceipts":{"__proto__":${JSON.stringify(receipt)}}}`)
  const state = installDb(raw)

  let seen
  const updated = await updateSharedMetadata(value => {
    seen = value
    return { ...value, pendingRevision: 2 }
  })
  assert.equal(Object.getPrototypeOf(seen.audioReceipts), Object.prototype)
  assert.equal(seen.audioReceipts['__proto__'].digest, digest)
  assert.equal(updated.pendingRevision, 2)
  assert.equal(state.metadata.pendingRevision, 2)
  assert.equal(Object.prototype.hasOwnProperty.call(state.metadata.audioReceipts, '__proto__'), true)
})

after(() => {
  if (originalIndexedDB === undefined) delete globalThis.indexedDB
  else globalThis.indexedDB = originalIndexedDB
})
