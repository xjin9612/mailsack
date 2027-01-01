# 開發說明

使用方式與部署見 [README](../README.zh-TW.md)。

## 開發環境

需要 Node.js 26 以上，CI 用的版本寫在 `.node-version`。相依套件依 `package-lock.json` 安裝：

```sh
npm ci
```

提交前四項檢查都要通過，與 CI 相同：

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run format` 自動修正格式。

改了 `src/github.ts` 的查詢時，另外用真實的 GitHub 跑一次。測試的假 GitHub 不驗證 GraphQL 語法，查詢寫錯時測試仍會通過。`preview` 用 `gh` 的登入身分查詢，結果印在終端機，不發到 Telegram。`gh` 的 token 和正式環境的 fine-grained token 行為不同：後者的搜尋條件沒有 `is:issue` 或 `is:pr` 時得到 0 筆，也不報錯。

```sh
npm run preview -- <GitHub 帳號> 2026-12-01T00:00:00Z
```

要連同 Telegram 一起測試時，用 `scripts/dev.sh`。它把程式暫時跑在 Cloudflare 上，使用正式 Worker 已存的 secret，需要先部署過並執行 `npx wrangler login`：

```sh
scripts/dev.sh
```

看到 `Ready` 後開啟 `http://localhost:8799/`，按按鈕就彙整過去 1 天或 7 天，並真的發到 Telegram；沒有新動態時不發，還有未處理的項目時與星期一（依 `TIME_ZONE`）除外。它不讀寫正式的 KV，不影響下一次彙整。進入點是 `dev/index.ts`，只有它有網頁；不可以用 `dev/wrangler.jsonc` 部署。改了 `wrangler.jsonc` 的 `vars` 時，`dev/wrangler.jsonc` 要一起改，測試會檢查兩邊相同。

## 相依套件

- 只有開發工具，沒有執行時的相依套件。新增執行時的相依套件前先確認真的需要：它的程式碼接觸得到 token。
- `.npmrc` 限制只裝發布滿 14 天的版本，並且不執行安裝腳本。
- Dependabot 每月檢查 npm 套件與 GitHub Actions 的更新，各自合成一個 PR。

## 架構

```mermaid
flowchart LR
  index[index.ts<br>scheduled] --> run[run.ts]
  run --> github[github.ts] --> api[GitHub GraphQL]
  run --> digest[digest.ts]
  run --> messages[messages.ts]
  run --> telegram[telegram.ts] --> bot[Telegram Bot API]
  run <--> kv[(KV)]
```

| 模組       | 責任                                         |
| ---------- | -------------------------------------------- |
| `index`    | Worker 進入點，只有 `scheduled` handler      |
| `run`      | 執行流程：時間範圍、發送條件、KV、失敗通知   |
| `github`   | GraphQL 查詢、分頁，把回應轉成 `Item`        |
| `digest`   | 篩選要通知的事件，依 repo 分組               |
| `messages` | 產生 Telegram HTML                           |
| `i18n`     | 訊息與失敗原因的文字，每種語言一份           |
| `clock`    | 依設定的時區換算日期、時間與星期             |
| `telegram` | 分段與發送                                   |
| `retry`    | 兩個 API 共用的逾時、重試與請求數上限        |
| `config`   | 環境變數的型別與驗證                         |
| `errors`   | `StepError`：可以公開在 log 與失敗通知的錯誤 |

## 執行流程

1. 從 KV 的 `last-end` 讀取起點；沒有紀錄時取結束時間的 24 小時前，並先寫入 KV。
2. 結束時間取現在減 5 分鐘，留時間給 GitHub 更新搜尋索引。時間範圍含起點、不含結束時間。
3. 分別查詢起點之後更新過的 issue、PR，以及別人開的、目前還沒關閉的 PR；當天（依 `TIME_ZONE` 與執行的時間判斷）第一次彙整時也查還沒關閉的 issue，以及各 repo 的 Dependabot 警示與 CI 狀態。久未更新的項目不在前一個查詢的結果裡，所以另外查。
4. 篩選事件、產生訊息並發送。
5. 把結束時間寫入 KV。

- 免費方案的 Worker [每次執行最多 10 ms 的 CPU 時間](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)，經常超過時 Cloudflare 直接終止執行：發不出失敗通知，起點也不前進。
  - 查詢前把這次的起點寫入 KV 的 `running`，一般的失敗會刪除它。下一次的起點和 `running` 相同時，表示先前的執行中途被終止。
  - 這時改用 `REDUCED_LIMITS`：每種搜尋只查 1 頁 25 筆，每個項目最多 5 個事件。訊息註明先前的執行沒有完成，沒查到的不補發。補發失敗時保留 `running`，直到補發成功。
- 前四步任一步失敗時不更新 KV 的起點，下一次執行從同一個起點補發。
- 訊息分段發送時中途失敗，或寫入 KV 失敗時，已送出的內容下次會重發。
- 免費方案的 Worker [每次執行最多 50 個請求](https://developers.cloudflare.com/workers/platform/limits/)。外人開的 issue 與留言會增加請求，而超過上限時失敗通知也發不出去，所以每一段都有上限：
  - 每種搜尋最多 5 頁（約 500 筆），只查得到建立時間最晚的。
  - 事件超過一頁（50 個）的項目，合計最多再查 8 次。
  - 安全警示與 CI 狀態合併成 1 次查詢，最多 100 個 repo，取最近更新的。每個 repo 讀取前 20 個警示的內容，其餘只算數量。剩下的請求數扣掉訊息的 12 則後，才是它能用的次數，不夠時略過並註明。
  - 訊息最多 12 則。超過時減少每個 repo 與「未處理」列出的項目，其餘只寫數量；repo 裡保留編號較小的。只寫數量仍超過時截斷並註明。
  - 含重試的總數由 `limitRequests` 限制，保留失敗通知的份。
- 超過前三項上限時，訊息註明不完整或省略的數量，起點照常前進，其餘的不補發。不當成失敗：下一次的範圍更大，會一直失敗。
- 搜尋的分頁游標是位移（base64 的 `cursor:<筆數>`，實測）：分頁期間有項目離開結果時，會跳過後面的項目。所以不用游標，依建立時間由新到舊排序，每一頁從前一頁最後一筆的建立時間查起。
- GitHub 回應部分資料並附上錯誤時，整次視為失敗，才不會漏掉查詢失敗的 repo。

## 通知規則

| 動作的人                            | 開啟、重開、關閉、轉為 ready、合併 | 留言、review |
| ----------------------------------- | ---------------------------------- | ------------ |
| 自己（`GITHUB_LOGIN`）              | 不列                               | 不列         |
| 其他人                              | 列出                               | 列出         |
| bot，在自己開的 PR 或其他 bot 的 PR | 新開的 PR 併成一行，其他不列       | 不列         |
| bot，在 issue 或真人的 PR           | 列出                               | 不列         |

- 同一個 issue 或 PR 的多個事件併成一項：第一行是標題，第二行是事件與帳號。
- 合併 PR 時 GitHub 同時記一個 `ClosedEvent`，只列合併。
- 撤銷 review 算撤銷的人的動作。同一期間送出又撤銷的 review，兩個動作都列。
- 新動態只通知一次。當天（依 `TIME_ZONE`）第一次彙整另外列出「未處理」：別人開的、還沒關閉的 issue 與 PR。
  - 真人開的由新到舊，最多 20 個，其餘只寫數量：沒列出的是已經提醒過很多次的。
  - bot 開的依 repo、帳號與種類併成一行，排在後面，全部列出。
  - 自己開的不列，別人在上面留言也一樣。封存的 repo 要解除封存才能關閉項目，也不列。
  - 早上那次失敗時，由當天的下一次列出。
- 安全警示與 CI 失敗和「未處理」一起列出，處理完才消失。各列最多 20 個 repo，每個 repo 最多寫 3 個套件。
  - CI 失敗看預設分支最新 commit 的 `statusCheckRollup`，只列 `FAILURE` 與 `ERROR`。最新的 commit 沒有觸發檢查時（例如 workflow 用 `GITHUB_TOKEN` push 的），看不到先前的失敗。
  - 取不到時不當成失敗：註明後照常發送其他內容，log 寫出原因。權限不足時，GitHub 可能讓整個查詢失敗，或只有部分欄位是 null 並附上錯誤，兩種都處理。
  - fine-grained token 讀不到私有 repo 的 CI 狀態（實測），[也沒有對應的權限可選](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)。每天提醒也無法處理，所以只寫進 log，不在訊息裡註明。
  - 不查 code scanning、secret scanning 與私下回報的漏洞：GraphQL 沒有這些欄位，逐一 repo 查詢會超過請求數上限。

## 語言與時區

- 訊息與失敗原因的文字都在 `src/i18n.ts`。新增語言時在 `TEXTS` 加一份，型別檢查會列出漏掉的文字。
- `StepError` 只帶步驟與原因的代碼，發通知時才轉成設定的語言。log 與丟出的錯誤固定用繁體中文。
- `LOCALE` 無效時，失敗通知用英文；`TIME_ZONE` 無效時，用 `LOCALE` 的語言。
- 日期、星期與日光節約時間由 `Intl` 處理。`crons` 固定是 UTC，有日光節約時間的地區，發送時間會差一小時。

## 安全

### 威脅模型

任何人都能在公開 repo 開 issue、開 PR 與留言，所以下列資料不可信任：

- 標題、帳號名稱。內文沒有查詢，不會進入程式。
- issue、PR、留言與 review 的數量。

| 要防的                                   | 做法                                                   |
| ---------------------------------------- | ------------------------------------------------------ |
| 標題改變訊息結構或偽造連結               | 跳脫 HTML，標題放在指向該項目的連結裡                  |
| token 與私有 repo 的內容外洩             | 沒有對外網址；log 與失敗通知不寫內容；不開啟 trace     |
| 用大量 issue 或留言讓彙整一直失敗        | 請求數有上限；中途被終止時縮小查詢，見「執行流程」     |
| 標題夾帶給 AI 工具的指示                 | `preview` 的輸出一律視為資料，規則寫在 `AGENTS.md`     |
| 相依套件或 GitHub Actions 被植入惡意程式 | 見「相依套件」；CI 沒有 secret，Actions 以 commit 固定 |

不防的：

- 大量開 issue 把其他項目擠出清單。訊息仍寫出沒列出的數量或註明不完整。
- 縮小查詢後仍被 Cloudflare 終止。這時停在同一個起點，也沒有通知；要到 Cloudflare 後台看 `exceededCpu`。
- GitHub、Cloudflare 或 Telegram 的帳號被盜。

### 規則

- 不加 `fetch` handler、`routes`，也不開啟 `workers_dev` 與 `preview_urls`：Worker 沒有對外網址。
- log 與失敗通知只寫步驟與狀態碼，不寫 token、標題、套件與 repo 名稱。對外丟出的錯誤一律用 `StepError`；未預期的錯誤只留類型名稱。
- 不開啟 `observability.traces`：trace 會[記錄完整網址](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)，Telegram 的網址含 bot token。
- 外部文字都經過 `messages.ts` 的 `escapeHtml`。
- 測試與文件只用虛構的 repo 與帳號。

## 圖示

- `assets/icon.svg`：橘色的束口郵袋，正面是信封的封口線，沒有底色。
- `assets/avatar.svg`：`icon.svg` 加上底色，給 Telegram bot 當頭像；四周留白，裁成圓形時不會切到。
- `assets/bot-description.svg`：640×360，Telegram bot 的說明圖片，顯示在還沒開始對話的畫面。構圖與 `social-preview.svg` 相同，兩張一起改。
- `assets/social-preview.svg`：1280×640，GitHub 的社群分享圖。英文標語在上，中文在下。
- `social-preview.svg` 與 `bot-description.svg` 的文字已轉成外框，修改文字要重新產生：標題是 Dela Gothic One，中文是 Noto Sans CJK TC Bold，英文是 Rubik SemiBold。
- `assets/favicon.ico`：`icon.svg` 的 16、32、48px 版本，給 `dev/` 的測試頁使用。
- 改了 SVG 時重新輸出同名的 PNG 與 `favicon.ico`。社群分享圖要在 repo 的 Settings → General → Social preview 手動上傳，頭像要用 [@BotFather](https://t.me/BotFather) 的 `/setuserpic` 上傳，說明圖片在 `/mybots` → Edit Bot → Edit Description Picture 上傳。
