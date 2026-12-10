export type Term = { term: string; meaning: string }

export type Offer = {
  /** 使用者訊息裡描述得不精確的那一句，逐字取自訊息。 */
  sentence: string
  /** 同一句用專有名詞重寫後的說法。 */
  rewrite: string
  terms: Term[]
  /** 給兩個詞時，兩者差在哪；只給一個詞時是空字串。 */
  difference: string
}

/** 存進詞彙本的一個詞；date 是 YYYY-MM-DD。 */
export type SavedTerm = { term: string; meaning: string; date: string }

/** 面板裡的一則建議；isUnread 決定鈴鐺亮不亮。 */
export type OfferEntry = Offer & { id: number; isUnread: boolean }

declare module 'claude-code' {
  interface PluginState {
    'the-word-is': { offers: Shaped<OfferEntry[]>; known: Shaped<string[]>; saved: Shaped<SavedTerm[]> }
  }
}
