export const DEFAULT_TIME_ZONE = 'Asia/Taipei';

/** 指定時區的日期與時間，日光節約時間由 Intl 處理。 */
export class Clock {
  private readonly parts: Intl.DateTimeFormat;

  /** timeZone 是 IANA 名稱；無效時丟出 RangeError。 */
  constructor(timeZone: string) {
    this.parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }

  /** 例如 `12/23 08:00`。 */
  format(at: number): string {
    const { month, day, hour, minute } = this.split(at);
    return `${month}/${day} ${hour}:${minute}`;
  }

  /** 例如 `2026-12-23`，可以直接比較先後。 */
  date(at: number): string {
    const { year, month, day } = this.split(at);
    return `${year}-${month}-${day}`;
  }

  isMonday(at: number): boolean {
    return this.split(at).weekday === 'Mon';
  }

  private split(at: number): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
    return Object.fromEntries(this.parts.formatToParts(at).map(({ type, value }) => [type, value]));
  }
}
