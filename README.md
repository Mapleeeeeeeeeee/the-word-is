# the-word-is

「那個詞叫什麼來著？」

the-word-is 是 Claude Code 的用詞教練。你用自己的話描述一個技術概念時，它會告訴你那個概念的專有名詞，並用這個詞改寫你的原話。

例如你送出：

> 我想在 ORM 直接帶 where 去更新庫存，避免超賣

鈴鐺會亮起，點開面板會看到類似這樣的建議：

```
你說    我想在 ORM 直接帶 where 去更新庫存，避免超賣
改說    我想用 conditional update 更新庫存，避免超賣

        conditional update　更新時帶條件，條件不成立就不寫入。
󰓡       compare-and-swap　　值等於預期才換成新值。
        CAS 比對的是值本身，conditional update 可以帶任何條件。

        󰅖 [多講一點] [存下來] [我知道這個]
```

## 安裝

在終端機的 Claude Code 輸入：

```
/plugin install the-word-is --marketplace Mapleeeeeeeeeee/the-word-is
```

1. 問到 `Add marketplace?` 時按 `y`。
2. 選安裝範圍，按 Enter 會選 user，之後每個 session 都會載入。

也可以直接在 shell 安裝：

```
claude plugin install the-word-is --marketplace Mapleeeeeeeeeee/the-word-is
```

桌面版 App 不能用 `/plugin`：點輸入框旁的 +，選 Plugins，用 `Mapleeeeeeeeeee/the-word-is` 執行 Add marketplace，再按 Add plugin。

## 使用

照平常跟 Claude 對話就好。有建議時，輸入框下方右側的鈴鐺會亮起並顯示數量；點鈴鐺或輸入 `/terms` 打開面板。

| 按鈕 | 作用 |
|---|---|
| 󰅖 | 關掉這則建議 |
| 多講一點 | 把追問填進輸入框，按 Enter 才會送出 |
| 存下來 | 存進 `~/.claude/glossary.md`，之後不再建議這個詞 |
| 我知道這個 | 之後不再建議這個詞 |

## 安裝前先知道

- **會用到你的 Claude 額度**：你打的訊息滿 12 個字，就會在背景呼叫一次 Haiku，不會卡住你的訊息。
- **會送出什麼**：你的訊息，加上 Claude 上一則回覆的前 2,000 個字。
- **語言**：介面和建議都是繁體中文。
- **字型**：圖示需要 [Nerd Font](https://www.nerdfonts.com/)，沒有的話會顯示成方框。

在 Claude Code 2.1.341 上測試過。

## 授權

MIT
