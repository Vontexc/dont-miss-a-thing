import { describe, expect, it } from 'vitest';
import { gameKey, rememberSeen, SEEN_GAMES_LIMIT } from './newGames';
import { Platforms } from '../enums/platforms';
import { FreeGame } from '../types/freeGame';

function game(link: string, platform: Platforms = Platforms.Epic): FreeGame {
  return { title: 'T', platform, link, img: '' };
}

describe('gameKey', () => {
  it('tells the same link on two stores apart', () => {
    expect(gameKey(game('https://x', Platforms.Epic))).not.toBe(gameKey(game('https://x', Platforms.Steam)));
  });

  // Games without a page of their own can share a fallback link.
  it('tells two games sharing a link apart by title', () => {
    const shared = 'https://www.gog.com/';
    expect(gameKey({ ...game(shared, Platforms.GOG), title: 'A' }))
        .not.toBe(gameKey({ ...game(shared, Platforms.GOG), title: 'B' }));
  });
});

describe('rememberSeen', () => {
  it('adds the games not seen before, after the ones that were', () => {
    expect(rememberSeen(['a'], ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('asks for no write when every game was seen', () => {
    expect(rememberSeen(['a', 'b'], ['b'])).toBeNull();
  });

  it('starts the record the first time a game is listed', () => {
    expect(rememberSeen(undefined, ['a'])).toEqual(['a']);
  });

  // A popup closed before its lists loaded would otherwise leave an empty
  // record, and every game would be "New" on the next open.
  it('starts no record while nothing is listed', () => {
    expect(rememberSeen(null, [])).toBeNull();
  });

  it('keeps a game that is no longer listed, so a list cleared by "Claim now" marks nothing new', () => {
    expect(rememberSeen(['a', 'b'], ['c'])).toEqual(['a', 'b', 'c']);
  });

  it('drops the oldest games past the limit', () => {
    const seen = Array.from({ length: SEEN_GAMES_LIMIT }, (_, i) => `old${i}`);

    const next = rememberSeen(seen, ['new']);

    expect(next).toHaveLength(SEEN_GAMES_LIMIT);
    expect(next?.[0]).toBe('old1');
    expect(next?.at(-1)).toBe('new');
  });

  it('ignores what is not a key in a corrupt record', () => {
    expect(rememberSeen(['a', 3, null], ['a'])).toEqual(['a']);
  });
});
