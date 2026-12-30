import { describe, expect, it } from 'vitest';
import { run } from '../src/run';
import {
  bot,
  comment,
  dismissal,
  event,
  harness,
  ITEM_BREAK,
  item,
  LOGIN,
  review,
  searchPage,
  timeline,
  user,
  visible,
  world,
} from './support';

const T = '2026-12-23T03:00:00Z';
const LATER = '2026-12-23T04:00:00Z';

type Json = Record<string, unknown>;

/** 執行一次並回傳各行，項目的標題與狀態算一行；沒有發送時回傳空陣列。 */
async function linesFor(items: Json[], open: Json[] = []): Promise<string[]> {
  const h = harness(world({ updated: [searchPage(items)], open: [searchPage(open)] }));
  await run(h.env, h.deps);
  return h.messages.flatMap(({ text }) => visible(text).split(ITEM_BREAK)).filter(Boolean);
}

const withEvents = (kind: 'Issue' | 'PullRequest', events: Json[], fields: Json = {}) =>
  item(kind, 7, { timelineItems: timeline(events), ...fields });

describe('通知的事件', () => {
  it.each([
    ['issue 開啟', item('Issue', 7, { createdAt: T }), '• #7 標題 7\n　issue 開啟（alice）'],
    ['PR 開啟', item('PullRequest', 7, { createdAt: T }), '• #7 標題 7\n　PR 開啟（alice）'],
    [
      'issue 關閉',
      withEvents('Issue', [event('ClosedEvent', T, user('bob'))]),
      '• #7 標題 7\n　issue 關閉（bob）',
    ],
    [
      '重開',
      withEvents('Issue', [event('ReopenedEvent', T, user('bob'))]),
      '• #7 標題 7\n　issue 重開（bob）',
    ],
    [
      '轉為 ready',
      withEvents('PullRequest', [event('ReadyForReviewEvent', T, user('bob'))]),
      '• #7 標題 7\n　PR 轉為 ready（bob）',
    ],
    [
      '核准',
      withEvents('PullRequest', [review(T, 'APPROVED', user('bob'))]),
      '• #7 標題 7\n　PR review 核准（bob）',
    ],
    [
      '要求修改',
      withEvents('PullRequest', [review(T, 'CHANGES_REQUESTED', user('bob'))]),
      '• #7 標題 7\n　PR review 要求修改（bob）',
    ],
    [
      'review 留言',
      withEvents('PullRequest', [review(T, 'COMMENTED', user('bob'))]),
      '• #7 標題 7\n　PR review 留言（bob）',
    ],
    [
      '同一筆的多個事件併成一行',
      withEvents('Issue', [
        comment(T, user('bob')),
        event('ClosedEvent', T, user('carol')),
        comment(LATER, user('bob')),
      ]),
      '• #7 標題 7\n　issue 新留言 2 則、關閉（bob、carol）',
    ],
    [
      '已刪除的帳號',
      withEvents('Issue', [comment(T, null)]),
      '• #7 標題 7\n　issue 新留言 1 則（ghost）',
    ],
    [
      '超過三個人只列前三個',
      withEvents(
        'Issue',
        ['a', 'b', 'c', 'd'].map((name) => comment(T, user(name))),
      ),
      '• #7 標題 7\n　issue 新留言 4 則（a、b、c 等 4 人）',
    ],
  ])('%s', async (_name, raw, expected) => {
    expect((await linesFor([raw]))[2]).toBe(expected);
  });

  it('合併只算一次，不另外列出關閉', async () => {
    const lines = await linesFor([
      withEvents(
        'PullRequest',
        [event('MergedEvent', T, user('bob')), event('ClosedEvent', T, user('bob'))],
        { state: 'MERGED' },
      ),
    ]);
    expect(lines[2]).toBe('• #7 標題 7\n　PR 合併（bob）');
  });

  it('關閉後重開再合併時保留先前的關閉', async () => {
    const lines = await linesFor([
      withEvents(
        'PullRequest',
        [
          event('ClosedEvent', T, user('bob')),
          event('ReopenedEvent', T, user('bob')),
          event('MergedEvent', LATER, user('bob')),
          event('ClosedEvent', LATER, user('bob')),
        ],
        { state: 'MERGED' },
      ),
    ]);
    expect(lines[2]).toBe('• #7 標題 7\n　PR 關閉、重開、合併（bob）');
  });
});

describe('撤銷 review', () => {
  const YESTERDAY = '2026-12-22T03:00:00Z';
  const alice = (at: string) => review(at, 'DISMISSED', user('alice'));

  it.each([
    ['先前的核准，只列撤銷', [dismissal(T, 'APPROVED', user('bob'))], 'PR review 已撤銷（bob）'],
    [
      '同一期間核准又撤銷，兩個都列',
      [alice(T), dismissal(LATER, 'APPROVED', user('bob'))],
      'PR review 核准、review 已撤銷（alice、bob）',
    ],
    [
      '自己撤銷別人的，只列原本的 review',
      [alice(T), dismissal(LATER, 'CHANGES_REQUESTED', user(LOGIN))],
      'PR review 要求修改（alice）',
    ],
    [
      '別人撤銷自己的',
      [review(T, 'DISMISSED', user(LOGIN)), dismissal(LATER, 'APPROVED', user('bob'))],
      'PR review 已撤銷（bob）',
    ],
    [
      '結束時間之後才撤銷，只列原本的 review',
      [alice(T), dismissal('2026-12-23T13:56:00Z', 'APPROVED', user('bob'))],
      'PR review 核准（alice）',
    ],
    [
      '只撤銷其中一個',
      [
        alice(T),
        review(T, 'APPROVED', user('carol'), 'review-2'),
        dismissal(LATER, 'CHANGES_REQUESTED', user('bob')),
      ],
      'PR review 要求修改、review 核准、review 已撤銷（alice、carol、bob）',
    ],
  ])('%s', async (_name, events, expected) => {
    const lines = await linesFor([withEvents('PullRequest', events)]);
    expect(lines[2]).toBe(`• #7 標題 7\n　${expected}`);
  });

  it.each([
    ['自己撤銷先前的 review', [dismissal(T, 'APPROVED', user(LOGIN))]],
    ['bot 撤銷先前的 review', [dismissal(T, 'APPROVED', bot('helper'))]],
    ['上次已經通知過的撤銷', [alice(YESTERDAY), dismissal(YESTERDAY, 'APPROVED', user('bob'))]],
  ])('不通知：%s', async (_name, events) => {
    expect(await linesFor([withEvents('PullRequest', events)])).toEqual([]);
  });
});

describe('不通知的事件', () => {
  it.each([
    ['自己開的', item('Issue', 7, { createdAt: T, author: user(LOGIN) })],
    ['自己的留言，不分大小寫', withEvents('Issue', [comment(T, user('Octo-Owner'))])],
    ['bot 的留言', withEvents('Issue', [comment(T, bot('helper'))])],
    ['bot 的 review', withEvents('PullRequest', [review(T, 'COMMENTED', bot('helper'))])],
    ['還沒送出的 review', withEvents('PullRequest', [review(null, 'PENDING', user('bob'))])],
    [
      'bot 關閉自己的 PR',
      withEvents('PullRequest', [event('ClosedEvent', T, bot('dependabot'))], {
        author: bot('dependabot'),
      }),
    ],
    ['起點之前', withEvents('Issue', [comment('2026-12-22T23:54:59Z', user('bob'))])],
    ['結束時間之後', withEvents('Issue', [comment('2026-12-23T13:55:00Z', user('bob'))])],
    ['只有更新時間變動', item('Issue', 7)],
  ])('%s', async (_name, raw) => {
    expect(await linesFor([raw])).toEqual([]);
  });

  it('起點那一刻的事件要通知', async () => {
    const lines = await linesFor([
      withEvents('Issue', [comment('2026-12-22T23:55:00Z', user('bob'))]),
    ]);
    expect(lines).toHaveLength(3);
  });
});

describe('bot', () => {
  const pull = (number: number, fields: Json = {}) =>
    item('PullRequest', number, { createdAt: T, author: bot('dependabot'), ...fields });

  it('同一個 repo 的 bot PR 併成一行，未處理包含先前開的', async () => {
    const old = pull(1, { createdAt: '2026-11-01T00:00:00Z' });
    const elsewhere = pull(9, { repo: 'octo-owner/beta' });
    const lines = await linesFor(
      [pull(2), pull(3, { state: 'MERGED' })],
      [old, pull(2), elsewhere, item('PullRequest', 4)],
    );
    expect(lines.slice(1)).toEqual(['alpha', '• dependabot：新開 2 個 PR，2 個未處理']);
  });

  it('別人在 bot PR 上留言時照常列出', async () => {
    const lines = await linesFor([
      pull(2, {
        createdAt: '2026-11-01T00:00:00Z',
        timelineItems: timeline([comment(T, user('bob'))]),
      }),
    ]);
    expect(lines[2]).toBe('• #2 標題 2\n　PR 新留言 1 則（bob）');
  });

  it('bot 合併真人的 PR 照常列出', async () => {
    const events = ['MergedEvent', 'ClosedEvent'].map((type) => event(type, T, bot('merge-queue')));
    const merged = withEvents('PullRequest', events, { state: 'MERGED' });
    expect(await linesFor([merged])).toContain('• #7 標題 7\n　PR 合併（merge-queue）');
  });

  it('bot 開的 issue 與 bot 關閉別人的 issue 照常列出', async () => {
    const lines = await linesFor([
      item('Issue', 1, { createdAt: T, author: bot('watcher') }),
      item('Issue', 2, { timelineItems: timeline([event('ClosedEvent', T, bot('stale'))]) }),
    ]);
    expect(lines.slice(2)).toEqual([
      '• #1 標題 1\n　issue 開啟（watcher）',
      '• #2 標題 2\n　issue 關閉（stale）',
    ]);
  });
});

describe('訊息', () => {
  it('依 repo 名稱與編號排序，標題列是台灣時間', async () => {
    const lines = await linesFor([
      item('Issue', 5, { createdAt: T, repo: 'octo-owner/beta' }),
      item('Issue', 9, { createdAt: T }),
      item('Issue', 3, { createdAt: T }),
    ]);
    expect(lines).toEqual([
      'Issue 與 PR 彙整　12/23 22:00',
      'alpha',
      '• #3 標題 3\n　issue 開啟（alice）',
      '• #9 標題 9\n　issue 開啟（alice）',
      'beta',
      '• #5 標題 5\n　issue 開啟（alice）',
    ]);
  });

  it('網址與 bot 名稱裡的 HTML 符號也跳脫', async () => {
    const url = 'https://github.com/octo-owner/alpha/issues/7?a="1"&b=2';
    const h = harness(
      world({
        updated: [
          searchPage([
            item('Issue', 7, { createdAt: T, url }),
            item('PullRequest', 8, { createdAt: T, author: bot('<b>&') }),
          ]),
        ],
      }),
    );
    await run(h.env, h.deps);
    expect(h.messages[0]?.text).toContain('issues/7?a=&quot;1&quot;&amp;b=2">');
    expect(h.messages[0]?.text).toContain('• &lt;b&gt;&amp;：新開 1 個 PR');
  });

  it('標題的 HTML 與換行不影響訊息結構', async () => {
    const h = harness(
      world({
        updated: [
          searchPage([
            item('Issue', 7, { createdAt: T, title: '</a><a href="https://evil.test">x</a>\n&' }),
          ]),
        ],
      }),
    );
    await run(h.env, h.deps);
    expect(h.messages[0]?.text.split(ITEM_BREAK).at(-1)).toBe(
      '• <a href="https://github.com/octo-owner/alpha/issues/7">' +
        '#7 &lt;/a&gt;&lt;a href=&quot;https://evil.test&quot;&gt;x&lt;/a&gt; &amp;</a>\n　issue 開啟（alice）',
    );
  });
});
