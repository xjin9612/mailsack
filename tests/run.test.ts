import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clock } from '../src/clock';
import type { Env } from '../src/config';
import { StepError } from '../src/errors';
import { parseExpiration } from '../src/github';
import { TEXTS } from '../src/i18n';
import { renderDigest } from '../src/messages';
import { RUNNING_KEY, run, STATE_KEY } from '../src/run';
import { MAX_MESSAGE_LENGTH, MAX_MESSAGES, splitMessage } from '../src/telegram';
import {
  bot,
  comment,
  type GitHubRequest,
  harness,
  healthPage,
  item,
  NOW,
  START,
  search,
  searchPage,
  timeline,
  user,
  visible,
  type World,
  world,
} from './support';

const T = '2026-12-23T03:00:00Z';
const END = '2026-12-23T13:55:00.000Z';
const opened = (number: number, fields = {}) => item('Issue', number, { createdAt: T, ...fields });

const logs: string[] = [];
beforeEach(() => {
  logs.length = 0;
  for (const method of ['log', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('時間範圍', () => {
  it('從上次的結束時間查起，成功後寫入這次的結束時間', async () => {
    const w = world({ updated: [searchPage([opened(1)])] });
    const h = harness(w);
    await run(h.env, h.deps);
    const since = '2026-12-22T23:55:00Z';
    expect(h.requests.slice(0, 2).map(({ body }) => body.variables)).toEqual([
      {
        q: `user:octo-owner is:issue updated:>=${since} sort:created-desc`,
        since,
        first: 100,
        events: 50,
      },
      {
        q: `user:octo-owner is:pr updated:>=${since} sort:created-desc`,
        since,
        first: 100,
        events: 50,
      },
    ]);
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('第一次執行往前查 24 小時', async () => {
    const h = harness(world({ kv: new Map() }));
    await run(h.env, h.deps);
    expect(h.requests[0]?.body.variables.since).toBe('2026-12-22T13:55:00Z');
  });

  it.each([
    ['查詢失敗', { github: () => new Response('', { status: 401 }) }, {}, 'HTTP 401'],
    ['設定無效', {}, { GITHUB_LOGIN: '' }, 'GITHUB_LOGIN'],
  ])('第一次執行因%s而失敗時，下一次從同一個起點查起', async (_name, fields, env, reason) => {
    const w = world({ kv: new Map(), ...fields });
    const first = harness(w, env);
    await expect(run(first.env, first.deps)).rejects.toThrow(reason);

    delete w.github;
    w.now = NOW + 10 * 3600_000;
    const second = harness(w);
    await run(second.env, second.deps);
    expect(second.requests[0]?.body.variables.since).toBe('2026-12-22T13:55:00Z');
  });

  it('第一次執行的兩次 KV 寫入之間隔 1 秒', async () => {
    const h = harness(world({ kv: new Map() }));
    await run(h.env, h.deps);
    expect(h.calls).toEqual(['put last-end', 'sleep 1000', 'put running', 'put last-end']);
  });

  it('距離上次不到 5 分鐘時不查詢，也不倒退時間', async () => {
    const w = world({ kv: new Map([[STATE_KEY, '2026-12-23T13:56:00.000Z']]) });
    const h = harness(w);
    await run(h.env, h.deps);
    expect(h.requests).toEqual([]);
    expect(w.kv.get(STATE_KEY)).toBe('2026-12-23T13:56:00.000Z');
  });

  it('KV 的值無效時失敗，不猜起點', async () => {
    const w = world({ kv: new Map([[STATE_KEY, 'broken']]) });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow('讀取 KV');
    expect(w.kv.get(STATE_KEY)).toBe('broken');
  });
});

describe('KV 失敗', () => {
  const down = async () => {
    throw new Error('kv down');
  };
  const broken = (env: Env, state: Partial<KVNamespace>): Env => ({
    ...env,
    STATE: { ...env.STATE, ...state } as KVNamespace,
  });

  it('發送之後寫不進去時，起點不變並說明會重發', async () => {
    const w = world({ updated: [searchPage([opened(1)])] });
    const h = harness(w);
    const put = (async (key: string, value: string) =>
      key === STATE_KEY ? down() : h.env.STATE.put(key, value)) as KVNamespace['put'];
    await expect(run(broken(h.env, { put }), h.deps)).rejects.toThrow('寫入 KV');
    expect(h.messages[1]?.text).toBe('⚠️ mailsack 執行失敗：寫入 KV（下次會重發這次的內容）');
    expect(w.kv.get(STATE_KEY)).toBe(START);
  });

  it('清除不了執行狀態時，仍發失敗通知', async () => {
    const h = harness(world({ github: () => new Response('', { status: 401 }) }));
    await expect(run(broken(h.env, { delete: down }), h.deps)).rejects.toThrow('HTTP 401');
    expect(h.messages[0]?.text).toContain('HTTP 401');
  });

  it('讀不到時不當成第一次執行，也不查詢', async () => {
    const w = world();
    const h = harness(w);
    const get = down as unknown as KVNamespace['get'];
    await expect(run(broken(h.env, { get }), h.deps)).rejects.toThrow('讀取 KV（連線失敗）');
    expect([h.requests, h.calls, w.kv.get(STATE_KEY)]).toEqual([[], [], START]);
  });

  it('第一次執行寫不進起點時不查詢', async () => {
    const h = harness(world({ kv: new Map() }));
    await expect(run(broken(h.env, { put: down }), h.deps)).rejects.toThrow('無法記下起點');
    expect(h.requests).toEqual([]);
  });
});

describe('沒有新動態', () => {
  it('不發送，但時間照常前進', async () => {
    const w = world();
    const h = harness(w);
    await run(h.env, h.deps);
    expect(h.messages).toEqual([]);
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  // 2026-12-28 是星期一；台灣時間 08:00 是 UTC 00:00。
  it.each([
    ['星期一第一次', '2026-12-28T00:00:00Z', '2026-12-27T13:55:00Z', 1],
    ['星期一第二次', '2026-12-28T14:00:00Z', '2026-12-27T23:55:00Z', 0],
    ['星期一第一次失敗後的第二次', '2026-12-28T14:00:00Z', '2026-12-27T13:55:00Z', 1],
    ['星期日', '2026-12-27T14:00:00Z', '2026-12-26T23:55:00Z', 0],
    ['星期二第一次', '2026-12-29T00:00:00Z', '2026-12-28T13:55:00Z', 0],
    ['每天 00:00 執行，星期一', '2026-12-27T16:00:00Z', '2026-12-26T15:55:00Z', 1],
    ['每天 00:00 執行，星期二', '2026-12-28T16:00:00Z', '2026-12-27T15:55:00Z', 0],
  ])('%s', async (_name, now, start, count) => {
    const h = harness(world({ now: Date.parse(now), kv: new Map([[STATE_KEY, start]]) }));
    await run(h.env, h.deps);
    expect(h.messages).toHaveLength(count);
    if (count) {
      expect(visible(h.messages[0]?.text ?? '')).toContain('沒有新動態');
    }
  });
});

/** 編號 1 最新，之後每筆早一秒建立。 */
const issues = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    opened(i + 1, {
      createdAt: new Date(Date.parse(T) - i * 1000).toISOString().replace('.000', ''),
    }),
  );
const numbers = (h: ReturnType<typeof harness>) =>
  h.messages.flatMap(({ text }) => visible(text).match(/#\d+/g) ?? []);

describe('分頁', () => {
  it('讀完每一頁，每一頁從前一頁最後一筆的建立時間查起，重複出現的項目只列一次', async () => {
    const h = harness(world({ updated: [searchPage([...issues(150), null])] }));
    await run(h.env, h.deps);
    expect(h.requests[1]?.body.variables.q).toContain(' created:<=2026-12-23T02:58:21Z ');
    expect(numbers(h)).toHaveLength(150);
    expect(new Set(numbers(h)).size).toBe(150);
  });

  it('單一項目的事件超過一頁時讀完', async () => {
    const h = harness(
      world({
        updated: [
          searchPage([
            item('Issue', 1, { timelineItems: timeline([comment(T, user('a'))], 'c1') }),
          ]),
        ],
        timelines: [{ node: { timelineItems: timeline([comment(T, user('b')), null]) } }],
      }),
    );
    await run(h.env, h.deps);
    expect(h.requests[2]?.body.variables).toEqual({
      id: 'octo-owner/alpha#1',
      since: '2026-12-22T23:55:00Z',
      after: 'c1',
    });
    expect(h.messages[0]?.text).toContain('新留言 2 則');
  });

  it('單一項目的事件讀到一半取不到時，註明不完整', async () => {
    const page = timeline([comment(T, user('a'))], 'c1');
    const h = harness(
      world({
        updated: [searchPage([item('Issue', 1, { timelineItems: page })])],
        timelines: [{ node: null }],
      }),
    );
    await run(h.env, h.deps);
    expect(h.messages[0]?.text).toContain('新留言 1 則');
    expect(h.messages[0]?.text).toContain('這次的內容不完整，沒列出的不會補發');
  });

  it('分頁期間有項目離開搜尋結果時，其他項目不會漏掉', async () => {
    const rows = issues(150);
    const github = ({ query, variables }: GitHubRequest) => {
      const page = search(query.includes('query Updated') ? rows : [], variables);
      rows.splice(40, 1);
      return Response.json({ data: page });
    };
    const h = harness(world({ github }));
    await run(h.env, h.deps);
    expect(numbers(h)).toContain('#150');
    expect(new Set(numbers(h)).size).toBeGreaterThanOrEqual(148);
  });

  // 每頁 100 筆，與前一頁重複 1 筆：5 頁共 496 筆。
  it.each([
    [496, false],
    [497, true],
  ])('更新過的項目有 %i 筆時，註明不完整：%s', async (count, truncated) => {
    const w = world({ updated: [searchPage(issues(count))] });
    const h = harness(w);
    await run(h.env, h.deps);
    const text = h.messages.map((message) => message.text).join('\n');
    expect(text.includes('這次的內容不完整，沒列出的不會補發')).toBe(truncated);
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('超過一頁的項目在同一秒建立時，不重複查同一頁，註明不完整', async () => {
    const same = Array.from({ length: 150 }, (_, i) => opened(i + 1));
    const h = harness(world({ updated: [searchPage(same)] }));
    await run(h.env, h.deps);
    const queries = h.requests.filter(({ body }) => body.query.includes('query Updated'));
    expect(queries).toHaveLength(3);
    expect(h.messages.at(-1)?.text).toContain('這次的內容不完整，沒列出的不會補發');
  });

  it('只有開啟中的 PR 超過搜尋上限時，只註明不完整', async () => {
    const pulls = issues(497).map((node) => ({ ...node, __typename: 'PullRequest' }));
    const h = harness(world({ updated: [searchPage([opened(1)])], open: [searchPage(pulls)] }));
    await run(h.env, h.deps);
    expect(h.messages[0]?.text).toMatch(/這次的內容不完整$/);
  });
});

describe('外人大量開 issue 或留言', () => {
  // 免費方案每次執行的請求上限，KV 也算在內。
  const LIMIT = 50;
  /** 跳脫後最長的標題。 */
  const LONGEST = '"'.repeat(256);

  function limited(w: World) {
    const h = harness(w);
    const count = { requests: 0 };
    const use = () => {
      if (++count.requests > LIMIT) {
        throw new Error('Too many subrequests');
      }
    };
    const env = {
      ...h.env,
      STATE: {
        get: async (key: string) => {
          use();
          return h.env.STATE.get(key);
        },
        put: async (key: string, value: string) => {
          use();
          return h.env.STATE.put(key, value);
        },
        delete: async (key: string) => {
          use();
          return h.env.STATE.delete(key);
        },
      } as unknown as KVNamespace,
    };
    const fetch = async (url: string, init: RequestInit) => {
      use();
      return h.deps.fetch(url, init);
    };
    return { h, count, run: () => run(env, { ...h.deps, fetch }) };
  }

  /** 每筆早一秒建立。 */
  const pages = (nodes: Record<string, unknown>[]) => [
    searchPage(nodes.map((node, i) => ({ ...node, createdAt: issues(i + 1)[i]?.createdAt }))),
  ];

  it('訊息太長時減少列出的項目，其他 repo 與未處理的照常列出，起點前進', async () => {
    const flood = Array.from({ length: 100 }, (_, i) => opened(i + 1, { title: LONGEST }));
    const other = opened(1, { repo: 'octo-owner/beta', title: '真的問題' });
    const w = world({ updated: pages([...flood, other]), openIssues: pages(flood) });
    w.kv.set(STATE_KEY, '2026-12-22T13:55:00.000Z');
    const { h, run } = limited(w);
    await run();
    const text = h.messages.map((message) => visible(message.text)).join('\n');
    const listed = text.split('未處理（')[0]?.match(/issue 開啟/g)?.length ?? 0;
    expect(h.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    expect(listed).toBeGreaterThan(1);
    expect(text).toContain(`…另外 ${101 - listed} 項沒有列出，不會補發`);
    expect(text).toContain('真的問題');
    expect(text).toContain('未處理（100）');
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('只寫數量仍然太長時截斷並註明，保留到期提醒，起點前進', async () => {
    // GitHub 的 repo 名稱最長 100 字元。
    const repo = (i: number) => `octo-owner/${`r${i}-`.padEnd(100, 'x')}`;
    const pulls = Array.from({ length: 250 }, (_, i) =>
      item('PullRequest', 1, { repo: repo(i), createdAt: T, author: bot('dependabot') }),
    );
    const issues = Array.from({ length: 250 }, (_, i) => opened(1, { repo: repo(i + 250) }));
    const w = world({
      updated: pages([...pulls, ...issues]),
      open: pages(pulls),
      openIssues: pages(issues),
      githubHeaders: { 'github-authentication-token-expiration': '2026-12-30 14:00:00 UTC' },
    });
    w.kv.set(STATE_KEY, '2026-12-22T13:55:00.000Z');
    const { h, run } = limited(w);
    await run();
    expect(h.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    expect(h.messages.at(-1)?.text).toContain('內容太長，其餘沒有列出，不會補發');
    expect(h.messages.at(-1)?.text).toContain('GitHub token 剩 7 天到期');
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('截斷後連同註明不超過則數上限，與每行的長度無關', () => {
    const view = { texts: TEXTS['zh-TW'], clock: new Clock('Asia/Taipei') };
    const notes = {
      interrupted: true,
      missed: true,
      truncated: true,
      unavailable: 'health' as const,
      tokenDaysLeft: 7,
    };
    for (let length = 1; length <= 100; length++) {
      const digests = Array.from({ length: 500 }, (_, i) => {
        const repo = `octo-owner/${String(i).padEnd(length, 'x')}`;
        return { repo, url: `https://github.com/${repo}`, lines: [], bots: [] };
      });
      const text = renderDigest(
        view,
        digests,
        { items: [], bots: [], alerts: [], failing: [] },
        NOW,
        notes,
      );
      expect(splitMessage(text).length).toBeLessThanOrEqual(MAX_MESSAGES);
    }
  });

  it('很多項目的事件都超過一頁時，註明不完整，起點前進', async () => {
    const more = timeline([comment(T, user('a'))], 'c1');
    const items = Array.from({ length: 60 }, (_, i) =>
      item('Issue', i + 1, { timelineItems: more }),
    );
    const w = world({
      updated: pages(items),
      timelines: [{ node: { timelineItems: timeline([comment(T, user('a'))]) } }],
    });
    const { h, run } = limited(w);
    await run();
    expect(h.messages.at(-1)?.text).toContain('這次的內容不完整，沒列出的不會補發');
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it.each([
    ['正常', 200],
    ['一直失敗', 502],
  ])('每種查詢都到上限、repo 狀態%s時，請求數仍在免費方案的上限內', async (_name, status) => {
    // 每筆早一秒建立；整頁都在同一秒時不會查下一頁。
    const endless = (kind: 'Issue' | 'PullRequest', offset: number) =>
      Array.from({ length: 100 }, (_, i) =>
        item(kind, offset + i, {
          createdAt: new Date(Date.parse(T) - (offset + i) * 1000).toISOString(),
          title: LONGEST,
          timelineItems: timeline([comment(T, user('a'))], 'more'),
        }),
      );
    let offset = 1;
    const github = ({ query, variables: { q } }: GitHubRequest) => {
      if (query.includes('query Health')) {
        return Response.json({ data: healthPage([]) }, { status });
      }
      if (query.includes('query Timeline')) {
        return Response.json({
          data: { node: { timelineItems: timeline([comment(T, user('a'))], 'more') } },
        });
      }
      offset += 100;
      const kind = q?.includes(' is:issue ') ? 'Issue' : 'PullRequest';
      return Response.json({ data: searchPage(endless(kind, offset), true) });
    };
    // 沒有起點：第一次執行多寫一次 KV，也查還沒關閉的 issue。
    const w = world({ github, kv: new Map() });
    const { h, count, run } = limited(w);
    await run();
    const sent = (name: string) =>
      h.requests.filter(({ body }) => body.query.includes(`query ${name}`)).length;
    // 更新過的與還沒關閉的，issue 與 PR 各 5 頁。
    expect(['Updated', 'Open', 'Timeline', 'Health'].map(sent)).toEqual([10, 10, 8, 1]);
    expect(count.requests).toBeLessThanOrEqual(LIMIT);
    expect(h.messages.at(-1)?.text).toContain('這次的內容不完整');
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('重試用完請求數時，仍發得出失敗通知', async () => {
    let calls = 0;
    // 每個查詢都失敗兩次才成功，而且一直有下一頁。
    const github = () =>
      ++calls % 3 === 0
        ? Response.json({ data: searchPage([issues(calls)[calls - 1] ?? null], true) })
        : new Response('', { status: 502 });
    const w = world({ github });
    const { h, count, run } = limited(w);
    await expect(run()).rejects.toThrow('送出請求（超過每次執行的上限）');
    expect(h.messages.map(({ text }) => text)).toEqual([
      '⚠️ mailsack 執行失敗：送出請求（超過每次執行的上限）',
    ]);
    expect(count.requests).toBeLessThanOrEqual(LIMIT);
    expect(w.kv.get(STATE_KEY)).toBe(START);
  });
});

describe('上次執行中途被終止', () => {
  const variables = (h: ReturnType<typeof harness>) =>
    h.requests.map(({ body: { variables } }) => [variables.first, variables.events]);
  const NOTE = '先前的執行沒有完成，這次從同一個起點補發，並縮小查詢範圍';

  /** 和 Cloudflare 終止執行相同：停在發送訊息，後面的程式都不執行。 */
  async function kill(w: World) {
    const h = harness({ ...w, telegram: () => new Promise<Response>(() => {}) });
    const sending = new Promise<void>((resolve) => {
      const { fetch } = h.deps;
      h.deps.fetch = (url, init) => {
        if (url.includes('telegram')) {
          resolve();
        }
        return fetch(url, init);
      };
    });
    void run(h.env, h.deps);
    await sending;
  }

  it('下一次縮小查詢範圍、從同一個起點補發並告知，再下一次恢復正常', async () => {
    const w = world({ updated: [searchPage(issues(30))] });
    await kill(w);
    expect(w.kv.get(STATE_KEY)).toBe(START);

    const second = harness(w);
    await run(second.env, second.deps);
    expect(variables(second)).toEqual([
      [25, 5],
      [25, 5],
      [25, undefined],
    ]);
    expect(second.requests[0]?.body.variables.since).toBe('2026-12-22T23:55:00Z');
    expect(new Set(numbers(second)).size).toBe(25);
    expect(second.messages.at(-1)?.text).toContain(NOTE);
    expect(second.messages.at(-1)?.text).toContain('這次的內容不完整，沒列出的不會補發');
    expect(w.kv.get(STATE_KEY)).toBe(END);

    w.now = NOW + 3600_000;
    const third = harness(w);
    await run(third.env, third.deps);
    expect(variables(third)[0]).toEqual([100, 50]);
    expect(third.messages).toEqual([]);
  });

  it('沒有新動態時也告知', async () => {
    const h = harness(world({ kv: new Map([STATE_KEY, RUNNING_KEY].map((key) => [key, START])) }));
    await run(h.env, h.deps);
    expect(h.messages[0]?.text).toContain('沒有新動態');
    expect(h.messages[0]?.text).toContain(NOTE);
  });

  it('不再查超過一頁的事件，註明不完整', async () => {
    const more = timeline([comment(T, user('a'))], 'c1');
    const w = world({
      updated: [searchPage([item('Issue', 1, { timelineItems: more })])],
      kv: new Map([STATE_KEY, RUNNING_KEY].map((key) => [key, START])),
    });
    const h = harness(w);
    await run(h.env, h.deps);
    expect(h.requests.filter(({ body }) => body.query.includes('query Timeline'))).toEqual([]);
    expect(h.messages[0]?.text).toContain('這次的內容不完整');
  });

  const down = async () => {
    throw new Error('kv down');
  };
  const kvDown = (method: 'get' | 'put', failing: string) => (env: Env) => {
    const call = env.STATE[method] as unknown as (...args: string[]) => Promise<unknown>;
    const replaced = (key: string, ...rest: string[]) =>
      key === failing ? down() : call(key, ...rest);
    return { ...env, STATE: { ...env.STATE, [method]: replaced } as unknown as KVNamespace };
  };
  const same = (env: Env) => env;

  it.each<[string, Partial<World>, (env: Env) => Env]>([
    ['讀取起點', {}, kvDown('get', STATE_KEY)],
    ['讀取執行狀態', {}, kvDown('get', RUNNING_KEY)],
    ['寫入執行狀態', {}, kvDown('put', RUNNING_KEY)],
    ['檢查設定', {}, (env) => ({ ...env, GITHUB_LOGIN: '' })],
    ['查詢 GitHub', { github: () => new Response('', { status: 401 }) }, same],
    ['發送 Telegram', { telegram: () => new Response('', { status: 400 }) }, same],
    ['寫入結束時間', {}, kvDown('put', STATE_KEY)],
  ])(
    '補發時%s失敗，再下一次仍縮小查詢範圍，補發成功後才恢復正常',
    async (_name, fields, change) => {
      const w = world({ updated: [searchPage([opened(1)])] });
      await kill(w);
      const failing = harness({ ...w, ...fields });
      await expect(run(change(failing.env), failing.deps)).rejects.toThrow(StepError);
      expect(w.kv.get(STATE_KEY)).toBe(START);

      const retry = harness(w);
      await run(retry.env, retry.deps);
      expect(variables(retry)[0]).toEqual([25, 5]);
      expect(retry.messages[0]?.text).toContain(NOTE);

      w.now = NOW + 3600_000;
      const normal = harness(w);
      await run(normal.env, normal.deps);
      expect(variables(normal)[0]).toEqual([100, 50]);
    },
  );

  it('一般的失敗已經發過通知，下一次照常查詢', async () => {
    const w = world({ github: () => new Response('', { status: 401 }) });
    const first = harness(w);
    await expect(run(first.env, first.deps)).rejects.toThrow('HTTP 401');
    delete w.github;
    w.updated = [searchPage([opened(1)])];
    const second = harness(w);
    await run(second.env, second.deps);
    expect(variables(second)[0]).toEqual([100, 50]);
    expect(second.messages[0]?.text).not.toContain(NOTE);
  });
});

describe('GraphQL 查詢', () => {
  it('issue 的 timeline 不含 PR 專用的型別，GitHub 會拒絕整個查詢', async () => {
    const page = timeline([], 'c1');
    const h = harness(
      world({
        updated: [searchPage([item('Issue', 1, { timelineItems: page })])],
        timelines: [{ node: { timelineItems: timeline([]) } }],
      }),
    );
    await run(h.env, h.deps);
    const [updated, , more] = h.requests.map(({ body }) => body.query);
    for (const query of [updated, more]) {
      const [issue, pull] =
        (query ?? '').split('... on Issue {')[1]?.split('... on PullRequest {') ?? [];
      expect(issue).toContain('... on ClosedEvent');
      expect(issue).not.toMatch(
        /PullRequestReview|ReviewDismissedEvent|MergedEvent|ReadyForReviewEvent/,
      );
      expect(issue).not.toMatch(/REVIEW|MERGED_EVENT/);
      expect(pull).toContain('REVIEW_DISMISSED_EVENT');
      expect(pull).toMatch(
        /PullRequestReview[\s\S]*ReviewDismissedEvent[\s\S]*MergedEvent[\s\S]*ReadyForReviewEvent/,
      );
    }
  });
});

describe('Telegram', () => {
  it('發到設定的主題，關閉連結預覽', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    await run(h.env, h.deps);
    expect(h.messages[0]?.payload).toMatchObject({
      chat_id: '-100',
      message_thread_id: 42,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  });

  it('沒設定主題時不帶 message_thread_id', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }), { TELEGRAM_THREAD_ID: ' ' });
    await run(h.env, h.deps);
    expect(h.messages[0]?.payload).not.toHaveProperty('message_thread_id');
  });

  it('長訊息分段，每段不超過上限，內容不缺行', async () => {
    const title = '<&">'.repeat(64);
    const items = Array.from({ length: 30 }, (_, i) => opened(i + 1, { title }));
    const h = harness(world({ updated: [searchPage(items)] }));
    await run(h.env, h.deps);
    expect(h.messages.length).toBeGreaterThan(1);
    for (const { text } of h.messages) {
      expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      expect(text.match(/<a /g)?.length).toBe(text.match(/<\/a>/g)?.length);
    }
    expect(
      h.messages
        .map(({ text }) => text)
        .join('\n')
        .match(/issue 開啟/g),
    ).toHaveLength(30);
  });

  it('splitMessage 在行與行之間切開', () => {
    expect(splitMessage('aaa\nbbb\nccc', 7)).toEqual(['aaa\nbbb', 'ccc']);
  });

  it('splitMessage 預設的上限是 4096 字元', () => {
    const lines = (length: number) => `${'a'.repeat(2000)}\n${'b'.repeat(length - 2001)}`;
    expect(splitMessage(lines(4096))).toHaveLength(1);
    expect(splitMessage(lines(4097))).toHaveLength(2);
  });

  it('splitMessage 的段落可以剛好等於上限，多一個字元就切開', () => {
    expect(splitMessage('aaa\nbbb', 7)).toEqual(['aaa\nbbb']);
    expect(splitMessage('aaa\nbbbb', 7)).toEqual(['aaa', 'bbbb']);
  });

  it('splitMessage 不拆開標題與縮排的狀態', () => {
    expect(splitMessage('aaa\nbbb\n　cc', 7)).toEqual(['aaa', 'bbb\n　cc']);
  });

  it('429 照 retry_after 等待後重試', async () => {
    let calls = 0;
    const h = harness(
      world({
        updated: [searchPage([opened(1)])],
        telegram: () =>
          ++calls === 1
            ? Response.json({ parameters: { retry_after: 7 } }, { status: 429 })
            : Response.json({ ok: true }),
      }),
    );
    await run(h.env, h.deps);
    expect(h.sleeps).toEqual([7000]);
    expect(h.messages).toHaveLength(1);
  });
});

describe('失敗', () => {
  it('發送失敗時不更新時間，下一次補發同一段期間', async () => {
    const w = world({
      updated: [searchPage([opened(1)])],
      telegram: () => new Response('', { status: 400 }),
    });
    const first = harness(w);
    await expect(run(first.env, first.deps)).rejects.toThrow('HTTP 400');
    expect(w.kv.get(STATE_KEY)).toBe(START);

    w.telegram = () => Response.json({ ok: true });
    w.now = NOW + 10 * 3600_000;
    const second = harness(w);
    await run(second.env, second.deps);
    expect(second.requests[0]?.body.variables.since).toBe('2026-12-22T23:55:00Z');
    expect(second.messages[0]?.text).toContain('#1 ');
  });

  it.each([
    ['token 失效', () => new Response('', { status: 401 }), '查詢 GitHub（HTTP 401）'],
    [
      '部分 repo 查詢失敗',
      () =>
        Response.json({
          data: searchPage([opened(1)]),
          errors: [{ type: 'FORBIDDEN', message: 'octo-owner/private-repo' }],
        }),
      '查詢 GitHub（GraphQL FORBIDDEN）',
    ],
    ['回應不是 JSON', () => new Response('<html>'), '查詢 GitHub（回應不是 JSON）'],
    ['連線失敗', () => Promise.reject(new Error('gh-secret')), '查詢 GitHub（連線失敗）'],
  ])('%s：發失敗通知，不更新時間', async (_name, github, reason) => {
    const w = world({ github });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow(reason);
    expect(h.messages.map(({ text }) => text)).toEqual([`⚠️ mailsack 執行失敗：${reason}`]);
    expect(w.kv.get(STATE_KEY)).toBe(START);
  });

  it('5xx 重試兩次後才放棄', async () => {
    const h = harness(world({ github: () => new Response('', { status: 502 }) }));
    await expect(run(h.env, h.deps)).rejects.toThrow('HTTP 502');
    expect(h.requests).toHaveLength(3);
    expect(h.sleeps).toEqual([1000, 2000]);
  });

  it.each([
    [{ GITHUB_LOGIN: 'a b' }, 'GITHUB_LOGIN'],
    [{ GITHUB_LOGIN: '' }, 'GITHUB_LOGIN'],
    [{ TELEGRAM_THREAD_ID: '4x' }, 'TELEGRAM_THREAD_ID'],
  ])('設定無效時不查詢：%o', async (env, name) => {
    const h = harness(world(), env);
    await expect(run(h.env, h.deps)).rejects.toThrow(name);
    expect(h.requests).toEqual([]);
  });

  const limited = (status: number, seconds: string) =>
    new Response('', { status, headers: { 'retry-after': seconds } });

  it('GitHub 429 照 retry-after 等待後重試', async () => {
    let calls = 0;
    const github = () =>
      ++calls === 1 ? limited(429, '60') : Response.json({ data: searchPage([]) });
    const h = harness(world({ github }));
    await run(h.env, h.deps);
    expect(h.sleeps).toEqual([60_000]);
  });

  it.each([
    [429, '61'],
    [403, '30'],
  ])('HTTP %i、retry-after %s 秒時不等待，直接失敗', async (status, seconds) => {
    const w = world({ github: () => limited(status, seconds) });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow(`HTTP ${status}`);
    expect([h.sleeps, h.requests.length, w.kv.get(STATE_KEY)]).toEqual([[], 1, START]);
  });

  it('每個請求都有逾時', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    const signals: unknown[] = [];
    const fetch = (url: string, init: RequestInit) => {
      signals.push(init.signal);
      return h.deps.fetch(url, init);
    };
    await run(h.env, { ...h.deps, fetch });
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it('失敗原因裡的 HTML 符號跳脫', async () => {
    const github = () => Response.json({ errors: [{ type: '<b>' }] });
    const h = harness(world({ github }));
    await expect(run(h.env, h.deps)).rejects.toThrow('GraphQL <b>');
    expect(h.messages[0]?.text).toContain('GraphQL &lt;b&gt;');
  });

  it('未預期的錯誤只留類型，通知、log 與丟出的錯誤都不含原始訊息', async () => {
    const h = harness(world({ github: () => Response.json({ data: { search: null } }) }));
    const failure = await run(h.env, h.deps).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StepError);
    const reason = '未預期的錯誤（TypeError）';
    expect((failure as StepError).message).toBe(reason);
    expect(h.messages.map(({ text }) => text)).toEqual([`⚠️ mailsack 執行失敗：${reason}`]);
    expect(logs).toEqual([`執行失敗：${reason}`]);
  });

  it('log 不含 token、標題與 repo 名稱', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    await run(h.env, h.deps);
    const failing = harness(
      world({
        updated: [searchPage([opened(1)])],
        telegram: () => Promise.reject(new Error('https://api.telegram.org/bottg-secret')),
      }),
    );
    await expect(run(failing.env, failing.deps)).rejects.toThrow('連線失敗');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/secret|標題|alpha/);
  });
});

describe('GitHub token 到期提醒', () => {
  const remind = async (expiresAt: string) => {
    const h = harness(
      world({
        updated: [searchPage([opened(1)])],
        githubHeaders: { 'github-authentication-token-expiration': expiresAt },
      }),
    );
    await run(h.env, h.deps);
    return h.messages[0]?.text ?? '';
  };

  it('剩 14 天以內時提醒', async () => {
    expect(await remind('2027-01-06 14:00:00 UTC')).toContain('剩 14 天到期');
  });

  it('還有 15 天時不提醒', async () => {
    expect(await remind('2027-01-07 14:00:00 UTC')).not.toContain('到期');
  });

  it.each([
    ['2027-01-02 03:04:05 UTC', '2027-01-02T03:04:05.000Z'],
    ['2027-01-02 03:04:05 +0800', '2027-01-01T19:04:05.000Z'],
    ['2027-01-02 03:04:05 -0700', '2027-01-02T10:04:05.000Z'],
  ])('解析 %s', (text, expected) => {
    expect(new Date(parseExpiration(text) ?? 0).toISOString()).toBe(expected);
  });

  it.each([null, '', 'never'])('沒有期限或格式不明：%o', (text) => {
    expect(parseExpiration(text)).toBeUndefined();
  });
});
