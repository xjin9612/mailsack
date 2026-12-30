import { StepError } from './errors';
import { type Fetch, fetchWithRetry, type Sleep } from './retry';

// Bot API sendMessage 的 text 上限。
export const MAX_MESSAGE_LENGTH = 4096;

/** 一次彙整最多分成幾則，請求數才不會超過 Worker 的上限。 */
export const MAX_MESSAGES = 12;

/** 以全形空白開頭的行接續上一行，分段時不拆開。 */
export const INDENT = '\u3000';

/** 依行切成不超過 limit 字元的段落。每一行連同接續它的行不可超過 limit。 */
export function splitMessage(text: string, limit = MAX_MESSAGE_LENGTH): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split(new RegExp(`\\n(?!${INDENT})`))) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > limit) {
      chunks.push(current.trimEnd());
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

export class TelegramClient {
  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly threadId: number | undefined,
    private readonly fetch: Fetch,
    private readonly sleep: Sleep,
  ) {}

  async send(html: string): Promise<void> {
    for (const chunk of splitMessage(html)) {
      await this.sendOne(chunk);
    }
  }

  private async sendOne(text: string): Promise<void> {
    const response = await fetchWithRetry(
      this.fetch,
      this.sleep,
      `https://api.telegram.org/bot${this.token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: this.chatId,
          message_thread_id: this.threadId,
          text,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }),
      },
      retryAfter,
    );
    if (!response) {
      throw new StepError('telegram', 'connection');
    }
    if (!response.ok) {
      throw new StepError('telegram', 'verbatim', `HTTP ${response.status}`);
    }
  }
}

async function retryAfter(response: Response): Promise<number | undefined> {
  try {
    const body: { parameters?: { retry_after?: number } } = await response.json();
    return body.parameters?.retry_after;
  } catch {
    return undefined;
  }
}
