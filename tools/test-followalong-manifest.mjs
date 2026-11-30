import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeFollowAlongManifest } from '../src/followAlongManifest.ts'

test('valid follow-along manifests keep their sections, units and illustration', () => {
  const normalized = normalizeFollowAlongManifest({
    schemaVersion: 3,
    bookId: 'book-1',
    bookTitle: 'Book',
    phoneticSource: 'manual',
    sections: [
      {
        id: 'words',
        title: '单词',
        units: [{
          unitId: 'u1',
          title: 'Unit 1',
          words: [{
            id: 'w1',
            phonetic: '/wʌn/',
            illustration: { path: 'assets/a.webp', alt: 'A', provenance: 'original', license: 'original' },
          }],
        }],
      },
    ],
  })
  assert.equal(normalized.bookId, 'book-1')
  assert.equal(normalized.bookTitle, 'Book')
  assert.equal(normalized.sections[0].units[0].words[0].phonetic, '/wʌn/')
  assert.deepEqual(normalized.sections[0].units[0].words[0].illustration, {
    path: 'assets/a.webp',
    alt: 'A',
    provenance: 'original',
    license: 'original',
  })
})

test('bad sections, units and render fields are dropped or converted to safe text', () => {
  const normalized = normalizeFollowAlongManifest({
    schemaVersion: 3,
    bookId: 'book-1',
    bookTitle: { not: 'text' },
    phoneticSource: 42,
    sections: [
      null,
      'bad',
      {
        id: 'words',
        title: { not: 'text' },
        units: [
          null,
          { unitId: '', title: 'No id' },
          {
            unitId: 'u1',
            title: 7,
            words: [
              null,
              { id: 'w1', phonetic: { not: 'text' }, illustration: { path: 3, alt: 'x' } },
              { id: 'w2', phonetic: '/tuː/', illustration: 'bad' },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(normalized.bookTitle, '')
  assert.equal(normalized.phoneticSource, '')
  assert.deepEqual(normalized.sections.map(section => section.id), ['words'])
  assert.equal(normalized.sections[0].title, '')
  assert.deepEqual(normalized.sections[0].units.map(unit => unit.unitId), ['u1'])
  assert.equal(normalized.sections[0].units[0].title, '')
  assert.deepEqual(normalized.sections[0].units[0].words.map(word => word.id), ['w1', 'w2'])
  assert.equal(normalized.sections[0].units[0].words[0].phonetic, '')
  assert.equal(normalized.sections[0].units[0].words[0].illustration, undefined)
  assert.equal(normalized.sections[0].units[0].words[1].phonetic, '/tuː/')
  assert.equal(normalized.sections[0].units[0].words[1].illustration, undefined)
})

test('an incompatible manifest throws the readable format error', () => {
  for (const value of [null, {}, { schemaVersion: 2, bookId: 'b', sections: [] }, { schemaVersion: 3, bookId: '', sections: [] }, { schemaVersion: 3, bookId: 'b', sections: [null] }]) {
    assert.throws(() => normalizeFollowAlongManifest(value), /跟读资料格式无效/)
  }
})
