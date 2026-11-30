import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { stripTypeScriptTypes } from 'node:module'

let stateCells = []
let stateIndex = 0
let players = []
let deferredResume
let effectSlots = []
let pendingEffects = []
let callbackCells = []
let callbackIndex = 0
let refCells = []
let refIndex = 0
function sameDeps(left, right) {
  if (!left || !right || left.length !== right.length) return false
  return left.every((value, index) => Object.is(value, right[index]))
}
const hooks = {
  useCallback(fn, deps = []) {
    const index = callbackIndex++
    const previous = callbackCells[index]
    if (previous && sameDeps(previous.deps, deps)) return previous.fn
    callbackCells[index] = { fn, deps }
    return fn
  },
  useEffect(effect, deps) {
    pendingEffects.push({ effect, deps })
  },
  useMemo: fn => fn(),
  useRef(initial) {
    const index = refIndex++
    refCells[index] ??= { current: initial }
    return refCells[index]
  },
  useState(initial) {
    const index = stateIndex++
    stateCells[index] ??= { value: initial }
    return [stateCells[index].value, value => {
      stateCells[index].value = typeof value === 'function' ? value(stateCells[index].value) : value
    }]
  },
}
globalThis.__pageAudioHooks = hooks

const source = stripTypeScriptTypes(
  (await readFile(new URL('../src/reader/usePageAudio.ts', import.meta.url), 'utf8'))
    .replace("import { useCallback, useEffect, useMemo, useRef, useState } from 'react'", 'const { useCallback, useEffect, useMemo, useRef, useState } = globalThis.__pageAudioHooks'),
  { mode: 'strip' },
)
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const audioModule = await import(moduleUrl)

class FakeAudio {
  constructor(src) {
    this.src = src
    this.paused = true
    this.ended = false
    this.currentTime = 0
    this.duration = 10
    this.playCalls = 0
    players.push(this)
  }
  play() {
    this.playCalls++
    this.paused = false
    if (this.src === 'a.mp3' && this.playCalls === 2 && deferredResume) return deferredResume.promise
    return Promise.resolve()
  }
  pause() { this.paused = true }
  removeAttribute(name) { if (name === 'src') this.src = '' }
  load() {}
}
globalThis.Audio = FakeAudio

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function resetHarness() {
  stateCells = []
  stateIndex = 0
  players = []
  effectSlots = []
  callbackCells = []
  callbackIndex = 0
  refCells = []
  refIndex = 0
}
function render(page) {
  stateIndex = 0
  callbackIndex = 0
  refIndex = 0
  pendingEffects = []
  const controller = audioModule.usePageAudio(page)
  const previous = effectSlots
  effectSlots = pendingEffects
  // 模拟 React 提交阶段：依赖数组变化的 effect 才重新执行。
  pendingEffects.forEach((slot, index) => {
    const before = previous[index]
    if (!before || !sameDeps(before.deps, slot.deps)) slot.effect()
  })
  return controller
}
function createController(makePage = resources => ({ resources })) {
  resetHarness()
  const audioA = { id: 'a', kind: 'audio', title: 'A', src: 'a.mp3' }
  const audioB = { id: 'b', kind: 'audio', title: 'B', src: 'b.mp3' }
  const resources = [audioA, audioB]
  return {
    controller: render(makePage(resources)),
    rerender: page => render(page),
    audioA,
    audioB,
  }
}
const flush = () => new Promise(resolve => setImmediate(resolve))

test('a stale rejected play promise cannot set an error on the newer audio', async () => {
  deferredResume = deferred()
  const { controller, audioA, audioB } = createController()
  controller.toggle(audioA)
  await flush()
  controller.toggle(audioA) // pause
  controller.toggle(audioA) // resume; this play promise stays pending
  controller.toggle(audioB)
  await flush()
  deferredResume.reject(new DOMException('play interrupted', 'AbortError'))
  await flush()
  assert.equal(stateCells[1].value, true, 'the current track should stay playing')
  assert.equal(stateCells[4].value, '', 'the old track must not report an error')
  deferredResume = undefined
})

test('a rejected play promise after stop cannot change the stopped state', async () => {
  deferredResume = deferred()
  const { controller, audioA } = createController()
  controller.toggle(audioA)
  await flush()
  controller.toggle(audioA) // pause
  controller.toggle(audioA) // pending resume
  controller.stop()
  deferredResume.reject(new DOMException('play interrupted', 'AbortError'))
  await flush()
  assert.equal(stateCells[1].value, false)
  assert.equal(stateCells[4].value, '')
  deferredResume = undefined
})

test('a non-finite duration in the manifest never reaches the player state', () => {
  resetHarness()
  const resource = { id: 'bad-duration', kind: 'audio', title: 'Bad', src: 'bad.mp3', duration: Number.NaN }
  const controller = render({ resources: [resource] })
  controller.toggle(resource)
  // useState 顺序：activeResource, playing, current, duration, error...
  assert.equal(stateCells[3].value, 0)
})

test('rebuilding the same page does not stop its playing audio', async () => {
  const { controller, audioA, rerender } = createController(resources => ({ page: 1, resources: [resources[0]] }))
  controller.toggle(audioA)
  await flush()
  const player = players.at(-1)
  assert.equal(player.paused, false)

  // 保存翻译或热区会重建 page 对象，但页码和音频资源没有变。
  rerender({ page: 1, resources: [{ ...audioA }] })
  assert.equal(player.paused, false, '同一页的数据更新不应停止正在播放的音频')
  assert.equal(stateCells[1].value, true)

  // 真正离开这一页时，普通音频仍然要停止，不能跟到下一页。
  rerender({ page: 2, resources: [] })
  assert.equal(player.paused, true, '翻页后普通音频必须停止')
  assert.equal(stateCells[1].value, false)
})

test('a continuous audio keeps playing when the page changes', async () => {
  const { controller, audioA, rerender } = createController(resources => {
    resources[0].continuous = true
    return { page: 1, resources: [resources[0]] }
  })
  controller.toggle(audioA)
  await flush()
  const player = players.at(-1)
  assert.equal(player.paused, false)

  rerender({ page: 2, resources: [{ ...audioA }] })
  assert.equal(player.paused, false, '相邻页共享的连续音频应继续播放')
  assert.equal(stateCells[1].value, true)
})

test('dragging the volume slider while muted unmutes the audio', async () => {
  const { controller, audioA } = createController()
  controller.toggle(audioA)
  await flush()
  const player = players.at(-1)

  controller.toggleMute()
  assert.equal(stateCells[8].value, true)
  assert.equal(player.muted, true)

  // 播放条在静音时把滑杆显示为 0；用户拖到非零音量必须立刻恢复声音。
  controller.setVolume(0.4)
  assert.equal(stateCells[7].value, 0.4)
  assert.equal(stateCells[8].value, false, '调高音量应立即取消静音')
  assert.equal(player.muted, false)
  assert.equal(player.volume, 0.4)
})

test('dragging the volume slider to zero keeps the audio muted', () => {
  const { controller, audioA } = createController()
  controller.toggle(audioA)
  controller.toggleMute()
  controller.setVolume(0)
  assert.equal(stateCells[7].value, 0)
  assert.equal(stateCells[8].value, true, '拖到 0 不应解除静音')
})
