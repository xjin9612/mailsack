import type { Clock } from './clock';
import type { Line, Pending, PendingBot, RepoDigest } from './digest';
import type { StepError } from './errors';
import type { Item, OpenItem } from './github';
import type { Texts } from './i18n';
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

/** 訊息的語言與時區。 */
export interface View {
  texts: Texts;
  clock: Clock;
}

const MAX_ACTORS = 3;

/** 真人開的最多列幾個；bot 的每個 repo 併成一行，全部列出。 */
const MAX_PENDING_ITEMS = 20;

const DAY = 24 * 60 * 60_000;

/**
 * Telegram HTML。沒有動態時內文是 texts.nothingNew。pending 沒有項目時不列未處理的段落。
 * 超過 MAX_MESSAGES 則時，減少每個 repo 與未處理的段落列出的項目，其餘只寫數量；
 * 只寫數量仍超過時截斷，notes 一定保留。
 */
export function renderDigest(
  view: View,
  digests: RepoDigest[],
  pending: Pending,
  now: number,
  notes: Notes,
): string {
  let limit = Math.max(MAX_PENDING_ITEMS, ...digests.map(({ lines }) => lines.length));
  const notices = renderNotes(view.texts, notes);
  const compose = () => [renderBody(view, digests, pending, now, limit), ...notices].join('\n\n');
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
  return [kept.join('\n'), warning(view.texts.tooLong), ...notices].join('\n\n');
}

function renderBody(
  { texts, clock }: View,
  digests: RepoDigest[],
  pending: Pending,
  now: number,
  limit: number,
): string {
  const blocks = [`<b>${escapeHtml(texts.title)}</b>　${clock.format(now)}`];
  for (const { repo, url, lines, bots } of digests) {
    const hidden = lines.length - limit;
    blocks.push(
      [
        `<b>${link(url, shortName(repo))}</b>`,
        ...lines.slice(0, limit).map((line) => renderLine(texts, line)),
        ...(hidden > 0 ? [escapeHtml(texts.hidden(hidden))] : []),
        ...bots.map(
          ({ login, opened, open }) => `• ${escapeHtml(texts.botPulls(login, opened, open))}`,
        ),
      ].join('\n'),
    );
  }
  if (digests.length === 0) {
    blocks.push(escapeHtml(texts.nothingNew));
  }
  if (pending.items.length + pending.bots.length > 0) {
    blocks.push(renderPending(texts, pending, now, Math.min(limit, MAX_PENDING_ITEMS)));
  }
  return blocks.join('\n\n');
}

function renderNotes(texts: Texts, notes: Notes): string[] {
  const blocks: string[] = [];
  if (notes.interrupted) {
    blocks.push(warning(texts.interrupted));
  }
  if (notes.truncated) {
    blocks.push(warning(texts.incomplete(notes.missed)));
  }
  if (notes.tokenDaysLeft !== undefined) {
    blocks.push(warning(texts.tokenExpires(notes.tokenDaysLeft)));
  }
  return blocks;
}

export function renderFailure(texts: Texts, failure: StepError): string {
  return warning(texts.failed(failure.describe(texts)));
}

function warning(text: string): string {
  return `⚠️ ${escapeHtml(text)}`;
}

function renderPending(texts: Texts, { items, bots }: Pending, now: number, limit: number): string {
  const total = bots.reduce((sum, { count }) => sum + count, items.length);
  const older = items.length - limit;
  return [
    `<b>${escapeHtml(texts.pendingTitle(total))}</b>`,
    ...items.slice(0, limit).map((item) => renderPendingItem(texts, item, now)),
    ...(older > 0 ? [escapeHtml(texts.hiddenPending(older))] : []),
    ...bots.map((bot) => renderPendingBot(texts, bot)),
  ].join('\n');
}

function renderPendingItem(texts: Texts, item: OpenItem, now: number): string {
  const days = Math.floor((now - item.createdAt) / DAY);
  return renderItem(
    item,
    texts.pendingItem(shortName(item.repo), item.kind, item.author.login, days),
  );
}

function renderPendingBot(texts: Texts, { repo, url, login, kind, count }: PendingBot): string {
  const detail = escapeHtml(texts.pendingBot(login, kind, count));
  return `• ${link(url, shortName(repo))}${texts.colon}${detail}`;
}

/** 都是同一個帳號名下的 repo，省略帳號。 */
function shortName(repo: string): string {
  return repo.slice(repo.indexOf('/') + 1);
}

function renderLine(texts: Texts, { item, counts, actors }: Line): string {
  const actions = [...counts].map(([type, count]) =>
    type === 'comment' ? texts.comments(count) : texts.activities[type],
  );
  // 帳號前不加 @：Telegram 會把 @name 連到同名的 Telegram 使用者。
  const names = actors.slice(0, MAX_ACTORS);
  return renderItem(item, texts.item(item.kind, actions, names, actors.length));
}

/** 標題一行，狀態縮排在下一行。 */
function renderItem({ url, number, title }: Item | OpenItem, detail: string): string {
  // 標題放在連結裡，Telegram 才不會把標題中的網址另外變成連結。
  return `• ${link(url, `#${number} ${title}`)}\n${INDENT}${escapeHtml(detail)}`;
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
