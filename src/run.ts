import { clock, type Env, failureTexts, githubLogin, texts, threadId } from './config';
import { buildDigest, buildPending, type Window } from './digest';
import { StepError } from './errors';
import { FULL_LIMITS, GitHubClient, type Health, REDUCED_LIMITS } from './github';
import type { Reason } from './i18n';
import { renderDigest, renderFailure, type View } from './messages';
import { type Budget, type Fetch, limitRequests, MAX_ATTEMPTS, type Sleep } from './retry';
import { MAX_MESSAGES, TelegramClient } from './telegram';

export const STATE_KEY = 'last-end';

/** 最近一次執行的起點。和這次的起點相同時，表示先前的執行中途被終止，而且還沒補發成功。 */
export const RUNNING_KEY = 'running';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// 留給 GitHub 更新搜尋索引的時間；這段期間的事件由下一次彙整。
const INDEX_DELAY = 5 * MINUTE;

// 免費方案每次執行最多 50 個請求。扣掉 KV 的兩次讀取、三次寫入與一次刪除，再留給失敗通知。
// https://developers.cloudflare.com/workers/platform/limits/
const MAX_REQUESTS = 50 - 6 - MAX_ATTEMPTS;

const TOKEN_REMINDER_DAYS = 14;

const NOTHING: Health = { alerts: [], failing: [], unreadable: 0, truncated: false };

export interface Deps {
  now: number;
  fetch: Fetch;
  sleep: Sleep;
}

/** 失敗時先發失敗通知再丟出，Cloudflare 才會把這次執行標為失敗。 */
export async function run(env: Env, deps: Deps): Promise<void> {
  try {
    await sendDigest(env, deps, limitRequests(deps.fetch, MAX_REQUESTS));
  } catch (error) {
    // Cloudflare 會把丟出的錯誤寫進 log，所以未預期的錯誤只留類型。
    const failure =
      error instanceof StepError
        ? error
        : new StepError(
            'unexpected',
            'verbatim',
            error instanceof Error ? error.name : typeof error,
          );
    console.error(`執行失敗：${failure.message}`);
    await notifyFailure(env, deps, failure);
    throw failure;
  }
}

async function sendDigest(env: Env, { now, sleep }: Deps, budget: Budget): Promise<void> {
  const { fetch } = budget;
  // 在檢查設定之前讀取：第一次執行因設定錯誤而失敗時，也要記下起點。
  const start = await readStart(env, now, sleep);
  const login = githubLogin(env);
  const view: View = { texts: texts(env), clock: clock(env) };
  const telegram = new TelegramClient(
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_CHAT_ID,
    threadId(env),
    fetch,
    sleep,
  );
  const window = { start, end: now - INDEX_DELAY };
  if (window.start >= window.end) {
    console.log('距離上次彙整不到 5 分鐘，略過');
    return;
  }

  const interrupted = await markRunning(env, start);
  const limits = interrupted ? REDUCED_LIMITS : FULL_LIMITS;
  const github = new GitHubClient(env.GITHUB_TOKEN, fetch, sleep, limits);
  try {
    await collectAndSend(github, telegram, budget, view, login, window, now, interrupted);
    await writeStart(env, window.end, 'willResend');
  } catch (error) {
    // 補發失敗時保留，下一次才會繼續縮小查詢範圍。
    if (!interrupted) {
      await clearRunning(env);
    }
    throw error;
  }
}

async function collectAndSend(
  github: GitHubClient,
  telegram: TelegramClient,
  budget: Budget,
  view: View,
  login: string,
  window: Window,
  now: number,
  interrupted: boolean,
): Promise<void> {
  const updated = await github.updatedItems(login, window.start);
  const pulls = await github.openItems(login, 'pr');
  const digests = buildDigest(updated.items, pulls.items, window, login);
  // 未處理的項目每天只列一次；早上那次失敗時起點不變，由當天的下一次列出。
  // 起點比上次執行的時間早 INDEX_DELAY，加回來才是執行的日期。
  const first = view.clock.date(window.start + INDEX_DELAY) < view.clock.date(now);
  const issues = first ? await github.openItems(login, 'issue') : { items: [], truncated: false };
  const health = first ? await repoHealth(github, login, budget) : NOTHING;
  const pending = buildPending(first ? [...issues.items, ...pulls.items] : [], health ?? NOTHING);
  const { items, bots, alerts, failing } = pending;
  const waiting = [items, bots, alerts, failing].some((list) => list.length > 0);

  const weekly = first && view.clock.isMonday(now);
  if (digests.length > 0 || updated.truncated || interrupted || waiting || weekly) {
    await telegram.send(
      renderDigest(view, digests, pending, now, {
        interrupted,
        missed: updated.truncated,
        truncated:
          updated.truncated || pulls.truncated || issues.truncated || Boolean(health?.truncated),
        unavailable: health ? (health.alerts ? undefined : 'alerts') : 'health',
        tokenDaysLeft: daysLeft(github.tokenExpiresAt, now),
      }),
    );
    console.log(`已發送，${digests.length} 個 repo 有新動態${waiting ? '，附上未處理的項目' : ''}`);
  } else {
    console.log('沒有新動態，不發送');
  }
}

/** 取不到時回傳 undefined：這是附加的內容，彙整照常發送。 */
async function repoHealth(
  github: GitHubClient,
  login: string,
  budget: Budget,
): Promise<Health | undefined> {
  // 先留下發送訊息的份，重試才不會讓彙整發不出去。
  const attempts = Math.min(MAX_ATTEMPTS, budget.left() - MAX_MESSAGES);
  if (attempts <= 0) {
    console.error('請求數不夠，略過安全警示與 CI 狀態');
    return undefined;
  }
  try {
    const health = await github.health(login, attempts);
    if (!health.alerts) {
      console.error('讀不到安全警示');
    }
    if (health.unreadable > 0) {
      console.error(`${health.unreadable} 個 repo 讀不到 CI 狀態`);
    }
    return health;
  } catch (error) {
    if (!(error instanceof StepError)) {
      throw error;
    }
    console.error(`取不到安全警示與 CI 狀態：${error.message}`);
    return undefined;
  }
}

async function notifyFailure(env: Env, { fetch, sleep }: Deps, failure: StepError): Promise<void> {
  const texts = failureTexts(env);
  try {
    await new TelegramClient(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_CHAT_ID,
      threadId(env),
      fetch,
      sleep,
    ).send(renderFailure(texts, failure));
  } catch {
    console.error('失敗通知也發送失敗');
  }
}

/** 往前 days 天的起點。和每次執行寫入的起點一樣，另外早 INDEX_DELAY。 */
export function startBefore(now: number, days: number): number {
  return now - INDEX_DELAY - days * DAY;
}

async function readStart(env: Env, now: number, sleep: Sleep): Promise<number> {
  let value: string | null;
  try {
    value = await env.STATE.get(STATE_KEY);
  } catch {
    throw new StepError('readState', 'connection');
  }
  if (value === null) {
    // 先寫入起點，這次失敗時下一次才會從同一個起點補發。
    const start = startBefore(now, 1);
    await writeStart(env, start, 'startNotSaved');
    // KV 的同一個 key 每秒只能寫一次，彙整結束時還要再寫。
    // https://developers.cloudflare.com/kv/platform/limits/
    await sleep(1000);
    return start;
  }
  const start = Date.parse(value);
  if (Number.isNaN(start)) {
    throw new StepError('readState', 'invalidTime', STATE_KEY);
  }
  return start;
}

async function writeStart(env: Env, at: number, failure: Reason): Promise<void> {
  try {
    await env.STATE.put(STATE_KEY, new Date(at).toISOString());
  } catch {
    throw new StepError('writeState', failure);
  }
}

/**
 * 記下這次的起點，回傳先前的執行是否中途被終止，而且還沒補發成功。
 * 超過 CPU 時間等上限時，Cloudflare 直接終止執行，發不出失敗通知，起點也不會前進。
 */
async function markRunning(env: Env, start: number): Promise<boolean> {
  const value = new Date(start).toISOString();
  try {
    const previous = await env.STATE.get(RUNNING_KEY);
    await env.STATE.put(RUNNING_KEY, value);
    return previous === value;
  } catch {
    throw new StepError('writeState', 'runningNotSaved');
  }
}

async function clearRunning(env: Env): Promise<void> {
  try {
    await env.STATE.delete(RUNNING_KEY);
  } catch {
    console.error('無法清除執行狀態，下次會縮小查詢範圍');
  }
}

function daysLeft(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) {
    return undefined;
  }
  const days = Math.max(0, Math.floor((expiresAt - now) / DAY));
  return days <= TOKEN_REMINDER_DAYS ? days : undefined;
}
