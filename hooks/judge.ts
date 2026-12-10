// 判斷使用者的描述有沒有對應的專有名詞：給 haiku 的指令、回覆的解析、以及哪些回覆要丟掉。
// 這個檔案不碰 `$`，所以可以直接單元測試。

import type { Offer, Term } from '../types'

export type Verdict = { kind: 'none' } | { kind: 'offer'; offer: Offer } | { kind: 'unparsable' }

export type Rejection =
  | 'sentence-not-in-message'
  | 'rewrite-without-term'
  | 'term-already-used' | 'term-already-known' | 'term-already-offered'

export const JUDGE_SYSTEM = `You help a software developer learn the established technical terms for things they describe in their own words.

<when_to_offer>
The developer writes to a coding agent in Traditional Chinese mixed with English. Sometimes they describe a well-known concept loosely, for example "ORM 直接帶 where" for what is called a conditional update, a close cousin of compare-and-swap. Knowing the established name lets them search for it, read the right docs, and give an agent a precise request.

Offer a term only when all of these hold: the phrase describes a concept that has an established name in software engineering or a neighbouring field; the developer did not already use that name; and using it would make their request more precise. Plain instructions, questions already worded with the right terms, and casual chat get no offer. When unsure, answer with no offer, because a wrong or pedantic term costs the developer's trust more than a missed one.
</when_to_offer>

<context>
The agent's previous reply is included only so you can tell what the developer is talking about. Judge the developer's own words.
</context>

<output_format>
Reply with one JSON object and nothing else.
No offer: {"offer": false}
An offer: {"offer": true, "sentence": "<the developer's sentence that holds the loose description, copied exactly from their message>", "rewrite": "<that sentence rewritten in Traditional Chinese with the established term in place of the loose description, keeping everything else they meant>", "terms": [{"term": "<the established term in its usual English spelling>", "meaning": "<one plain sentence in Traditional Chinese saying what it means in their situation>"}], "difference": "<with two terms, one sentence in Traditional Chinese on how they differ; with one term, an empty string>"}
Give one term, or two when a close neighbour is often confused with it. The rewrite shows the developer how they could have said it, so it reads as a natural sentence they would type, with the term in it.
</output_format>`

const MAX_REPLY_CHARS = 2000

/** 組出送給 haiku 的內容；上一則回覆截到前 2000 字，因為只用來判斷話題。 */
export function buildJudgePrompt(message: string, previousReply: string | null): string {
  const reply = previousReply === null ? '(none)' : previousReply.slice(0, MAX_REPLY_CHARS)
  return `<previous_agent_reply>\n${reply}\n</previous_agent_reply>\n\n<developer_message>\n${message}\n</developer_message>`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTerm(value: unknown): Term | null {
  if (!isRecord(value)) return null
  const { term, meaning } = value
  if (typeof term !== 'string' || typeof meaning !== 'string') return null
  if (term.trim() === '' || meaning.trim() === '') return null
  return { term: term.trim(), meaning: meaning.trim() }
}

/**
 * 解析 haiku 的回覆。回覆前後多出的文字會略過，只取第一個 `{` 到最後一個 `}`。
 * 形狀不對（缺欄位、詞數不是 1 或 2）時回 `unparsable`，不猜。
 */
export function parseVerdict(reply: string): Verdict {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start === -1 || end <= start) return { kind: 'unparsable' }

  let body: unknown
  try {
    body = JSON.parse(reply.slice(start, end + 1))
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: 'unparsable' }
    throw error
  }
  if (!isRecord(body) || typeof body.offer !== 'boolean') return { kind: 'unparsable' }
  if (!body.offer) return { kind: 'none' }

  const { sentence, rewrite, terms, difference } = body
  if (typeof sentence !== 'string' || sentence.trim() === '' || !Array.isArray(terms)) return { kind: 'unparsable' }
  if (typeof rewrite !== 'string' || rewrite.trim() === '') return { kind: 'unparsable' }
  const parsed = terms.map(parseTerm)
  if (parsed.length < 1 || parsed.length > 2 || parsed.some(t => t === null)) return { kind: 'unparsable' }
  return {
    kind: 'offer',
    offer: {
      sentence: sentence.trim(),
      rewrite: rewrite.trim(),
      terms: parsed as Term[],
      difference: typeof difference === 'string' ? difference.trim() : '',
    },
  }
}

const normalise = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, ' ').trim()

/**
 * 文字裡有沒有用到這個詞。英數字開頭或結尾的詞要求兩側不是英數字，
 * 所以 "platform" 不算用到 "ORM"；中文詞沒有單字邊界，照子字串比。
 */
function containsTerm(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const before = /^[a-z0-9]/i.test(term) ? '(?<![a-z0-9])' : ''
  const after = /[a-z0-9]$/i.test(term) ? '(?![a-z0-9])' : ''
  return new RegExp(`${before}${escaped}${after}`, 'i').test(text)
}

/**
 * 決定這則建議要不要顯示，回傳要丟掉的原因，可以顯示時回 null。
 * 原話不在訊息裡代表 haiku 自己改寫了，指錯地方比不提更糟，所以丟掉。
 * 重寫的句子沒用上建議的詞，就示範不了該怎麼說，也丟掉。
 */
export function rejectionOf(offer: Offer, message: string, known: readonly string[], offered: readonly string[]): Rejection | null {
  if (!message.includes(offer.sentence)) return 'sentence-not-in-message'
  const lowerMessage = normalise(message)
  const names = offer.terms.map(t => normalise(t.term))
  const lowerRewrite = normalise(offer.rewrite)
  if (!names.some(name => lowerRewrite.includes(name))) return 'rewrite-without-term'
  if (names.some(name => containsTerm(lowerMessage, name))) return 'term-already-used'
  const knownSet = new Set(known.map(normalise))
  if (names.some(name => knownSet.has(name))) return 'term-already-known'
  const offeredSet = new Set(offered.map(normalise))
  if (names.every(name => offeredSet.has(name))) return 'term-already-offered'
  return null
}

export type Segment = { text: string; isTerm: boolean }

/**
 * 把重寫的句子切成一般文字和專有名詞兩種片段，面板用顏色標出專有名詞。
 * 比對不分大小寫；同一句出現多個詞時，各自都會標出。
 */
export function splitByTerms(sentence: string, terms: readonly string[]): Segment[] {
  const names = terms.filter(t => t !== '').sort((a, b) => b.length - a.length)
  if (names.length === 0) return [{ text: sentence, isTerm: false }]
  const escaped = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  return sentence
    .split(pattern)
    .filter(part => part !== '')
    .map(part => ({ text: part, isTerm: names.some(n => n.toLowerCase() === part.toLowerCase()) }))
}

export const GLOSSARY_HEADER = '# 詞彙本\n\nthe-word-is 從對話裡建議、你按了「存下來」的專有名詞，新的在下面。\n'

/** 一則建議寫進詞彙本的 Markdown 段落，以空行開頭，可以直接接在檔案尾端。 */
export function glossaryEntry(offer: Offer, date: string): string {
  const heading = offer.terms.map(t => t.term).join(' / ')
  const meanings = offer.terms.map(t => (offer.terms.length > 1 ? `- ${t.term}：${t.meaning}` : `- 意思：${t.meaning}`))
  const lines = [
    '',
    `## ${heading}`,
    '',
    ...meanings,
    ...(offer.difference !== '' ? [`- 差別：${offer.difference}`] : []),
    `- 原話：${offer.sentence}`,
    `- 改說：${offer.rewrite}`,
    `- 日期：${date}`,
  ]
  return `${lines.join('\n')}\n`
}

/** 從詞彙本拿掉標題列出這個詞的整段（同一段的另一個詞也一起拿掉，因為它們共用原話和改說）。 */
export function withoutGlossaryTerm(markdown: string, term: string): string {
  const sections = markdown.split(/\n(?=## )/)
  return sections
    .filter(section => {
      const heading = section.startsWith('## ') ? section.slice(3, section.indexOf('\n') === -1 ? undefined : section.indexOf('\n')) : ''
      return !heading.split(' / ').some(name => name.trim() === term)
    })
    .join('\n')
}
