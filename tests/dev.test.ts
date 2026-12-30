import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import dev from '../dev/index';
import { harness, item, searchPage, world } from './support';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function press(now: string, days: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(now) });
  const open = [searchPage([item('PullRequest', 3)])];
  const h = harness(world({ now: Date.parse(now), open }));
  vi.stubGlobal('fetch', h.deps.fetch);
  const body = new URLSearchParams({ days: String(days) });
  const request = new Request('http://localhost/run', { method: 'POST', body });
  const response = await dev.fetch(request as Parameters<typeof dev.fetch>[0], h.env);
  expect(response.status).toBe(200);
  return h;
}

// 台灣時間 23:54、23:55、23:57、00:00。
it.each([
  ['2026-12-23T15:54:00Z', 1],
  ['2026-12-23T15:55:00Z', 1],
  ['2026-12-23T15:57:00Z', 7],
  ['2026-12-23T16:00:00Z', 1],
])('手動測試頁在 %s 彙整過去 %i 天時，列出未處理的項目', async (now, days) => {
  const h = await press(now, days);
  expect(h.messages[0]?.text).toContain('未處理（1）');
});

it('手動測試頁彙整完整的 24 小時，不當成上次中途被終止', async () => {
  const h = await press('2026-12-23T14:00:00Z', 1);
  expect(h.requests[0]?.body.variables.since).toBe('2026-12-22T13:55:00Z');
  expect(h.requests[0]?.body.variables.first).toBe(100);
});
