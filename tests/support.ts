import type { Env } from '../src/config';
import { STATE_KEY } from '../src/run';

/** 台灣時間 2026-12-23（三）22:00。 */
export const NOW = Date.parse('2026-12-23T14:00:00Z');
export const START = '2026-12-22T23:55:00.000Z';
export const LOGIN = 'octo-owner';

type Json = Record<string, unknown>;

export const user = (login: string) => ({ __typename: 'User', login });
export const bot = (login: string) => ({ __typename: 'Bot', login });

export function comment(at: string, author: Json | null): Json {
  return { __typename: 'IssueComment', createdAt: at, author };
}

export function review(at: string | null, state: string, author: Json, id = 'review-1'): Json {
  return { __typename: 'PullRequestReview', id, submittedAt: at, state, author };
}

/** 撤銷 review(…, id)；那個 review 的 state 要是 DISMISSED。 */
export function dismissal(at: string, previous: string, actor: Json, id = 'review-1'): Json {
  return {
    ...event('ReviewDismissedEvent', at, actor),
    previousReviewState: previous,
    review: { id },
  };
}

export function event(type: string, at: string, actor: Json | null): Json {
  return { __typename: type, createdAt: at, actor };
}

export function timeline(nodes: (Json | null)[], endCursor: string | null = null): Json {
  return { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes };
}

export function item(kind: 'Issue' | 'PullRequest', number: number, fields: Json = {}): Json {
  const repo = (fields.repo as string | undefined) ?? 'octo-owner/alpha';
  const path = kind === 'Issue' ? 'issues' : 'pull';
  return {
    __typename: kind,
    id: `${repo}#${number}`,
    number,
    title: `標題 ${number}`,
    url: `https://github.com/${repo}/${path}/${number}`,
    state: 'OPEN',
    createdAt: '2026-12-01T00:00:00Z',
    author: user('alice'),
    repository: { nameWithOwner: repo, url: `https://github.com/${repo}` },
    timelineItems: timeline([]),
    ...fields,
  };
}

export function searchPage(nodes: (Json | null)[], hasNextPage = false): Json {
  return { search: { pageInfo: { hasNextPage }, nodes } };
}

/** 警示寫成 [嚴重程度, 套件]，total 可以多於列出的數量；ci 是 null 時表示沒有 CI。 */
export function repo(
  name: string,
  list: [string, string][] = [],
  { total = list.length, ci = 'SUCCESS' }: { total?: number; ci?: string | null } = {},
): Json {
  return {
    nameWithOwner: `octo-owner/${name}`,
    url: `https://github.com/octo-owner/${name}`,
    vulnerabilityAlerts: {
      totalCount: total,
      nodes: list.map(([severity, name]) => ({
        securityVulnerability: { severity, package: { name } },
      })),
    },
    defaultBranchRef: { target: { statusCheckRollup: ci && { state: ci } } },
  };
}

export function healthPage(nodes: (Json | null)[], hasNextPage = false): Json {
  return { repositoryOwner: { repositories: { pageInfo: { hasNextPage }, nodes } } };
}

export interface GitHubRequest {
  query: string;
  variables: Record<string, string> & { first: number };
}

export interface World {
  /** 更新過的 issue 與 PR；分頁由 search 決定。 */
  updated: Json[];
  /** 還沒關閉的 PR。 */
  open: Json[];
  openIssues: Json[];
  timelines: Json[];
  /** 各 repo 的安全警示與 CI 狀態，見 repo。 */
  repos: Json[];
  githubHeaders: Record<string, string>;
  /** 回傳 Response 時取代 GitHub 的預設回應。 */
  github?: (request: GitHubRequest) => Response | Promise<Response>;
  telegram: (text: string) => Response | Promise<Response>;
  kv: Map<string, string>;
  now: number;
}

export function world(fields: Partial<World> = {}): World {
  return {
    updated: [searchPage([])],
    open: [searchPage([])],
    openIssues: [searchPage([])],
    timelines: [],
    repos: [],
    githubHeaders: {},
    telegram: () => Response.json({ ok: true }),
    kv: new Map([[STATE_KEY, START]]),
    now: NOW,
    ...fields,
  };
}

interface SearchPage {
  search: { nodes: (Json | null)[] };
}

/**
 * 依 q 的種類與 created 條件回傳一頁，由新到舊，一頁 first 筆。
 * 和 GitHub 對 fine-grained token 的行為相同：沒有 is:issue 或 is:pr 時回傳 0 筆，不報錯。
 */
export function search(all: (Json | null)[], { q = '', first }: GitHubRequest['variables']): Json {
  const kind = { issue: 'Issue', pr: 'PullRequest' }[/ is:(issue|pr) /.exec(q)?.[1] ?? ''];
  const before = Date.parse(/ created:<=(\S+)/.exec(q)?.[1] ?? '9999-12-31T00:00:00Z');
  const created = (node: Json) => Date.parse(node.createdAt as string);
  const found = all
    .filter((node) => node !== null)
    .filter((node) => node.__typename === kind && created(node) <= before)
    .sort((a, b) => created(b) - created(a));
  const empty = all.filter((node) => node === null);
  return searchPage([...found.slice(0, first), ...empty], found.length > first);
}

const nodesOf = (pages: Json[]) =>
  (pages as unknown as SearchPage[]).flatMap(({ search }) => search.nodes);

/** 以假的 GitHub、Telegram 與 KV 組成執行環境，並記下所有請求。 */
export function harness(w: World, env: Partial<Env> = {}) {
  const messages: { text: string; payload: Json; url: string }[] = [];
  const requests: { body: GitHubRequest; headers: Record<string, string> }[] = [];
  const sleeps: number[] = [];
  // 等待與 KV 寫入的先後，KV 只記 key。
  const calls: string[] = [];
  const nextTimeline = (): Json =>
    (w.timelines.length > 1 ? w.timelines.shift() : w.timelines[0]) ?? {};

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string);
    if (url.startsWith('https://api.telegram.org/')) {
      const response = await w.telegram(body.text);
      if (response.ok) {
        messages.push({ text: body.text, payload: body, url });
      }
      return response;
    }
    if (url !== 'https://api.github.com/graphql') {
      throw new Error(`未預期的網址：${url}`);
    }
    requests.push({ body, headers: init.headers as Record<string, string> });
    if (w.github) {
      return w.github(body);
    }
    const name = /query (\w+)/.exec(body.query)?.[1];
    const data =
      name === 'Updated'
        ? search(nodesOf(w.updated), body.variables)
        : name === 'Open'
          ? search(nodesOf([...w.openIssues, ...w.open]), body.variables)
          : name === 'Health'
            ? healthPage(w.repos)
            : nextTimeline();
    return Response.json({ data }, { headers: w.githubHeaders });
  };

  const state = {
    get: async (key: string) => w.kv.get(key) ?? null,
    put: async (key: string, value: string) => {
      calls.push(`put ${key}`);
      w.kv.set(key, value);
    },
    delete: async (key: string) => {
      w.kv.delete(key);
    },
  } as unknown as KVNamespace;

  return {
    env: {
      STATE: state,
      GITHUB_LOGIN: LOGIN,
      GITHUB_TOKEN: 'gh-secret',
      TELEGRAM_BOT_TOKEN: 'tg-secret',
      TELEGRAM_CHAT_ID: '-100',
      TELEGRAM_THREAD_ID: '42',
      ...env,
    } satisfies Env,
    deps: {
      now: w.now,
      fetch,
      sleep: async (ms: number) => {
        calls.push(`sleep ${ms}`);
        sleeps.push(ms);
      },
    },
    messages,
    requests,
    sleeps,
    calls,
  };
}

/** 去掉 HTML 標籤，只比對看得到的文字。 */
export const visible = (html: string) => html.replace(/<[^>]+>/g, '');

/** 切成各行；縮排的行接續上一行，不切開。 */
export const ITEM_BREAK = /\n(?!\u3000)/;
