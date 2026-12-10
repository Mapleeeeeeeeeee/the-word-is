import { expect, test } from 'claude-code/testing'

import { glossaryEntry, parseVerdict, rejectionOf, splitByTerms, withoutGlossaryTerm } from '../hooks/judge'
import type { Rejection } from '../hooks/judge'
import type { Offer } from '../types'

const CAS_OFFER = {
  sentence: '我想在 ORM 直接帶 where 去更新庫存，避免超賣',
  rewrite: '我想用 conditional update 更新庫存，避免超賣',
  terms: [
    { term: 'conditional update', meaning: '更新時帶條件，條件不成立就不寫入。' },
    { term: 'compare-and-swap', meaning: '值等於預期才換成新值。' },
  ],
  difference: 'CAS 比對的是值本身，conditional update 可以帶任何條件。',
}
const MESSAGE = '我想在 ORM 直接帶 where 去更新庫存，避免超賣'

const PARSE_CASES = [
  { name: 'an explicit no offer', reply: '{"offer": false}', expected: 'none' },
  { name: 'text around the JSON object', reply: `Sure:\n${JSON.stringify({ offer: true, ...CAS_OFFER })}\nDone.`, expected: 'offer' },
  { name: 'no JSON at all', reply: 'conditional update', expected: 'unparsable' },
  { name: 'broken JSON', reply: '{"offer": true, "sentence": ', expected: 'unparsable' },
  { name: 'three terms', reply: JSON.stringify({ ...CAS_OFFER, offer: true, terms: [...CAS_OFFER.terms, CAS_OFFER.terms[0]] }), expected: 'unparsable' },
  { name: 'no rewrite', reply: JSON.stringify({ ...CAS_OFFER, offer: true, rewrite: '' }), expected: 'unparsable' },
  { name: 'a term without a meaning', reply: JSON.stringify({ ...CAS_OFFER, offer: true, terms: [{ term: 'CAS' }] }), expected: 'unparsable' },
] as const

for (const c of PARSE_CASES) {
  test(`given ${c.name}, when the reply is parsed, then the verdict is ${c.expected}`, () => {
    expect(parseVerdict(c.reply).kind).toBe(c.expected)
  })
}

const REJECTION_CASES = [
  { name: 'the sentence copied from the message', offer: CAS_OFFER, known: [], offered: [], expected: null },
  { name: 'a sentence the model reworded', offer: { ...CAS_OFFER, sentence: '我想用 ORM 帶 where 條件更新' }, known: [], offered: [], expected: 'sentence-not-in-message' },
  { name: 'a rewrite that leaves the term out', offer: { ...CAS_OFFER, rewrite: '我想更新庫存，避免超賣' }, known: [], offered: [], expected: 'rewrite-without-term' },
  {
    name: 'a term the message already uses',
    offer: { ...CAS_OFFER, rewrite: '用 ORM 更新庫存', terms: [{ term: 'ORM', meaning: '物件關聯對映' }] },
    known: [],
    offered: [],
    expected: 'term-already-used',
  },
  // Regression: the term was matched as a substring, so "platform" counted as already using "ORM" (found 2026-11-27).
  {
    name: 'a term that only appears inside a longer word of the message',
    offer: { ...CAS_OFFER, sentence: '我想在 platform 直接更新庫存', rewrite: '我想用 ORM 更新庫存', terms: [{ term: 'ORM', meaning: '物件關聯對映' }] },
    message: '我想在 platform 直接更新庫存',
    known: [],
    offered: [],
    expected: null,
  },
  { name: 'a term marked as known, in another case', offer: CAS_OFFER, known: ['Compare-And-Swap'], offered: [], expected: 'term-already-known' },
  { name: 'both terms offered before', offer: CAS_OFFER, known: [], offered: ['conditional update', 'compare-and-swap'], expected: 'term-already-offered' },
  { name: 'only one of the terms offered before', offer: CAS_OFFER, known: [], offered: ['conditional update'], expected: null },
] satisfies { name: string; offer: Offer; message?: string; known: string[]; offered: string[]; expected: Rejection | null }[]

for (const c of REJECTION_CASES) {
  test(`given ${c.name}, when the offer is checked, then the rejection is ${String(c.expected)}`, () => {
    expect(rejectionOf(c.offer, 'message' in c && c.message !== undefined ? c.message : MESSAGE, c.known, c.offered)).toBe(c.expected)
  })
}

const SPLIT_CASES = [
  {
    name: 'one term in the sentence',
    sentence: '我想用 conditional update 更新庫存',
    terms: ['conditional update'],
    expected: [
      { text: '我想用 ', isTerm: false },
      { text: 'conditional update', isTerm: true },
      { text: ' 更新庫存', isTerm: false },
    ],
  },
  {
    name: 'a term in another case and a term with a regex character',
    sentence: '用 CAS 或 TTL (time-to-live) 都行',
    terms: ['cas', 'TTL (time-to-live)'],
    expected: [
      { text: '用 ', isTerm: false },
      { text: 'CAS', isTerm: true },
      { text: ' 或 ', isTerm: false },
      { text: 'TTL (time-to-live)', isTerm: true },
      { text: ' 都行', isTerm: false },
    ],
  },
  { name: 'no term in the sentence', sentence: '我想更新庫存', terms: ['CAS'], expected: [{ text: '我想更新庫存', isTerm: false }] },
]

for (const c of SPLIT_CASES) {
  test(`given ${c.name}, when the rewrite is split, then the terms are marked`, () => {
    expect(splitByTerms(c.sentence, c.terms)).toEqual(c.expected)
  })
}

test('given an offer with two terms, when it is written for the glossary, then it has a heading, each meaning, the difference and both sentences', () => {
  expect(glossaryEntry(CAS_OFFER, '2026-11-27')).toBe(
    [
      '',
      '## conditional update / compare-and-swap',
      '',
      '- conditional update：更新時帶條件，條件不成立就不寫入。',
      '- compare-and-swap：值等於預期才換成新值。',
      '- 差別：CAS 比對的是值本身，conditional update 可以帶任何條件。',
      '- 原話：我想在 ORM 直接帶 where 去更新庫存，避免超賣',
      '- 改說：我想用 conditional update 更新庫存，避免超賣',
      '- 日期：2026-11-27',
      '',
    ].join('\n'),
  )
})

test('given a glossary with two sections, when one term is removed, then only its section goes and the header stays', () => {
  const markdown = ['# 詞彙本', '', '## TTL', '', '- 意思：存活時間', '', '## conditional update / compare-and-swap', '', '- 差別：x', ''].join('\n')
  expect(withoutGlossaryTerm(markdown, 'compare-and-swap')).toBe(['# 詞彙本', '', '## TTL', '', '- 意思：存活時間', ''].join('\n'))
})
