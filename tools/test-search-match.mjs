import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesAllTerms, searchTerms } from '../src/site/searchMatch.ts'

// 搜索面板的条目文本：标题、副标题、关键词拼在一起匹配。
const textbook = ['三年级英语上册', '人教 PEP · 上册', '三年级 上册 人教 PEP 在线']

test('a single term matches exactly as before', () => {
  assert.equal(matchesAllTerms('三年级', textbook), true)
  assert.equal(matchesAllTerms('oxford', textbook), false)
})

test('every term of a multi-word query must match', () => {
  assert.equal(matchesAllTerms('三年级 人教', textbook), true)
  assert.equal(matchesAllTerms('三年级 冒险', textbook), false)
})

test('term order does not matter', () => {
  assert.equal(matchesAllTerms('pep 三年级', textbook), true)
  assert.equal(matchesAllTerms('三年级 pep', textbook), true)
})

test('hitting only one of two terms is not a match', () => {
  assert.equal(matchesAllTerms('三年级 Oxford', textbook), false)
  assert.equal(matchesAllTerms('Oxford 上册', textbook), false)
})

test('matching is case-insensitive', () => {
  assert.equal(matchesAllTerms('OXFORD 牛津', ['Oxford 牛津']), true)
  assert.equal(matchesAllTerms('三年级 PEP', textbook), true)
})

test('empty and whitespace-only input never matches everything', () => {
  assert.equal(matchesAllTerms('', textbook), false)
  assert.equal(matchesAllTerms('   ', textbook), false)
  assert.equal(matchesAllTerms('\t\n', textbook), false)
  assert.deepEqual(searchTerms('   '), [])
})

test('leading, trailing and repeated inner spaces do not create empty terms', () => {
  assert.deepEqual(searchTerms('  三年级 \t 人教  '), ['三年级', '人教'])
  assert.equal(matchesAllTerms('  三年级   人教  ', textbook), true)
  assert.equal(matchesAllTerms('  三年级   冒险  ', textbook), false)
})

test('undefined values are skipped instead of matching an empty term', () => {
  assert.equal(matchesAllTerms('pep', [undefined, 'PEP 在线']), true)
  assert.equal(matchesAllTerms('pep', [undefined, undefined]), false)
  assert.equal(matchesAllTerms('三年级', []), false)
})
