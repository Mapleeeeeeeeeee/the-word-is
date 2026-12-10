import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const MESSAGE = '我想在 ORM 直接帶 where 去更新庫存，避免超賣'
const OFFER_REPLY = JSON.stringify({
  offer: true,
  sentence: '我想在 ORM 直接帶 where 去更新庫存，避免超賣',
  rewrite: '我想用 conditional update 更新庫存，避免超賣',
  terms: [
    { term: 'conditional update', meaning: '更新時帶條件，條件不成立就不寫入。' },
    { term: 'compare-and-swap', meaning: '值等於預期才換成新值。' },
  ],
  difference: 'CAS 比對的是值本身，conditional update 可以帶任何條件。',
})

type World = { replies: string[]; store?: Record<string, unknown> }

function world (on: On, { replies, store = {} }: World) {
  const kept: Record<string, unknown> = { ...store }
  const judged: string[] = []
  const outcomes: string[] = []
  let settled: (() => void)[] = []
  let replyIndex = 0

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('store.get', ($, e) => ({ value: kept[e.key] }))
  let knownSaved: (() => void)[] = []
  on('store.set', ($, e) => {
    kept[e.key] = e.value
    if (e.key === 'known') {
      const waiting = knownSaved
      knownSaved = []
      for (const resolve of waiting) resolve()
    }
    return { value: undefined }
  })
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('prompt.fill', () => ({ isFilled: true }))
  const paneCalls: string[] = []
  let paneCalled: (() => void)[] = []
  let isPaneOpen = false
  const notePaneCall = (call: string) => {
    paneCalls.push(call)
    const waiting = paneCalled
    paneCalled = []
    for (const resolve of waiting) resolve()
  }
  on('ui.panes', () => ({ value: isPaneOpen ? [{ id: 'the-word-is' }] : [] }) as never)
  on('ui.open', () => {
    isPaneOpen = true
    notePaneCall('open')
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    isPaneOpen = false
    notePaneCall('close')
    return { value: undefined } as never
  })
  on('model.complete', async ($, e) => {
    judged.push(e.prompt as string)
    const reply = replies[replyIndex++] ?? '{"offer": false}'
    return { value: { isAnswered: true as const, text: reply, usage: USAGE } }
  })
  on('ui.log', ($, e) => {
    if (e.text.startsWith('the-word-is: ')) {
      outcomes.push(e.text.slice('the-word-is: '.length))
      const waiting = settled
      settled = []
      for (const resolve of waiting) resolve()
    }
    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box key="engine" />
  })

  return {
    paneCalls,
    /** 等到下一次開或關面板。鈴鐺的動作在按鈕 handler 之外接續執行，所以要等。 */
    nextPaneCall: () => new Promise<void>(resolve => paneCalled.push(resolve)),
    kept,
    judged,
    outcomes,
    /** 等到下一個判斷結束（不論結果）。 */
    nextOutcome: () => new Promise<void>(resolve => settled.push(resolve)),
    /** 等到下一次寫入「已知的詞」。按鈕的寫入在 handler 之外接續執行，所以要等。 */
    nextKnownSave: () => new Promise<void>(resolve => knownSaved.push(resolve)),
  }
}

const startSession = ($: Engine) => $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })
const send = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
const footer = ($: Engine) => $.ui.mount({ plugin: 'the-word-is', surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
const pane = ($: Engine) =>
  $.ui.mount({
    plugin: 'the-word-is',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'the-word-is',
    props: { title: '用詞', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })

test('given haiku sees nothing to name, when a message is sent, then the bell stays idle', async ($, on) => {
  const w = world(on, { replies: ['{"offer": false}'] })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  expect(w.outcomes).toEqual(['none'])
  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: /󰂞/ })).toBeUndefined()
})

test('given haiku names a term, when a message is sent, then the bell rings with 1 and the pane shows the sentence rewritten with the term', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY] })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  expect(w.outcomes).toEqual(['shown'])
  const ui = await footer($)
  expect((await ui.find({ type: 'Text', text: /󰂞/ }))?.text).toBe(' 󰂞 1')
  const p = await pane($)
  expect(await p.find({ type: 'Text', text: '我想在 ORM 直接帶 where 去更新庫存，避免超賣' })).toBeDefined()
  expect(await p.find({ type: 'Text', text: '我想用 conditional update 更新庫存，避免超賣' })).toBeDefined()
})

test('given an unread suggestion, when the bell is pressed, then the bell goes idle', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY] })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  const ui = await footer($)
  const opened = w.nextPaneCall()
  await ui.press({ key: 'bell' })
  await opened
  expect(await ui.find({ type: 'Text', text: /󰂞/ })).toBeUndefined()
})

test('given a short message, when it is sent, then haiku is not asked', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY] })
  await startSession($)
  await send($, '好，繼續')
  expect(w.judged).toEqual([])
})

test('given a term already marked as known, when haiku names it, then nothing is added', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY], store: { known: ['conditional update'] } })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  expect(w.outcomes).toEqual(['term-already-known'])
})

test('given a suggestion in the pane, when "我知道這個" is pressed and one term is then removed, then the known list follows both presses', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY] })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  const p = await pane($)

  const saved = w.nextKnownSave()
  await p.press({ key: 'knew-1' })
  await saved
  expect(w.kept.known).toEqual(['conditional update', 'compare-and-swap'])

  const removed = w.nextKnownSave()
  await p.press({ key: 'remove-conditional update' })
  await removed
  expect(w.kept.known).toEqual(['compare-and-swap'])
})


test('given the pane is closed, when the bell is pressed twice, then the first press opens the pane and the second closes it', async ($, on) => {
  const w = world(on, { replies: [] })
  await startSession($)
  const ui = await footer($)
  const opened = w.nextPaneCall()
  await ui.press({ key: 'bell' })
  await opened
  const closed = w.nextPaneCall()
  await ui.press({ key: 'bell' })
  await closed
  expect(w.paneCalls).toEqual(['open', 'close'])
})

test('given an offer in the pane and no glossary file yet, when "存下來" is pressed, then the file is created with the entry and the glossary card lists the terms', async ($, on) => {
  const w = world(on, { replies: [OFFER_REPLY] })
  mock.clock(on, { now: new Date(2026, 10, 27, 12).getTime() })
  mock.env(on, { HOME: '/home/me' })
  const files: Record<string, string> = {}
  let written: () => void = () => undefined
  const fileWritten = new Promise<void>(resolve => { written = resolve })
  on('fs.exists', ($, e) => ({ value: e.path in files }) as never)
  on('fs.read', ($, e) => ({ value: files[e.path] ?? '' }) as never)
  on('fs.write', ($, e) => {
    files[e.path] = e.text
    written()
    return { value: undefined } as never
  })
  await startSession($)
  const done = w.nextOutcome()
  await send($, MESSAGE)
  await done
  const p = await pane($)
  await p.press({ key: 'save-1' })
  await fileWritten
  const glossary = files['/home/me/.claude/glossary.md'] ?? ''
  expect(glossary.startsWith('# 詞彙本')).toBe(true)
  expect(glossary).toContain('## conditional update / compare-and-swap')
  expect(glossary).toContain('- 日期：2026-11-27')
})
