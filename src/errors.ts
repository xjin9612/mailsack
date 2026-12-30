import { DEFAULT_LOCALE, type Reason, type Step, TEXTS, type Texts } from './i18n';

/** 訊息會發到 Telegram 並寫進 log，subject 不可含 token、標題或 repo 名稱。 */
export class StepError extends Error {
  constructor(
    readonly step: Step,
    readonly reason: Reason,
    readonly subject = '',
  ) {
    super(TEXTS[DEFAULT_LOCALE].failure(step, reason, subject));
    this.name = 'StepError';
  }

  describe(texts: Texts): string {
    return texts.failure(this.step, this.reason, this.subject);
  }
}
