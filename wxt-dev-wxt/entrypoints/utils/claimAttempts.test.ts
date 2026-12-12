import { describe, it, expect } from 'vitest';
import { CLAIM_RETRY_INTERVAL_MS, excludeRecentlyAttempted, updateClaimAttempts } from './claimAttempts';
import { Platforms } from '@/entrypoints/enums/platforms.ts';

describe('claim retry cooldown', () => {
  const now = new Date('2026-10-02T12:00:00Z');
  const game = (title: string) => ({ title, platform: Platforms.Epic, link: `https://store.epicgames.com/de/p/${title}`, img: '' });

  // Regression guard: a game whose claim can't finish stays unclaimed —
  // without a cooldown an hourly schedule reopened its tab every hour.
  it('skips games attempted within the retry interval', () => {
    const attempts = {
      [game('recent').link]: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
      [game('stale').link]: new Date(now.getTime() - CLAIM_RETRY_INTERVAL_MS - 1).toISOString(),
    };

    const kept = excludeRecentlyAttempted([game('recent'), game('stale'), game('never')], attempts, now);

    expect(kept.map((g) => g.title)).toEqual(['stale', 'never']);
  });

  it('records new attempts and forgets games that are no longer listed', () => {
    const attempts = { 'https://old/expired': '2026-09-01T00:00:00.000Z', [game('kept').link]: '2026-10-01T00:00:00.000Z' };

    const next = updateClaimAttempts(attempts, [game('new')], [game('kept'), game('new')], now);

    expect(next).toEqual({
      [game('kept').link]: '2026-10-01T00:00:00.000Z',
      [game('new').link]: now.toISOString(),
    });
    expect(attempts).toHaveProperty(['https://old/expired']); // input left untouched
  });
});
