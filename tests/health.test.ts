import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config';
import { TEXTS } from '../src/i18n';
import { RUNNING_KEY, run, STATE_KEY } from '../src/run';
import {
  type GitHubRequest,
  harness,
  healthPage,
  ITEM_BREAK,
  item,
  repo,
  search,
  searchPage,
  visible,
  type World,
  world,
} from './support';

const errors: string[] = [];
beforeEach(() => {
  errors.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args.join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const NOW = Date.parse('2026-12-23T00:00:00Z');
const START = '2026-12-22T13:55:00.000Z';
const TITLE = 'Issue 與 PR 彙整　12/23 08:00';

async function morning(fields: Partial<World>, env: Partial<Env> = {}) {
  const w = world({ now: NOW, kv: new Map([[STATE_KEY, START]]), ...fields });
  const h = harness(w, env);
  await run(h.env, h.deps);
  const lines = h.messages.flatMap(({ text }) => visible(text).split(ITEM_BREAK)).filter(Boolean);
  return { h, w, lines };
}

/** 只取代安全警示的回應，其他查詢照常。 */
const replying = (response: () => Response) => (request: GitHubRequest) =>
  request.query.includes('query Health') ? response() : Response.json({ data: searchPage([]) });

describe('安全警示', () => {
  it('當天第一次列出，嚴重的 repo 在前，沒有警示的不列', async () => {
    const { h, lines } = await morning({
      repos: [
        repo('clean', []),
        repo('minor', [
          ['LOW', 'a'],
          ['MODERATE', 'b'],
          ['MODERATE', 'b'],
        ]),
        repo('urgent', [
          ['HIGH', 'lodash'],
          ['CRITICAL', 'axios'],
        ]),
      ],
    });
    expect(lines).toEqual([
      TITLE,
      '沒有新動態',
      '安全警示（5）',
      '• urgent：嚴重 1 個、高 1 個（lodash、axios）',
      '• minor：中 2 個、低 1 個（a、b）',
    ]);
    expect(h.messages[0]?.text).toContain(
      '<a href="https://github.com/octo-owner/urgent/security/dependabot">urgent</a>',
    );
  });

  it('排在未處理的項目後面', async () => {
    const { lines } = await morning({
      open: [searchPage([item('PullRequest', 3)])],
      repos: [repo('alpha', [['LOW', 'a']])],
    });
    expect(lines.slice(-2)).toEqual(['安全警示（1）', '• alpha：低 1 個（a）']);
    expect(lines).toContain('未處理（1）');
  });

  it('當天第二次不查詢也不發送', async () => {
    const { h } = await morning({
      now: Date.parse('2026-12-23T14:00:00Z'),
      kv: new Map([[STATE_KEY, '2026-12-22T23:55:00.000Z']]),
      repos: [repo('alpha', [['HIGH', 'a']])],
    });
    expect(h.messages).toEqual([]);
    expect(h.requests.some(({ body }) => body.query.includes('query Health'))).toBe(false);
  });

  it('警示與套件太多時只寫數量', async () => {
    const list = ['a', 'b', 'c', 'd', 'e'].map((name): [string, string] => ['HIGH', name]);
    const { lines } = await morning({ repos: [repo('alpha', list, { total: 30 })] });
    expect(lines.slice(-2)).toEqual([
      '安全警示（30）',
      '• alpha：高 5 個、其他 25 個（a、b、c 等 5 個套件）',
    ]);
  });

  it('repo 太多時列出最嚴重的 20 個', async () => {
    const repos = Array.from({ length: 22 }, (_, i) =>
      repo(`repo-${String(i).padStart(2, '0')}`, [[i === 21 ? 'CRITICAL' : 'LOW', 'a']]),
    );
    const { lines } = await morning({ repos });
    expect(lines.filter((line) => line.startsWith('• '))).toHaveLength(20);
    expect(lines[3]).toBe('• repo-21：嚴重 1 個（a）');
    expect(lines.at(-1)).toBe('…另外 2 個 repo 沒有列出');
  });

  it('套件名稱跳脫 HTML', async () => {
    const { h } = await morning({ repos: [repo('alpha', [['HIGH', '<b>x</b>']])] });
    expect(h.messages[0]?.text).toContain('（&lt;b&gt;x&lt;/b&gt;）');
  });

  it('超過 100 個 repo 時註明不完整', async () => {
    const page = healthPage([repo('alpha', [['HIGH', 'a']])], true);
    const { lines } = await morning({ github: replying(() => Response.json({ data: page })) });
    expect(lines.at(-1)).toBe('⚠️ 項目或留言太多，或有資料取不到，這次的內容不完整');
  });

  it('縮小查詢範圍時，每個 repo 讀取較少的警示', async () => {
    const limitOf = async (kv: Map<string, string>) => {
      const { h } = await morning({ kv });
      const request = h.requests.find(({ body }) => body.query.includes('query Health'));
      const variables: Record<string, unknown> = request?.body.variables ?? {};
      return variables.alerts;
    };
    const normal = new Map([[STATE_KEY, START]]);
    expect(await limitOf(new Map([...normal, [RUNNING_KEY, START]]))).toBe(5);
    expect(await limitOf(normal)).toBe(20);
  });

  it('英文訊息', async () => {
    const { lines } = await morning(
      {
        repos: [
          repo(
            'alpha',
            [
              ['HIGH', 'a'],
              ['HIGH', 'b'],
              ['LOW', 'c'],
              ['LOW', 'd'],
            ],
            { total: 6 },
          ),
        ],
      },
      { LOCALE: 'en' },
    );
    expect(lines.slice(-2)).toEqual([
      'Security alerts (6)',
      '• alpha: 2 high, 2 low, 2 more (a, b, c and 1 other package)',
    ]);
    expect([TEXTS.en.hiddenRepos(1), TEXTS.en.hiddenRepos(2)]).toEqual([
      '…1 more repository not listed',
      '…2 more repositories not listed',
    ]);
  });
});

describe('CI 失敗', () => {
  it('列出預設分支最新 commit 檢查失敗的 repo，其他狀態不列', async () => {
    const states = ['FAILURE', 'ERROR', 'SUCCESS', 'PENDING', 'EXPECTED', null];
    const repos = states.map((ci) => repo(`repo-${ci}`, [], { ci }));
    // 空的 repo 沒有預設分支。
    const empty = { ...repo('empty'), defaultBranchRef: null };
    const { h, lines } = await morning({ repos: [...repos, empty] });
    expect(lines).toEqual([TITLE, '沒有新動態', 'CI 失敗（2）', '• repo-ERROR', '• repo-FAILURE']);
    expect(h.messages[0]?.text).toContain(
      '<a href="https://github.com/octo-owner/repo-ERROR/actions">repo-ERROR</a>',
    );
    expect(errors).toEqual([]);
  });

  it('排在安全警示後面', async () => {
    const { lines } = await morning({ repos: [repo('alpha', [['LOW', 'a']], { ci: 'FAILURE' })] });
    expect(lines.slice(2)).toEqual([
      '安全警示（1）',
      '• alpha：低 1 個（a）',
      'CI 失敗（1）',
      '• alpha',
    ]);
  });

  it('太多時只列 20 個', async () => {
    const repos = Array.from({ length: 21 }, (_, i) => repo(`repo-${i}`, [], { ci: 'FAILURE' }));
    const { lines } = await morning({ repos });
    expect(lines.filter((line) => line.startsWith('• '))).toHaveLength(20);
    expect(lines.at(-1)).toBe('…另外 1 個 repo 沒有列出');
  });

  it('英文訊息', async () => {
    const { lines } = await morning(
      { repos: [repo('alpha', [], { ci: 'FAILURE' })] },
      { LOCALE: 'en' },
    );
    expect(lines.slice(-2)).toEqual(['Failing CI (1)', '• alpha']);
  });

  it('部分 repo 讀不到時，其他照常列出，log 只寫數量', async () => {
    const hidden = { ...repo('secret-repo'), defaultBranchRef: { target: null } };
    const data = healthPage([hidden, repo('alpha', [['HIGH', 'a']], { ci: 'FAILURE' })]);
    const path = ['repositoryOwner', 'repositories', 'nodes', 0, 'defaultBranchRef', 'target'];
    const { lines } = await morning({
      github: replying(() => Response.json({ data, errors: [{ type: 'FORBIDDEN', path }] })),
    });
    expect(lines.slice(2)).toEqual([
      '安全警示（1）',
      '• alpha：高 1 個（a）',
      'CI 失敗（1）',
      '• alpha',
    ]);
    expect(errors).toEqual(['1 個 repo 讀不到 CI 狀態']);
  });
});

describe('取不到', () => {
  const secret = { ...repo('secret-repo'), vulnerabilityAlerts: null };
  const CHECK = '。每次都出現時，確認 GitHub token 有 Dependabot alerts 的讀取權限';

  it.each<[string, () => Response]>([
    ['整個查詢回傳錯誤', () => Response.json({ errors: [{ type: 'FORBIDDEN' }], data: null })],
    ['找不到帳號', () => Response.json({ data: { repositoryOwner: null } })],
    ['GitHub 一直失敗', () => new Response('', { status: 502 })],
  ])('%s時註明，其他內容照常發送，時間照常前進', async (_name, response) => {
    const reply = replying(response);
    const open = searchPage([item('PullRequest', 3)]);
    const github = (request: GitHubRequest) =>
      request.variables.q?.includes('is:pr is:open')
        ? Response.json({ data: open })
        : reply(request);
    const { h, w, lines } = await morning({ github });
    expect(lines).toContain('未處理（1）');
    expect(lines.at(-1)).toBe(`⚠️ 這次取不到安全警示與 CI 狀態${CHECK}`);
    expect(h.messages).toHaveLength(1);
    expect(w.kv.get(STATE_KEY)).toBe('2026-12-22T23:55:00.000Z');
    expect(errors.join()).toContain('取不到安全警示與 CI 狀態：查詢 GitHub');
  });

  it('只有安全警示取不到時，照常列出 CI 失敗的 repo', async () => {
    const data = healthPage([secret, repo('alpha', [], { ci: 'FAILURE' })]);
    const type = 'FORBIDDEN';
    const path = ['repositoryOwner', 'repositories', 'nodes', 0, 'vulnerabilityAlerts'];
    const { lines } = await morning({
      github: replying(() => Response.json({ data, errors: [{ type, path }] })),
    });
    expect(lines.slice(2)).toEqual(['CI 失敗（1）', '• alpha', `⚠️ 這次取不到安全警示${CHECK}`]);
    expect(errors).toEqual(['讀不到安全警示']);
  });

  it.each([
    [
      '警示的內容',
      ['repositoryOwner', 'repositories', 'nodes', 0, 'vulnerabilityAlerts', 'nodes', 0],
    ],
    ['沒有位置的', undefined],
  ])('GitHub 附上%s錯誤時，列出讀得到的並註明不完整', async (_name, path) => {
    const partial = repo('alpha', [['HIGH', 'a']], { total: 2 });
    const data = healthPage([partial]);
    const { lines } = await morning({
      github: replying(() => Response.json({ data, errors: [{ type: 'INTERNAL', path }] })),
    });
    expect(lines.slice(2)).toEqual([
      '安全警示（2）',
      '• alpha：高 1 個、其他 1 個（a）',
      '⚠️ 項目或留言太多，或有資料取不到，這次的內容不完整',
    ]);
  });

  it('整個 repo 取不到時註明不完整', async () => {
    const data = healthPage([null, repo('alpha', [], { ci: 'FAILURE' })]);
    const { lines } = await morning({ github: replying(() => Response.json({ data })) });
    expect(lines.at(-1)).toBe('⚠️ 項目或留言太多，或有資料取不到，這次的內容不完整');
  });

  it('前面的查詢重試太多次時略過，留下發送訊息的請求數', async () => {
    const requests: string[] = [];
    const pages = Array.from({ length: 4 }, (_, page) =>
      Array.from({ length: 100 }, (_, i) =>
        item('PullRequest', page * 100 + i + 1, {
          createdAt: new Date(Date.parse(START) - (page * 100 + i) * 1000).toISOString(),
        }),
      ),
    ).flat();
    const { h, lines } = await morning({
      github: (request) => {
        requests.push(request.query);
        // 每個查詢都失敗兩次才成功。
        if (requests.length % 3 !== 0) {
          return new Response('', { status: 502 });
        }
        const kind = request.variables.q?.includes('is:pr') ? pages : [];
        return Response.json({ data: search(kind, request.variables) });
      },
    });
    expect(requests.some((query) => query.includes('query Health'))).toBe(false);
    expect(h.messages.length).toBeGreaterThan(0);
    expect(lines.at(-1)).toBe(`⚠️ 這次取不到安全警示與 CI 狀態${CHECK}`);
  });

  it('沒有其他內容時不只為了這件事發送', async () => {
    const { h } = await morning({ github: replying(() => new Response('', { status: 403 })) });
    expect(h.messages).toEqual([]);
  });
});
