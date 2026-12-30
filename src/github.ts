import { StepError } from './errors';
import { type Fetch, fetchWithRetry, type Sleep } from './retry';

export interface Actor {
  login: string;
  isBot: boolean;
}

export type ActivityType =
  | 'opened'
  | 'reopened'
  | 'ready'
  | 'merged'
  | 'closed'
  | 'comment'
  | 'approved'
  | 'changesRequested'
  | 'reviewed'
  | 'dismissed';

export interface Activity {
  type: ActivityType;
  at: number;
  actor: Actor;
}

export type Kind = 'issue' | 'pr';

export interface Item {
  kind: Kind;
  repo: string;
  repoUrl: string;
  number: number;
  title: string;
  url: string;
  author: Actor;
  /** 依時間排序，第一個是 opened；早於查詢起點的事件不一定在內。 */
  activities: Activity[];
}

/** 別人開的、還沒關閉的 issue 或 PR。 */
export interface OpenItem {
  kind: Kind;
  repo: string;
  repoUrl: string;
  number: number;
  title: string;
  url: string;
  author: Actor;
  createdAt: number;
}

/** 由重到輕。 */
export const SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** 一個 repo 還沒處理的 Dependabot 警示。 */
export interface RepoAlerts extends RepoRef {
  /** 可能多於 severities 的合計：只讀取前幾個警示的內容。 */
  total: number;
  severities: Partial<Record<Severity, number>>;
  packages: string[];
}

export interface RepoRef {
  repo: string;
  repoUrl: string;
}

/** 名下 repo 的狀態，和時間範圍無關。 */
export interface Health {
  /** 嚴重的在前；取不到時是 undefined。 */
  alerts: RepoAlerts[] | undefined;
  /** 預設分支最新 commit 的檢查失敗的 repo。 */
  failing: RepoRef[];
  /** 讀不到 CI 狀態的 repo 數。 */
  unreadable: number;
  truncated: boolean;
}

export interface SearchResult<T> {
  items: T[];
  /** items 或其中的事件不完整：超過一次能查的數量，或事件讀到一半取不到。 */
  truncated: boolean;
}

interface RawActor {
  __typename: string;
  login: string;
}

interface RawEvent {
  __typename: string;
  createdAt?: string;
  submittedAt?: string | null;
  /** id 與 state 只有 PullRequestReview 有；撤銷後 state 是 DISMISSED。 */
  id?: string;
  state?: string;
  /** 以下兩欄只有 ReviewDismissedEvent 有。 */
  previousReviewState?: string;
  review?: { id: string } | null;
  author?: RawActor | null;
  actor?: RawActor | null;
}

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface RawTimeline {
  pageInfo: PageInfo;
  nodes: (RawEvent | null)[];
}

interface RawItem {
  __typename: 'Issue' | 'PullRequest';
  id: string;
  number: number;
  title: string;
  url: string;
  state: string;
  createdAt: string;
  author: RawActor | null;
  repository: { nameWithOwner: string; url: string };
  timelineItems: RawTimeline;
}

interface RawOpenItem {
  id: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  author: RawActor | null;
  repository: { nameWithOwner: string; url: string };
}

type Variables = Record<string, string | number>;

interface RawError {
  type?: string;
  path?: (string | number)[];
}

interface SearchPage<T> {
  search: { pageInfo: Pick<PageInfo, 'hasNextPage'>; nodes: (T | null)[] };
}

const API_URL = 'https://api.github.com/graphql';

interface RawHealth {
  repositoryOwner: {
    repositories: {
      pageInfo: Pick<PageInfo, 'hasNextPage'>;
      nodes: ({
        nameWithOwner: string;
        url: string;
        vulnerabilityAlerts: {
          totalCount: number;
          nodes: ({
            securityVulnerability: { severity: string; package: { name: string } } | null;
          } | null)[];
        } | null;
        defaultBranchRef: {
          target: { statusCheckRollup?: { state: string } | null } | null;
        } | null;
      } | null)[];
    };
  } | null;
}

export interface QueryLimits {
  /** 每種搜尋一頁幾筆，GitHub 最多 100。 */
  pageSize: number;
  searchPages: number;
  /** 搜尋結果裡，每個項目附上幾個事件。 */
  events: number;
  /** 事件超過 events 的項目，合計再查幾次。 */
  timelineRequests: number;
  /** 每個 repo 讀取幾個安全警示的內容，其餘只算數量。 */
  alerts: number;
}

/** 查詢的數量由外人決定，所以限制分頁，請求數才不會超過 Worker 的上限。 */
export const FULL_LIMITS: QueryLimits = {
  pageSize: 100,
  searchPages: 5,
  events: 50,
  timelineRequests: 8,
  alerts: 20,
};

/** 先前的執行中途被終止時使用，處理資料的 CPU 時間才不會再超過 Worker 的上限。 */
export const REDUCED_LIMITS: QueryLimits = {
  pageSize: 25,
  searchPages: 1,
  events: 5,
  timelineRequests: 0,
  alerts: 5,
};

// GraphQL 拒絕不屬於該型別的 fragment，所以 issue 與 PR 分開寫。
const ISSUE_EVENTS = ['ClosedEvent', 'ReopenedEvent'];
const PULL_EVENTS = [...ISSUE_EVENTS, 'MergedEvent', 'ReadyForReviewEvent'];

const timelineFields = (events: string[], reviews = '') => `
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on IssueComment { createdAt author { __typename login } }
    ${reviews}
    ${events.map((type) => `... on ${type} { createdAt actor { __typename login } }`).join('\n    ')}
  }`;

const ISSUE_TIMELINE = {
  types: '[ISSUE_COMMENT, CLOSED_EVENT, REOPENED_EVENT]',
  fields: timelineFields(ISSUE_EVENTS),
};

const PULL_TIMELINE = {
  types:
    '[ISSUE_COMMENT, PULL_REQUEST_REVIEW, REVIEW_DISMISSED_EVENT, CLOSED_EVENT, REOPENED_EVENT, MERGED_EVENT, READY_FOR_REVIEW_EVENT]',
  fields: timelineFields(
    PULL_EVENTS,
    `... on PullRequestReview { id submittedAt state author { __typename login } }
    ... on ReviewDismissedEvent { createdAt previousReviewState review { id } actor { __typename login } }`,
  ),
};

const itemFields = ({ types, fields }: typeof ISSUE_TIMELINE) => `
  id number title url state createdAt
  author { __typename login }
  repository { nameWithOwner url }
  timelineItems(since: $since, first: $events, itemTypes: ${types}) {${fields}}`;

const UPDATED_QUERY = `
query Updated($q: String!, $first: Int!, $since: DateTime!, $events: Int!) {
  search(query: $q, type: ISSUE, first: $first) {
    pageInfo { hasNextPage }
    nodes {
      __typename
      ... on Issue {${itemFields(ISSUE_TIMELINE)}}
      ... on PullRequest {${itemFields(PULL_TIMELINE)}}
    }
  }
}`;

const TIMELINE_QUERY = `
query Timeline($id: ID!, $since: DateTime!, $after: String) {
  node(id: $id) {
    ... on Issue {
      timelineItems(since: $since, first: 100, after: $after, itemTypes: ${ISSUE_TIMELINE.types}) {${ISSUE_TIMELINE.fields}}
    }
    ... on PullRequest {
      timelineItems(since: $since, first: 100, after: $after, itemTypes: ${PULL_TIMELINE.types}) {${PULL_TIMELINE.fields}}
    }
  }
}`;

const OPEN_FIELDS =
  'id number title url createdAt author { __typename login } repository { nameWithOwner url }';

const OPEN_QUERY = `
query Open($q: String!, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first) {
    pageInfo { hasNextPage }
    nodes {
      ... on Issue { ${OPEN_FIELDS} }
      ... on PullRequest { ${OPEN_FIELDS} }
    }
  }
}`;

// 只查一頁，請求數才不會超過 Worker 的上限。
const HEALTH_QUERY = `
query Health($login: String!, $alerts: Int!) {
  repositoryOwner(login: $login) {
    repositories(first: 100, ownerAffiliations: OWNER, isArchived: false, orderBy: { field: PUSHED_AT, direction: DESC }) {
      pageInfo { hasNextPage }
      nodes {
        nameWithOwner url
        vulnerabilityAlerts(first: $alerts, states: OPEN) {
          totalCount
          nodes { securityVulnerability { severity package { name } } }
        }
        defaultBranchRef { target { ... on Commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

export class GitHubClient {
  /** token 的到期時間；token 沒有期限或還沒發出請求時是 undefined。 */
  tokenExpiresAt: number | undefined;

  /** 所有項目共用。 */
  private timelineRequestsLeft: number;

  constructor(
    private readonly token: string,
    private readonly fetch: Fetch,
    private readonly sleep: Sleep,
    private readonly limits: QueryLimits,
  ) {
    this.timelineRequestsLeft = limits.timelineRequests;
  }

  /** login 名下所有 repo 在 since 之後更新過的 issue 與 PR。 */
  async updatedItems(login: string, since: number): Promise<SearchResult<Item>> {
    const sinceText = isoSeconds(since);
    const raws: RawItem[] = [];
    let truncated = false;
    // 用 fine-grained token 搜尋時，沒有 is:issue 或 is:pr 會得到 0 筆而不報錯，所以分兩次查。
    for (const kind of ['issue', 'pr']) {
      const result = await this.search<RawItem>(
        UPDATED_QUERY,
        `user:${login} is:${kind} updated:>=${sinceText}`,
        { since: sinceText, events: this.limits.events },
      );
      raws.push(...result.items);
      truncated ||= result.truncated;
    }
    const items: Item[] = [];
    for (const raw of raws) {
      const { events, complete } = await this.timeline(raw, sinceText);
      items.push(parseItem(raw, events));
      truncated ||= !complete;
    }
    return { items, truncated };
  }

  /** login 名下的 repo 裡，別人開的、還沒關閉的項目，由新到舊。封存的 repo 無法處理，不列。 */
  async openItems(login: string, kind: Kind): Promise<SearchResult<OpenItem>> {
    const { items, truncated } = await this.search<RawOpenItem>(
      OPEN_QUERY,
      `user:${login} is:${kind} is:open archived:false -author:${login}`,
    );
    return {
      items: items.map((raw) => ({
        kind,
        repo: raw.repository.nameWithOwner,
        repoUrl: raw.repository.url,
        number: raw.number,
        title: raw.title,
        url: raw.url,
        author: parseActor(raw.author),
        createdAt: Date.parse(raw.createdAt),
      })),
      truncated,
    };
  }

  /**
   * login 名下的 repo 的安全警示與 CI 狀態。封存的 repo 不列。
   * 超過 100 個 repo 時只查最近更新的，truncated 是 true。
   */
  async health(login: string, maxAttempts: number): Promise<Health> {
    const { data, errors } = await this.request<RawHealth>(
      HEALTH_QUERY,
      { login, alerts: this.limits.alerts },
      maxAttempts,
    );
    const repositories = data?.repositoryOwner?.repositories;
    if (!repositories) {
      throw graphqlError(errors) ?? new StepError('github', 'noData');
    }
    const nodes = repositories.nodes.filter((node) => node !== null);
    // token 的權限不足時，GitHub 可能只有部分欄位是 null，其餘照常使用。
    const readable = nodes.every(({ vulnerabilityAlerts }) => vulnerabilityAlerts);
    // 沒有 CI 的 repo 也是 null，只有附上錯誤的才是讀不到。
    const unreadable = errors.filter(({ path }) => path?.includes('defaultBranchRef')).length;
    return {
      alerts: readable
        ? nodes
            .map(parseAlerts)
            .filter(({ total }) => total > 0)
            .sort(compareAlerts)
        : undefined,
      failing: nodes
        .filter(({ defaultBranchRef }) => FAILED.has(rollup(defaultBranchRef)?.state ?? ''))
        .map(({ nameWithOwner, url }) => ({ repo: nameWithOwner, repoUrl: url }))
        .sort((a, b) => a.repo.localeCompare(b.repo)),
      unreadable,
      truncated:
        repositories.pageInfo.hasNextPage ||
        nodes.length < repositories.nodes.length ||
        (readable && errors.length > unreadable),
    };
  }

  /**
   * 由新到舊讀取。GitHub 的搜尋游標是位移，分頁期間有項目離開結果時會跳過後面的項目，
   * 所以每一頁改從前一頁最後一筆的建立時間查起。
   */
  private async search<T extends { id: string; createdAt: string }>(
    query: string,
    conditions: string,
    variables: Variables = {},
  ): Promise<SearchResult<T>> {
    // 建立時間相同的項目會出現在前後兩頁，所以依 id 去重。
    const found = new Map<string, T>();
    let q = `${conditions} sort:created-desc`;
    let oldest: string | undefined;
    for (let page = 0; page < this.limits.searchPages; page++) {
      const { search } = await this.query<SearchPage<T>>(query, {
        ...variables,
        q,
        first: this.limits.pageSize,
      });
      const nodes = search.nodes.filter((node) => node !== null);
      for (const node of nodes) {
        found.set(node.id, node);
      }
      if (!search.pageInfo.hasNextPage) {
        return { items: [...found.values()], truncated: false };
      }
      const last = nodes.at(-1)?.createdAt;
      // 整頁都是同一秒建立的，無法再往前查。
      if (!last || last === oldest) {
        break;
      }
      oldest = last;
      q = `${conditions} created:<=${last} sort:created-desc`;
    }
    return { items: [...found.values()], truncated: true };
  }

  private async timeline(
    raw: RawItem,
    since: string,
  ): Promise<{ events: RawEvent[]; complete: boolean }> {
    const events = [...raw.timelineItems.nodes];
    let after = nextCursor(raw.timelineItems.pageInfo);
    while (after && this.timelineRequestsLeft > 0) {
      this.timelineRequestsLeft--;
      const { node } = await this.query<{ node: { timelineItems: RawTimeline } | null }>(
        TIMELINE_QUERY,
        { id: raw.id, since, after },
      );
      if (!node) {
        break;
      }
      events.push(...node.timelineItems.nodes);
      after = nextCursor(node.timelineItems.pageInfo);
    }
    return { events: events.filter((event) => event !== null), complete: after === null };
  }

  /** 部分 repo 查詢失敗時 GitHub 仍回應 200 並附上其餘資料；當成失敗，才不會漏掉那些 repo。 */
  private async query<T>(query: string, variables: Variables): Promise<T> {
    const { data, errors } = await this.request<T>(query, variables);
    const error = graphqlError(errors);
    if (error) {
      throw error;
    }
    if (!data) {
      throw new StepError('github', 'noData');
    }
    return data;
  }

  private async request<T>(
    query: string,
    variables: Variables,
    maxAttempts?: number,
  ): Promise<{ data: T | undefined; errors: RawError[] }> {
    const response = await fetchWithRetry(
      this.fetch,
      this.sleep,
      API_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'mailsack',
        },
        body: JSON.stringify({ query, variables }),
      },
      async (r) => parseSeconds(r.headers.get('retry-after')),
      maxAttempts,
    );
    if (!response) {
      throw new StepError('github', 'connection');
    }
    this.tokenExpiresAt = parseExpiration(
      response.headers.get('github-authentication-token-expiration'),
    );
    if (!response.ok) {
      throw new StepError('github', 'verbatim', `HTTP ${response.status}`);
    }
    let body: { data?: T | null; errors?: RawError[] };
    try {
      body = await response.json();
    } catch {
      throw new StepError('github', 'notJson');
    }
    return { data: body.data ?? undefined, errors: body.errors ?? [] };
  }
}

function graphqlError([error]: RawError[]): StepError | undefined {
  if (!error) {
    return undefined;
  }
  return error.type
    ? new StepError('github', 'verbatim', `GraphQL ${error.type}`)
    : new StepError('github', 'graphqlError');
}

function nextCursor(page: PageInfo): string | null {
  return page.hasNextPage ? page.endCursor : null;
}

function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

function parseSeconds(value: string | null): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** 格式是 `2027-01-02 03:04:05 UTC` 或 `2027-01-02 03:04:05 +0800`。 */
export function parseExpiration(value: string | null): number | undefined {
  const match = value?.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (?:UTC|([+-]\d\d):?(\d\d))$/);
  if (!match) {
    return undefined;
  }
  const [, date, time, hours, minutes] = match;
  return Date.parse(`${date}T${time}${hours ? `${hours}:${minutes}` : 'Z'}`);
}

/** 帳號已刪除時 GitHub 回傳 null，網頁上顯示為 ghost。 */
function parseActor(raw: RawActor | null | undefined): Actor {
  return raw
    ? { login: raw.login, isBot: raw.__typename === 'Bot' }
    : { login: 'ghost', isBot: false };
}

const REVIEW_TYPES: Record<string, ActivityType> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changesRequested',
  COMMENTED: 'reviewed',
};

const EVENT_TYPES: Record<string, ActivityType> = {
  IssueComment: 'comment',
  ClosedEvent: 'closed',
  ReopenedEvent: 'reopened',
  MergedEvent: 'merged',
  ReadyForReviewEvent: 'ready',
  ReviewDismissedEvent: 'dismissed',
};

/** dismissed 是被撤銷的 review 的 id 與撤銷前的狀態。 */
function parseEvent(
  raw: RawEvent,
  dismissed: Map<string | undefined, string | undefined>,
): Activity | undefined {
  const review = raw.__typename === 'PullRequestReview';
  const state = dismissed.get(raw.id) ?? raw.state ?? '';
  const type = review ? REVIEW_TYPES[state] : EVENT_TYPES[raw.__typename];
  const at = Date.parse((review ? raw.submittedAt : raw.createdAt) ?? '');
  if (!type || Number.isNaN(at)) {
    return undefined;
  }
  return { type, at, actor: parseActor(raw.actor ?? raw.author) };
}

type RawRepoHealth = NonNullable<
  NonNullable<RawHealth['repositoryOwner']>['repositories']['nodes'][number]
>;

const FAILED: ReadonlySet<string> = new Set(['FAILURE', 'ERROR']);

function rollup(branch: RawRepoHealth['defaultBranchRef']) {
  return branch?.target?.statusCheckRollup;
}

function parseAlerts({ nameWithOwner, url, vulnerabilityAlerts }: RawRepoHealth): RepoAlerts {
  const severities: RepoAlerts['severities'] = {};
  const packages = new Set<string>();
  for (const alert of vulnerabilityAlerts?.nodes ?? []) {
    const raw = alert?.securityVulnerability;
    const severity = SEVERITIES.find((name) => name === raw?.severity.toLowerCase());
    if (raw && severity) {
      severities[severity] = (severities[severity] ?? 0) + 1;
      packages.add(raw.package.name);
    }
  }
  return {
    repo: nameWithOwner,
    repoUrl: url,
    total: vulnerabilityAlerts?.totalCount ?? 0,
    severities,
    packages: [...packages],
  };
}

function compareAlerts(a: RepoAlerts, b: RepoAlerts): number {
  for (const severity of SEVERITIES) {
    const difference = (b.severities[severity] ?? 0) - (a.severities[severity] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return a.repo.localeCompare(b.repo);
}

function parseItem(raw: RawItem, events: RawEvent[]): Item {
  const dismissed = new Map<string | undefined, string | undefined>();
  for (const { review, previousReviewState } of events) {
    if (review) {
      dismissed.set(review.id, previousReviewState);
    }
  }
  const activities = events
    .map((event) => parseEvent(event, dismissed))
    .filter((activity) => activity !== undefined)
    .sort((a, b) => a.at - b.at);
  // 合併 PR 時 GitHub 同時記一個 ClosedEvent；合併後不能再關閉，所以最後一個就是它。
  if (raw.state === 'MERGED') {
    const index = activities.findLastIndex((activity) => activity.type === 'closed');
    if (index >= 0) {
      activities.splice(index, 1);
    }
  }
  const author = parseActor(raw.author);
  return {
    kind: raw.__typename === 'Issue' ? 'issue' : 'pr',
    repo: raw.repository.nameWithOwner,
    repoUrl: raw.repository.url,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author,
    activities: [{ type: 'opened', at: Date.parse(raw.createdAt), actor: author }, ...activities],
  };
}
