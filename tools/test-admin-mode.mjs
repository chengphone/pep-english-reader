import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, test } from 'node:test'
import { stripTypeScriptTypes } from 'node:module'

const originalWindow = globalThis.window
const originalLocalStorage = globalThis.localStorage
const values = new Map()
const listeners = []
const MODE_KEY = 'pep:teacher-mode'

globalThis.window = {
  addEventListener: (name, listener) => { if (name === 'storage') listeners.push(listener) },
}
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => { values.set(key, String(value)) },
  removeItem: key => { values.delete(key) },
}

const source = stripTypeScriptTypes(
  (await readFile(new URL('../src/reader/adminMode.ts', import.meta.url), 'utf8'))
    .replace("import { useSyncExternalStore } from 'react'", 'const useSyncExternalStore = () => undefined'),
  { mode: 'strip' },
)
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const firstTab = await import(`${moduleUrl}#first`)
const secondTab = await import(`${moduleUrl}#second`)

function deliverStorageEvent(key, newValue = null) {
  for (const listener of listeners) listener({ key, newValue })
}

after(() => {
  if (originalWindow === undefined) delete globalThis.window
  else globalThis.window = originalWindow
  if (originalLocalStorage === undefined) delete globalThis.localStorage
  else globalThis.localStorage = originalLocalStorage
})

test('another tab switching teacher mode updates the cached state in this tab', () => {
  assert.equal(firstTab.readTeacherMode(), false)
  assert.equal(secondTab.readTeacherMode(), false)
  firstTab.setTeacherMode(true)
  // 本页写入不会触发 storage 事件；另一个标签页此时仍持有旧缓存。
  assert.equal(secondTab.readTeacherMode(), false)
  deliverStorageEvent(MODE_KEY, '1')
  assert.equal(secondTab.readTeacherMode(), true, 'storage 事件后解除锁定')
  firstTab.setTeacherMode(false)
  deliverStorageEvent(MODE_KEY, null)
  assert.equal(secondTab.readTeacherMode(), false, '另一个标签页关闭教师模式后同步锁定')
  // 其他 key 的 storage 事件不能影响教师模式缓存。
  firstTab.setTeacherMode(true)
  deliverStorageEvent('pep:learning:v1', '{}')
  assert.equal(secondTab.readTeacherMode(), false, '无关 key 不刷新教师模式')
})

test('clearing site data from another tab locks every tab again', () => {
  firstTab.setTeacherMode(true)
  deliverStorageEvent(MODE_KEY, '1')
  assert.equal(secondTab.readTeacherMode(), true)
  values.clear()
  deliverStorageEvent(null)
  assert.equal(firstTab.readTeacherMode(), false)
  assert.equal(secondTab.readTeacherMode(), false)
})

test('teacher pins are stored as a hash and verified per tab', () => {
  firstTab.setTeacherPin('2468')
  assert.notEqual(values.get('pep:teacher-pin'), '2468', '不能保存明文密码')
  assert.match(values.get('pep:teacher-pin'), /^fnv1a:[0-9a-f]{8}$/)
  assert.equal(firstTab.hasTeacherPin(), true)
  assert.equal(firstTab.verifyTeacherPin('2468'), true)
  assert.equal(secondTab.verifyTeacherPin('2468'), true)
  assert.equal(secondTab.verifyTeacherPin('1357'), false)
})
