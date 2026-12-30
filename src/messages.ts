import type { Line, Pending, PendingBot, RepoDigest } from './digest';
import type { ActivityType, Item, Kind, OpenItem } from './github';
import { INDENT, MAX_MESSAGES, splitMessage } from './telegram';

export interface Notes {
  /** 先前的執行沒有完成，這次縮小查詢範圍。 */
  interrupted: boolean;
  /** 更新過的項目或事件沒有查完：起點照常前進，沒查到的不會補發。 */
  missed: boolean;
  /** 查詢結果不完整；只有還沒關閉的項目沒查完時也算。 */
  truncated: boolean;
  /** GitHub token 剩下的天數；不需要提醒時是 undefined。 */
  tokenDaysLeft: number | undefined;
}

const LABELS: Record<ActivityType, string> = {
  opened: '開啟',
  reopened: '重開',
  ready: '轉為 ready',
  merged: '合併',
  closed: '關閉',
  comment: '新留言',
  approved: 'review 核准',
  changesRequested: 'review 要求修改',
  reviewed: 'review 留言',
  dismissed: 'review 已撤銷',
};

const KINDS: Record<Kind, string> = { issue: 'issue', pr: 'PR' };

const MAX_ACTORS = 3;

/** 真人開的最多列幾個；bot 的每個 repo 併成一行，全部列出。 */
const MAX_PENDING_ITEMS = 20;

const DAY = 24 * 60 * 60_000;

const TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Telegram HTML。沒有動態時內文是「沒有新動態」。pending 沒有項目時不列未處理的段落。
 * 超過 MAX_MESSAGES 則時，減少每個 repo 與未處理的段落列出的項目，其餘只寫數量；
 * 只寫數量仍超過時截斷，notes 一定保留。
 */
export function renderDigest(
  digests: RepoDigest[],
  pending: Pending,
  now: number,
  notes: Notes,
): string {
  let limit = Math.max(MAX_PENDING_ITEMS, ...digests.map(({ lines }) => lines.length));
  const notices = renderNotes(notes);
  const compose = () => [renderBody(digests, pending, now, limit), ...notices].join('\n\n');
  let text = compose();
  while (limit > 0 && splitMessage(text).length > MAX_MESSAGES) {
    limit = Math.floor(limit / 2);
    text = compose();
  }
  if (splitMessage(text).length <= MAX_MESSAGES) {
    return text;
  }
  // 最後一則留給 notices。
  const kept = splitMessage(text).slice(0, MAX_MESSAGES - 1);
  return [kept.join('\n'), '⚠️ 內容太長，其餘沒有列出，不會補發', ...notices].join('\n\n');
}

function renderBody(digests: RepoDigest[], pending: Pending, now: number, limit: number): string {
  const blocks = [`<b>Issue 與 PR 彙整</b>　${formatTime(now)}`];
  for (const { repo, url, lines, bots } of digests) {
    const hidden = lines.length - limit;
    blocks.push(
      [
        `<b>${link(url, shortName(repo))}</b>`,
        ...lines.slice(0, limit).map(renderLine),
        ...(hidden > 0 ? [`…另外 ${hidden} 項沒有列出，不會補發`] : []),
        ...bots.map(
          ({ login, opened, open }) =>
            `• ${escapeHtml(login)}：新開 ${opened} 個 PR，${open} 個未處理`,
        ),
      ].join('\n'),
    );
  }
  if (digests.length === 0) {
    blocks.push('沒有新動態');
  }
  if (pending.items.length + pending.bots.length > 0) {
    blocks.push(renderPending(pending, now, Math.min(limit, MAX_PENDING_ITEMS)));
  }
  return blocks.join('\n\n');
}

function renderNotes(notes: Notes): string[] {
  const blocks: string[] = [];
  if (notes.interrupted) {
    blocks.push('⚠️ 先前的執行沒有完成，這次從同一個起點補發，並縮小查詢範圍');
  }
  if (notes.truncated) {
    const note = notes.missed ? '，沒列出的不會補發' : '';
    blocks.push(`⚠️ 項目或留言太多，或有資料取不到，這次的內容不完整${note}`);
  }
  if (notes.tokenDaysLeft !== undefined) {
    blocks.push(`⚠️ GitHub token 剩 ${notes.tokenDaysLeft} 天到期，請更換`);
  }
  return blocks;
}

export function renderFailure(reason: string): string {
  return `⚠️ mailsack 執行失敗：${escapeHtml(reason)}`;
}

function renderPending({ items, bots }: Pending, now: number, limit: number): string {
  const total = bots.reduce((sum, { count }) => sum + count, items.length);
  const older = items.length - limit;
  return [
    `<b>未處理（${total}）</b>`,
    ...items.slice(0, limit).map((item) => renderPendingItem(item, now)),
    ...(older > 0 ? [`…另外 ${older} 個較早的沒有列出`] : []),
    ...bots.map(renderPendingBot),
  ].join('\n');
}

function renderPendingItem(item: OpenItem, now: number): string {
  const days = Math.floor((now - item.createdAt) / DAY);
  const age = days > 0 ? `${days} 天` : '不到 1 天';
  const where = `${shortName(item.repo)} ${KINDS[item.kind]}`;
  return renderItem(item, `${where}，${item.author.login}，${age}`);
}

function renderPendingBot({ repo, url, login, kind, count }: PendingBot): string {
  return `• ${link(url, shortName(repo))}：${escapeHtml(login)} ${count} 個 ${KINDS[kind]}`;
}

/** 都是同一個帳號名下的 repo，省略帳號。 */
function shortName(repo: string): string {
  return repo.slice(repo.indexOf('/') + 1);
}

function renderLine({ item, counts, actors }: Line): string {
  const actions = [...counts]
    .map(([type, count]) => (type === 'comment' ? `${LABELS[type]} ${count} 則` : LABELS[type]))
    .join('、');
  // 帳號前不加 @：Telegram 會把 @name 連到同名的 Telegram 使用者。
  const names = actors.slice(0, MAX_ACTORS).join('、');
  const who = actors.length > MAX_ACTORS ? `${names} 等 ${actors.length} 人` : names;
  return renderItem(item, `${KINDS[item.kind]} ${actions}（${who}）`);
}

/** 標題一行，狀態縮排在下一行。 */
function renderItem({ url, number, title }: Item | OpenItem, detail: string): string {
  // 標題放在連結裡，Telegram 才不會把標題中的網址另外變成連結。
  return `• ${link(url, `#${number} ${title}`)}\n${INDENT}${escapeHtml(detail)}`;
}

function formatTime(ms: number): string {
  const parts = Object.fromEntries(TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

function link(url: string, text: string): string {
  return `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
