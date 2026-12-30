<p align="center">
  <img src="assets/icon.svg" width="128" height="128" alt="mailsack">
</p>

<h1 align="center">mailsack</h1>

<p align="center"><a href="README.md">English</a> | 繁體中文</p>

<p align="center">
  <a href="https://github.com/xjin9612/mailsack/actions/workflows/ci.yml"><img src="https://github.com/xjin9612/mailsack/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

mailsack 彙整你名下所有 repo 的 issue 與 PR 動態，依你設定的時間發到 Telegram，在 Cloudflare Workers 上執行。

```
Issue 與 PR 彙整　12/23 08:00

repo-a
• #15 支援自訂欄位
　PR 新留言 2 則、review 核准（bob）
• #18 匯出 CSV 時亂碼
　issue 開啟（alice）

repo-b
• dependabot：新開 5 個 PR，2 個未處理

未處理（4）
• #18 匯出 CSV 時亂碼
　repo-a issue，alice，不到 1 天
• #15 支援自訂欄位
　repo-a PR，carol，5 天
• repo-b：dependabot 2 個 PR

安全警示（3）
• repo-a：高 1 個、中 2 個（lodash、minimatch）

CI 失敗（1）
• repo-b
```

- **涵蓋所有 repo**：公開與私有都包含，不必維護 repo 清單。
- **只列別人的動作**：不列你自己的操作、bot 的留言、push、標籤與指派。
- **每天提醒未處理的**：當天第一次彙整列出別人開的、還沒關閉的 issue 與 PR，直到關閉或合併，新的在前。真人開的最多列 20 個，其餘只寫數量；不含封存的 repo。
- **安全警示**：當天第一次彙整另外列出每個 repo 還沒處理的 [Dependabot 警示](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/about-dependabot-alerts)，嚴重的在前。不含 code scanning、secret scanning 的警示與私下回報的漏洞。
- **CI 失敗**：同一次彙整列出預設分支最新 commit 檢查失敗的 repo。不含私有 repo，因為這種 token 讀不到它們的檢查結果。
- **bot 的 PR 併成一行**：每個 repo 一行，附上未處理的數量。
- **沒有對外網址**：Worker 只依排程執行，外人呼叫不到。
- **失敗會補發**：執行失敗時發失敗通知，下一次執行從同一個起點補上。一次執行能查詢與發送的數量有上限：一段期間內更新的 issue 或 PR 超過約 500 筆、好幾個項目各有超過 50 則留言等事件，或內容太長時，訊息會註明不完整或省略的數量，其餘的不補發。Cloudflare 中途終止執行時不會有失敗通知，下一次執行會縮小查詢範圍並在訊息中說明。Telegram 設定錯誤或服務異常時，失敗通知也發不出去，請到 Cloudflare 後台看 Worker 的 log。
- **執行時零相依套件**。

## 開始前須知

- **費用**：Cloudflare Workers 與 KV 的免費方案就夠用（[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)、[KV 限制](https://developers.cloudflare.com/kv/platform/limits/)）。
- **語言與時區**：訊息可選繁體中文或英文，時區可以設定；預設是繁體中文與台灣時間。log 只有繁體中文。
- **發到私人的聊天室**：用和 bot 的私訊或私人群組，因為訊息會出現私有 repo 的 issue 與 PR 標題。
- **沒有新動態就不發**：有兩個例外。當天第一次執行時還有未處理的項目、安全警示或 CI 失敗，會發送；每週一的第一次執行一定會發，用來確認排程仍在運作。

## 部署自己的版本

需要 Node.js 26 以上、Cloudflare 帳號與 Telegram bot。Cloudflare 帳號存有你的 token，請開啟兩步驟驗證。

1. fork 並 clone 這個 repo，執行 `npm ci`。
2. 編輯 `wrangler.jsonc`：
   - `GITHUB_LOGIN` 改成你的 GitHub 帳號。
   - `LOCALE` 是訊息的語言：`zh-TW` 繁體中文，`en` 英文。
   - `TIME_ZONE` 是你的[時區名稱](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)，例如 `Asia/Taipei`。訊息裡的時間，以及一天與一週從何時開始，都依這個時區。
   - `dev/wrangler.jsonc` 的這三項也要一起改。
   - 要改發送時間時調整 `crons`，時間固定是 UTC，不受 `TIME_ZONE` 影響，預設 00:00 與 14:00（台灣時間 08:00 與 22:00）；多加一個小時就多發一次。有日光節約時間的地區，開始與結束時當地的發送時間會差一小時。
3. 建立 [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)：
   - Repository access 選 **All repositories**。
   - Permissions 只加 **Dependabot alerts**、**Issues** 與 **Pull requests**，都選 **Read-only**。沒有 **Dependabot alerts** 時仍會發送彙整，並註明取不到安全警示。
4. 登入並存入 secrets。每個指令都會另外詢問內容，值不會留在 shell 的歷史紀錄：

   ```sh
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put TELEGRAM_THREAD_ID   # 選填：群組裡某個主題的 ID
   ```

   用私訊時，先傳 `/start` 給 bot；`TELEGRAM_CHAT_ID` 是你自己的 Telegram 使用者 ID，不設定 `TELEGRAM_THREAD_ID`。

5. 在 Cloudflare 後台開啟一次 [Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)。這會建立帳號的 `workers.dev` 子網域，Cloudflare 要先有它才接受排程。mailsack 本身仍然沒有網址。
6. 執行 `npm run deploy`。第一次部署會建立 KV namespace，之後的部署沿用同一個。

第一次彙整涵蓋前 24 小時。想立刻看到內容但不發送時，執行 `npm run preview -- <你的帳號>`，它使用 [GitHub CLI](https://cli.github.com) 的登入身分。前面加上 `LOCALE=en TIME_ZONE=America/New_York` 可以指定語言與時區。

GitHub token 剩 14 天以內到期時，每則彙整都會附上提醒。

## 開發

見 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 授權

[MIT](LICENSE)
