import type { ActivityType, Kind, Severity } from './github';

export type Step =
  'settings' | 'readState' | 'writeState' | 'github' | 'telegram' | 'request' | 'unexpected';

/** 失敗的原因。subject 是設定名稱、HTTP 狀態等不翻譯的內容。 */
export type Reason =
  | 'verbatim'
  | 'connection'
  | 'invalidLogin'
  | 'invalidThreadId'
  | 'invalidLocale'
  | 'invalidTimeZone'
  | 'invalidTime'
  | 'startNotSaved'
  | 'willResend'
  | 'runningNotSaved'
  | 'notJson'
  | 'graphqlError'
  | 'noData'
  | 'tooManyRequests';

/** 訊息的所有文字。回傳純文字，由呼叫端跳脫 HTML。 */
export interface Texts {
  title: string;
  nothingNew: string;
  /** 接在 repo 名稱後面。 */
  colon: string;
  activities: Record<Exclude<ActivityType, 'comment'>, string>;
  comments(count: number): string;
  /** names 可能只是 total 個帳號裡的前幾個。 */
  item(kind: Kind, actions: string[], names: string[], total: number): string;
  botPulls(login: string, opened: number, open: number): string;
  hidden(count: number): string;
  pendingTitle(total: number): string;
  pendingItem(repo: string, kind: Kind, login: string, days: number): string;
  pendingBot(login: string, kind: Kind, count: number): string;
  hiddenPending(count: number): string;
  alertsTitle(total: number): string;
  /** unlisted 是沒有讀取內容的警示數；packages 可能只是 packageCount 個套件裡的前幾個。 */
  alerts(
    severities: [Severity, number][],
    unlisted: number,
    packages: string[],
    packageCount: number,
  ): string;
  failingTitle(total: number): string;
  hiddenRepos(count: number): string;
  /** all 是連同 CI 狀態都取不到。 */
  unavailable(all: boolean): string;
  tooLong: string;
  interrupted: string;
  incomplete(missed: boolean): string;
  tokenExpires(days: number): string;
  failure(step: Step, reason: Reason, subject: string): string;
  /** reason 是 failure 的結果。 */
  failed(reason: string): string;
}

const KINDS: Record<Kind, string> = { issue: 'issue', pr: 'PR' };

const ZH_STEPS: Record<Step, string> = {
  settings: '讀取設定',
  readState: '讀取 KV',
  writeState: '寫入 KV',
  github: '查詢 GitHub',
  telegram: '發送 Telegram',
  request: '送出請求',
  unexpected: '未預期的錯誤',
};

const ZH_REASONS: Record<Reason, string> = {
  verbatim: '',
  connection: '連線失敗',
  invalidLogin: ' 不是有效的帳號',
  invalidThreadId: ' 不是正整數',
  invalidLocale: ' 不是支援的語言',
  invalidTimeZone: ' 不是有效的時區名稱',
  invalidTime: ' 不是有效的時間',
  startNotSaved: '無法記下起點',
  willResend: '下次會重發這次的內容',
  runningNotSaved: '無法記下執行狀態',
  notJson: '回應不是 JSON',
  graphqlError: 'GraphQL 錯誤',
  noData: '回應沒有資料',
  tooManyRequests: '超過每次執行的上限',
};

const ZH_SEVERITIES: Record<Severity, string> = {
  critical: '嚴重',
  high: '高',
  moderate: '中',
  low: '低',
};

const ZH_TW: Texts = {
  title: 'Issue 與 PR 彙整',
  nothingNew: '沒有新動態',
  colon: '：',
  activities: {
    opened: '開啟',
    reopened: '重開',
    ready: '轉為 ready',
    merged: '合併',
    closed: '關閉',
    approved: 'review 核准',
    changesRequested: 'review 要求修改',
    reviewed: 'review 留言',
    dismissed: 'review 已撤銷',
  },
  comments: (count) => `新留言 ${count} 則`,
  item: (kind, actions, names, total) => {
    const who = names.join('、') + (total > names.length ? ` 等 ${total} 人` : '');
    return `${KINDS[kind]} ${actions.join('、')}（${who}）`;
  },
  botPulls: (login, opened, open) => `${login}：新開 ${opened} 個 PR，${open} 個未處理`,
  hidden: (count) => `…另外 ${count} 項沒有列出，不會補發`,
  pendingTitle: (total) => `未處理（${total}）`,
  pendingItem: (repo, kind, login, days) =>
    `${repo} ${KINDS[kind]}，${login}，${days > 0 ? `${days} 天` : '不到 1 天'}`,
  pendingBot: (login, kind, count) => `${login} ${count} 個 ${KINDS[kind]}`,
  hiddenPending: (count) => `…另外 ${count} 個較早的沒有列出`,
  alertsTitle: (total) => `安全警示（${total}）`,
  alerts: (severities, unlisted, packages, packageCount) => {
    const counts = severities.map(([severity, count]) => `${ZH_SEVERITIES[severity]} ${count} 個`);
    const parts = unlisted > 0 ? [...counts, `其他 ${unlisted} 個`] : counts;
    const more = packageCount > packages.length ? ` 等 ${packageCount} 個套件` : '';
    const names = packages.length > 0 ? `（${packages.join('、')}${more}）` : '';
    return `${parts.join('、')}${names}`;
  },
  failingTitle: (total) => `CI 失敗（${total}）`,
  hiddenRepos: (count) => `…另外 ${count} 個 repo 沒有列出`,
  unavailable: (all) =>
    `這次取不到安全警示${all ? '與 CI 狀態' : ''}。每次都出現時，確認 GitHub token 有 Dependabot alerts 的讀取權限`,
  tooLong: '內容太長，其餘沒有列出，不會補發',
  interrupted: '先前的執行沒有完成，這次從同一個起點補發，並縮小查詢範圍',
  incomplete: (missed) =>
    `項目或留言太多，或有資料取不到，這次的內容不完整${missed ? '，沒列出的不會補發' : ''}`,
  tokenExpires: (days) => `GitHub token 剩 ${days} 天到期，請更換`,
  failure: (step, reason, subject) => `${ZH_STEPS[step]}（${subject}${ZH_REASONS[reason]}）`,
  failed: (reason) => `mailsack 執行失敗：${reason}`,
};

const EN_STEPS: Record<Step, string> = {
  settings: 'Read settings',
  readState: 'Read KV',
  writeState: 'Write KV',
  github: 'Query GitHub',
  telegram: 'Send to Telegram',
  request: 'Send request',
  unexpected: 'Unexpected error',
};

const EN_REASONS: Record<Reason, string> = {
  verbatim: '',
  connection: 'connection failed',
  invalidLogin: ' is not a valid account',
  invalidThreadId: ' is not a positive integer',
  invalidLocale: ' is not a supported language',
  invalidTimeZone: ' is not a valid time zone name',
  invalidTime: ' is not a valid time',
  startNotSaved: 'could not save the start time',
  willResend: 'the next run will send this digest again',
  runningNotSaved: 'could not save the run state',
  notJson: 'the response is not JSON',
  graphqlError: 'GraphQL error',
  noData: 'the response has no data',
  tooManyRequests: 'over the limit for one run',
};

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

const EN: Texts = {
  title: 'Issues and PRs',
  nothingNew: 'Nothing new',
  colon: ': ',
  activities: {
    opened: 'opened',
    reopened: 'reopened',
    ready: 'ready for review',
    merged: 'merged',
    closed: 'closed',
    approved: 'review approved',
    changesRequested: 'changes requested',
    reviewed: 'review comment',
    dismissed: 'review dismissed',
  },
  comments: (count) => plural(count, 'new comment'),
  item: (kind, actions, names, total) => {
    const others = total - names.length;
    const who = names.join(', ') + (others > 0 ? ` and ${plural(others, 'other')}` : '');
    return `${KINDS[kind]}: ${actions.join(', ')} (${who})`;
  },
  botPulls: (login, opened, open) => `${login}: ${plural(opened, 'new PR')}, ${open} still open`,
  hidden: (count) => `…${plural(count, 'more item')} not listed or sent later`,
  pendingTitle: (total) => `Still open (${total})`,
  pendingItem: (repo, kind, login, days) =>
    `${repo} ${KINDS[kind]}, ${login}, ${days > 0 ? plural(days, 'day') : 'less than 1 day'}`,
  pendingBot: (login, kind, count) => `${login} ${plural(count, KINDS[kind])}`,
  hiddenPending: (count) => `…${plural(count, 'older item')} not listed`,
  alertsTitle: (total) => `Security alerts (${total})`,
  alerts: (severities, unlisted, packages, packageCount) => {
    const counts = severities.map(([severity, count]) => `${count} ${severity}`);
    const parts = unlisted > 0 ? [...counts, `${unlisted} more`] : counts;
    const others = packageCount - packages.length;
    const more = others > 0 ? ` and ${plural(others, 'other package')}` : '';
    const names = packages.length > 0 ? ` (${packages.join(', ')}${more})` : '';
    return `${parts.join(', ')}${names}`;
  },
  failingTitle: (total) => `Failing CI (${total})`,
  hiddenRepos: (count) =>
    `…${count} more ${count === 1 ? 'repository' : 'repositories'} not listed`,
  unavailable: (all) =>
    `Security alerts${all ? ' and CI status' : ''} are unavailable this time. If this keeps happening, check that the GitHub token can read Dependabot alerts`,
  tooLong: 'Too long. The rest is not listed and not sent later',
  interrupted:
    'An earlier run did not finish. This one covers the same period again and queries less',
  incomplete: (missed) =>
    `Too many items or comments, or some data was unavailable. This digest is incomplete${missed ? ', and what is missing is not sent later' : ''}`,
  tokenExpires: (days) => `The GitHub token expires in ${plural(days, 'day')}. Replace it`,
  failure: (step, reason, subject) => `${EN_STEPS[step]} (${subject}${EN_REASONS[reason]})`,
  failed: (reason) => `mailsack failed: ${reason}`,
};

export const TEXTS = { 'zh-TW': ZH_TW, en: EN };
export type Locale = keyof typeof TEXTS;
export const DEFAULT_LOCALE: Locale = 'zh-TW';
