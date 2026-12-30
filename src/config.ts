import { Clock, DEFAULT_TIME_ZONE } from './clock';
import { StepError } from './errors';
import { DEFAULT_LOCALE, type Locale, TEXTS, type Texts } from './i18n';

export interface Env {
  STATE: KVNamespace;
  GITHUB_LOGIN: string;
  GITHUB_TOKEN: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  TELEGRAM_THREAD_ID?: string;
  LOCALE?: string;
  TIME_ZONE?: string;
}

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

export function githubLogin(env: Env): string {
  const login = env.GITHUB_LOGIN?.trim() ?? '';
  if (!LOGIN.test(login)) {
    throw new StepError('settings', 'invalidLogin', 'GITHUB_LOGIN');
  }
  return login;
}

/** 沒設定時回傳 undefined，訊息發到群組的 General。 */
export function threadId(env: Env): number | undefined {
  const value = env.TELEGRAM_THREAD_ID?.trim();
  if (!value) {
    return undefined;
  }
  if (!/^[1-9]\d*$/.test(value)) {
    throw new StepError('settings', 'invalidThreadId', 'TELEGRAM_THREAD_ID');
  }
  return Number(value);
}

export function texts(env: Env): Texts {
  const value = env.LOCALE?.trim() || DEFAULT_LOCALE;
  if (!Object.hasOwn(TEXTS, value)) {
    throw new StepError('settings', 'invalidLocale', 'LOCALE');
  }
  return TEXTS[value as Locale];
}

/** 失敗通知用。LOCALE 無效時用英文：填過 LOCALE 的人不一定看得懂中文。 */
export function failureTexts(env: Env): Texts {
  try {
    return texts(env);
  } catch {
    return TEXTS.en;
  }
}

export function clock(env: Env): Clock {
  try {
    return new Clock(env.TIME_ZONE?.trim() || DEFAULT_TIME_ZONE);
  } catch {
    throw new StepError('settings', 'invalidTimeZone', 'TIME_ZONE');
  }
}
