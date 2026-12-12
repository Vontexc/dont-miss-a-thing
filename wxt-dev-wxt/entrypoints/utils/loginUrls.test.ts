// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Platforms } from '../enums/platforms';
import { storeLoginUrl } from './loginUrls';

describe('storeLoginUrl', () => {
  it('signs in on Epic\'s login page, which returns to the German store', () => {
    expect(storeLoginUrl(Platforms.Epic)).toBe(
      'https://www.epicgames.com/id/login?redirectUrl=https%3A%2F%2Fstore.epicgames.com%2Fde%2F');
  });

  it('opens the German store pages for Steam\'s login and GOG', () => {
    expect(storeLoginUrl(Platforms.Steam)).toBe('https://store.steampowered.com/login/');
    expect(storeLoginUrl(Platforms.GOG)).toBe('https://www.gog.com/de');
  });
});
