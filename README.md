<p align="center">
  <img src="assets/icon.svg" width="128" height="128" alt="mailsack">
</p>

<h1 align="center">mailsack</h1>

<p align="center">English | <a href="README.zh-TW.md">繁體中文</a></p>

<p align="center">
  <a href="https://github.com/xjin9612/mailsack/actions/workflows/ci.yml"><img src="https://github.com/xjin9612/mailsack/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

mailsack collects issue and pull request activity across all repositories you own and sends it to Telegram as one digest on the schedule you set. It runs on Cloudflare Workers.

```
Issues and PRs　12/23 08:00

repo-a
• #15 Support custom fields
　PR: 2 new comments, review approved (bob)
• #18 Garbled text when exporting CSV
　issue: opened (alice)

repo-b
• dependabot: 5 new PRs, 2 still open

Still open (4)
• #18 Garbled text when exporting CSV
　repo-a issue, alice, less than 1 day
• #15 Support custom fields
　repo-a PR, carol, 5 days
• repo-b: dependabot 2 PRs

Security alerts (3)
• repo-a: 1 high, 2 moderate (lodash, minimatch)

Failing CI (1)
• repo-b
```

- **All your repositories**: public and private, without a repository list to maintain.
- **Only what others did**: your own actions, bot comments, pushes, labels and assignments are left out.
- **Daily reminder of what is still open**: the first digest of each day lists the issues and pull requests that others opened and that are not closed yet, until you close or merge them, newest first. At most 20 opened by people are listed and the rest are counted; archived repositories are left out.
- **Security alerts**: the first digest of each day also lists the open [Dependabot alerts](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/about-dependabot-alerts) of each repository, most severe first. Code scanning alerts, secret scanning alerts and private vulnerability reports are not included.
- **Failing CI**: the same digest lists the repositories whose checks fail on the latest commit of the default branch. Private repositories are not included, because this kind of token cannot read their checks.
- **Bot pull requests in one line**: per repository, with the number still open.
- **No public endpoint**: the Worker only runs on a schedule. It has no URL to call.
- **Failed runs are caught up**: when a run fails, you get a failure message and the next run covers the same period again. There is a limit to how much one run can query and send: when more than about 500 issues or 500 pull requests change in one period, when several of them get more than 50 comments or other events, or when the digest is too long, the message says that it is incomplete or how many items were left out, and the rest is not sent later. When Cloudflare stops a run midway, no failure message is sent; the next run queries less and says so. When the Telegram settings are wrong or Telegram is down, the failure message cannot be sent either; check the Worker's logs in the Cloudflare dashboard.
- **No runtime dependencies**.

## Before you start

- **Cost**: the free plans of Cloudflare Workers and KV are enough ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [KV limits](https://developers.cloudflare.com/kv/platform/limits/)).
- **Language and time zone**: messages are in English or Traditional Chinese, in the time zone you set. The defaults are Traditional Chinese and Taiwan time. Logs are in Traditional Chinese only.
- **Send it to a private chat**: use a direct chat with the bot or a private group, because titles of issues and pull requests in private repositories appear in the messages.
- **No news, no message**, with two exceptions: the first run of a day is sent when something is still open, a repository has a security alert or its CI is failing, and the first run of each Monday is always sent so you know the schedule still works.

## Deploy your own

You need Node.js 26 or later, a Cloudflare account and a Telegram bot. Turn on two-factor authentication for the Cloudflare account, because it stores your tokens.

1. Fork and clone this repository, then run `npm ci`.
2. Edit `wrangler.jsonc`:
   - Set `GITHUB_LOGIN` to your GitHub account.
   - Set `LOCALE` to `en` for messages in English, or `zh-TW` for Traditional Chinese.
   - Set `TIME_ZONE` to your [time zone name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), such as `America/New_York`. It decides the times in the messages and when a new day or week starts.
   - Make the same three changes in `dev/wrangler.jsonc`.
   - Adjust `crons` if you want other times. Times are in UTC whatever `TIME_ZONE` is, and the default is 00:00 and 14:00 (08:00 and 22:00 in Taiwan). Add an hour to the list for one more digest per day. Where daylight saving time applies, the local time shifts by an hour when it starts and ends.
3. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new):
   - Repository access: **All repositories**.
   - Permissions: **Dependabot alerts**, **Issues** and **Pull requests**, all **Read-only**. Without **Dependabot alerts**, the digest is still sent and says that security alerts are unavailable.
4. Log in and store the secrets. Each command asks for the value, so it does not end up in your shell history:

   ```sh
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put TELEGRAM_THREAD_ID   # optional: ID of a topic in the group
   ```

   For a direct chat, send `/start` to the bot first; `TELEGRAM_CHAT_ID` is then your own Telegram user ID. Leave out `TELEGRAM_THREAD_ID`.

5. Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) in the Cloudflare dashboard once. This creates the `workers.dev` subdomain of your account, which Cloudflare requires before it accepts a schedule. mailsack itself still gets no URL.
6. Run `npm run deploy`. The first deployment creates the KV namespace; later ones reuse it.

The first digest covers the previous 24 hours. To see a digest right away without sending it, run `npm run preview -- <your account>`. It uses the login of the [GitHub CLI](https://cli.github.com). Put `LOCALE=en TIME_ZONE=America/New_York` in front to choose the language and time zone.

When the GitHub token expires in 14 days or less, each digest includes a reminder.

## Development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (Traditional Chinese).

## License

[MIT](LICENSE)
