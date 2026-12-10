import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderNode } from 'claude-code'

import { GLOSSARY_HEADER, JUDGE_SYSTEM, buildJudgePrompt, glossaryEntry, parseVerdict, rejectionOf, splitByTerms, withoutGlossaryTerm } from './judge'
import type { Offer, OfferEntry, SavedTerm } from '../types'

const PANE = 'the-word-is'
const PANE_TITLE = '用詞'
const JUDGE_MODEL = 'haiku'
const JUDGE_TIMEOUT_MS = 20_000
/** 太短的訊息（「好」「繼續」）沒有可以命名的描述，不值得花一次 haiku。 */
const MIN_MESSAGE_CHARS = 12
/** 跨 session 記住最近提過的詞，避免同一個詞一再出現。 */
const OFFERED_MEMORY = 200
const ICON_BELL_RING = '󰂞' // nf-md-bell_ring
const ICON_BELL_IDLE = '󰂜' // nf-md-bell_outline
const ICON_CLOSE = '󰅖' // nf-md-close
const ICON_NEIGHBOUR = '󰓡' // nf-md-swap_horizontal，標出容易跟主要的詞混淆的那個詞
const LABEL_WIDTH = 8

const STORE_KNOWN = 'known'
const STORE_OFFERED = 'offered'
const STORE_SAVED = 'saved'
const GLOSSARY_RELATIVE_PATH = '.claude/glossary.md'

// Change the tag when OfferEntry's fields change: a reload keeps $.state, and the
// tag makes the new code decline what an earlier version stored.
const offers = atom({ plugin: 'the-word-is', key: 'offers' } as const, [], { shape: 'offers-2' })
const savedTerms = atom({ plugin: 'the-word-is', key: 'saved' } as const, [], { shape: 'saved-1' })
const knownTerms = atom({ plugin: 'the-word-is', key: 'known' } as const, [], { shape: 'known-1' })

// 只放在記憶體：mod 重新載入時歸零，最多讓下一則訊息少了上一則回覆當參考。
let previousReply: string | null = null

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

async function loadKnown($: EngineInterface): Promise<string[]> {
  const known = asStrings(await $.store.get(STORE_KNOWN))
  await update($, knownTerms, () => known)
  return known
}

async function saveKnown($: EngineInterface, known: string[]): Promise<void> {
  await $.store.set(STORE_KNOWN, known)
  await update($, knownTerms, () => known)
}

async function loadSaved($: EngineInterface): Promise<SavedTerm[]> {
  const raw = await $.store.get(STORE_SAVED)
  const saved = Array.isArray(raw)
    ? raw.filter(
        (v): v is SavedTerm =>
          typeof v === 'object' && v !== null && typeof v.term === 'string' && typeof v.meaning === 'string' && typeof v.date === 'string',
      )
    : []
  await update($, savedTerms, () => saved)
  return saved
}

function today(ms: number): string {
  const date = new Date(ms)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 把建議接到 ~/.claude/glossary.md 尾端（檔案不存在就建立），並記進面板的詞彙本。 */
async function saveToGlossary($: EngineInterface, offer: Offer): Promise<void> {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') {
    $.ui.toast('the-word-is: 找不到 HOME，沒有存')
    return
  }
  const path = `${home}/${GLOSSARY_RELATIVE_PATH}`
  const date = today(await $.clock.now())
  const existing = (await $.fs.exists(path)) ? await $.fs.read(path) : GLOSSARY_HEADER
  await $.fs.write(path, `${existing}${glossaryEntry(offer, date)}`)
  const saved = await loadSaved($)
  const added = offer.terms.filter(t => !saved.some(s => s.term === t.term)).map(t => ({ term: t.term, meaning: t.meaning, date }))
  await $.store.set(STORE_SAVED, [...added, ...saved])
  await update($, savedTerms, () => [...added, ...saved])
}

async function markKnown($: EngineInterface, offer: Offer): Promise<void> {
  const known = await loadKnown($)
  await saveKnown($, [...new Set([...known, ...offer.terms.map(t => t.term)])])
}

/** 建議處理完（存下、標成知道、或關掉）就從建議清單拿掉。 */
async function dismissOffer($: EngineInterface, id: number): Promise<void> {
  await update($, offers, list => list.filter(entry => entry.id !== id))
}

/** 從詞彙本卡片和 glossary.md 都拿掉這個詞。 */
async function removeFromGlossary($: EngineInterface, term: string): Promise<void> {
  const saved = (await loadSaved($)).filter(item => item.term !== term)
  await $.store.set(STORE_SAVED, saved)
  await update($, savedTerms, () => saved)
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') return
  const path = `${home}/${GLOSSARY_RELATIVE_PATH}`
  if (await $.fs.exists(path)) await $.fs.write(path, withoutGlossaryTerm(await $.fs.read(path), term))
}

async function openPane($: EngineInterface): Promise<void> {
  await loadKnown($)
  await update($, offers, list => list.map(entry => ({ ...entry, isUnread: false })))
  await $.ui.open({ id: PANE, title: PANE_TITLE })
}

/** 鈴鐺按一下打開面板，再按一下收起來。 */
async function togglePane($: EngineInterface): Promise<void> {
  const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return
  }
  await openPane($)
}

async function judge($: EngineInterface, message: string): Promise<void> {
  const outcome = await (async (): Promise<string> => {
    const reply = await $.model.complete({
      model: JUDGE_MODEL,
      system: JUDGE_SYSTEM,
      prompt: buildJudgePrompt(message, previousReply),
      maxTokens: 400,
      effort: 'low',
      timeoutMs: JUDGE_TIMEOUT_MS,
    })
    if (!reply.isAnswered) return 'no-reply'
    const verdict = parseVerdict(reply.text)
    if (verdict.kind !== 'offer') return verdict.kind
    const known = [...(await loadKnown($)), ...(await loadSaved($)).map(item => item.term)]
    const offered = asStrings(await $.store.get(STORE_OFFERED))
    const rejection = rejectionOf(verdict.offer, message, known, offered)
    if (rejection !== null) return rejection
    const names = verdict.offer.terms.map(t => t.term)
    await $.store.set(STORE_OFFERED, [...offered, ...names].slice(-OFFERED_MEMORY))
    await update($, offers, list => {
      const id = list.reduce((max, entry) => Math.max(max, entry.id), 0) + 1
      return [{ ...verdict.offer, id, isUnread: true }, ...list]
    })
    return 'shown'
  })().catch((error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`)
  $.ui.log(`the-word-is: ${outcome}`, { to: 'debug' })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'terms', description: 'the-word-is: open the pane of suggested terms and the terms you know' })
    await loadKnown($)
    await loadSaved($)
    return next(e)
  })

  on('command.run', { command: 'terms' }, async $ => {
    await openPane($)
    return { text: 'Terms pane opened.' }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.answer.trim() !== '') previousReply = e.answer
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const isTypedByPerson = e.origin.kind === 'composer' && e.isMeta === undefined && e.command === undefined
    if (isTypedByPerson && e.text.trim().length >= MIN_MESSAGE_CHARS) void judge($, e.text)
    return next(e)
  })

  // 鈴鐺放在 footer 右邊的模式標籤處，有未讀建議時亮起並顯示數量。
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const beneath = await next(e)
    const unread = (await read($, offers)).filter(entry => entry.isUnread).length
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row">
        {beneath}
        <Button
          key="bell"
          plain
          onPress={() => {
            void togglePane($)
          }}
        >
          <Text color={unread > 0 ? 'yellow' : undefined} dimColor={unread === 0}>
            {unread > 0 ? ` ${ICON_BELL_RING} ${unread}` : ` ${ICON_BELL_IDLE}`}
          </Text>
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const list = await read($, offers)
    const known = await read($, knownTerms)
    const saved = await read($, savedTerms)
    const pending = list.filter(
      entry => !entry.terms.every(t => known.includes(t.term) || saved.some(item => item.term === t.term)),
    )

    const Card = ({ title, children }: { title: string; children?: unknown }) => (
      <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={2} paddingY={1} marginBottom={1} gap={1}>
        <Text color="cyan" weight="bold">
          {title}
        </Text>
        {children as RenderNode}
      </Box>
    )
    /** 左邊固定寬度的標籤欄，右邊是內容，讓每一列對齊。 */
    const Line = ({ label, children }: { label: string; children?: unknown }) => (
      <Box flexDirection="row">
        <Box width={LABEL_WIDTH} flexShrink={0}>
          <Text dimColor>{label}</Text>
        </Box>
        <Box flexGrow={1}>{children as RenderNode}</Box>
      </Box>
    )

    return (
      <Box flexDirection="column">
        <Card title="建議">
          {pending.length === 0 ? (
            <Text dimColor>—</Text>
          ) : (
            <Box flexDirection="column" gap={2}>
              {pending.map(entry => {
                const names = entry.terms.map(t => t.term).join(' / ')
                const isKnown = entry.terms.every(t => known.includes(t.term))
                const isSaved = entry.terms.every(t => saved.some(s => s.term === t.term))
                return (
                  <Box key={`offer-${entry.id}`} flexDirection="column" gap={1}>
                    <Box flexDirection="column">
                    <Line label="你說">
                      <Text dimColor>{entry.sentence}</Text>
                    </Line>
                    <Line label="改說">
                      <Text>
                        {splitByTerms(
                          entry.rewrite,
                          entry.terms.map(t => t.term),
                        ).map(part =>
                          part.isTerm ? (
                            <Text color="cyan" weight="bold">
                              {part.text}
                            </Text>
                          ) : (
                            part.text
                          ),
                        )}
                      </Text>
                    </Line>
                    </Box>
                    <Box flexDirection="column">
                    {entry.terms.map((t, i) => (
                      <Line key={`meaning-${entry.id}-${t.term}`} label={i === 0 ? '' : ICON_NEIGHBOUR}>
                        <Text>
                          <Text color="cyan" weight="bold">
                            {t.term}
                          </Text>
                          <Text dimColor>　{t.meaning}</Text>
                        </Text>
                      </Line>
                    ))}
                    {entry.difference !== '' && (
                      <Line label="">
                        <Text dimColor>{entry.difference}</Text>
                      </Line>
                    )}
                    </Box>
                    <Line label="">
                      <Box flexDirection="row" gap={1}>
                        <Button
                          key={`dismiss-${entry.id}`}
                          plain
                          dimColor
                          label={ICON_CLOSE}
                          onPress={() => {
                            void dismissOffer($, entry.id)
                          }}
                        />
                        <Button
                          key={`explain-${entry.id}`}
                          label="多講一點"
                          dimColor
                          onPress={() => {
                            void $.prompt.fill({ text: `解釋 ${names}，跟我原本說的「${entry.sentence}」差在哪`, mode: 'replace' })
                          }}
                        />
                        {isSaved ? (
                          <Text color="green">已存</Text>
                        ) : (
                          <Button
                            key={`save-${entry.id}`}
                            label="存下來"
                            onPress={() => {
                              void saveToGlossary($, entry).then(() => dismissOffer($, entry.id)).catch((error: unknown) => {
                                $.ui.toast(`the-word-is: 沒存成功（${error instanceof Error ? error.message : String(error)}）`)
                              })
                            }}
                          />
                        )}
                        {!isKnown && (
                          <Button
                            key={`knew-${entry.id}`}
                            label="我知道這個"
                            dimColor
                            onPress={() => {
                              void markKnown($, entry).then(() => dismissOffer($, entry.id))
                            }}
                          />
                        )}
                      </Box>
                    </Line>
                  </Box>
                )
              })}
            </Box>
          )}
        </Card>

        <Card title="詞彙本">
          {saved.length === 0 ? (
            <Text dimColor>—</Text>
          ) : (
            <Box flexDirection="column">
              {saved.map(item => (
                <Line key={`saved-${item.term}`} label={item.date.slice(5)}>
                  <Box flexDirection="row" gap={1}>
                    <Box flexGrow={1}>
                      <Text>
                        <Text color="cyan" weight="bold">
                          {item.term}
                        </Text>
                        <Text dimColor>　{item.meaning}</Text>
                      </Text>
                    </Box>
                    <Button
                      key={`unsave-${item.term}`}
                      plain
                      dimColor
                      label={ICON_CLOSE}
                      onPress={() => {
                        void removeFromGlossary($, item.term)
                      }}
                    />
                  </Box>
                </Line>
              ))}
            </Box>
          )}
        </Card>

        <Card title="已知的詞">
          {known.length === 0 ? (
            <Text dimColor>—</Text>
          ) : (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              {known.map(term => (
                <Button
                  key={`remove-${term}`}
                  label={`${term} ×`}
                  dimColor
                  onPress={() => {
                    void saveKnown(
                      $,
                      known.filter(k => k !== term),
                    )
                  }}
                />
              ))}
            </Box>
          )}
        </Card>
      </Box>
    )
  })
}
