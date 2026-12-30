import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import devConfig from '../dev/wrangler.jsonc?raw';
import { Clock } from '../src/clock';
import type { Env } from '../src/config';
import { StepError } from '../src/errors';
import { type Reason, type Step, TEXTS } from '../src/i18n';
import source from '../src/i18n.ts?raw';
import { run, STATE_KEY } from '../src/run';
import config from '../wrangler.jsonc?raw';
import {
  bot,
  comment,
  harness,
  ITEM_BREAK,
  item,
  review,
  searchPage,
  timeline,
  user,
  visible,
  type World,
  world,
} from './support';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const T = '2026-12-22T20:00:00Z';
const MORNING = '2026-12-23T00:00:00Z';
const EVENING = '2026-12-22T13:55:00.000Z';

async function send(env: Partial<Env>, fields: Partial<World>, now = MORNING, start = EVENING) {
  const h = harness(
    world({ now: Date.parse(now), kv: new Map([[STATE_KEY, start]]), ...fields }),
    env,
  );
  await run(h.env, h.deps);
  return h.messages.map(({ text }) => visible(text));
}

describe('英文訊息', () => {
  it('彙整與未處理的項目', async () => {
    const pull = item('PullRequest', 15, {
      createdAt: '2026-12-18T00:00:00Z',
      author: user('carol'),
      timelineItems: timeline([
        comment(T, user('bob')),
        comment(T, user('bob')),
        review(T, 'APPROVED', user('bob')),
      ]),
    });
    const issue = item('Issue', 18, { createdAt: T });
    const bumps = [1, 2].map((number) =>
      item('PullRequest', number, {
        createdAt: T,
        repo: 'octo-owner/beta',
        author: bot('dependabot'),
      }),
    );
    const [text] = await send(
      { LOCALE: 'en' },
      {
        updated: [searchPage([pull, issue, ...bumps])],
        open: [searchPage([pull, ...bumps])],
        openIssues: [searchPage([issue])],
      },
    );
    expect(text?.split(ITEM_BREAK).filter(Boolean)).toEqual([
      'Issues and PRs　12/23 08:00',
      'alpha',
      '• #15 標題 15\n　PR: 2 new comments, review approved (bob)',
      '• #18 標題 18\n　issue: opened (alice)',
      'beta',
      '• dependabot: 2 new PRs, 2 still open',
      'Still open (4)',
      '• #18 標題 18\n　alpha issue, alice, less than 1 day',
      '• #15 標題 15\n　alpha PR, carol, 5 days',
      '• beta: dependabot 2 PRs',
    ]);
  });

  it('沒有漏翻的中文', () => {
    const [, english = ''] = source.split('const EN_STEPS');
    expect(english).toContain('Query GitHub');
    expect(english.match(/\p{Script=Han}+/gu)).toBeNull();
  });

  it('省略項目時的單複數', () => {
    const { hidden, hiddenPending } = TEXTS.en;
    expect([hidden(1), hidden(2)]).toEqual([
      '…1 more item not listed or sent later',
      '…2 more items not listed or sent later',
    ]);
    expect([hiddenPending(1), hiddenPending(2)]).toEqual([
      '…1 older item not listed',
      '…2 older items not listed',
    ]);
  });

  it.each([
    [1, '1 new comment', 'and 1 other'],
    [2, '2 new comments', 'and 2 others'],
  ])('數量是 %i 時的單複數', (count, comments, others) => {
    expect(TEXTS.en.comments(count)).toBe(comments);
    expect(TEXTS.en.item('pr', [], ['a', 'b', 'c'], 3 + count)).toContain(others);
  });

  it('失敗通知用英文，log 與丟出的錯誤用繁體中文', async () => {
    const h = harness(world({ github: () => new Response('', { status: 401 }) }), { LOCALE: 'en' });
    await expect(run(h.env, h.deps)).rejects.toThrow('查詢 GitHub（HTTP 401）');
    expect(h.messages[0]?.text).toBe('⚠️ mailsack failed: Query GitHub (HTTP 401)');
    expect(console.error).toHaveBeenCalledWith('執行失敗：查詢 GitHub（HTTP 401）');
  });
});

describe('設定', () => {
  it.each([{}, { LOCALE: '', TIME_ZONE: ' ' }])('沒填時用繁體中文與台灣時間：%o', async (env) => {
    const open = [searchPage([item('PullRequest', 3)])];
    expect((await send(env, { open }))[0]).toMatch(/^Issue 與 PR 彙整　12\/23 08:00/);
  });

  it.each(['fr', 'EN', 'toString'])('LOCALE 是 %s 時失敗，通知用英文，不查詢', async (LOCALE) => {
    const h = harness(world(), { LOCALE });
    await expect(run(h.env, h.deps)).rejects.toThrow(StepError);
    expect(h.messages[0]?.text).toBe(
      '⚠️ mailsack failed: Read settings (LOCALE is not a supported language)',
    );
    expect(h.requests).toEqual([]);
  });

  it('TIME_ZONE 無效時失敗，不查詢', async () => {
    const h = harness(world(), { TIME_ZONE: 'Mars/Olympus' });
    await expect(run(h.env, h.deps)).rejects.toThrow('TIME_ZONE 不是有效的時區名稱');
    expect(h.requests).toEqual([]);
  });

  it('手動測試頁與正式的 Worker 使用相同的 vars', () => {
    const vars = (text: string) =>
      Object.fromEntries(
        [...text.matchAll(/"(GITHUB_LOGIN|LOCALE|TIME_ZONE)": "([^"]*)"/g)].map(
          ([, name, value]) => [name, value],
        ),
      );
    expect(Object.keys(vars(config))).toHaveLength(3);
    expect(vars(devConfig)).toEqual(vars(config));
  });
});

describe('繁體中文的固定文字', () => {
  it.each<[Step, Reason, string, string]>([
    ['settings', 'invalidLogin', 'GITHUB_LOGIN', '讀取設定（GITHUB_LOGIN 不是有效的帳號）'],
    ['settings', 'invalidThreadId', 'ID', '讀取設定（ID 不是正整數）'],
    ['settings', 'invalidLocale', 'LOCALE', '讀取設定（LOCALE 不是支援的語言）'],
    ['settings', 'invalidTimeZone', 'TIME_ZONE', '讀取設定（TIME_ZONE 不是有效的時區名稱）'],
    ['readState', 'invalidTime', 'last-end', '讀取 KV（last-end 不是有效的時間）'],
    ['writeState', 'runningNotSaved', '', '寫入 KV（無法記下執行狀態）'],
    ['github', 'noData', '', '查詢 GitHub（回應沒有資料）'],
    ['telegram', 'connection', '', '發送 Telegram（連線失敗）'],
  ])('%s、%s', (step, reason, subject, text) => {
    expect(new StepError(step, reason, subject).message).toBe(text);
  });

  it('內容不完整的註明', () => {
    const text = '項目或留言太多，或有資料取不到，這次的內容不完整';
    expect(TEXTS['zh-TW'].incomplete(false)).toBe(text);
    expect(TEXTS['zh-TW'].incomplete(true)).toBe(`${text}，沒列出的不會補發`);
  });
});

it.each([
  ['zh-TW', '⚠️ mailsack 執行失敗：查詢 GitHub（GraphQL 錯誤）'],
  ['en', '⚠️ mailsack failed: Query GitHub (GraphQL error)'],
])('GraphQL 錯誤沒有類型時，通知用設定的語言：%s', async (LOCALE, text) => {
  const h = harness(world({ github: () => Response.json({ errors: [{}] }) }), { LOCALE });
  await expect(run(h.env, h.deps)).rejects.toThrow(StepError);
  expect(h.messages[0]?.text).toBe(text);
});

describe('時區', () => {
  const open = [searchPage([item('PullRequest', 3)])];
  const NEW_YORK = { TIME_ZONE: 'America/New_York' };

  it('當天第一次依設定的時區判斷', async () => {
    // 紐約 12/22 08:55 與 19:00 是同一天；台灣已經換日。
    expect(await send(NEW_YORK, { open })).toEqual([]);
    expect(await send({}, { open })).toHaveLength(1);
  });

  // 沒有新動態也沒有未處理的項目，只有星期一會發。
  it.each([
    ['紐約星期日晚上，台灣已是星期一', '2026-12-28T00:00:00Z', '2026-12-27T00:00:00Z', 0],
    ['紐約星期一早上', '2026-12-28T13:00:00Z', '2026-12-28T00:00:00Z', 1],
  ])('每週一：%s', async (_name, now, start, count) => {
    expect(await send(NEW_YORK, {}, now, start)).toHaveLength(count);
  });

  it('日光節約時間開始與結束時，時間與日期正確', () => {
    const clock = new Clock('America/New_York');
    const at = (iso: string) => clock.format(Date.parse(iso));
    expect([at('2026-03-08T06:59:00Z'), at('2026-03-08T07:00:00Z')]).toEqual([
      '03/08 01:59',
      '03/08 03:00',
    ]);
    expect([at('2026-11-01T05:59:00Z'), at('2026-11-01T06:00:00Z')]).toEqual([
      '11/01 01:59',
      '11/01 01:00',
    ]);
    expect(clock.date(Date.parse('2026-11-02T04:59:00Z'))).toBe('2026-11-01');
    expect(clock.date(Date.parse('2026-11-02T05:00:00Z'))).toBe('2026-11-02');
  });

  it('午夜寫成 00:00', () => {
    expect(new Clock('Asia/Taipei').format(Date.parse('2026-12-31T16:00:00Z'))).toBe('01/01 00:00');
  });
});
